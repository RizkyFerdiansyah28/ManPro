<?php

namespace App\Http\Controllers\Family;

use App\Http\Requests\Family\FamilyPortalRequest;
use App\Services\FamilyCameraMedia;
use App\Services\FamilyPortalReadService;
use Illuminate\Http\JsonResponse;
use Symfony\Component\HttpFoundation\Response;

final class CameraController
{
    public function show(FamilyPortalRequest $request, string $elderly, FamilyPortalReadService $service): JsonResponse
    {
        return response()->json($service->cameraInformation($request, $elderly), headers: FamilyCameraMedia::HEADERS);
    }

    public function media(FamilyPortalRequest $request, string $elderly, string $camera, FamilyPortalReadService $service): Response
    {
        return $service->cameraMedia($request, $elderly, $camera);
    }
}
