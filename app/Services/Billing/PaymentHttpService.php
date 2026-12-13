<?php

declare(strict_types=1);

namespace App\Services\Billing;

use App\Support\Billing\PaymentCommandContext;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Throwable;
use WeakReference;

final class PaymentHttpService
{
    public function __construct(private readonly PaymentHttpReader $reader, private readonly PaymentService $payments,
        private readonly LocalPaymentProofStore $proofs, private readonly PaymentCommandContext $contexts) {}

    public function context(Request $request, string $invoice, ?string $payment = null): array
    {
        $root = $this->reader->invoice($request->user(), $invoice);
        $operation = $payment ? $request->validated('operation') : 'submit';
        if ($payment) {
            $this->reader->payment($request->user(), $invoice, $payment);
            $state = $this->payments->reviewState($request->user()->id, $invoice, $payment);
        } else {
            if ($root->status !== 'unpaid' || $root->amount === '0.00'
                || DB::table('public.payments')->where('invoice_id', $invoice)->whereIn('status', ['pending', 'verified'])->exists()) {
                throw new PaymentFailure('invoice_not_eligible');
            }
            $state = null;
        }

        return ['command_context' => $this->contexts->issue($request, 'command', ['operation' => $operation,
            'invoice_id' => $invoice, 'revision_id' => $root->current_revision_id, 'payment_id' => $payment,
            'proof_reference' => $payment ? null : (string) Str::uuid(), 'expected_state' => $state]), 'expires_in' => 300];
    }

    public function submit(Request $request, string $invoice): PaymentResult
    {
        $this->reader->invoice($request->user(), $invoice);
        $submit = function (?Closure $assertFence = null) use ($request, $invoice): PaymentResult {
            // Recheck expiry only after taking the same fence used by hold inspection.
            $facts = $this->commandFacts($request, 'submit', $invoice);
            $assertFence?->__invoke();
            $this->proofs->intake($request->file('proof'), $facts['proof_reference'], $request->user()->id, $invoice);

            return $this->payments->submit(new PaymentCommand($facts + ['confirm' => true]), $assertFence);
        };

        return (app()->environment('local') || InvoiceStagingAdmission::paymentsActive())
            ? $this->withSubmissionFence($invoice, $submit, fn () => throw new PaymentFailure('lock_timeout'))
            : $submit();
    }

    public function inspectHold(Request $request, string $invoice, ?string $observation): array
    {
        abort_unless((app()->environment('local') || InvoiceStagingAdmission::paymentsActive())
            && $request->user()->role === 'keluarga', 404);
        $root = $this->reader->invoice($request->user(), $invoice);
        if ($root->status !== 'unpaid' || $root->amount === '0.00') {
            return ['status' => 'blocked', 'reason' => 'invoice_not_eligible'];
        }
        if ($observation === null) {
            return ['status' => 'waiting', 'observation' => $this->contexts->beginHoldInspection($request, $invoice, $root->current_revision_id),
                'retry_after' => PaymentCommandContext::HOLD_INSPECTION_WAIT];
        }
        $remaining = $this->contexts->checkHoldInspection($request, $observation, $invoice, $root->current_revision_id);
        if ($remaining > 0) {
            return ['status' => 'waiting', 'observation' => $observation, 'retry_after' => $remaining];
        }

        return $this->withSubmissionFence($invoice, fn (Closure $assertFence) => DB::transaction(function () use ($invoice, $request, $root, $assertFence): array {
            DB::statement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
            DB::statement("SET LOCAL statement_timeout='8s'");
            $latest = $this->reader->invoice($request->user(), $invoice);
            if ($latest->status !== 'unpaid' || $latest->amount === '0.00' || $latest->current_revision_id !== $root->current_revision_id) {
                return ['status' => 'blocked', 'reason' => 'invoice_not_eligible'];
            }
            DB::select('SELECT public.billing_validate_invoice(?::uuid)', [$invoice]);
            $payments = DB::table('public.payments')->where('invoice_id', $invoice)->limit(1001)
                ->get(['status', 'proof_path', 'proof_sha256', 'proof_size_bytes', 'proof_mime', 'proof_disk', 'submitted_by']);
            if ($payments->count() > 1000 || $payments->contains(fn ($payment) => $payment->status !== 'rejected')) {
                return ['status' => 'blocked', 'reason' => 'payment_review_required'];
            }
            if ($this->proofs->hasUnreconciledProof($invoice, $payments->keyBy('proof_path')->all())) {
                return ['status' => 'blocked', 'reason' => 'proof_review_required'];
            }
            $assertFence();

            return ['status' => 'released'];
        }), fn () => ['status' => 'blocked', 'reason' => 'submission_in_progress']);
    }

