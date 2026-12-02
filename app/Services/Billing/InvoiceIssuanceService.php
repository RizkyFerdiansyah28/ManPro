<?php

declare(strict_types=1);

namespace App\Services\Billing;

use App\Models\Invoice;
use App\Models\User;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Str;
use PDOException;
use Throwable;

class InvoiceIssuanceService
{
    public function __construct(
        private readonly InvoiceIssuanceReadiness $readiness,
        private readonly InvoiceSchemaContract $schema,
        private readonly InvoiceSourceReader $reader,
        private readonly InvoiceCanonical $canonical,
        private readonly InvoiceEligibilityEvaluator $evaluator,
    ) {}

    public function preview(string $actorId, string $elderlyId, string $month): InvoiceIssuePreview
    {
        $command = new InvoiceIssueCommand($actorId, $elderlyId, $month, (string) Str::uuid(),
            new InvoiceIssueConfirmation(str_repeat('0', 64)));

        return $this->execute($command, preview: true);
    }

    public function issue(InvoiceIssueCommand $command): InvoiceIssueResult
    {
        return $this->execute($command);
    }

    private function execute(InvoiceIssueCommand $command, bool $preview = false, bool $reconcileOnly = false): InvoiceIssuePreview|InvoiceIssueResult
    {
        if (DB::transactionLevel() !== 0) {
            throw new InvoiceIssuanceFailure('outer_transaction_required');
        }
        // Tidak ada side effect eksternal. Maksimal dua whole-transaction attempts.
        for ($attempt = 1; $attempt <= 2; $attempt++) {
            $committing = false;
            try {
                $this->readiness->entry();
                $this->schema->assertReady();
                $candidateIds = $this->reader->userIds($command->actorId, $command->elderlyId);
                DB::beginTransaction();
                DB::statement("SET LOCAL lock_timeout = '5s'");
                DB::statement("SET LOCAL statement_timeout = '15s'");
                DB::statement("SET LOCAL idle_in_transaction_session_timeout = '20s'");
                $this->readiness->transaction();
                $users = User::whereIn('id', $candidateIds)->orderBy('id')->lockForUpdate()->get(['id', 'role', 'is_active'])->keyBy('id');
                $actor = $users->get($command->actorId);
                if (! $actor) {
                    throw new InvoiceIssuanceFailure('unauthorized');
                }
                Gate::forUser($actor)->authorize('issue', Invoice::class);
                if (! $preview && ($replay = $this->replay($command)) !== null) {
                    $outcome = $replay;
                } elseif ($reconcileOnly) {
                    throw new InvoiceIssuanceFailure('unknown_commit_outcome');
                } else {
                    $resident = DB::table('public.elderlies')->where('id', $command->elderlyId)->lockForUpdate()->first(['id', 'family_id', 'is_active']);
                    if (! $resident) {
                        throw new InvoiceIssuanceFailure('invalid_command');
                    }
                    if ($candidateIds !== $this->reader->userIds($command->actorId, $command->elderlyId)) {
                        throw new InvoiceIssuanceFailure('stale_user_lock_set');
                    }
                    $snapshot = $this->reader->read($resident, $command->billingMonth);
                    if ($snapshot->existingInvoiceId !== null) {
                        throw new InvoiceIssuanceFailure('existing_root_conflict');
                    }
                    $at = $this->reader->clock();
                    $policy = $this->schema->hasMonthlyCycles() ? InvoiceCalculator::FULL_CYCLE_POLICY : InvoiceCalculator::POLICY_VERSION;
                    $eligibility = $this->evaluate($snapshot, $command->billingMonth, $at, $policy);
                    $ownersValid = true;
                    foreach (array_unique([$snapshot->currentFamilyId, ...array_map(fn ($p) => $p->familyId, $snapshot->periods)]) as $id) {
                        // Inactive family tidak menghapus kewajiban historis. Tidak mengubah role/akun.
                        if ($users->get($id)?->role !== 'keluarga') {
                            $ownersValid = false;
                        }
                    }
                    if (! $ownersValid && $eligibility->decision === InvoiceDecision::Issue) {
                        $eligibility = new InvoiceEligibilityResult(InvoiceDecision::Hold, InvoiceReason::InvalidChain);
                    }
                    if ($eligibility->decision === InvoiceDecision::Issue) {
                        DB::select('SELECT public.billing_validate_ownership(?)', [$command->elderlyId]);
                    }
                    $fingerprint = $this->canonical->source($snapshot, $command->billingMonth, $policy);
                    if ($preview) {
                        $outcome = new InvoiceIssuePreview(new InvoiceIssueConfirmation($fingerprint), $eligibility);
                    } else {
                        if (! hash_equals($command->confirmation->fingerprint, $fingerprint)) {
                            throw new InvoiceIssuanceFailure('stale_preview');
                        }
                        // Fresh clock dan readiness sesudah seluruh lock/validator, sebelum write.
                        $this->readiness->transaction();
                        $at = $this->reader->clock();
                        $eligibility = $this->evaluate($snapshot, $command->billingMonth, $at, $policy);
                        if (! $ownersValid && $eligibility->decision === InvoiceDecision::Issue) {
                            $eligibility = new InvoiceEligibilityResult(InvoiceDecision::Hold, InvoiceReason::InvalidChain);
                        }
                        if ($eligibility->decision === InvoiceDecision::Issue) {
                            $outcome = $this->insertGraph($command, $snapshot, $eligibility, $at);
                        } else {
                            $outcome = new InvoiceIssueResult($eligibility->decision, $eligibility->reason);
                        }
                    }
                }
                $committing = true;
                $this->commit();

                return $outcome;
            } catch (Throwable $exception) {
                $state = $exception instanceof PDOException ? ($exception->errorInfo[0] ?? (string) $exception->getCode()) : null;
                $knownAbort = $state !== null && (str_starts_with($state, '23') || in_array($state, ['40001', '40P01', '55P03', '57014'], true));
                $unknown = $committing && ! $knownAbort;
                try {
                    if (DB::transactionLevel() > 0) {
                        DB::rollBack();
                    }
                } catch (Throwable) {
                    // Koneksi belum membuktikan outcome. Rekonsiliasi hanya melalui key durable.
                    DB::purge();
                    if (! $committing) {
                        throw new InvoiceIssuanceFailure('infrastructure_failure', $state);
                    }
                    $unknown = $committing;
                }
                if ($unknown) {
                    DB::purge();
                    if ($reconcileOnly || $preview) {
                        throw new InvoiceIssuanceFailure('unknown_commit_outcome', $state);
                    }
                    try {
                        return $this->execute($command, reconcileOnly: true);
                    } catch (InvoiceIssuanceFailure $failure) {
                        if (in_array($failure->kind, ['unauthorized', 'idempotency_conflict'], true)) {
                            throw $failure;
                        }
                        throw new InvoiceIssuanceFailure('unknown_commit_outcome', $state);
                    }
                }
                if (($state !== null && in_array($state, ['40001', '40P01'], true))
                    || ($exception instanceof InvoiceIssuanceFailure && $exception->kind === 'stale_user_lock_set')) {
                    if ($attempt < 2) {
                        continue;
                    }
                    throw new InvoiceIssuanceFailure('transient_retry_exhausted', $state);
                }
                if ($exception instanceof AuthorizationException) {
                    throw new InvoiceIssuanceFailure('unauthorized');
                }
                if ($exception instanceof InvoiceIssuanceFailure) {
                    throw $exception;
                }
                if ($state !== null && str_starts_with($state, '23')) {
                    preg_match('/Integritas billing ditolak \(([a-z_]+)\)|constraint "([a-z_]+)"|(test_issue_fault)/', $exception->errorInfo[2] ?? '', $match);
                    $rule = ($match[1] ?? '') ?: (($match[2] ?? '') ?: (($match[3] ?? '') ?: null));
                    throw new InvoiceIssuanceFailure('integrity_violation', $state, $rule);
                }
                if (in_array($state, ['55P03', '57014'], true)) {
                    throw new InvoiceIssuanceFailure($state === '55P03' ? 'lock_timeout' : 'statement_timeout', $state);
                }
                throw new InvoiceIssuanceFailure('infrastructure_failure', $state);
            }
        }
        throw new InvoiceIssuanceFailure('transient_retry_exhausted');
    }

