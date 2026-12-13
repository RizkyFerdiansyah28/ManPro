<?php

namespace App\Services\Billing;

use Illuminate\Support\Facades\DB;

final class InitialPackageRead
{
    public function available(): bool
    {
        return DB::getDriverName() === 'pgsql' && app(InvoiceSchemaContract::class)->hasOnboardingColumns();
    }

    public function requiresConfirmation(string $residentId): bool
    {
        return DB::getDriverName() === 'pgsql'
            && (config('financial_ownership.enabled') === true || $this->available())
            && DB::table('public.financial_ownership_periods')
                ->where('elderly_id', $residentId)
                ->where('source', 'resident_create')
                ->whereNotExists(DB::table('public.service_enrollments')->selectRaw('1')->where('elderly_id', $residentId))
                ->exists();
    }

    public function forAdmin(string $residentId): ?array
    {
        if (! $this->available()) {
            return null;
        }
        $projection = self::projection();
        $value = DB::scalar("SELECT ($projection)::text FROM public.elderlies o CROSS JOIN
            (SELECT statement_timestamp() AS as_of) clock WHERE o.id=?", [$residentId]);

        return $value === null ? null : json_decode($value, true, flags: JSON_THROW_ON_ERROR);
    }

    public function replacementSource(string $residentId, string $familyId): ?object
    {
        if (! $this->available() || ! app(InvoiceSchemaContract::class)->hasMonthlyCycles()) {
            return null;
        }

        $candidates = DB::select(<<<'SQL'
            SELECT i.id,p.service_class_id FROM public.initial_service_packages p
            JOIN public.invoices i ON i.initial_service_package_id=p.id
            JOIN public.invoice_revisions r ON r.invoice_id=i.id AND r.id=i.current_revision_id
            WHERE p.elderly_id=? AND p.family_id=? AND i.bill_to_family_id=p.family_id
                AND p.status='needs_review' AND i.status='cancelled' AND r.policy_version=?
                AND EXISTS (SELECT 1 FROM public.billing_actions a WHERE a.invoice_id=i.id AND a.action='invoice_cancelled')
                AND NOT EXISTS (SELECT 1 FROM public.payments pay WHERE pay.invoice_id=i.id AND pay.status IN ('pending','verified'))
                AND NOT EXISTS (SELECT 1 FROM public.invoices other WHERE other.elderly_id=p.elderly_id
                    AND other.initial_service_package_id IS NOT NULL AND other.status<>'cancelled')
                AND NOT EXISTS (SELECT 1 FROM public.billing_actions used WHERE used.action='invoice_issued'
                    AND used.details->>'replaces_invoice_id'=i.id::text)
            LIMIT 2
            SQL, [$residentId, $familyId, InvoiceCalculator::POLICY_VERSION]);

        return count($candidates) === 1 ? $candidates[0] : null;
    }

    /** Correlates to the already authorized resident alias o and the statement clock. */
    public static function projection(bool $family = false): string
    {
        $scope = $family ? 'AND p.family_id = (SELECT id FROM eligible)' : '';
        $adminFields = $family ? '' : "'service_class_id', p.service_class_id,
            'activation_today', p.planned_start_on = (clock.as_of AT TIME ZONE 'Asia/Jakarta')::date,";

        return "SELECT jsonb_build_object($adminFields 'service_class', s.name, 'monthly_price', p.monthly_price::text,
            'planned_start_on', p.planned_start_on, 'period_ends_on', (r.effective_ended_at AT TIME ZONE 'Asia/Jakarta')::date - 1,
            'activation_status', CASE
                WHEN p.status='activated' THEN 'activated'
                WHEN p.status='needs_review' OR p.family_id<>o.family_id OR f.effective_to IS NOT NULL
                    OR NOT o.is_active OR NOT s.is_active OR i.status='cancelled'
                    OR p.planned_start_on<(clock.as_of AT TIME ZONE 'Asia/Jakarta')::date THEN 'needs_review'
                WHEN i.status='paid' THEN 'awaiting_activation'
                ELSE 'awaiting_payment' END,
            'latest_payment_status', (SELECT pay.status FROM public.payments pay
                WHERE pay.invoice_id=i.id AND pay.invoice_revision_id=i.current_revision_id
                    AND pay.billing_schema_version=1 AND pay.submission_channel='family_upload'
                ORDER BY (pay.status='pending') DESC, pay.submitted_at DESC, pay.id DESC LIMIT 1),
            'invoice', jsonb_build_object('id', i.id, 'amount', i.amount::text, 'status', i.status,
                'due_date', i.due_date, 'grace_period_ends_on', i.grace_period_ends_on))
            FROM public.initial_service_packages p JOIN public.service_classes s ON s.id=p.service_class_id
            JOIN public.financial_ownership_periods f ON f.id=p.financial_ownership_period_id
            JOIN public.invoices i ON i.initial_service_package_id=p.id AND i.bill_to_family_id=p.family_id
            JOIN public.invoice_revisions r ON r.invoice_id=i.id AND r.id=i.current_revision_id
            WHERE p.elderly_id=o.id $scope
            ORDER BY (i.status<>'cancelled') DESC, p.confirmed_at DESC, p.id DESC LIMIT 1";
    }
}
