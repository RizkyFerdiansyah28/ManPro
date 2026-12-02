<?php

declare(strict_types=1);

use App\Services\Billing\DevelopmentBillingAdmission;
use App\Services\Billing\InvoiceSchemaContract;
use App\Services\Billing\MonthlyCycleSchemaDelta;
use Illuminate\Database\Migrations\Migration;

return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        $db = app(DevelopmentBillingAdmission::class)->target('install');
        $schema = app(InvoiceSchemaContract::class);
        $routines = MonthlyCycleSchemaDelta::routines();

        $db->transaction(static function () use ($db, $schema, $routines): void {
            $db->statement("SET LOCAL lock_timeout='5s'");
            $db->statement("SET LOCAL statement_timeout='20s'");
            $db->statement('LOCK TABLE public.invoices, public.invoice_revisions, public.initial_service_packages IN ACCESS EXCLUSIVE MODE');
            $schema->assertOnboardingReady();
            if ($schema->fingerprint() !== InvoiceSchemaContract::ONBOARDING_SHA256) {
                throw new RuntimeException('Kontrak skema sebelum M15 tidak cocok.');
            }
            foreach (MonthlyCycleSchemaDelta::uniquenessStatements() as $statement) {
                $db->statement($statement);
            }
            $db->unprepared($routines);
            $db->statement(MonthlyCycleSchemaDelta::TRIGGER_SQL);
            $schema->assertOnboardingReady();
            if ($schema->fingerprint() !== InvoiceSchemaContract::FULL_CYCLE_SHA256) {
                throw new RuntimeException('Kontrak skema bulanan penuh tidak cocok.');
            }
        });
    }

    public function down(): void
    {
        throw new RuntimeException('Pemulihan M15 memerlukan prosedur terpisah agar histori siklus tetap utuh.');
    }
};
