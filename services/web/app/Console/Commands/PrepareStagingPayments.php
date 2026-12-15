<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Services\Billing\AcademicProofScanner;
use App\Services\Billing\AcademicProofScanPolicy;
use App\Services\Billing\InvoiceIssuanceFailure;
use App\Services\Billing\InvoiceIssuanceReadiness;
use App\Services\Billing\InvoiceStagingAdmission;
use App\Services\Billing\PaymentFailure;
use App\Services\Billing\PaymentImageValidator;
use App\Services\Billing\PaymentProofEnvironment;
use App\Services\Billing\ProofScanSchemaContract;
use App\Support\CameraVideoStagingSchema;
use Illuminate\Console\Command;
use Illuminate\Database\Connection;
use RuntimeException;
use Throwable;

final class PrepareStagingPayments extends Command
{
    protected $signature = 'silansia:payment-staging {operation : install, scanner-policy, atau check}';

    protected $description = 'Siapkan pembayaran sintetis pada database staging invoice yang sudah terverifikasi.';

    public const MIGRATIONS = [
        '2026_11_18_000010_create_proof_scan_technical_schema' => 'database/migrations/2026_11_18_000010_create_proof_scan_technical_schema.php',
        '2026_11_18_000011_add_proof_scan_completeness_guards' => 'database/migrations/2026_11_18_000011_add_proof_scan_completeness_guards.php',
        '2026_12_13_000017_register_invoice_staging_scanner' => 'database/staging/2026_12_13_000017_register_invoice_staging_scanner.php',
        '2026_12_13_000018_enable_invoice_staging_cycles' => 'database/staging/2026_12_13_000018_enable_invoice_staging_cycles.php',
    ];

    public function handle(InvoiceStagingAdmission $admission, InvoiceIssuanceReadiness $invoice, AcademicProofScanPolicy $policy): int
    {
        $operation = $this->argument('operation');
        if (! in_array($operation, ['install', 'scanner-policy', 'check'], true)) {
            return self::INVALID;
        }

        try {
            $db = $admission->target();
            $requiredMode = $operation === 'install' ? 'install' : 'active';
            if (config('invoice_issuance.staging_payment_mode') !== $requiredMode
                || $db->scalar("SELECT current_setting('TimeZone')") !== 'UTC') {
                throw new InvoiceIssuanceFailure('invoice_staging_payment_mode_or_timezone');
            }
            $db->transaction(fn () => $invoice->transaction(onboarding: true));
            $expected = [...PrepareInvoiceStaging::MIGRATIONS, ...array_keys(self::MIGRATIONS)];
            if ($operation === 'install') {
                $this->install($db, $expected);
            } elseif (! CameraVideoStagingSchema::matchesHistory($db, $this->installed($db), $expected)) {
                throw new InvoiceIssuanceFailure('invoice_staging_payment_migration_history');
            } else {
                app(PaymentProofEnvironment::class)->root();
                app(PaymentImageValidator::class)->validate(AcademicProofScanner::fixtureBytes('clean'), 'png');
                if ($operation === 'scanner-policy') {
                    $policy->activate($db);
                }
                $policy->assertActive($db);
            }
        } catch (InvoiceIssuanceFailure $error) {
            $this->error('Pembayaran staging belum siap ('.$error->kind.').');

            return self::FAILURE;
        } catch (PaymentFailure $error) {
            $this->error('Pembayaran staging belum siap ('.$error->kind.').');

            return self::FAILURE;
        } catch (Throwable) {
            $this->error('Pembayaran staging belum siap. Periksa mode, urutan migrasi, dan tahap terakhir yang berhasil.');

            return self::FAILURE;
        }

        $this->info($operation === 'install'
            ? 'Skema scanner staging terverifikasi. Lanjutkan aktivasi kebijakan demo.'
            : 'Pembayaran staging dan kebijakan scanner akademik terverifikasi.');

        return self::SUCCESS;
    }

    private function install(Connection $db, array $expected): void
    {
        if ($db->scalar('SELECT pg_try_advisory_lock(41901, 18081)') !== true) {
            throw new InvoiceIssuanceFailure('invoice_staging_preparation_busy');
        }
        try {
            $installed = $this->installed($db);
            if (count($installed) < count(PrepareInvoiceStaging::MIGRATIONS)
                || $installed !== array_slice($expected, 0, count($installed))) {
                throw new InvoiceIssuanceFailure('invoice_staging_payment_migration_history');
            }
            foreach (array_slice($expected, count($installed)) as $migration) {
                if ($this->call('migrate', ['--database' => 'pgsql', '--path' => [self::MIGRATIONS[$migration]]]) !== self::SUCCESS
                    || ! $db->table('public.migrations')->where('migration', $migration)->exists()) {
                    throw new RuntimeException('invoice_staging_scanner_migration_failed');
                }
            }
            $schema = app(ProofScanSchemaContract::class);
            $schema->prepareExpected(staging: true);
            $schema->assertReady();
        } finally {
            $db->scalar('SELECT pg_advisory_unlock(41901, 18081)');
        }
    }

    private function installed(Connection $db): array
    {
        return $db->table('public.migrations')->orderBy('id')->pluck('migration')->all();
    }
}
