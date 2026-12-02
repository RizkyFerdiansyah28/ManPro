<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Services\Billing\DevelopmentBillingAdmission;
use App\Services\Billing\ProofScanReadiness;
use Illuminate\Console\Command;
use Illuminate\Database\Connection;
use Illuminate\Support\Str;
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
                $this->activatePolicy($admission);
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
                || ! $db->table('public.migrations')->where('migration', $migration)->exists()) {
                throw new RuntimeException('development_migration_unverified');
            }
            $this->line('Terverifikasi '.$migration);
        }
    }

    private function activatePolicy(DevelopmentBillingAdmission $admission): void
    {
        $db = $admission->target('active');
        $readiness = app(ProofScanReadiness::class);
        $readiness->prepare();
        $readiness->assertPrepared();
        if (! $db->scalar('SELECT pg_try_advisory_lock(803647014)', [], false)) {
            throw new RuntimeException('development_policy_busy');
        }
        try {
            $policy = $db->transaction(function () use ($db, $readiness): string {
                $this->preparePolicyTransaction($db, $readiness);
                $profile = json_encode($this->profile(), JSON_THROW_ON_ERROR);
                $policies = $db->select("SELECT id,approval_reference=public.proof_scan_authority()
                    AND definition_digest=public.proof_scan_digest('silansia.proof.policy.academic.v1',?::jsonb) AS verified
                    FROM public.proof_scan_policies", [$profile], false);
                if ($policies === []) {
                    return $db->scalar('SELECT public.proof_scan_create_policy(?::jsonb, public.proof_scan_authority())', [$profile], false);
                }
                if (count($policies) !== 1 || ! $policies[0]->verified) {
                    throw new RuntimeException('development_policy_mismatch');
                }

                return $policies[0]->id;
            });
            $db->transaction(function () use ($db, $readiness, $policy): void {
                $this->preparePolicyTransaction($db, $readiness);
                $head = $db->selectOne("SELECT policy_id,admission,authority_ref=public.proof_scan_authority() AS verified
                    FROM public.proof_scan_policy_heads WHERE scope_key='academic_owned_run'", [], false);
                if ($head === null) {
                    $epoch = $db->scalar("SELECT public.proof_scan_set_head(?::uuid,?::uuid,0,'active',public.proof_scan_authority())",
                        [$policy, (string) Str::uuid()], false);
                    if ((int) $epoch !== 1) {
                        throw new RuntimeException('development_policy_not_active');
                    }
                } elseif ($head->policy_id !== $policy || $head->admission !== 'active' || ! $head->verified) {
                    throw new RuntimeException('development_policy_head_mismatch');
                }
            });
        } finally {
            $db->scalar('SELECT pg_advisory_unlock(803647014)', [], false);
        }
    }

    private function preparePolicyTransaction(Connection $db, ProofScanReadiness $readiness): void
    {
        $db->statement("SET LOCAL lock_timeout='5s'");
        $db->statement("SET LOCAL statement_timeout='15s'");
        $db->statement("SET LOCAL idle_in_transaction_session_timeout='20s'");
        $readiness->assertFreshReady();
    }

    private function profile(): array
    {
        return [
            'version' => 'academic-sim-v1',
            'definition_version' => 1,
            'stage_plan' => [['stage_id' => 'synthetic_stage_v1', 'is_simulation' => true]],
            'allowed_versions' => ['adapter_version' => '1', 'scanner_identity' => 'synthetic_mock',
                'engine_id' => 'synthetic_mock', 'engine_version' => '1', 'signature_set_id' => 'not_applicable_simulation',
                'signature_version' => 'not_applicable_simulation', 'auth_scheme_version' => 'trusted_in_process_v1',
                'key_epoch_reference' => 'not_applicable_owned_runtime'],
            'retry_profile' => ['max_attempts' => 2, 'adapter_timeout_seconds' => 5, 'lease_seconds' => 30, 'retry_due_seconds' => 1],
            'freshness_profile' => ['verdict_seconds' => 120],
            'resource_profile' => ['worker_concurrency' => 1, 'dispatcher' => 'manual_one_shot'],
        ];
    }
}
