<?php

namespace App\Services;

use App\Services\Billing\PaymentFailure;
use App\Services\Billing\PaymentReadiness;
use Carbon\CarbonImmutable;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;

final class AdminDashboardReadService
{
    public function __construct(private readonly PaymentReadiness $payments) {}

    public function read(): array
    {
        try {
            $this->payments->entry();
            $billingReady = true;
        } catch (PaymentFailure|QueryException) {
            $billingReady = false;
        }

        return DB::transaction(function () use ($billingReady): array {
            if (DB::transactionLevel() === 1) {
                DB::statement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
            }
            $row = $this->operations();
            $finance = null;

            if ($billingReady) {
                try {
                    // A savepoint keeps a failed financial query from aborting the operational snapshot.
                    $finance = DB::transaction(fn () => $this->finance($row->as_of));
                } catch (QueryException) {
                    $finance = null;
                }
            }

            return [
                'as_of' => CarbonImmutable::parse($row->as_of)->utc()->toISOString(),
                'operations' => json_decode($row->operations, true, flags: JSON_THROW_ON_ERROR),
                'finance' => $finance,
            ];
        });
    }

    private function operations(): object
    {
        return DB::selectOne(<<<'SQL'
            WITH clock AS (SELECT transaction_timestamp() AS as_of),
            effective_stays AS (
                SELECT s.elderly_id, s.room_id, r.is_active, r.service_class_id
                FROM public.elderly_stays s JOIN public.rooms r ON r.id = s.room_id CROSS JOIN clock
                WHERE s.started_at <= clock.as_of AND (s.ended_at IS NULL OR s.ended_at > clock.as_of)
            ),
            stays_by_resident AS (
                SELECT elderly_id, count(*) AS total, bool_and(is_active) AS room_active,
                    min(service_class_id::text) AS class_id
                FROM effective_stays GROUP BY elderly_id
            ),
            enrollments AS (
                SELECT en.elderly_id, count(*) AS total, min(sc.code) AS code, bool_and(sc.is_active) AS class_active,
                    min(en.service_class_id::text) AS class_id
                FROM public.service_enrollments en JOIN public.service_classes sc ON sc.id = en.service_class_id CROSS JOIN clock
                WHERE en.started_at <= clock.as_of AND (en.ended_at IS NULL OR en.ended_at > clock.as_of)
                GROUP BY en.elderly_id
            ),
            resident_states AS (
                SELECT CASE
                    WHEN en.total IS NULL AND st.total IS NULL THEN 'no_enrollment'
                    WHEN en.total IS DISTINCT FROM 1 OR NOT en.class_active OR en.code NOT IN ('vip', 'class_2', 'class_3')
                        OR (st.total IS NOT NULL AND (st.total <> 1 OR NOT st.room_active OR st.class_id <> en.class_id))
                    THEN 'needs_review' ELSE en.code END AS category,
                    (en.total IS NOT NULL AND st.total IS NULL) AS awaiting_room
                FROM public.elderlies e LEFT JOIN enrollments en ON en.elderly_id = e.id
                LEFT JOIN stays_by_resident st ON st.elderly_id = e.id WHERE e.is_active
            ),
            residents AS (
                SELECT count(*) AS active, count(*) FILTER (WHERE awaiting_room) AS awaiting_room,
                    count(*) FILTER (WHERE category = 'vip') AS vip,
                    count(*) FILTER (WHERE category = 'class_2') AS class_2,
                    count(*) FILTER (WHERE category = 'class_3') AS class_3,
                    count(*) FILTER (WHERE category = 'no_enrollment') AS no_enrollment,
                    count(*) FILTER (WHERE category = 'needs_review') AS needs_review
                FROM resident_states
            ),
            stays_by_room AS (SELECT room_id, count(*) AS total FROM effective_stays GROUP BY room_id),
            rooms AS (
                SELECT count(*) AS active, COALESCE(sum(r.capacity), 0) AS capacity,
                    COALESCE(sum(st.total), 0) AS occupied,
                    COALESCE(sum(greatest(r.capacity - COALESCE(st.total, 0), 0)), 0) AS remaining
                FROM public.rooms r LEFT JOIN stays_by_room st ON st.room_id = r.id WHERE r.is_active
            ),
            cameras AS (
                SELECT count(*) FILTER (WHERE c.is_active) AS active,
                    count(*) FILTER (WHERE NOT c.is_active) AS inactive,
                    count(*) FILTER (WHERE NOT c.is_active AND r.is_active AND st.total > 0) AS awaiting_review
                FROM public.cameras c JOIN public.rooms r ON r.id = c.room_id
                LEFT JOIN stays_by_room st ON st.room_id = r.id WHERE c.archived_at IS NULL
            )
            SELECT clock.as_of, json_build_object('residents', row_to_json(residents), 'rooms', row_to_json(rooms),
                'cameras', row_to_json(cameras)) AS operations
            FROM clock CROSS JOIN residents CROSS JOIN rooms CROSS JOIN cameras
            SQL);
    }

