<?php

declare(strict_types=1);

namespace App\Services\Billing;

final class InitialPackageActivation
{
    public static function blockedReason(object $package, string $currentFamilyId, bool $openOwnership, string $classId, ?string $invoiceStatus, string $today): ?string
    {
        if ($package->status !== 'confirmed' || $package->family_id !== $currentFamilyId || ! $openOwnership
            || $package->service_class_id !== $classId || $invoiceStatus === 'cancelled' || $package->planned_start_on < $today) {
            return 'needs_review';
        }
        if ($invoiceStatus !== 'paid') {
            return 'requires_payment';
        }

        return $package->planned_start_on === $today ? null : 'future_start';
    }
}