    private function evaluate(InvoiceSourceSnapshot $snapshot, string $month, string $at, string $policy): InvoiceEligibilityResult
    {
        $result = $this->evaluator->evaluate($snapshot->eligibility($month, $at, $policy));
        if ($policy === InvoiceCalculator::FULL_CYCLE_POLICY && $result->decision === InvoiceDecision::Issue
            && $this->reader->overlaps($snapshot->elderlyId, $result->calculation)) {
            return new InvoiceEligibilityResult(InvoiceDecision::Hold, InvoiceReason::OverlappingCycle);
        }

        return $result;
    }

    private function replay(InvoiceIssueCommand $command): ?InvoiceIssueResult
    {
        $request = DB::table('public.billing_requests')->where('actor_id', $command->actorId)->where('request_id', $command->requestId)->first();
        if (! $request) {
            return null;
        }
        if ($request->operation !== 'issue' || ! hash_equals($request->intent_hash, $this->canonical->intent($command))) {
            throw new InvoiceIssuanceFailure('idempotency_conflict');
        }
        $root = DB::table('public.invoices')->where('id', $request->invoice_id)->first();
        $revision = DB::table('public.invoice_revisions')->where('id', $request->outcome_revision_id)->where('invoice_id', $request->invoice_id)
            ->select(['id', 'issued_at', 'revision_no', 'issued_by'])->selectRaw('amount::text AS amount')->first();
        if (! $root || ! $revision || $root->elderly_id !== $command->elderlyId || $root->billing_month !== $command->billingMonth
            || $root->billing_schema_version !== 1 || $revision->revision_no !== 1 || $revision->issued_by !== $command->actorId
            || $request->outcome_payment_id !== null) {
            throw new InvoiceIssuanceFailure('integrity_violation');
        }

        return new InvoiceIssueResult(InvoiceDecision::Issue, InvoiceReason::Eligible, $root->id, $revision->id,
            $revision->amount, BillingTime::format(BillingTime::instant($revision->issued_at)), true);
    }

