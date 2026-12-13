<?php

declare(strict_types=1);

namespace App\Services\Billing;

use App\Models\Elderly;
use App\Models\Invoice;
use App\Models\ServiceClass;
use App\Models\User;
use App\Support\CanonicalServiceClasses;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Str;

final class InitialInvoiceIssuer
{
    public function __construct(
        private readonly InvoiceIssuanceReadiness $readiness,
        private readonly InvoiceSourceReader $reader,
        private readonly InitialInvoicePreview $pricing,
        private readonly InvoiceInitialGraphWriter $graph,
    ) {}

    public static function quote(string $residentId, string $familyId, string $periodId, string $classId, string $startOn, string $rate, array $preview, ?string $replacementId = null): string
    {
        $fields = [
            $residentId, $familyId, $periodId, $classId, $startOn, $rate, $preview['amount'], $preview['due_date'], $preview['grace_period_ends_on'],
        ];
        if (($preview['policy_version'] ?? null) === InvoiceCalculator::FULL_CYCLE_POLICY) {
            $cycleFields = [...$fields, $preview['period_ends_on'], InvoiceCalculator::FULL_CYCLE_POLICY];

            return $replacementId === null
                ? InvoiceCanonical::digest('silansia.invoice.onboarding.quote.v2', $cycleFields)
                : InvoiceCanonical::digest('silansia.invoice.onboarding.replacement.quote.v1', [...$cycleFields, $replacementId]);
        }

        return InvoiceCanonical::digest('silansia.invoice.onboarding.quote.v1', $fields);
    }

    public static function intent(string $residentId, string $classId, string $startOn, string $quote): string
    {
        return InvoiceCanonical::digest('silansia.invoice.onboarding.intent.v1', [$residentId, $classId, $startOn, $quote]);
    }

    public function issue(User $actor, Elderly $target, array $input): string
    {
        Gate::forUser($actor)->authorize('issue', Invoice::class);
        $this->readiness->entry();
        if (DB::transactionLevel() !== 0) {
            throw new InvoiceIssuanceFailure('outer_transaction_required');
        }

        // Hanya satu percobaan. Jika hasil transport tidak pasti, request ID yang sama bisa direkonsiliasi.
        return DB::transaction(function () use ($actor, $target, $input): string {
            DB::statement("SET LOCAL lock_timeout = '5s'");
            DB::statement("SET LOCAL statement_timeout = '15s'");
            DB::statement("SET LOCAL idle_in_transaction_session_timeout = '20s'");
            $this->readiness->transaction(onboarding: true);
            $startOn = $input['planned_start_on'];
            $classId = strtolower($input['service_class_id']);
            $requestId = strtolower($input['request_id']);
            $quote = $input['quote'];
            $intent = self::intent($target->id, $classId, $startOn, $quote);
            $familyId = $target->family_id;
            $users = User::whereIn('id', [$actor->id, $familyId])->orderBy('id')->lockForUpdate()->get()->keyBy('id');
            $admin = $users->get($actor->id);
            if (! $admin) {
                throw new InvoiceIssuanceFailure('unauthorized');
            }
            Gate::forUser($admin)->authorize('issue', Invoice::class);
            $request = DB::table('public.billing_requests')->where('actor_id', $admin->id)->where('request_id', $requestId)->first();
            if ($request) {
                if ($request->operation !== 'issue' || ! hash_equals($request->intent_hash, $intent)) {
                    throw new InvoiceIssuanceFailure('idempotency_conflict');
                }
                $existing = DB::table('public.invoices')->where('id', $request->invoice_id)->where('elderly_id', $target->id)
                    ->whereNotNull('initial_service_package_id')->value('id');
                if (! $existing) {
                    throw new InvoiceIssuanceFailure('integrity_violation');
                }
                DB::select('SELECT public.billing_validate_invoice(?)', [$existing]);

                return $existing;
            }

            $class = ServiceClass::whereKey($classId)->lockForUpdate()->first();
            $resident = Elderly::whereKey($target->id)->lockForUpdate()->first();
            $family = $users->get($familyId);
            if (! $resident?->is_active || $resident->family_id !== $familyId || $family?->role !== 'keluarga' || ! $family->is_active
                || $resident->activeServiceEnrollment()->exists() || $resident->activeStay()->exists()) {
                throw new InvoiceIssuanceFailure('onboarding_invalid_resident');
            }
            $replacement = null;
            if (DB::table('public.initial_service_packages')->where('elderly_id', $resident->id)->exists()) {
                $replacement = app(InitialPackageRead::class)->replacementSource($resident->id, $familyId);
                if ($replacement === null || $replacement->service_class_id !== $classId) {
                    throw new InvoiceIssuanceFailure('onboarding_package_exists');
                }
            }
            if (! $class?->is_active || $class->monthly_price === null || ! CanonicalServiceClasses::matches($class)) {
                throw new InvoiceIssuanceFailure('onboarding_invalid_class');
            }

            DB::select('SELECT public.billing_validate_ownership(?)', [$resident->id]);
            $at = $this->reader->clock();
            $period = DB::table('public.financial_ownership_periods')->where('elderly_id', $resident->id)
                ->where('family_id', $familyId)->whereNull('effective_to')->where('effective_from', '<=', $at)->lockForUpdate()->first();
            if (! $period) {
                throw new InvoiceIssuanceFailure('onboarding_no_ledger');
            }
            $fullCycle = app(InvoiceSchemaContract::class)->hasMonthlyCycles();
            $calc = $this->pricing->price($startOn, $class->monthly_price, $at, $fullCycle);
            $preview = $this->pricing->estimate($startOn, $at, $calc);
            if (! hash_equals(self::quote($resident->id, $familyId, $period->id, $classId, $startOn, $class->monthly_price, $preview, $replacement?->id), $quote)) {
                throw new InvoiceIssuanceFailure('stale_preview');
            }
            $month = substr($startOn, 0, 7).'-01';
            if (DB::table('public.invoices')->where('elderly_id', $resident->id)->where('billing_month', $month)
                ->when($replacement !== null, fn ($query) => $query->where('status', '<>', 'cancelled'))->exists()
                || ($fullCycle && $this->reader->overlaps($resident->id, $calc))) {
                throw new InvoiceIssuanceFailure('existing_root_conflict');
            }

            $package = (string) Str::uuid();
            DB::table('public.initial_service_packages')->insert([
                'id' => $package, 'elderly_id' => $resident->id, 'family_id' => $familyId, 'financial_ownership_period_id' => $period->id,
                'service_class_id' => $classId, 'monthly_price' => $calc->monthlyRate, 'planned_start_on' => $startOn,
                'status' => 'confirmed', 'confirmed_by' => $admin->id, 'confirmed_at' => $at,
            ]);
            $issued = $this->graph->insert([
                'elderly_id' => $resident->id, 'billing_month' => $month, 'initial_service_package_id' => $package,
                'financial_owner_id' => $familyId, 'ownership_period_id' => $period->id, 'issued_by' => $admin->id, 'issued_at' => $at,
                'policy_version' => $calc->policyVersion, 'monthly_price' => $calc->monthlyRate,
                'effective_started_at' => $calc->effectiveStartedAt, 'effective_ended_at' => $calc->effectiveEndedAt,
                'chargeable_days' => $calc->chargeableDays, 'days_in_month' => $calc->daysInMonth, 'amount' => $calc->amount,
                'currency' => 'IDR', 'due_date' => $preview['due_date'], 'grace_period_ends_on' => $preview['grace_period_ends_on'],
            ], $requestId, $intent, $replacement?->id);

            return $issued->invoiceId;
        });
    }
}
