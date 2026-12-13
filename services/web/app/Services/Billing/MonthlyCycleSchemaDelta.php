<?php

declare(strict_types=1);

namespace App\Services\Billing;

final class MonthlyCycleSchemaDelta
{
    public const TRIGGER_SQL = 'CREATE TRIGGER billing_cycle_revision_write BEFORE INSERT ON public.invoice_revisions FOR EACH ROW EXECUTE FUNCTION public.billing_require_cycle_revision()';

    private const UNIQUENESS = [
        ['invoices', 'invoices_elderly_id_billing_month_unique', 'invoices_resident_live_month_unique', 'elderly_id, billing_month', 'cancelled'],
        ['initial_service_packages', 'initial_service_packages_resident_unique', 'initial_service_packages_resident_live_unique', 'elderly_id', 'needs_review'],
    ];

    public static function uniquenessStatements(): array
    {
        $statements = [];
        foreach (self::UNIQUENESS as [$table, $old, $new, $columns, $terminal]) {
            $statements[] = "CREATE UNIQUE INDEX $new ON public.$table ($columns) WHERE status<>'$terminal'";
            $statements[] = "ALTER TABLE public.$table DROP CONSTRAINT $old";
        }

        return $statements;
    }

    /** Verify both tightened live reservations before projecting the pre-M15 catalog. */
    public static function legacyUniqueness(array $constraints, array $indexes): array
    {
        foreach (self::UNIQUENESS as [$table, $old, $new, $columns, $terminal]) {
            $prefix = "CREATE UNIQUE INDEX $new ON public.$table USING btree ($columns) WHERE ";
            $found = false;
            foreach ($indexes as $index => $row) {
                if ($row->name === $old) {
                    throw new InvoiceIssuanceFailure('cycle_schema_index_mismatch');
                }
                if ($row->name !== $new) {
                    continue;
                }
                $predicate = preg_replace('/[\s()]/', '', substr($row->definition, strlen($prefix)));
                if ($found || $row->relname !== $table || ! $row->indisvalid || ! $row->indisready
                    || ! str_starts_with($row->definition, $prefix) || $predicate !== "status::text<>'$terminal'::text") {
                    throw new InvoiceIssuanceFailure('cycle_schema_index_mismatch');
                }
                $found = true;
                unset($indexes[$index]);
            }
            if (! $found || array_any($constraints, static fn ($row) => $row->conname === $old)) {
                throw new InvoiceIssuanceFailure('cycle_schema_index_mismatch');
            }
            $constraints[] = (object) ['relname' => $table, 'conname' => $old, 'contype' => 'u',
                'condeferrable' => false, 'condeferred' => false, 'convalidated' => true, 'definition' => "UNIQUE ($columns)"];
            $indexes[] = (object) ['relname' => $table, 'name' => $old, 'indisvalid' => true, 'indisready' => true,
                'definition' => "CREATE UNIQUE INDEX $old ON public.$table USING btree ($columns)"];
        }
        usort($constraints, static fn ($a, $b) => strcmp($a->relname, $b->relname) ?: strcmp($a->conname, $b->conname));
        usort($indexes, static fn ($a, $b) => strcmp($a->relname, $b->relname) ?: strcmp($a->name, $b->name));

        return [$constraints, $indexes];
    }

