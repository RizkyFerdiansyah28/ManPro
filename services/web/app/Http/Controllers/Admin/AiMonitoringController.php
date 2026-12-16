<?php

namespace App\Http\Controllers\Admin;

use App\Services\AiMonitoringControl;
use App\Services\FamilyCameraMedia;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;

final class AiMonitoringController
{
    public function status(AiMonitoringControl $control): JsonResponse
    {
        Gate::authorize('viewMonitoring');

        return response()->json(['runtime' => $control->status(), 'cameras' => $control->options()], headers: FamilyCameraMedia::HEADERS);
    }

    public function start(Request $request, AiMonitoringControl $control, FamilyCameraMedia $media): JsonResponse
    {
        Gate::authorize('viewMonitoring');
        $data = $request->validate(['camera_ids' => ['required', 'array', 'list', 'min:1', 'max:2'],
            'camera_ids.*' => ['required', 'uuid', 'distinct'], 'profile' => ['sometimes', 'in:balanced,eco']]);

        return response()->json(['runtime' => $control->start($data['camera_ids'], $media, $data['profile'] ?? 'balanced')], headers: FamilyCameraMedia::HEADERS);
    }

    public function stop(AiMonitoringControl $control): JsonResponse
    {
        Gate::authorize('viewMonitoring');

        return response()->json(['runtime' => $control->stop()], headers: FamilyCameraMedia::HEADERS);
    }
}
