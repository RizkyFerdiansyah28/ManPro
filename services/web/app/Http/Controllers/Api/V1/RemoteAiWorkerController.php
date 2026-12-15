<?php

namespace App\Http\Controllers\Api\V1;

use App\Services\FamilyCameraMedia;
use App\Services\RemoteAiMonitoring;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\StreamedResponse;

final class RemoteAiWorkerController
{
    public function exchange(Request $request, RemoteAiMonitoring $monitor): JsonResponse
    {
        $counters = ['frames', 'fall', 'fall_candidates', 'gait', 'gait_raw_detections', 'gait_candidates', 'delivered'];
        $data = $request->validate([
            'instance' => ['required', 'uuid'],
            'event_key' => ['required', 'uuid'],
            'session' => ['present', 'nullable', 'uuid'],
            'status' => ['required', 'array:state,busy,gpu_available,temperature,error,fall_inference_active,gait_inference_enabled,gait_inference_active,sources'],
            'status.state' => ['required', 'in:idle,downloading,starting,loading_models,warming_up,running,stopping,completed,error'],
            'status.busy' => ['required', 'boolean'],
            'status.gpu_available' => ['nullable', 'boolean'],
            'status.temperature' => ['nullable', 'numeric', 'min:0', 'max:130'],
            'status.error' => ['nullable', 'string', 'max:64', 'regex:/\A[a-z_0-9]+\z/'],
            'status.fall_inference_active' => ['required', 'boolean'],
            'status.gait_inference_enabled' => ['sometimes', 'boolean'],
            'status.gait_inference_active' => ['required', 'boolean'],
            'status.sources' => ['present', 'array', 'list', 'max:1'],
            'status.sources.*' => ['array:'.implode(',', [...$counters, 'capture', 'last_delivery_age', 'delivery_error'])],
            'status.sources.*.capture' => ['required', 'in:idle,starting,running,stopped,completed,failed'],
            'status.sources.*.last_delivery_age' => ['nullable', 'numeric', 'min:0', 'max:86400'],
            'status.sources.*.delivery_error' => ['nullable', 'string', 'max:64', 'regex:/\A[a-z_0-9]+\z/'],
            ...array_combine(array_map(fn ($key) => 'status.sources.*.'.$key, $counters),
                array_fill(0, count($counters), ['required', 'integer', 'min:0', 'max:100000'])),
        ]);

        return response()->json($monitor->exchange($data), headers: FamilyCameraMedia::HEADERS);
    }

    public function artifact(Request $request, RemoteAiMonitoring $monitor): StreamedResponse
    {
        $data = $request->validate(['instance' => ['required', 'uuid'], 'session' => ['required', 'uuid']]);

        return $monitor->download($data['instance'], $data['session']);
    }
}