    private function withSubmissionFence(string $invoice, Closure $action, Closure $busy): mixed
    {
        $db = DB::connection();
        if ($db->transactionLevel() !== 0) {
            throw new PaymentFailure('outer_transaction_required');
        }
        $pdo = WeakReference::create($db->getPdo());
        $key = 'silansia.billing.development.submit.v1|'.$invoice;
        if ($db->scalar('SELECT pg_try_advisory_lock(hashtextextended(?::text, 0))', [$key], false) !== true) {
            return $busy();
        }
        if ($pdo->get() === null || $db->getRawPdo() !== $pdo->get()) {
            DB::purge($db->getName());
            throw new PaymentFailure('unknown_commit_outcome');
        }
        $assertFence = static function () use ($db, $pdo): void {
            if ($pdo->get() === null || $db->getRawPdo() !== $pdo->get()) {
                throw new PaymentFailure('unknown_commit_outcome');
            }
        };
        try {
            return $action($assertFence);
        } finally {
            if ($pdo->get() !== null && $db->getRawPdo() === $pdo->get()) {
                try {
                    if ($db->scalar('SELECT pg_advisory_unlock(hashtextextended(?::text, 0))', [$key], false) !== true) {
                        throw new PaymentFailure('unknown_commit_outcome');
                    }
                } catch (Throwable) {
                    DB::purge($db->getName());
                    throw new PaymentFailure('unknown_commit_outcome');
                }
            }
        }
    }

    public function review(Request $request, string $invoice, string $payment, string $operation): PaymentResult
    {
        $this->reader->payment($request->user(), $invoice, $payment);
        $facts = $this->commandFacts($request, $operation, $invoice, $payment);
        $command = new PaymentCommand($facts + ['confirm' => true, 'bank_receipt_checked' => $operation === 'verify',
            ...($operation === 'reject' ? $request->safe()->only(['reason_code', 'public_reason', 'private_note']) : [])]);

        return $this->payments->{$operation}($command);
    }

    public function reconcile(Request $request): PaymentResult
    {
        $this->contexts->read($request, $request->input('recovery_context'), 'recovery');
        $data = $this->contexts->read($request, $request->input('command_context'), 'command', true);
        $facts = $this->facts($request, $data);
        $this->reader->invoice($request->user(), $facts['invoice_id']);
        $prior = DB::table('public.billing_requests')->where('actor_id', $request->user()->id)
            ->where('request_id', $facts['request_id'])->where('invoice_id', $facts['invoice_id'])->first();
        if (! $prior) {
            throw new PaymentFailure('outcome_unresolved');
        }
        if ($prior->operation !== $facts['operation'] || $prior->outcome_revision_id !== $facts['revision_id']) {
            throw new PaymentFailure('idempotency_conflict');
        }
        $extra = ['confirm' => true];
        if ($facts['operation'] !== 'submit') {
            $row = $this->reader->payment($request->user(), $facts['invoice_id'], $facts['payment_id']);
            $action = DB::table('public.billing_actions')->where('billing_request_id', $prior->id)
                ->where('payment_id', $row->id)->where('actor_id', $request->user()->id)
                ->where('action', $facts['operation'] === 'verify' ? 'payment_verified' : 'payment_rejected')->first();
            if (! $action || $prior->outcome_payment_id !== $row->id) {
                throw new PaymentFailure('integrity_violation');
            }
            $details = json_decode($action->details, true, 16, JSON_THROW_ON_ERROR);
            if ($facts['operation'] === 'verify' && ($details['bank_receipt_checked'] ?? null) !== true) {
                throw new PaymentFailure('integrity_violation');
            }
            $extra['bank_receipt_checked'] = $facts['operation'] === 'verify';
            if ($facts['operation'] === 'reject') {
                $extra += ['reason_code' => $action->reason_code, 'public_reason' => $row->public_rejection_reason, 'private_note' => $action->private_note];
            }
        }

        // Core recomputes canonical hash and only replays a committed command.
        return $this->payments->reconcile(new PaymentCommand($facts + $extra));
    }

    private function commandFacts(Request $request, string $operation, string $invoice, ?string $payment = null): array
    {
        $data = $this->contexts->read($request, $request->input('command_context'), 'command');
        if (($data['operation'] ?? null) !== $operation || ($data['invoice_id'] ?? null) !== $invoice || ($data['payment_id'] ?? null) !== $payment) {
            throw new PaymentFailure('context_invalid');
        }

        return $this->facts($request, $data);
    }

    private function facts(Request $request, array $data): array
    {
        return ['actor_id' => $request->user()->id, ...array_intersect_key($data, array_flip([
            'operation', 'invoice_id', 'revision_id', 'payment_id', 'request_id', 'proof_reference', 'expected_state',
        ]))];
    }
}
