<?php

declare(strict_types=1);

use App\Services\Billing\InvoiceSchemaContract;
use App\Services\Billing\InvoiceStagingAdmission;
use App\Services\Billing\ProofScanSchemaContract;
use Illuminate\Database\Migrations\Migration;

return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (config('invoice_issuance.staging_payment_mode') !== 'install') {
            throw new RuntimeException('invoice_staging_install_required');
        }
        $db = app(InvoiceStagingAdmission::class)->target();
        $before = new ProofScanSchemaContract;
        $before->prepareExpected();
        $after = new ProofScanSchemaContract;
        $after->prepareExpected(staging: true);
        $sql = <<<'SQL'
        CREATE OR REPLACE FUNCTION public.proof_scan_authority() RETURNS text
        LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$

        DECLARE d record; authority_binding text;
        BEGIN
            SELECT oid, datname, datdba, shobj_description(oid,'pg_database') AS marker
              INTO d FROM pg_database WHERE datname = current_database();
            IF d.datname IS DISTINCT FROM 'silansia_invoice_stage'
               OR current_user IS DISTINCT FROM 'silansia_invoice_stage_app'
               OR current_user IS DISTINCT FROM session_user
               OR pg_get_userbyid(d.datdba) IS DISTINCT FROM current_user
               OR d.marker IS NULL OR d.marker !~ '^silansia-invoice-staging:[0-9a-f]{64}$'
               OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1'
               OR COALESCE(inet_server_port(),0) NOT BETWEEN 1024 AND 65535
               OR inet_server_port() = 5432
               OR current_setting('server_version_num')::int NOT BETWEEN 180000 AND 189999
               OR current_setting('TimeZone') <> 'UTC'
               OR current_setting('session_replication_role') <> 'origin'
               OR current_setting('transaction_isolation') <> 'read committed'
               OR current_setting('transaction_read_only') <> 'off' THEN
                PERFORM public.proof_scan_fail('pscan_owned_runtime');
            END IF;
            authority_binding := encode(sha256(convert_to(
                'silansia.proof.authority.invoice-staging.v1' || chr(10) || d.oid::text || chr(10) || d.marker, 'UTF8')), 'hex');
            IF current_setting('silansia.invoice_staging', true) IS DISTINCT FROM authority_binding THEN
                PERFORM public.proof_scan_fail('pscan_owned_runtime');
            END IF;
            RETURN 'academic-owned:' || authority_binding;
        END;
        $fn$;
        SQL;

        $db->transaction(static function () use ($db, $before, $after, $sql): void {
            $db->statement("SET LOCAL lock_timeout='5s'");
            $db->statement("SET LOCAL statement_timeout='15s'");
            app(InvoiceSchemaContract::class)->assertOnboardingReady();
            $before->assertReady();
            if ($db->table('public.proof_scan_policies')->exists() || $db->table('public.payments')->exists()) {
                throw new RuntimeException('invoice_staging_existing_payments');
            }
            $db->unprepared($sql);
            $after->assertReady();
        });
    }

    public function down(): void
    {
        throw new RuntimeException('Pemulihan scanner staging memerlukan verifikasi histori pembayaran.');
    }
};
