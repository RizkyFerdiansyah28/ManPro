<?php

declare(strict_types=1);

namespace App\Services\Billing;

use Illuminate\Support\Facades\DB;

final class InvoiceSchemaContract
{
    // Pinned dari schema A/B asli pada runner owned; bukan belajar dari DB saat runtime.
    private const SCHEMA_SHA256 = '17c0f079263ed8fc89faf09acc661c52beee1447c9c75f2c1c1ea12e861048c0';

    public const ONBOARDING_SHA256 = '4dd4fd793ca86c12f731088d4fb7fd612ccc05b72030b333841e7b23c85d4a47';

    public const FULL_CYCLE_SHA256 = '2d968ee2d603d5f7535d70b16805d15ef32d145f594f73a79a4ef04eb0d6a285';

    private const FULL_CYCLE_FILES = [
        'app/Services/Billing/MonthlyCycleSchemaDelta.php' => '5f7b71d003c8500ba7cb196ce067adefc083c37acfc7f7d55cbff489461b75a7',
        'database/migrations/2026_11_25_000015_enable_billing_anniversary_cycles.php' => 'c7574c60d5418a849921bb170041241be4ba63e0f475cd9c6ea38f4c71e41f08',
    ];

    private const TABLES = ['users', 'elderlies', 'service_enrollments', 'invoices', 'payments',
        'financial_ownership_periods', 'invoice_revisions', 'billing_requests', 'billing_actions'];

