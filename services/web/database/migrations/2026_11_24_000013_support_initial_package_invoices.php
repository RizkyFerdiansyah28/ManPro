<?php

use App\Services\Billing\InvoiceSchemaContract;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        if (DB::getDriverName() !== 'pgsql') {
            throw new RuntimeException('Kontrak invoice onboarding memerlukan PostgreSQL.');
        }
        DB::transaction(function (): void {
            DB::statement("SET LOCAL lock_timeout = '5s'");
            DB::statement('LOCK TABLE public.invoices, public.invoice_revisions, public.initial_service_packages IN ACCESS EXCLUSIVE MODE');
            app(InvoiceSchemaContract::class)->assertReady();
            if (DB::table('public.initial_service_packages')->exists()) {
                throw new RuntimeException('Perluasan billing ditolak: pengajuan paket existing perlu direview.');
            }

            DB::unprepared(<<<'SQL'
                ALTER TABLE public.initial_service_packages
                    ADD COLUMN activated_enrollment_id uuid,
                    ADD CONSTRAINT initial_service_packages_context_unique UNIQUE (id, elderly_id, family_id, financial_ownership_period_id),
                    ADD CONSTRAINT initial_service_packages_activation_foreign FOREIGN KEY (activated_enrollment_id, elderly_id)
                        REFERENCES public.service_enrollments(id, elderly_id) ON DELETE RESTRICT;
                ALTER TABLE public.invoices
                    ALTER COLUMN service_enrollment_id DROP NOT NULL,
                    ADD COLUMN initial_service_package_id uuid,
                    ADD CONSTRAINT invoices_exact_source_check CHECK ((service_enrollment_id IS NULL) <> (initial_service_package_id IS NULL)),
                    ADD CONSTRAINT invoices_onboarding_managed_check CHECK (initial_service_package_id IS NULL OR COALESCE(billing_schema_version = 1::smallint, false)),
                    ADD CONSTRAINT invoices_initial_package_unique UNIQUE (initial_service_package_id),
                    ADD CONSTRAINT invoices_initial_package_context_unique UNIQUE (id, elderly_id, initial_service_package_id),
                    ADD CONSTRAINT invoices_initial_package_foreign FOREIGN KEY (initial_service_package_id, elderly_id, bill_to_family_id, financial_ownership_period_id)
                        REFERENCES public.initial_service_packages(id, elderly_id, family_id, financial_ownership_period_id) ON DELETE RESTRICT;
                ALTER TABLE public.invoice_revisions
                    ALTER COLUMN service_enrollment_id DROP NOT NULL,
                    ADD COLUMN initial_service_package_id uuid,
                    ADD CONSTRAINT billing_revisions_exact_source_check CHECK ((service_enrollment_id IS NULL) <> (initial_service_package_id IS NULL)),
                    ADD CONSTRAINT billing_revisions_initial_package_foreign FOREIGN KEY (invoice_id, elderly_id, initial_service_package_id)
                        REFERENCES public.invoices(id, elderly_id, initial_service_package_id) ON DELETE RESTRICT;

                CREATE FUNCTION public.billing_guard_initial_package() RETURNS trigger
                LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
                BEGIN
                    IF TG_OP = 'DELETE' THEN
                        PERFORM public.billing_guard_fail('billing_initial_package_immutable');
                    END IF;
                    PERFORM id FROM public.elderlies WHERE id = NEW.elderly_id FOR UPDATE;
                    IF current_setting('transaction_isolation') <> 'read committed' THEN
                        PERFORM public.billing_guard_fail('billing_isolation_required');
                    END IF;
                    IF TG_OP = 'INSERT' THEN
                        IF NEW.status <> 'confirmed' OR NEW.activated_enrollment_id IS NOT NULL
                            OR NOT EXISTS (SELECT 1 FROM public.elderlies e JOIN public.users u ON u.id=e.family_id
                                WHERE e.id=NEW.elderly_id AND e.is_active AND u.id=NEW.family_id AND u.role='keluarga' AND u.is_active)
                            OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=NEW.confirmed_by AND u.role='admin' AND u.is_active)
                            OR NOT EXISTS (SELECT 1 FROM public.service_classes s WHERE s.id=NEW.service_class_id AND s.is_active
                                AND s.monthly_price=NEW.monthly_price)
                            OR NOT EXISTS (SELECT 1 FROM public.financial_ownership_periods p WHERE p.id=NEW.financial_ownership_period_id
                                AND p.elderly_id=NEW.elderly_id AND p.family_id=NEW.family_id AND p.effective_to IS NULL
                                AND p.effective_from<=NEW.confirmed_at)
                            OR EXISTS (SELECT 1 FROM public.service_enrollments e WHERE e.elderly_id=NEW.elderly_id AND e.ended_at IS NULL)
                            OR EXISTS (SELECT 1 FROM public.elderly_stays s WHERE s.elderly_id=NEW.elderly_id AND s.ended_at IS NULL) THEN
                            PERFORM public.billing_guard_fail('billing_initial_package_confirmation');
                        END IF;
                    ELSE
                        IF (to_jsonb(NEW)-'status'-'activated_enrollment_id') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'activated_enrollment_id')
                            OR OLD.status <> 'confirmed' OR NEW.status NOT IN ('activated','needs_review')
                            OR (NEW.status='activated') IS DISTINCT FROM (NEW.activated_enrollment_id IS NOT NULL) THEN
                            PERFORM public.billing_guard_fail('billing_initial_package_immutable');
                        END IF;
                        IF NEW.status='activated' AND NOT EXISTS (SELECT 1 FROM public.elderlies e
                            JOIN public.financial_ownership_periods p ON p.id=NEW.financial_ownership_period_id
                            WHERE e.id=NEW.elderly_id AND e.is_active AND e.family_id=NEW.family_id AND p.effective_to IS NULL) THEN
                            PERFORM public.billing_guard_fail('billing_initial_package_owner_changed');
                        END IF;
                    END IF;
                    RETURN NEW;
                END $fn$;

                CREATE FUNCTION public.billing_validate_initial_package(package_id uuid) RETURNS void
                LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
                DECLARE package public.initial_service_packages; root public.invoices; revision public.invoice_revisions;
                    month_start date; month_end date; issued_day date; days integer; days_in_month integer;
                BEGIN
                    SELECT * INTO package FROM public.initial_service_packages WHERE id=package_id;
                    IF NOT FOUND THEN PERFORM public.billing_guard_fail('billing_initial_package_missing'); END IF;
                    SELECT * INTO root FROM public.invoices WHERE initial_service_package_id=package.id;
                    IF NOT FOUND OR root.billing_schema_version IS DISTINCT FROM 1::smallint
                        OR root.service_enrollment_id IS NOT NULL
                        OR ROW(root.elderly_id,root.bill_to_family_id,root.financial_ownership_period_id,root.initial_issued_by,root.initial_issued_at)
                            IS DISTINCT FROM ROW(package.elderly_id,package.family_id,package.financial_ownership_period_id,package.confirmed_by,package.confirmed_at) THEN
                        PERFORM public.billing_guard_fail('billing_initial_package_invoice');
                    END IF;
                    SELECT * INTO revision FROM public.invoice_revisions WHERE invoice_id=root.id AND id=root.current_revision_id;
                    month_start := date_trunc('month', package.planned_start_on::timestamp)::date;
                    month_end := (month_start + interval '1 month')::date;
                    issued_day := (package.confirmed_at AT TIME ZONE 'Asia/Jakarta')::date;
                    days := month_end - package.planned_start_on;
                    days_in_month := month_end - month_start;
                    IF revision.id IS NULL OR revision.revision_no <> 1 OR revision.service_enrollment_id IS NOT NULL
                        OR revision.initial_service_package_id IS DISTINCT FROM package.id
                        OR revision.monthly_price IS DISTINCT FROM package.monthly_price
                        OR revision.policy_version <> 'calendar-wib-daily-half-up-v1'
                        OR root.billing_month IS DISTINCT FROM month_start
                        OR revision.effective_started_at IS DISTINCT FROM (package.planned_start_on::timestamp AT TIME ZONE 'Asia/Jakarta')
                        OR revision.effective_ended_at IS DISTINCT FROM (month_end::timestamp AT TIME ZONE 'Asia/Jakarta')
                        OR revision.chargeable_days <> days OR revision.days_in_month <> days_in_month
                        OR revision.amount IS DISTINCT FROM round(package.monthly_price * days / days_in_month, 2)
                        OR root.due_date IS DISTINCT FROM issued_day+7 OR root.grace_period_ends_on IS DISTINCT FROM issued_day+10
                        OR NOT EXISTS (SELECT 1 FROM public.financial_ownership_periods p WHERE p.id=package.financial_ownership_period_id
                            AND p.effective_from<=package.confirmed_at AND (p.effective_to IS NULL OR p.effective_to>package.confirmed_at)) THEN
                        PERFORM public.billing_guard_fail('billing_initial_package_projection');
                    END IF;
                    IF package.status='activated' AND (root.status <> 'paid'
                        OR NOT EXISTS (SELECT 1 FROM public.service_enrollments e WHERE e.id=package.activated_enrollment_id
                            AND e.elderly_id=package.elderly_id AND e.service_class_id=package.service_class_id
                            AND e.monthly_price=package.monthly_price
                            AND (e.started_at AT TIME ZONE 'Asia/Jakarta')::date=package.planned_start_on)) THEN
                        PERFORM public.billing_guard_fail('billing_initial_package_activation');
                    END IF;
                END $fn$;

                CREATE FUNCTION public.billing_deferred_initial_package() RETURNS trigger
                LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
                BEGIN
                    PERFORM public.billing_validate_invoice((SELECT id FROM public.invoices WHERE initial_service_package_id=NEW.id));
                    PERFORM public.billing_validate_initial_package(NEW.id);
                    RETURN NULL;
                END $fn$;

                CREATE OR REPLACE FUNCTION public.billing_guard_invoice() RETURNS trigger
                LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
                BEGIN
                    IF TG_OP = 'DELETE' THEN
                        IF OLD.billing_schema_version = 1 THEN PERFORM public.billing_guard_fail('billing_invoice_history_immutable'); END IF;
                        RETURN OLD;
                    END IF;
                    IF TG_OP = 'UPDATE' AND NEW.billing_schema_version IS DISTINCT FROM OLD.billing_schema_version THEN
                        PERFORM public.billing_guard_fail('billing_legacy_version_immutable');
                    END IF;
                    IF (NEW.service_enrollment_id IS NULL) = (NEW.initial_service_package_id IS NULL)
                        OR (NEW.initial_service_package_id IS NOT NULL AND NEW.billing_schema_version IS DISTINCT FROM 1::smallint) THEN
                        PERFORM public.billing_guard_fail('billing_invoice_source');
                    END IF;
                    IF NEW.billing_schema_version IS DISTINCT FROM 1::smallint THEN RETURN NEW; END IF;
                    IF current_setting('transaction_isolation') <> 'read committed' THEN
                        PERFORM public.billing_guard_fail('billing_isolation_required');
                    END IF;
                    PERFORM id FROM public.elderlies WHERE id = NEW.elderly_id FOR UPDATE;
                    IF TG_OP = 'INSERT' THEN
                        IF NOT (NEW.status = 'unpaid' OR (NEW.status = 'paid' AND NEW.amount = 0)) THEN
                            PERFORM public.billing_guard_fail('billing_invoice_initial_state');
                        END IF;
                    ELSE
                        IF ROW(NEW.id,NEW.number,NEW.elderly_id,NEW.service_enrollment_id,NEW.initial_service_package_id,NEW.billing_month,NEW.currency,
                            NEW.bill_to_family_id,NEW.financial_ownership_period_id,NEW.initial_issued_by,NEW.initial_issued_at,NEW.created_at)
                            IS DISTINCT FROM ROW(OLD.id,OLD.number,OLD.elderly_id,OLD.service_enrollment_id,OLD.initial_service_package_id,OLD.billing_month,OLD.currency,
                            OLD.bill_to_family_id,OLD.financial_ownership_period_id,OLD.initial_issued_by,OLD.initial_issued_at,OLD.created_at) THEN
                            PERFORM public.billing_guard_fail('billing_invoice_identity_immutable');
                        END IF;
                        IF OLD.status IN ('paid','cancelled') AND NEW IS DISTINCT FROM OLD THEN
                            PERFORM public.billing_guard_fail('billing_invoice_terminal_immutable');
                        END IF;
                    END IF;
                    RETURN NEW;
                END $fn$;

                CREATE OR REPLACE FUNCTION public.billing_guard_revision() RETURNS trigger
                LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
                DECLARE root public.invoices; tip public.invoice_revisions;
                BEGIN
                    IF TG_OP <> 'INSERT' THEN PERFORM public.billing_guard_fail('billing_revision_immutable'); END IF;
                    root := public.billing_lock_invoice(NEW.invoice_id);
                    IF NEW.elderly_id IS DISTINCT FROM root.elderly_id
                        OR NEW.service_enrollment_id IS DISTINCT FROM root.service_enrollment_id
                        OR NEW.initial_service_package_id IS DISTINCT FROM root.initial_service_package_id
                        OR (root.initial_service_package_id IS NOT NULL AND NEW.revision_no <> 1) THEN
                        PERFORM public.billing_guard_fail('billing_revision_source');
                    END IF;
                    SELECT * INTO tip FROM public.invoice_revisions WHERE invoice_id = root.id ORDER BY revision_no DESC LIMIT 1;
                    IF tip.id IS NULL THEN
                        IF NEW.revision_no <> 1 OR NEW.previous_revision_id IS NOT NULL OR root.current_revision_id IS DISTINCT FROM NEW.id THEN
                            PERFORM public.billing_guard_fail('billing_revision_chain');
                        END IF;
                        IF root.status <> 'unpaid' AND NOT (root.status = 'paid' AND root.amount = 0 AND NEW.amount = 0) THEN
                            PERFORM public.billing_guard_fail('billing_revision_parent_state');
                        END IF;
                    ELSE
                        IF root.status <> 'unpaid' THEN PERFORM public.billing_guard_fail('billing_revision_parent_state'); END IF;
                        IF NEW.revision_no::bigint <> tip.revision_no::bigint + 1 OR NEW.previous_revision_id IS DISTINCT FROM tip.id
                            OR root.current_revision_id IS DISTINCT FROM tip.id THEN
                            PERFORM public.billing_guard_fail('billing_revision_chain');
                        END IF;
                        IF NEW.amount = tip.amount THEN PERFORM public.billing_guard_fail('billing_revision_material_change'); END IF;
                        IF NEW.issued_at <= tip.issued_at THEN PERFORM public.billing_guard_fail('billing_revision_time_order'); END IF;
                    END IF;
                    IF EXISTS (SELECT 1 FROM public.payments WHERE invoice_id = root.id AND status IN ('pending','verified')) THEN
                        PERFORM public.billing_guard_fail('billing_revision_payment_conflict');
                    END IF;
                    RETURN NEW;
                END $fn$;

                CREATE OR REPLACE FUNCTION public.billing_validate_ownership(resident_id uuid) RETURNS void
                LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
                DECLARE leaf_family uuid;
                BEGIN
                    IF NOT EXISTS (SELECT 1 FROM public.financial_ownership_periods WHERE elderly_id = resident_id) THEN RETURN; END IF;
                    IF (SELECT count(*) FROM public.financial_ownership_periods WHERE elderly_id = resident_id AND previous_period_id IS NULL) <> 1
                        OR (SELECT count(*) FROM public.financial_ownership_periods WHERE elderly_id = resident_id AND effective_to IS NULL) <> 1 THEN
                        PERFORM public.billing_guard_fail('billing_ownership_final_chain');
                    END IF;
                    IF EXISTS (SELECT 1 FROM (
                        SELECT p.*, lag(id) OVER w AS expected_previous, lag(effective_to) OVER w AS previous_end,
                            lag(family_id) OVER w AS previous_family, row_number() OVER w AS position
                        FROM public.financial_ownership_periods p WHERE elderly_id = resident_id
                        WINDOW w AS (ORDER BY effective_from,id)
                    ) chain WHERE effective_from IS DISTINCT FROM recorded_at
                        OR (position = 1 AND previous_period_id IS NOT NULL)
                        OR (position > 1 AND (previous_period_id IS DISTINCT FROM expected_previous OR effective_from IS DISTINCT FROM previous_end OR family_id = previous_family))) THEN
                        PERFORM public.billing_guard_fail('billing_ownership_final_chain');
                    END IF;
                    SELECT family_id INTO leaf_family FROM public.financial_ownership_periods WHERE elderly_id = resident_id AND effective_to IS NULL;
                    IF leaf_family IS DISTINCT FROM (SELECT family_id FROM public.elderlies WHERE id = resident_id) THEN
                        PERFORM public.billing_guard_fail('billing_ownership_final_family');
                    END IF;
                    IF EXISTS (SELECT 1 FROM public.financial_ownership_periods p WHERE p.elderly_id = resident_id AND (
                        (SELECT count(*) FROM public.billing_actions a WHERE a.ownership_period_id = p.id AND a.action = CASE WHEN p.source = 'cutover_capture' THEN 'ownership_captured' ELSE 'ownership_opened' END
                            AND a.actor_id = p.recorded_by AND a.occurred_at = p.recorded_at) <> 1
                        OR (SELECT count(*) FROM public.billing_actions a WHERE a.ownership_period_id = p.id AND a.action = 'ownership_closed'
                            AND a.occurred_at = p.effective_to) <> CASE WHEN p.effective_to IS NULL THEN 0 ELSE 1 END
                        OR (SELECT count(*) FROM public.billing_actions a WHERE a.ownership_period_id = p.id) <> CASE WHEN p.effective_to IS NULL THEN 1 ELSE 2 END
                        OR (p.previous_period_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.billing_actions a WHERE a.ownership_period_id = p.previous_period_id
                            AND a.action = 'ownership_closed' AND a.actor_id = p.recorded_by AND a.occurred_at = p.effective_from))
                    )) THEN PERFORM public.billing_guard_fail('billing_ownership_audit'); END IF;
                    IF EXISTS (SELECT 1 FROM public.invoices i JOIN public.invoice_revisions r ON r.invoice_id = i.id
                        JOIN public.financial_ownership_periods p ON p.id = i.financial_ownership_period_id
                        WHERE i.billing_schema_version = 1 AND i.initial_service_package_id IS NULL AND i.elderly_id = resident_id AND p.elderly_id = resident_id
                        AND (r.effective_started_at < p.effective_from OR (p.effective_to IS NOT NULL AND r.effective_ended_at > p.effective_to))) THEN
                        PERFORM public.billing_guard_fail('billing_ownership_billed_coverage');
                    END IF;
                END $fn$;

                CREATE OR REPLACE FUNCTION public.billing_validate_invoice(root_id uuid) RETURNS void
                LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
                DECLARE root public.invoices; current_revision public.invoice_revisions; period public.financial_ownership_periods;
                    first_revision public.invoice_revisions; revision_count bigint; tip_number integer; verified_count bigint; pending_count bigint;
                    action_count bigint; action_max bigint; action_min bigint;
                BEGIN
                    SELECT * INTO root FROM public.invoices WHERE id = root_id;
                    IF NOT FOUND OR root.billing_schema_version IS DISTINCT FROM 1::smallint THEN RETURN; END IF;
                    SELECT * INTO current_revision FROM public.invoice_revisions WHERE invoice_id = root.id AND id = root.current_revision_id;
                    SELECT count(*),max(revision_no) INTO revision_count,tip_number FROM public.invoice_revisions WHERE invoice_id = root.id;
                    IF current_revision.id IS NULL OR revision_count <> tip_number OR current_revision.revision_no <> tip_number
                        OR EXISTS (SELECT 1 FROM public.invoice_revisions r LEFT JOIN public.invoice_revisions previous
                            ON previous.invoice_id = r.invoice_id AND previous.id = r.previous_revision_id
                            WHERE r.invoice_id = root.id AND ((r.revision_no = 1 AND r.previous_revision_id IS NOT NULL)
                                OR (r.revision_no > 1 AND (previous.id IS NULL OR previous.revision_no <> r.revision_no - 1
                                    OR previous.amount = r.amount OR previous.issued_at >= r.issued_at)))) THEN
                        PERFORM public.billing_guard_fail('billing_invoice_revision_graph');
                    END IF;
                    SELECT * INTO first_revision FROM public.invoice_revisions WHERE invoice_id = root.id AND revision_no = 1;
                    IF first_revision.id IS NULL OR first_revision.issued_by IS DISTINCT FROM root.initial_issued_by
                        OR first_revision.issued_at IS DISTINCT FROM root.initial_issued_at THEN
                        PERFORM public.billing_guard_fail('billing_invoice_initial_issue');
                    END IF;
                    IF ROW(root.amount,root.currency,root.due_date,root.grace_period_ends_on)
                        IS DISTINCT FROM ROW(current_revision.amount,current_revision.currency,current_revision.due_date,current_revision.grace_period_ends_on) THEN
                        PERFORM public.billing_guard_fail('billing_invoice_projection');
                    END IF;
                    SELECT * INTO period FROM public.financial_ownership_periods WHERE id = root.financial_ownership_period_id;
                    IF period.id IS NULL OR period.elderly_id IS DISTINCT FROM root.elderly_id OR period.family_id IS DISTINCT FROM root.bill_to_family_id THEN
                        PERFORM public.billing_guard_fail('billing_invoice_owner_witness');
                    END IF;
                    IF root.initial_service_package_id IS NOT NULL THEN
                        PERFORM public.billing_validate_initial_package(root.initial_service_package_id);
                    ELSE
                        IF EXISTS (SELECT 1 FROM public.invoice_revisions r JOIN public.service_enrollments e ON e.id = root.service_enrollment_id
                            WHERE r.invoice_id = root.id AND (r.elderly_id IS DISTINCT FROM root.elderly_id OR r.service_enrollment_id IS DISTINCT FROM root.service_enrollment_id
                                OR r.effective_started_at < period.effective_from OR (period.effective_to IS NOT NULL AND r.effective_ended_at > period.effective_to)
                                OR r.effective_started_at < e.started_at OR (e.ended_at IS NOT NULL AND r.effective_ended_at > e.ended_at)
                                OR r.effective_started_at < root.billing_month::timestamp AT TIME ZONE 'Asia/Jakarta'
                                OR r.effective_ended_at > (root.billing_month + interval '1 month')::timestamp AT TIME ZONE 'Asia/Jakarta'
                                OR r.issued_at < (root.billing_month + interval '1 month')::timestamp AT TIME ZONE 'Asia/Jakarta')) THEN
                            PERFORM public.billing_guard_fail('billing_invoice_charge_coverage');
                        END IF;
                        IF (SELECT count(DISTINCT family_id) FROM public.financial_ownership_periods WHERE elderly_id = root.elderly_id
                            AND effective_from < (root.billing_month + interval '1 month')::timestamp AT TIME ZONE 'Asia/Jakarta'
                            AND (effective_to IS NULL OR effective_to > root.billing_month::timestamp AT TIME ZONE 'Asia/Jakarta')) > 1 THEN
                            PERFORM public.billing_guard_fail('billing_invoice_mixed_owner_month');
                        END IF;
                    END IF;
                    SELECT count(*) FILTER (WHERE status = 'verified'),count(*) FILTER (WHERE status = 'pending')
                        INTO verified_count,pending_count FROM public.payments WHERE invoice_id = root.id;
                    IF EXISTS (SELECT 1 FROM public.payments p WHERE p.invoice_id = root.id AND (p.billing_schema_version IS DISTINCT FROM 1::smallint
                        OR (p.status IN ('pending','verified') AND (p.invoice_revision_id IS DISTINCT FROM current_revision.id OR p.amount IS DISTINCT FROM current_revision.amount OR p.amount <= 0))
                        OR (p.status = 'pending' AND root.status <> 'unpaid')
                        OR (p.status = 'verified' AND (root.status <> 'paid' OR root.paid_at IS DISTINCT FROM p.verified_at))
                        OR (current_revision.amount = 0 AND p.invoice_revision_id = current_revision.id)))
                        OR (root.status = 'paid' AND root.amount > 0 AND verified_count <> 1)
                        OR (root.status <> 'paid' AND verified_count <> 0)
                        OR (root.status = 'paid' AND root.amount = 0 AND (pending_count <> 0 OR verified_count <> 0))
                        OR (root.status = 'cancelled' AND pending_count <> 0)
                        OR (root.amount = 0 AND root.status <> 'paid') THEN
                        PERFORM public.billing_guard_fail('billing_invoice_payment_state');
                    END IF;
                    SELECT count(*),COALESCE(max(invoice_sequence),0),COALESCE(min(invoice_sequence),0)
                        INTO action_count,action_max,action_min FROM public.billing_actions WHERE invoice_id = root.id;
                    IF action_count = 0 OR action_min <> 1 OR action_count <> action_max THEN PERFORM public.billing_guard_fail('billing_invoice_audit_sequence'); END IF;
                    IF EXISTS (SELECT 1 FROM public.invoice_revisions r WHERE r.invoice_id = root.id AND (
                        (SELECT count(*) FROM public.billing_actions a JOIN public.billing_requests q ON q.id = a.billing_request_id
                            WHERE a.invoice_id = root.id AND a.revision_id = r.id AND a.action = CASE WHEN r.revision_no = 1 THEN 'invoice_issued' ELSE 'invoice_revised' END
                            AND a.actor_id = r.issued_by AND a.occurred_at >= r.issued_at
                            AND q.operation = CASE WHEN r.revision_no = 1 THEN 'issue' ELSE 'revise' END AND q.outcome_revision_id = r.id) <> 1
                        OR (r.amount = 0 AND (SELECT count(*) FROM public.billing_actions a WHERE a.invoice_id = root.id AND a.revision_id = r.id
                            AND a.action = 'zero_charge' AND a.actor_id = r.issued_by) <> 1)
                    )) THEN PERFORM public.billing_guard_fail('billing_invoice_revision_audit'); END IF;
                    IF EXISTS (SELECT 1 FROM public.payments p WHERE p.invoice_id = root.id AND (
                        (SELECT count(*) FROM public.billing_actions a JOIN public.billing_requests q ON q.id = a.billing_request_id
                            WHERE a.payment_id = p.id AND a.invoice_id = root.id AND a.revision_id = p.invoice_revision_id AND a.action = 'payment_submitted'
                                AND a.actor_id = p.submitted_by AND q.outcome_payment_id = p.id
                                AND q.operation = CASE WHEN p.submission_channel = 'admin_assisted' THEN 'assist_submit' ELSE 'submit' END) <> 1
                        OR (p.status IN ('verified','rejected') AND (SELECT count(*) FROM public.billing_actions a JOIN public.billing_requests q ON q.id = a.billing_request_id
                            WHERE a.payment_id = p.id AND a.invoice_id = root.id AND a.revision_id = p.invoice_revision_id
                                AND a.action = CASE WHEN p.status = 'verified' THEN 'payment_verified' ELSE 'payment_rejected' END
                                AND a.actor_id = p.verified_by AND q.outcome_payment_id = p.id
                                AND q.operation = CASE WHEN p.status = 'verified' THEN 'verify' ELSE 'reject' END
                                AND date_trunc('second',a.occurred_at) = p.verified_at) <> 1)
                    )) THEN PERFORM public.billing_guard_fail('billing_invoice_payment_audit'); END IF;
                    IF EXISTS (SELECT 1 FROM public.billing_actions a WHERE a.invoice_id = root.id AND (
                        (a.action = 'invoice_issued' AND NOT EXISTS (SELECT 1 FROM public.invoice_revisions r WHERE r.id = a.revision_id AND r.revision_no = 1 AND r.issued_by = a.actor_id AND a.occurred_at >= r.issued_at))
                        OR (a.action = 'invoice_revised' AND NOT EXISTS (SELECT 1 FROM public.invoice_revisions r WHERE r.id = a.revision_id AND r.revision_no > 1 AND r.issued_by = a.actor_id AND a.occurred_at >= r.issued_at))
                        OR (a.action = 'zero_charge' AND NOT EXISTS (SELECT 1 FROM public.invoice_revisions r WHERE r.id = a.revision_id AND r.amount = 0 AND r.issued_by = a.actor_id AND a.occurred_at >= r.issued_at))
                        OR (a.action = 'payment_submitted' AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.id = a.payment_id AND p.submitted_by = a.actor_id AND p.invoice_revision_id = a.revision_id))
                        OR (a.action = 'payment_verified' AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.id = a.payment_id AND p.status = 'verified' AND p.invoice_revision_id = a.revision_id
                            AND p.verified_by = a.actor_id AND date_trunc('second',a.occurred_at) = p.verified_at))
                        OR (a.action = 'payment_rejected' AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.id = a.payment_id AND p.status = 'rejected' AND p.invoice_revision_id = a.revision_id
                            AND p.verified_by = a.actor_id AND date_trunc('second',a.occurred_at) = p.verified_at))
                        OR (a.action = 'invoice_cancelled' AND (root.status <> 'cancelled' OR a.actor_id IS DISTINCT FROM root.cancelled_by
                            OR a.revision_id IS DISTINCT FROM root.current_revision_id OR a.occurred_at IS DISTINCT FROM root.cancelled_at))
                    )) THEN PERFORM public.billing_guard_fail('billing_invoice_action_state'); END IF;
                    IF root.status = 'cancelled' AND (SELECT count(*) FROM public.billing_actions a WHERE a.invoice_id = root.id
                        AND a.action = 'invoice_cancelled' AND a.revision_id = root.current_revision_id AND a.actor_id = root.cancelled_by AND a.occurred_at = root.cancelled_at) <> 1 THEN
                        PERFORM public.billing_guard_fail('billing_invoice_cancellation_audit');
                    END IF;
                    IF EXISTS (SELECT 1 FROM public.billing_requests q WHERE q.invoice_id = root.id AND NOT EXISTS (
                        SELECT 1 FROM public.billing_actions a WHERE a.billing_request_id = q.id AND a.invoice_id = q.invoice_id AND a.actor_id = q.actor_id
                        AND ((q.operation = 'issue' AND a.action = 'invoice_issued') OR (q.operation = 'revise' AND a.action = 'invoice_revised')
                            OR (q.operation = 'cancel' AND a.action = 'invoice_cancelled') OR (q.operation IN ('submit','assist_submit') AND a.action = 'payment_submitted')
                            OR (q.operation = 'verify' AND a.action = 'payment_verified') OR (q.operation = 'reject' AND a.action = 'payment_rejected'))
                    )) THEN PERFORM public.billing_guard_fail('billing_invoice_request_audit'); END IF;
                END $fn$;

                CREATE TRIGGER billing_initial_package_write BEFORE INSERT OR DELETE OR UPDATE ON public.initial_service_packages
                    FOR EACH ROW EXECUTE FUNCTION public.billing_guard_initial_package();
                CREATE CONSTRAINT TRIGGER billing_initial_package_final AFTER INSERT OR UPDATE ON public.initial_service_packages
                    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.billing_deferred_initial_package();
                CREATE TRIGGER billing_initial_package_truncate BEFORE TRUNCATE ON public.initial_service_packages
                    FOR EACH STATEMENT EXECUTE FUNCTION public.billing_guard_truncate();
                SQL);
        });
    }

    public function down(): void
    {
        throw new RuntimeException('Rollback kontrak invoice onboarding memerlukan migration preservasi yang disetujui.');
    }
};