    /** Extend only the period branches of the pinned M13 routines. */
    public static function routines(): string
    {
        $source = preg_replace('/^ {16}/m', '', InitialPackageSchemaDelta::routineSource());
        $old = [];
        foreach (['billing_guard_invoice', 'billing_validate_initial_package', 'billing_validate_invoice'] as $name) {
            if (preg_match('/CREATE (?:OR REPLACE )?FUNCTION public\.'.preg_quote($name, '/').'\(.*?\$fn\$;/s', $source, $match) !== 1) {
                throw new InvoiceIssuanceFailure('cycle_schema_source_mismatch');
            }
            $old[$name] = str_replace('CREATE FUNCTION ', 'CREATE OR REPLACE FUNCTION ', $match[0]);
        }
        $root = self::replace($old['billing_guard_invoice'],
            '    IF NEW.billing_schema_version IS DISTINCT FROM 1::smallint THEN RETURN NEW; END IF;',
            "    IF TG_OP='INSERT' AND NEW.billing_schema_version IS DISTINCT FROM 1::smallint THEN\n"
            ."        PERFORM public.billing_guard_fail('billing_cycle_managed_required');\n    END IF;\n"
            .'    IF NEW.billing_schema_version IS DISTINCT FROM 1::smallint THEN RETURN NEW; END IF;');
        $package = self::replace($old['billing_validate_initial_package'],
            '    days_in_month := month_end - month_start;',
            <<<'SQL'
                days_in_month := month_end - month_start;
                IF revision.policy_version = 'wib-anniversary-full-v2' THEN
                    month_end := public.billing_cycle_boundary(package.planned_start_on, month_end);
                    days := month_end - package.planned_start_on;
                    days_in_month := days;
                END IF;
            SQL);
        $package = self::replace($package, "revision.policy_version <> 'calendar-wib-daily-half-up-v1'",
            "revision.policy_version NOT IN ('calendar-wib-daily-half-up-v1','wib-anniversary-full-v2')");
        $package = self::replace($package, 'round(package.monthly_price * days / days_in_month, 2)',
            "(CASE WHEN revision.policy_version='wib-anniversary-full-v2' THEN package.monthly_price ELSE round(package.monthly_price * days / days_in_month, 2) END)");
        $invoice = self::replace($old['billing_validate_invoice'],
            "        PERFORM public.billing_validate_initial_package(root.initial_service_package_id);\n    ELSE",
            "        PERFORM public.billing_validate_initial_package(root.initial_service_package_id);\n"
            ."    ELSIF first_revision.policy_version IS DISTINCT FROM 'wib-anniversary-full-v2' THEN");
        $invoice = self::replace($invoice, '    SELECT count(*) FILTER (WHERE status = \'verified\'),count(*) FILTER (WHERE status = \'pending\')',
            "    IF first_revision.policy_version='wib-anniversary-full-v2' THEN\n"
            ."        PERFORM public.billing_validate_cycle(root.id);\n    END IF;\n"
            .'    SELECT count(*) FILTER (WHERE status = \'verified\'),count(*) FILTER (WHERE status = \'pending\')');

        return self::newRoutines()."\n".$root."\n".$package."\n".$invoice;
    }

