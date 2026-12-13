<?php

namespace App\Http\Controllers\Family;

use App\Http\Requests\Family\FamilyPortalRequest;
use App\Services\FamilyPortalReadService;
use Inertia\Inertia;
use Symfony\Component\HttpFoundation\Response;

final class MonitoringController
{
    public function notifications(FamilyPortalRequest $request, FamilyPortalReadService $service): Response
    {
        return $this->page($request, $service, 'notifications');
    }

    public function incidents(FamilyPortalRequest $request, FamilyPortalReadService $service): Response
    {
        return $this->page($request, $service, 'incidents');
    }

    public function gait(FamilyPortalRequest $request, FamilyPortalReadService $service): Response
    {
        return $this->page($request, $service, 'gait');
    }

    private function page(FamilyPortalRequest $request, FamilyPortalReadService $service, string $mode): Response
    {
        $response = Inertia::render('Family/Monitoring', ['mode' => $mode, ...$service->monitoring($request, $mode)])->toResponse($request);
        $response->headers->set('Cache-Control', 'private, no-store');

        return $response;
    }
}
