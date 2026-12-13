<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Services\Billing\AcademicProofScanPolicy;
use App\Services\Billing\DevelopmentBillingAdmission;
use Illuminate\Console\Command;
use RuntimeException;
use Throwable;

final class PrepareDevelopmentBilling extends Command
{
    protected $signature = 'silansia:billing-development {operation : migrate atau scanner-policy}';

    protected $description = 'Siapkan schema atau kebijakan scanner sintetis pada target Billing development yang terverifikasi.';

    private const MIGRATIONS = [
        '2026_11_12_000008_expand_billing_schema',
        '2026_11_13_000009_add_billing_integrity_guards',
        '2026_11_18_000010_create_proof_scan_technical_schema',
        '2026_11_18_000011_add_proof_scan_completeness_guards',
        '2026_11_24_000012_create_initial_service_packages',
        '2026_11_24_000013_support_initial_package_invoices',
        '2026_11_25_000014_add_local_billing_scanner_admission',
        '2026_11_25_000015_enable_billing_anniversary_cycles',
    ];

    public function handle(DevelopmentBillingAdmission $admission): int
    {
        $operation = $this->argument('operation');
        try {
            if ($operation === 'migrate') {
                $this->migrate($admission);
            } elseif ($operation === 'scanner-policy') {
                app(AcademicProofScanPolicy::class)->activate($admission->target('active'));
            } else {
                return self::INVALID;
            }
        } catch (Throwable) {
            $this->error('Persiapan Billing development gagal. Periksa identitas, konfigurasi, dan tahap terakhir yang berhasil.');

            return self::FAILURE;
        }
        $this->info('Persiapan Billing development berhasil.');

        return self::SUCCESS;
    }

    private function migrate(DevelopmentBillingAdmission $admission): void
    {
        $db = $admission->target('install');
        $installed = $db->table('public.migrations')->orderBy('id')->pluck('migration')->all();
        $firstBilling = array_search('2026_11_10_000007_harden_staff_notifications', $installed, true);
        if ($firstBilling === false || array_slice($installed, $firstBilling + 1) !== array_slice(self::MIGRATIONS, 0, count($installed) - $firstBilling - 1)) {
            throw new RuntimeException('development_migration_history_mismatch');
        }
        foreach (array_diff(self::MIGRATIONS, $installed) as $migration) {
            $admission->target('install');
            $this->line('Menyiapkan '.$migration);
            if ($this->callSilently('migrate', ['--database' => 'pgsql', '--path' => ['database/migrations/'.$migration.'.php'], '--force' => true]) !== 0
                || $db->table('public.migrations')->where('migration', $migration)->doesntExist()) {
                throw new RuntimeException('development_migration_unverified');
            }
            $this->line('Terverifikasi '.$migration);
        }
    }
}
