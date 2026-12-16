<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Services\Billing\InvoiceIssuanceFailure;
use App\Services\Billing\InvoiceIssuanceReadiness;
use App\Services\Billing\InvoiceStagingAdmission;
use App\Support\CameraVideoStagingSchema;
use Database\Seeders\ServiceClassSeeder;
use Illuminate\Console\Command;
use Illuminate\Database\Connection;
use RuntimeException;
use Throwable;

final class PrepareInvoiceStaging extends Command
{
    protected $signature = 'silansia:prepare-invoice-staging {--check : Periksa identitas dan skema yang sudah siap}';

    protected $description = 'Siapkan skema paket awal pada database PostgreSQL staging invoice yang terverifikasi.';

    public const MIGRATIONS = [
        '0001_01_01_000000_create_users_table',
        '0001_01_01_000001_create_cache_table',
        '0001_01_01_000002_create_jobs_table',
        '2026_10_21_000001_convert_user_keys_to_uuid',
        '2026_10_21_000002_create_silansia_foundation',
        '2026_10_21_000003_reject_nan_monetary_values',
        '2026_10_24_000004_create_camera_operating_periods',
        '2026_10_24_000005_link_ai_detections_to_camera_periods',
        '2026_11_10_000006_add_incident_actions_and_precision',
        '2026_11_10_000007_harden_staff_notifications',
        '2026_11_12_000008_expand_billing_schema',
        '2026_11_13_000009_add_billing_integrity_guards',
        '2026_11_24_000012_create_initial_service_packages',
        '2026_11_24_000013_support_initial_package_invoices',
        '2026_12_07_000016_archive_cameras',
    ];

    public function handle(InvoiceStagingAdmission $admission, InvoiceIssuanceReadiness $readiness): int
    {
        try {
            $db = $admission->target();
            $readiness->entry();
            if (! $this->option('check')) {
                $this->prepare($db);
            }
            $installed = $this->installed($db);
            $withPayment = [...self::MIGRATIONS, ...array_keys(PrepareStagingPayments::MIGRATIONS)];
            if ($installed !== self::MIGRATIONS && ! CameraVideoStagingSchema::matchesHistory($db, $installed, $withPayment)) {
                throw new RuntimeException('invoice_staging_migration_history');
            }
            $db->transaction(fn () => $readiness->transaction(onboarding: true));
        } catch (InvoiceIssuanceFailure $failure) {
            $this->error('Staging invoice belum siap ('.$failure->kind.').');

            return self::FAILURE;
        } catch (Throwable) {
            $this->error('Staging invoice belum siap. Periksa urutan migrasi dan tahap terakhir yang berhasil.');

            return self::FAILURE;
        }

        $this->info('Database, skema, dan ledger staging invoice terverifikasi.');

        return self::SUCCESS;
    }

    private function prepare(Connection $db): void
    {
        if ($db->scalar('SELECT pg_try_advisory_lock(41901, 18081)') !== true) {
            throw new RuntimeException('invoice_staging_preparation_busy');
        }
        try {
            $installed = $this->installed($db);
            if ($installed !== array_slice(self::MIGRATIONS, 0, count($installed))) {
                throw new RuntimeException('invoice_staging_migration_history');
            }
            $pending = array_slice(self::MIGRATIONS, count($installed));
            if ($pending !== []) {
                $paths = array_map(static fn (string $name): string => 'database/migrations/'.$name.'.php', $pending);
                if ($this->call('migrate', ['--database' => 'pgsql', '--path' => $paths]) !== self::SUCCESS
                    || $this->installed($db) !== self::MIGRATIONS) {
                    throw new RuntimeException('invoice_staging_migration_failed');
                }
            }
            if ($this->call('db:seed', ['--database' => 'pgsql', '--class' => ServiceClassSeeder::class]) !== self::SUCCESS) {
                throw new RuntimeException('invoice_staging_seed_failed');
            }
        } finally {
            $db->scalar('SELECT pg_advisory_unlock(41901, 18081)');
        }
    }

    private function installed(Connection $db): array
    {
        if (! $db->getSchemaBuilder()->hasTable('public.migrations')) {
            return [];
        }

        return $db->table('public.migrations')->orderBy('id')->pluck('migration')->all();
    }
}
