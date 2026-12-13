<?php

declare(strict_types=1);

namespace App\Services\Billing;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

final class InvoiceInitialGraphWriter
{
    public function __construct(private readonly InvoiceCanonical $canonical, private readonly InvoiceSourceReader $reader) {}

    public function insert(array $facts, string $requestId, string $intentHash, ?string $replacementId = null): InvoiceIssueResult
    {
        $at = $facts['issued_at'];
        $source = isset($facts['initial_service_package_id'])
            ? ['initial_service_package_id' => $facts['initial_service_package_id']]
            : ['service_enrollment_id' => $facts['service_enrollment_id']];
        $rootId = (string) Str::uuid();
        $revisionId = (string) Str::uuid();
        $requestRowId = (string) Str::uuid();
        $hash = $this->canonical->content($facts);
        $seconds = BillingTime::instant($at)->format('Y-m-d H:i:s+00'); // Floor presisi legacy, jangan round melalui PostgreSQL.
        DB::table('public.invoices')->insert(['id' => $rootId, 'number' => 'SIL-'.str_replace('-', '', substr($facts['billing_month'], 0, 7)).'-'.$rootId,
            'elderly_id' => $facts['elderly_id'], ...$source, 'billing_month' => $facts['billing_month'],
            'amount' => $facts['amount'], 'currency' => 'IDR', 'due_date' => $facts['due_date'], 'grace_period_ends_on' => $facts['grace_period_ends_on'],
            'status' => $facts['amount'] === '0.00' ? 'paid' : 'unpaid', 'paid_at' => $facts['amount'] === '0.00' ? $seconds : null,
            'created_at' => $seconds, 'updated_at' => $seconds, 'billing_schema_version' => 1,
            'bill_to_family_id' => $facts['financial_owner_id'], 'financial_ownership_period_id' => $facts['ownership_period_id'],
            'initial_issued_by' => $facts['issued_by'], 'initial_issued_at' => $at, 'current_revision_id' => $revisionId,
            'cancelled_by' => null, 'cancelled_at' => null, 'cancellation_reason' => null]);
        $revision = $facts;
        unset($revision['billing_month'], $revision['financial_owner_id'], $revision['ownership_period_id']);
        DB::table('public.invoice_revisions')->insert([...$revision, 'id' => $revisionId, 'invoice_id' => $rootId,
            'revision_no' => 1, 'previous_revision_id' => null, 'reason_code' => 'initial_issue', 'reason' => null, 'content_hash' => $hash]);
        DB::table('public.billing_requests')->insert(['id' => $requestRowId, 'actor_id' => $facts['issued_by'],
            'request_id' => $requestId, 'operation' => 'issue', 'intent_hash' => $intentHash,
            'invoice_id' => $rootId, 'outcome_payment_id' => null, 'outcome_revision_id' => $revisionId, 'completed_at' => $this->reader->clock()]);
        foreach ($facts['amount'] === '0.00' ? ['invoice_issued', 'zero_charge'] : ['invoice_issued'] as $index => $action) {
            $details = ['v' => 1];
            if ($action === 'invoice_issued' && $replacementId !== null) {
                $details['replaces_invoice_id'] = $replacementId;
            }
            DB::table('public.billing_actions')->insert(['id' => (string) Str::uuid(), 'billing_request_id' => $requestRowId,
                'actor_id' => $facts['issued_by'], 'invoice_id' => $rootId, 'ownership_period_id' => null,
                'payment_id' => null, 'revision_id' => $revisionId, 'invoice_sequence' => $index + 1,
                'action' => $action, 'occurred_at' => $at, 'reason_code' => null, 'private_note' => null,
                'details' => json_encode($details, JSON_THROW_ON_ERROR)]);
        }
        // Graph sudah lengkap. Deferred FK/trigger tetap berjalan pada outer COMMIT juga.
        DB::select('SELECT public.billing_validate_invoice(?)', [$rootId]);
        DB::select('SELECT public.billing_validate_ownership(?)', [$facts['elderly_id']]);

        return new InvoiceIssueResult(InvoiceDecision::Issue, InvoiceReason::Eligible, $rootId, $revisionId, $facts['amount'], $at);
    }
}
