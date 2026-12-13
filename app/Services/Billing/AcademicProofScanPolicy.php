<?php

declare(strict_types=1);

namespace App\Services\Billing;

use Illuminate\Database\Connection;
use Illuminate\Support\Str;
use RuntimeException;

final class AcademicProofScanPolicy
{
    public function activate(Connection $db): void
    {
        $readiness = app(ProofScanReadiness::class);
        $readiness->prepare();
        $readiness->assertPrepared();
        if (! $db->scalar('SELECT pg_try_advisory_lock(803647014)', [], false)) {
            throw new RuntimeException('academic_policy_busy');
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
                    throw new RuntimeException('academic_policy_mismatch');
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
                        throw new RuntimeException('academic_policy_not_active');
                    }
                } elseif ($head->policy_id !== $policy || $head->admission !== 'active' || ! $head->verified) {
                    throw new RuntimeException('academic_policy_head_mismatch');
                }
            });
        } finally {
            $db->scalar('SELECT pg_advisory_unlock(803647014)', [], false);
        }
    }

    public function assertActive(Connection $db): void
    {
        $readiness = app(ProofScanReadiness::class);
        $readiness->prepare();
        $readiness->assertPrepared();
        $profile = json_encode($this->profile(), JSON_THROW_ON_ERROR);
        $db->transaction(function () use ($db, $readiness, $profile): void {
            $this->preparePolicyTransaction($db, $readiness);
            $active = $db->scalar("SELECT EXISTS (
                SELECT 1 FROM public.proof_scan_policy_heads h
                JOIN public.proof_scan_policies p ON p.id=h.policy_id
                WHERE h.scope_key='academic_owned_run' AND h.admission='active'
                  AND h.authority_ref=public.proof_scan_authority() AND p.approval_reference=h.authority_ref
                  AND p.definition_digest=public.proof_scan_digest('silansia.proof.policy.academic.v1',?::jsonb)
                )", [$profile], false);
            if ($active !== true) {
                throw new RuntimeException('academic_policy_not_active');
            }
        });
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
