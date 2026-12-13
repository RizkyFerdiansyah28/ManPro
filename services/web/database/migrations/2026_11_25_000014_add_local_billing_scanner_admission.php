<?php

declare(strict_types=1);

use App\Services\Billing\DevelopmentBillingAdmission;
use App\Services\Billing\InvoiceSchemaContract;
use App\Services\Billing\ProofScanSchemaContract;
use Illuminate\Database\Migrations\Migration;

return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        $admission = app(DevelopmentBillingAdmission::class);
        $db = $admission->target('install');
        $scanner = app(ProofScanSchemaContract::class);
        $scanner->prepareExpected();
        $localScanner = new ProofScanSchemaContract;
        $localScanner->prepareExpected(true);

        $db->transaction(function () use ($admission, $db, $scanner, $localScanner): void {
            $db->statement("SET LOCAL lock_timeout='5s'");
            $db->statement("SET LOCAL statement_timeout='15s'");
            app(InvoiceSchemaContract::class)->assertOnboardingReady();
            $scanner->assertReady();
            if ($db->table('public.proof_scan_policies')->exists() || $db->table('public.proof_scan_subjects')->exists()) {
                throw new RuntimeException('Scanner existing memerlukan review sebelum admission lokal dipasang.');
            }
            $db->statement('CREATE TABLE public.silansia_billing_development (
                singleton boolean PRIMARY KEY CHECK (singleton),
                database_oid oid NOT NULL,
                database_role name NOT NULL,
                binding_digest text NOT NULL CHECK (binding_digest ~ \'^[0-9a-f]{64}$\')
            )');
            $db->statement('REVOKE ALL ON TABLE public.silansia_billing_development FROM PUBLIC');
            $db->insert('INSERT INTO public.silansia_billing_development (singleton,database_oid,database_role,binding_digest)
                SELECT true,oid,current_user,? FROM pg_database WHERE datname=current_database()', [$admission->bindingDigest()]);
            $db->unprepared($this->authorityDefinition());
            $localScanner->assertReady();
        });
    }

    public function down(): void
    {
        throw new RuntimeException('Admission development memerlukan prosedur pemulihan terpisah.');
    }

    private function authorityDefinition(): string
    {
        return <<<'SQL'
        CREATE OR REPLACE FUNCTION public.proof_scan_authority() RETURNS text
        LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$

        DECLARE d record; local_binding text;
        BEGIN
            SELECT oid, datname, datdba, shobj_description(oid,'pg_database') AS marker
              INTO d FROM pg_database WHERE datname = current_database();
            IF pg_get_userbyid(d.datdba) IS DISTINCT FROM current_user
               OR current_setting('TimeZone') <> 'UTC'
               OR current_setting('session_replication_role') <> 'origin'
               OR current_setting('transaction_isolation') <> 'read committed'
               OR current_setting('transaction_read_only') <> 'off' THEN
                PERFORM public.proof_scan_fail('pscan_owned_runtime');
            END IF;
            IF d.datname ~ '^silansia_test_[0-9a-f]{16}$'
               AND d.marker ~ '^silansia-phase1:[0-9a-f]{64}$' THEN
                RETURN 'academic-owned:' || encode(sha256(convert_to(
                    'silansia.proof.authority.academic.v1' || chr(10) || d.oid::text || chr(10) || d.marker, 'UTF8')), 'hex');
            END IF;
            IF d.datname IS DISTINCT FROM 'manpro_db' OR current_user IS DISTINCT FROM session_user
               OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1'
               OR inet_server_port() IS DISTINCT FROM 5432
               OR current_setting('server_version_num')::int NOT BETWEEN 180000 AND 189999 THEN
                PERFORM public.proof_scan_fail('pscan_owned_runtime');
            END IF;
            SELECT binding_digest INTO local_binding FROM public.silansia_billing_development
                WHERE singleton AND database_oid=d.oid AND database_role=current_user;
            IF local_binding IS NULL OR local_binding IS DISTINCT FROM current_setting('silansia.billing_development',true) THEN
                PERFORM public.proof_scan_fail('pscan_owned_runtime');
            END IF;
            RETURN 'academic-owned:' || encode(sha256(convert_to(
                'silansia.proof.authority.development.v1' || chr(10) || d.oid::text || chr(10) || local_binding, 'UTF8')), 'hex');
        END;
        $fn$;
        SQL;
    }
};
