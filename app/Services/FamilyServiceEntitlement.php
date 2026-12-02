<?php

declare(strict_types=1);

namespace App\Services;

use App\Models\User;
use App\Support\CanonicalServiceClasses;
use Carbon\CarbonImmutable;

final class FamilyServiceEntitlement
{
    private const BENEFITS = [
        'instant_verified_emergency' => false,
        'verified_incident_summary' => false,
        'monthly_gait_report' => true,
        'weekly_gait_report' => true,
        'daily_gait_report' => true,
        'family_live_cctv' => true,
    ];

    /**
     * Facts come from the authorized portal snapshot. A feature may supply true for a
     * server-verified source, false for an unavailable source, or "needs_review".
     * A class flag alone never enables a source.
     */
    public function evaluate(User $actor, object $resident, array $sources = []): array
    {
        abort_unless($actor->is_active && $actor->role === 'keluarga', 403);
        abort_unless($actor->id === $resident->family_id, 404);

        $asOf = CarbonImmutable::parse($resident->as_of)->utc();
        $today = $asOf->setTimezone('Asia/Jakarta')->toDateString();
        $catalog = CanonicalServiceClasses::DEFINITIONS[$resident->class_code ?? ''] ?? [];
        $billing = $this->billingState($resident, $today);
        $benefits = [];
        foreach (self::BENEFITS as $benefit => $paymentDependent) {
            [$status, $reason] = match (true) {
                ! $resident->is_active => ['unavailable', 'Lansia sedang nonaktif.'],
                $resident->service_state === 'none' => ['unavailable', 'Belum ada enrollment yang berlaku.'],
                ! in_array($resident->service_state, ['staying', 'enrollment_only'], true) || $catalog === [] => ['needs_review', 'Konteks layanan perlu diperiksa Admin.'],
                ! ($catalog[$benefit] ?? false) => ['not_in_class', 'Manfaat ini tidak termasuk paket layanan.'],
                ! $resident->class_is_active => ['unavailable', 'Kelas layanan sedang nonaktif.'],
                $benefit === 'family_live_cctv' && $resident->service_state !== 'staying' => ['unavailable', 'Live CCTV memerlukan penempatan kamar aktif.'],
                $benefit === 'family_live_cctv' && ! $resident->room_is_active => ['unavailable', 'Kamar untuk Live CCTV sedang tidak aktif.'],
                $paymentDependent && $billing === 'needs_review' => ['needs_review', 'Informasi tagihan atau penanggung perlu diperiksa Admin.'],
                $paymentDependent && $billing === 'overdue' => ['payment_restricted', 'Tagihan lansia ini telah melewati masa tenggang.'],
                $benefit === 'family_live_cctv' && ! $resident->has_active_camera => ['unavailable', 'Kamera kamar belum tersedia untuk Keluarga.'],
                ($sources[$benefit] ?? false) === 'needs_review' => ['needs_review', 'Sumber manfaat perlu diperiksa Admin.'],
                ($sources[$benefit] ?? false) !== true => ['unavailable', 'Manfaat ini belum tersedia di portal Keluarga.'],
                default => ['allowed', 'Manfaat tersedia untuk lansia ini.'],
            };
            $benefits[$benefit] = ['status' => $status, 'reason' => $reason];
        }

        return ['as_of' => $asOf->format('Y-m-d\TH:i:s.u\Z'), 'benefits' => $benefits];
    }

    private function billingState(object $resident, string $today): string
    {
        if ($resident->billing_unavailable) {
            return 'needs_review';
        }
        $ownership = $resident->entitlement_ownership;
        $periods = $ownership->current;
        $period = $periods[0] ?? null;
        if ($ownership->known && (count($periods) !== 1 || $period->family_id !== $resident->family_id)) {
            return 'needs_review';
        }
        $overdue = false;
        foreach ($resident->entitlement_invoices as $invoice) {
            if (in_array($invoice->status, ['paid', 'cancelled'], true) || $invoice->past_owner) {
                continue;
            }
            if ($invoice->schema_version === null && $period !== null && $invoice->legacy_ends_on !== null
                && CarbonImmutable::parse($invoice->legacy_ends_on) <= CarbonImmutable::parse($period->effective_from)) {
                continue;
            }
            // Only a verified open ownership period may carry a financial restriction.
            if ($invoice->schema_version !== '1' || $period === null || $invoice->period_id !== $period->id
                || $invoice->family_id !== $resident->family_id || ! $invoice->source_valid
                || ! $this->validDeadline($invoice)) {
                return 'needs_review';
            }
            $overdue = $overdue || $today > $invoice->grace_period_ends_on;
        }

        return $overdue ? 'overdue' : 'clear';
    }

    private function validDeadline(object $invoice): bool
    {
        if ($invoice->status !== 'unpaid' || ! is_string($invoice->due_date)
            || ! preg_match('/\A[0-9]{4}-[0-9]{2}-[0-9]{2}\z/', $invoice->due_date)) {
            return false;
        }
        $due = CarbonImmutable::createFromFormat('!Y-m-d', $invoice->due_date, 'Asia/Jakarta');

        return $due !== null && $due->toDateString() === $invoice->due_date
            && $due->addDays(3)->toDateString() === $invoice->grace_period_ends_on;
    }
}
