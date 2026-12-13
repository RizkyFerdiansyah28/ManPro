<?php

declare(strict_types=1);

use App\Services\Billing\InvoiceSchemaContract;
use App\Services\Billing\InvoiceStagingAdmission;
use App\Services\Billing\MonthlyCycleSchemaDelta;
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
        $schema = app(InvoiceSchemaContract::class);
        $routines = MonthlyCycleSchemaDelta::routines();

        $db->transaction(static function () use ($db, $schema, $routines): void {
            $db->statement("SET LOCAL lock_timeout='5s'");
            $db->statement("SET LOCAL statement_timeout='20s'");
            $db->statement('LOCK TABLE public.invoices, public.invoice_revisions, public.initial_service_packages IN ACCESS EXCLUSIVE MODE');
            $schema->assertOnboardingReady();
            if ($schema->fingerprint() !== InvoiceSchemaContract::ONBOARDING_SHA256) {
                throw new RuntimeException('invoice_staging_cycle_base_schema');
            }
            foreach (MonthlyCycleSchemaDelta::uniquenessStatements() as $statement) {
                $db->statement($statement);
            }
            $db->unprepared($routines);
            $db->statement(MonthlyCycleSchemaDelta::TRIGGER_SQL);
            $schema->assertOnboardingReady();
            if ($schema->fingerprint() !== InvoiceSchemaContract::FULL_CYCLE_SHA256) {
                throw new RuntimeException('invoice_staging_cycle_final_schema');
            }
            $db->select('SELECT public.billing_validate_invoice(id) FROM public.invoices WHERE billing_schema_version=1');
        });
    }

    public function down(): void
    {
        throw new RuntimeException('Pemulihan siklus staging memerlukan verifikasi histori invoice.');
    }
};
