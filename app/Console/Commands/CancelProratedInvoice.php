<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Models\Invoice;
use App\Models\User;
use App\Services\Billing\BillingTime;
use App\Services\Billing\InvoiceCalculator;
use App\Services\Billing\InvoiceCanonical;
use App\Services\Billing\InvoiceIssuanceFailure;
use App\Services\Billing\InvoiceIssuanceReadiness;
use App\Services\Billing\InvoiceSchemaContract;
use App\Services\Billing\InvoiceSourceReader;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Str;
use Throwable;

final class CancelProratedInvoice extends Command
{
    protected $signature = 'silansia:billing-cancel-prorated {invoice} {--admin=} {--request-id=} {--confirm}';

    protected $description = 'Batalkan satu invoice prorata belum lunas melalui jurnal Billing setelah disetujui.';

    public function handle(InvoiceIssuanceReadiness $readiness, InvoiceSourceReader $reader): int
    {
        $ids = [$this->argument('invoice'), $this->option('admin'), $this->option('request-id')];
        if (! app()->environment('local') || ! $this->option('confirm')
            || ! array_all($ids, static fn ($id): bool => is_string($id) && BillingTime::uuid($id))) {
            $this->error('Gunakan identitas invoice dan Admin, request ID, serta konfirmasi yang disetujui.');

            return self::INVALID;
        }
        [$invoice, $adminId, $requestId] = array_map(strtolower(...), $ids);
        try {
            $readiness->entry();
            $replay = DB::transaction(function () use ($readiness, $reader, $invoice, $adminId, $requestId): bool {
                DB::statement("SET LOCAL lock_timeout='5s'");
                DB::statement("SET LOCAL statement_timeout='20s'");
                $readiness->transaction();
                $admin = User::whereKey($adminId)->lockForUpdate()->firstOrFail();
                Gate::forUser($admin)->authorize('issue', Invoice::class);
                $root = DB::selectOne('SELECT * FROM public.billing_lock_invoice(?::uuid)', [$invoice]);
                DB::select('SELECT public.billing_validate_invoice(?::uuid)', [$invoice]);
                $intent = InvoiceCanonical::digest('silansia.billing.cancel-prorated.v1', [$invoice, $root->current_revision_id]);
                $requests = DB::table('public.billing_requests');
                $existing = $requests->where('actor_id', $adminId)->where('request_id', $requestId)->first();
                if ($existing) {
                    if ($existing->operation === 'cancel' && $existing->invoice_id === $invoice && $root->status === 'cancelled'
                        && hash_equals($existing->intent_hash, $intent)) {
                        return true;
                    }
                    throw new InvoiceIssuanceFailure('idempotency_conflict');
                }
                $revision = DB::table('public.invoice_revisions')->where('invoice_id', $invoice)->where('id', $root->current_revision_id)->first();
                if ($root->status !== 'unpaid' || $root->initial_service_package_id === null
                    || $revision?->policy_version !== InvoiceCalculator::POLICY_VERSION
                    || ! app(InvoiceSchemaContract::class)->hasMonthlyCycles()) {
                    throw new InvoiceIssuanceFailure('invoice_not_eligible');
                }
                if (DB::table('public.payments')->where('invoice_id', $invoice)->whereIn('status', ['pending', 'verified'])->exists()) {
                    throw new InvoiceIssuanceFailure('payment_review_required');
                }
                $at = $reader->clock();
                $command = (string) Str::uuid();
                DB::table('public.billing_requests')->insert(['id' => $command, 'actor_id' => $adminId,
                    'request_id' => $requestId, 'operation' => 'cancel', 'intent_hash' => $intent, 'invoice_id' => $invoice,
                    'outcome_revision_id' => $revision->id, 'completed_at' => $at]);
                DB::table('public.invoices')->where('id', $invoice)->update([
                    'status' => 'cancelled', 'cancelled_by' => $adminId, 'cancelled_at' => $at,
                    'cancellation_reason' => 'Perubahan kebijakan tagihan bulanan', 'updated_at' => $at,
                ]);
                if ($root->initial_service_package_id !== null) {
                    DB::table('public.initial_service_packages')->where('id', $root->initial_service_package_id)
                        ->where('status', 'confirmed')->update(['status' => 'needs_review']);
                }
                $sequence = DB::table('public.billing_actions')->where('invoice_id', $invoice)->max('invoice_sequence');
                DB::table('public.billing_actions')->insert(['id' => (string) Str::uuid(), 'billing_request_id' => $command,
                    'actor_id' => $adminId, 'invoice_id' => $invoice, 'revision_id' => $revision->id,
                    'invoice_sequence' => $sequence + 1, 'action' => 'invoice_cancelled', 'occurred_at' => $at,
                    'reason_code' => 'monthly_policy_change', 'details' => '{"v":1}']);
                DB::select('SELECT public.billing_validate_invoice(?::uuid)', [$invoice]);

                return false;
            });
        } catch (Throwable $error) {
            $reason = $error instanceof InvoiceIssuanceFailure ? $error->kind : 'outcome_unconfirmed';
            $this->error('Pembatalan belum terkonfirmasi ('.$reason.'). Periksa histori dengan request ID yang sama.');

            return self::FAILURE;
        }
        $this->info($replay ? 'Pembatalan sudah tercatat.' : 'Pembatalan dan audit berhasil dicatat.');

        return self::SUCCESS;
    }
}