    public function fingerprint(): string
    {
        $onboarding = $this->hasOnboardingColumns();
        $fullCycle = $onboarding && $this->hasMonthlyCycles();
        $tables = $onboarding ? [...self::TABLES, 'initial_service_packages'] : self::TABLES;
        $names = implode(',', array_fill(0, count($tables), '?'));
        $columns = DB::select("SELECT c.relname,a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod) AS type,
            a.attnotnull,pg_get_expr(d.adbin,d.adrelid) AS default_expression
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
            LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
            WHERE n.nspname='public' AND c.relname IN ({$names}) AND a.attnum>0 AND NOT a.attisdropped
            ORDER BY c.relname,a.attname", $tables);
        $constraints = DB::select("SELECT c.relname,p.conname,p.contype,p.condeferrable,p.condeferred,p.convalidated,
            pg_get_constraintdef(p.oid,true) AS definition FROM pg_constraint p JOIN pg_class c ON c.oid=p.conrelid
            WHERE c.relnamespace='public'::regnamespace AND c.relname IN ({$names})
                AND (p.contype <> 't' OR p.conname ~ '^billing_(invoice|payment|period|revision|request|action|initial_package)_final$')
            ORDER BY c.relname,p.conname", $tables);
        $indexes = DB::select("SELECT t.relname,i.relname AS name,x.indisvalid,x.indisready,pg_get_indexdef(i.oid) AS definition
            FROM pg_index x JOIN pg_class t ON t.oid=x.indrelid JOIN pg_class i ON i.oid=x.indexrelid
            WHERE t.relnamespace='public'::regnamespace AND t.relname IN ({$names}) ORDER BY t.relname,i.relname", $tables);

        if ($fullCycle) {
            [$constraints, $indexes] = MonthlyCycleSchemaDelta::legacyUniqueness($constraints, $indexes);
        }
        if ($onboarding) {
            [$columns, $constraints, $indexes] = InitialPackageSchemaDelta::legacyProjection($columns, $constraints, $indexes);
        }
        $legacy = InvoiceCanonical::digest('silansia.invoice.schema.pg18.v1', [$columns, $constraints, $indexes]);

        if (! $onboarding) {
            return $legacy;
        }
        $base = InitialPackageSchemaDelta::fingerprint($legacy);
        if (! $fullCycle) {
            return $base;
        }
        foreach (self::FULL_CYCLE_FILES as $path => $expected) {
            $file = base_path($path);
            if (! is_file($file) || is_link($file)
                || ! hash_equals($expected, hash('sha256', str_replace("\r\n", "\n", file_get_contents($file))))) {
                throw new InvoiceIssuanceFailure('cycle_schema_source_mismatch');
            }
        }

        return InvoiceCanonical::digest('silansia.invoice.schema.pg18.anniversary.v3', [$base, ...array_values(self::FULL_CYCLE_FILES)]);
    }

    public function hasMonthlyCycles(): bool
    {
        return (bool) DB::scalar("SELECT to_regprocedure('public.billing_cycle_boundary(date,date)') IS NOT NULL");
    }

    public function hasOnboardingColumns(): bool
    {
        return (bool) DB::scalar("SELECT EXISTS(SELECT 1 FROM pg_attribute
            WHERE attrelid=to_regclass('public.invoices') AND attname='initial_service_package_id' AND NOT attisdropped)");
    }

    public function assertOnboardingReady(): void
    {
        if (! $this->assertReady()) {
            throw new InvoiceIssuanceFailure('schema_unavailable');
        }
    }

    /** True when the explicitly versioned onboarding contract has been verified. */
    public function assertReady(): bool
    {
        $fingerprint = $this->fingerprint();
        $fullCycle = $fingerprint === self::FULL_CYCLE_SHA256;
        $onboarding = $fullCycle || $fingerprint === self::ONBOARDING_SHA256;
        if (! $onboarding && $fingerprint !== self::SCHEMA_SHA256) {
            throw new InvoiceIssuanceFailure('schema_unavailable');
        }
        $path = database_path('migrations/2026_11_13_000009_add_billing_integrity_guards.php');
        $source = str_replace("\r\n", "\n", file_get_contents($path));
        if (hash('sha256', $source) !== '8c29cdf61723cefedfd47a3d468cd28059206b285db8289be538e81b4a80d6c0') {
            throw new InvoiceIssuanceFailure('guard_source_mismatch');
        }
        $pattern = '/CREATE (?:OR REPLACE )?FUNCTION public\.(billing_[a-z_]+)\((.*?)\) RETURNS ([^\n]+)\n\s*LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS \$fn\$(.*?)\$fn\$;/s';
        preg_match_all($pattern, $source, $matches, PREG_SET_ORDER);
        if (count($matches) !== 12) {
            throw new InvoiceIssuanceFailure('guard_unavailable');
        }
        $routines = array_column($matches, null, 1);
        if ($onboarding) {
            preg_match_all($pattern, InitialPackageSchemaDelta::routineSource(), $additions, PREG_SET_ORDER);
            if (count($additions) !== 7) {
                throw new InvoiceIssuanceFailure('guard_unavailable');
            }
            $routines = array_replace($routines, array_column($additions, null, 1));
        }
        $cycleNames = [];
        if ($fullCycle) {
            preg_match_all($pattern, MonthlyCycleSchemaDelta::routines(), $cycles, PREG_SET_ORDER);
            if (count($cycles) !== 6) {
                throw new InvoiceIssuanceFailure('guard_unavailable');
            }
            $cycleNames = array_column($cycles, null, 1);
            $routines = array_replace($routines, $cycleNames);
            $trigger = DB::selectOne("SELECT t.tgenabled,t.tgdeferrable,t.tginitdeferred,pg_get_triggerdef(t.oid) AS definition
                FROM pg_trigger t WHERE t.tgrelid='public.invoice_revisions'::regclass
                AND t.tgname='billing_cycle_revision_write' AND NOT t.tgisinternal");
            $expected = str_replace('EXECUTE FUNCTION public.', 'EXECUTE FUNCTION ', MonthlyCycleSchemaDelta::TRIGGER_SQL);
            if (! $trigger || ! in_array($trigger->tgenabled, ['O', 'A'], true) || $trigger->tgdeferrable || $trigger->tginitdeferred
                || str_replace('EXECUTE FUNCTION public.', 'EXECUTE FUNCTION ', $trigger->definition) !== $expected) {
                throw new InvoiceIssuanceFailure('guard_definition_mismatch');
            }
        }
        foreach ($routines as $match) {
            $signature = $match[1].'('.preg_replace('/[a-z_]+ (text|uuid|date)/', '$1', $match[2]).')';
            $row = DB::selectOne('SELECT p.prosrc,p.prosecdef,p.provolatile,p.proconfig,p.prokind,p.proisstrict,p.proleakproof,p.proparallel,l.lanname,
                p.prorettype::regtype::text AS result FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
                WHERE p.oid=to_regprocedure(?)', ['public.'.$signature]);
            $body = isset($cycleNames[$match[1]]) ? $match[4] : preg_replace('/^ {16}/m', '', $match[4]);
            $expectedType = str_replace('public.', '', $match[3]);
            if (! $row || $row->prosrc !== $body || $row->prosecdef || $row->provolatile !== 'v'
                || $row->proconfig !== '{"search_path=pg_catalog, public"}' || $row->lanname !== 'plpgsql'
                || $row->prokind !== 'f' || $row->proisstrict || $row->proleakproof || $row->proparallel !== 'u'
                || $row->result !== $expectedType) {
                throw new InvoiceIssuanceFailure('guard_definition_mismatch');
            }
        }
        $guarded = ['invoices' => 'invoice', 'payments' => 'payment', 'financial_ownership_periods' => 'period',
            'invoice_revisions' => 'revision', 'billing_requests' => 'request', 'billing_actions' => 'action'];
        if ($onboarding) {
            $guarded['initial_service_packages'] = 'initial_package';
        }
        foreach ($guarded as $table => $prefix) {
            foreach (['write', 'final', 'truncate'] as $kind) {
                $row = DB::selectOne('SELECT t.tgenabled,t.tgdeferrable,t.tginitdeferred,pg_get_triggerdef(t.oid) AS definition
                    FROM pg_trigger t WHERE t.tgrelid=?::regclass AND t.tgname=? AND NOT t.tgisinternal',
                    ['public.'.$table, 'billing_'.$prefix.'_'.$kind]);
                $when = in_array($table, ['invoices', 'payments'], true) ? ' WHEN ((new.billing_schema_version = 1))' : '';
                $deferred = $prefix === 'initial_package' ? 'billing_deferred_initial_package' : 'billing_deferred_check';
                $expected = match ($kind) {
                    'write' => "CREATE TRIGGER billing_{$prefix}_write BEFORE INSERT OR DELETE OR UPDATE ON public.{$table} FOR EACH ROW EXECUTE FUNCTION billing_guard_{$prefix}()",
                    'truncate' => "CREATE TRIGGER billing_{$prefix}_truncate BEFORE TRUNCATE ON public.{$table} FOR EACH STATEMENT EXECUTE FUNCTION billing_guard_truncate()",
                    'final' => "CREATE CONSTRAINT TRIGGER billing_{$prefix}_final AFTER INSERT OR UPDATE ON public.{$table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW{$when} EXECUTE FUNCTION {$deferred}()",
                };
                if (! $row || ! in_array($row->tgenabled, ['O', 'A'], true) || $row->definition !== $expected
                    || $row->tgdeferrable !== ($kind === 'final') || $row->tginitdeferred !== ($kind === 'final')) {
                    throw new InvoiceIssuanceFailure('guard_definition_mismatch');
                }
            }
        }

        return $onboarding;
    }
}