    private function finance(string $asOf): array
    {
        $row = DB::selectOne(<<<'SQL'
            WITH clock AS (SELECT CAST(? AS timestamptz) AS as_of),
            calendar AS (
                SELECT as_of, (as_of AT TIME ZONE 'Asia/Jakarta')::date AS today,
                    date_trunc('month', as_of AT TIME ZONE 'Asia/Jakarta') AS current_month FROM clock
            ),
            managed_invoices AS (
                SELECT i.id, i.status, i.amount, i.grace_period_ends_on
                FROM public.invoices i JOIN public.invoice_revisions r ON r.id = i.current_revision_id AND r.invoice_id = i.id
                WHERE i.billing_schema_version = 1 AND i.status IN ('unpaid', 'paid')
            ),
            receivables AS (
                SELECT count(*) AS unpaid_count, COALESCE(sum(i.amount), 0)::numeric(24, 2)::text AS unpaid_amount,
                    count(*) FILTER (WHERE i.grace_period_ends_on < calendar.today) AS overdue_count,
                    COALESCE(sum(i.amount) FILTER (WHERE i.grace_period_ends_on < calendar.today), 0)::numeric(24, 2)::text AS overdue_amount
                FROM managed_invoices i CROSS JOIN calendar WHERE i.status = 'unpaid'
            ),
            managed_payments AS (
                SELECT p.status, p.amount, p.submitted_at, p.verified_at, i.status AS invoice_status
                FROM public.payments p JOIN managed_invoices i ON i.id = p.invoice_id
                WHERE p.billing_schema_version = 1 AND p.submission_channel = 'family_upload'
            ),
            pending AS (
                SELECT count(*) AS pending_count FROM managed_payments p CROSS JOIN calendar
                WHERE p.status = 'pending' AND p.invoice_status = 'unpaid' AND p.submitted_at <= calendar.as_of
            ),
            receipts AS (
                SELECT date_trunc('month', p.verified_at AT TIME ZONE 'Asia/Jakarta') AS month, sum(p.amount) AS amount
                FROM managed_payments p CROSS JOIN calendar WHERE p.status = 'verified' AND p.invoice_status = 'paid'
                    AND p.verified_at >= ((calendar.current_month - interval '5 months') AT TIME ZONE 'Asia/Jakarta')
                    AND p.verified_at <= calendar.as_of GROUP BY 1
            ),
            series AS (
                SELECT calendar.current_month - n * interval '1 month' AS month, n = 0 AS current
                FROM calendar CROSS JOIN generate_series(0, 5) AS months(n)
            )
            SELECT pending.pending_count, receivables.*,
                (SELECT json_agg(json_build_object('month', to_char(s.month, 'YYYY-MM'), 'current', s.current,
                    'amount', COALESCE(r.amount, 0)::numeric(24, 2)::text) ORDER BY s.month)
                FROM series s LEFT JOIN receipts r ON r.month = s.month) AS monthly_receipts
            FROM pending CROSS JOIN receivables
            SQL, [$asOf]);

        return [
            'pending_count' => (int) $row->pending_count,
            'unpaid_count' => (int) $row->unpaid_count,
            'unpaid_amount' => $row->unpaid_amount,
            'overdue_count' => (int) $row->overdue_count,
            'overdue_amount' => $row->overdue_amount,
            'monthly_receipts' => json_decode($row->monthly_receipts, true, flags: JSON_THROW_ON_ERROR),
        ];
    }
}
