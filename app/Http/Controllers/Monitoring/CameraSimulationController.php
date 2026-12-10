<?php

namespace App\Http\Controllers\Monitoring;

use App\Models\Camera;
use App\Services\CctvReadService;
use App\Services\FamilyCameraMedia;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;
use Symfony\Component\HttpFoundation\Response;

final class CameraSimulationController
{
    public function show(Camera $camera, CctvReadService $service): JsonResponse
    {
        Gate::authorize('viewMonitoring');
        abort_if($camera->archived_at !== null, 404);

        return response()->json($service->simulation($camera), headers: FamilyCameraMedia::HEADERS);
    }

    public function media(Request $request, Camera $camera, FamilyCameraMedia $service): Response
    {
        Gate::authorize('viewMonitoring');
        abort_unless($camera->is_active && $camera->room()->where('is_active', true)->exists(), 404);

        return $this->serve($request, $camera, $service);
    }

    public function preview(Request $request, Camera $camera, FamilyCameraMedia $service): Response
    {
        Gate::authorize('view', $camera);

        return $this->serve($request, $camera, $service);
    }

    private function serve(Request $request, Camera $camera, FamilyCameraMedia $service): Response
    {
        $media = $service->open($camera);
        abort_if($media === null, 404);

        return $service->response($request, $media);
    }
}
