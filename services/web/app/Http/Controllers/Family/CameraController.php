<?php

namespace App\Http\Controllers\Family;

use App\Http\Requests\Family\FamilyPortalRequest;
use App\Services\FamilyCameraMedia;
use App\Services\FamilyPortalReadService;
use Illuminate\Http\JsonResponse;
use Inertia\Inertia;
use Inertia\Response as InertiaResponse;
use Symfony\Component\HttpFoundation\Response;

final class CameraController
{
    public function index(FamilyPortalRequest $request, FamilyPortalReadService $service): InertiaResponse|JsonResponse
    {
        $selected = $request->validated('resident_id');
        if ($request->wantsJson() && $selected !== null) {
            return response()->json($service->cctvResident($request, $selected), headers: FamilyCameraMedia::HEADERS);
        }
        $residents = $request->user()->elderlies()->orderBy('name')->orderBy('id')->get(['id', 'name']);
        $selected ??= $residents->first()?->id;
        $snapshot = $selected === null ? null : $service->cctvResident($request, $selected);

        if ($request->wantsJson()) {
            return response()->json($snapshot, headers: FamilyCameraMedia::HEADERS);
        }

        return Inertia::render('Family/Cctv', ['residents' => $residents, 'snapshot' => $snapshot]);
    }

    public function show(FamilyPortalRequest $request, string $elderly, FamilyPortalReadService $service): JsonResponse
    {
        return response()->json($service->cameraInformation($request, $elderly), headers: FamilyCameraMedia::HEADERS);
    }

    public function media(FamilyPortalRequest $request, string $elderly, string $camera, FamilyPortalReadService $service): Response
    {
        return $service->cameraMedia($request, $elderly, $camera);
    }
}
