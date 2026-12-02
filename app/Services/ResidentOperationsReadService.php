<?php

namespace App\Services;

use App\Http\Resources\EnrollmentResource;
use App\Http\Resources\ServiceClassResource;
use App\Http\Resources\StayResource;
use App\Models\Elderly;
use App\Models\ServiceClass;
use App\Support\CanonicalServiceClasses;
use Illuminate\Http\Request;
use Illuminate\Support\Collection;

class ResidentOperationsReadService
{
    public function summary(Elderly $elderly, Request $request): array
    {
        $elderly->load(['activeStay.room.serviceClass:id,code,name', 'activeServiceEnrollment.serviceClass:id,code,name,is_active']);

        return ['stay' => $elderly->activeStay ? (new StayResource($elderly->activeStay))->resolve($request) : null,
            'enrollment' => $elderly->activeServiceEnrollment ? (new EnrollmentResource($elderly->activeServiceEnrollment))->resolve($request) : null];
    }

    /** @param Collection<int, ServiceClass> $classes */
    public function initialPackageOptions(Collection $classes): Collection
    {
        return $classes->filter(fn (ServiceClass $class) => $class->is_active
            && $class->monthly_price !== null && CanonicalServiceClasses::matches($class))
            ->map(fn (ServiceClass $class) => (new ServiceClassResource($class))->catalog())->values();
    }
}