    private static function newRoutines(): string
    {
        return <<<'SQL'
            CREATE FUNCTION public.billing_cycle_boundary(anchor_day date, month_start date) RETURNS date
            LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
            BEGIN
                RETURN month_start + (least(extract(day FROM anchor_day)::int,
                    extract(day FROM (month_start + interval '1 month - 1 day'))::int) - 1);
            END $fn$;

            CREATE FUNCTION public.billing_require_cycle_revision() RETURNS trigger
            LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
            BEGIN
                IF NEW.policy_version IS DISTINCT FROM 'wib-anniversary-full-v2' OR NEW.revision_no <> 1 THEN
                    PERFORM public.billing_guard_fail('billing_cycle_new_revision_policy');
                END IF;
                RETURN NEW;
            END $fn$;

            CREATE FUNCTION public.billing_validate_cycle(root_id uuid) RETURNS void
            LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
            DECLARE root public.invoices; revision public.invoice_revisions; enrollment public.service_enrollments;
                period public.financial_ownership_periods; anchor_day date; start_day date; next_day date;
                start_at timestamptz; end_at timestamptz; rate numeric; replaces text;
            BEGIN
                SELECT * INTO STRICT root FROM public.invoices WHERE id=root_id;
                SELECT * INTO STRICT revision FROM public.invoice_revisions WHERE invoice_id=root.id AND id=root.current_revision_id;
                SELECT b.details->>'replaces_invoice_id' INTO replaces FROM public.billing_actions b
                    WHERE b.invoice_id=root.id AND b.action='invoice_issued';
                IF root.initial_service_package_id IS NOT NULL THEN
                    SELECT p.planned_start_on,p.monthly_price INTO STRICT anchor_day,rate
                        FROM public.initial_service_packages p WHERE p.id=root.initial_service_package_id;
                    IF EXISTS (SELECT 1 FROM public.initial_service_packages p
                        WHERE p.elderly_id=root.elderly_id AND p.id<>root.initial_service_package_id) THEN
                        IF replaces IS NULL OR NOT EXISTS (
                            SELECT 1 FROM public.invoices old
                            JOIN public.initial_service_packages p ON p.id=old.initial_service_package_id
                            JOIN public.initial_service_packages current_package ON current_package.id=root.initial_service_package_id
                            JOIN public.invoice_revisions prev ON prev.invoice_id=old.id AND prev.id=old.current_revision_id
                            JOIN public.billing_actions audit ON audit.invoice_id=old.id AND audit.action='invoice_cancelled'
                            WHERE old.id::text=replaces AND old.elderly_id=root.elderly_id
                              AND old.bill_to_family_id=root.bill_to_family_id AND old.status='cancelled'
                              AND old.cancelled_at<=root.initial_issued_at AND p.status='needs_review'
                              AND p.service_class_id=current_package.service_class_id
                              AND prev.policy_version='calendar-wib-daily-half-up-v1'
                              AND NOT EXISTS (SELECT 1 FROM public.payments x WHERE x.invoice_id=old.id AND x.status IN ('pending','verified'))
                        ) OR EXISTS (
                            SELECT 1 FROM public.billing_actions used WHERE used.action='invoice_issued' AND used.invoice_id<>root.id
                                AND used.details->>'replaces_invoice_id'=replaces
                        ) OR EXISTS (
                            SELECT 1 FROM public.invoices other WHERE other.elderly_id=root.elderly_id AND other.id<>root.id
                                AND other.initial_service_package_id IS NOT NULL AND other.status<>'cancelled'
                        ) THEN
                            PERFORM public.billing_guard_fail('billing_cycle_replacement_predecessor');
                        END IF;
                    ELSIF replaces IS NOT NULL THEN
                        PERFORM public.billing_guard_fail('billing_cycle_replacement_predecessor');
                    END IF;
                ELSE
                    IF replaces IS NOT NULL THEN PERFORM public.billing_guard_fail('billing_cycle_replacement_predecessor'); END IF;
                    SELECT * INTO STRICT enrollment FROM public.service_enrollments WHERE id=root.service_enrollment_id;
                    anchor_day := (enrollment.started_at AT TIME ZONE 'Asia/Jakarta')::date;
                    rate := enrollment.monthly_price;
                END IF;
                start_day := public.billing_cycle_boundary(anchor_day,root.billing_month);
                next_day := public.billing_cycle_boundary(anchor_day,(root.billing_month + interval '1 month')::date);
                start_at := start_day::timestamp AT TIME ZONE 'Asia/Jakarta';
                end_at := next_day::timestamp AT TIME ZONE 'Asia/Jakarta';
                IF revision.policy_version IS DISTINCT FROM 'wib-anniversary-full-v2' OR revision.revision_no <> 1
                    OR start_day < anchor_day OR rate IS NULL
                    OR revision.amount IS DISTINCT FROM rate OR revision.monthly_price IS DISTINCT FROM rate
                    OR revision.effective_started_at IS DISTINCT FROM start_at OR revision.effective_ended_at IS DISTINCT FROM end_at
                    OR revision.chargeable_days IS DISTINCT FROM next_day-start_day
                    OR revision.days_in_month IS DISTINCT FROM next_day-start_day THEN
                    PERFORM public.billing_guard_fail('billing_cycle_exact_tariff');
                END IF;
                IF root.service_enrollment_id IS NOT NULL THEN
                    SELECT * INTO STRICT period FROM public.financial_ownership_periods WHERE id=root.financial_ownership_period_id;
                    IF revision.issued_at < end_at
                        OR (enrollment.ended_at IS NOT NULL AND enrollment.ended_at < end_at)
                        OR period.effective_from > greatest(enrollment.started_at,start_at)
                        OR (period.effective_to IS NOT NULL AND period.effective_to < end_at)
                        OR (SELECT count(DISTINCT f.family_id) FROM public.financial_ownership_periods f
                            WHERE f.elderly_id=root.elderly_id AND f.effective_from<end_at
                            AND (f.effective_to IS NULL OR f.effective_to>start_at)) > 1
                        OR EXISTS (SELECT 1 FROM public.service_enrollments e WHERE e.elderly_id=root.elderly_id
                            AND e.id<>enrollment.id AND e.started_at<end_at AND (e.ended_at IS NULL OR e.ended_at>start_at)) THEN
                        PERFORM public.billing_guard_fail('billing_cycle_incomplete_coverage');
                    END IF;
                END IF;
                IF root.status <> 'cancelled' AND EXISTS (
                    SELECT 1 FROM public.invoices i LEFT JOIN public.invoice_revisions r
                        ON r.invoice_id=i.id AND r.id=i.current_revision_id
                    WHERE i.elderly_id=root.elderly_id AND i.id<>root.id AND i.status<>'cancelled'
                    AND COALESCE(r.effective_started_at,i.billing_month::timestamp AT TIME ZONE 'Asia/Jakarta') < end_at
                    AND COALESCE(r.effective_ended_at,(i.billing_month + interval '1 month') AT TIME ZONE 'Asia/Jakarta') > start_at
                ) THEN
                    PERFORM public.billing_guard_fail('billing_cycle_overlap');
                END IF;
            END $fn$;
            SQL;
    }

    private static function replace(string $source, string $old, string $new): string
    {
        $result = str_replace($old, $new, $source, $count);
        if ($count !== 1) {
            throw new InvoiceIssuanceFailure('cycle_schema_source_mismatch');
        }

        return $result;
    }
}