    private function insertGraph(InvoiceIssueCommand $command, InvoiceSourceSnapshot $source, InvoiceEligibilityResult $eligible, string $at): InvoiceIssueResult
    {
        $calc = $eligible->calculation;
        [$start, $end] = BillingTime::month($command->billingMonth);
        $enrollment = array_values(array_filter($source->enrollments, fn ($e) => BillingTime::instant($e->startedAt) < $end
            && ($e->endedAt === null || BillingTime::instant($e->endedAt) > $start)))[0];
        [$due, $grace] = InvoiceDueDates::fromIssuedAt($at);
        $facts = ['elderly_id' => $command->elderlyId, 'billing_month' => $command->billingMonth,
            'service_enrollment_id' => $enrollment->id, 'financial_owner_id' => $eligible->financialOwnerId,
            'ownership_period_id' => $eligible->ownershipPeriodId, 'issued_by' => $command->actorId, 'issued_at' => $at,
            'policy_version' => $calc->policyVersion, 'monthly_price' => $calc->monthlyRate,
            'effective_started_at' => $calc->effectiveStartedAt, 'effective_ended_at' => $calc->effectiveEndedAt,
            'chargeable_days' => $calc->chargeableDays, 'days_in_month' => $calc->daysInMonth, 'amount' => $calc->amount,
            'currency' => 'IDR', 'due_date' => $due, 'grace_period_ends_on' => $grace];

        return (new InvoiceInitialGraphWriter($this->canonical, $this->reader))->insert(
            $facts, $command->requestId, $this->canonical->intent($command),
        );
    }

    protected function commit(): void
    {
        DB::commit();
    }
}
