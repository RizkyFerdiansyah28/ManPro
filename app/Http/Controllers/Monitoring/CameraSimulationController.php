<?php

namespace App\Http\Controllers\Monitoring;

use App\Models\Camera;
use App\Services\FamilyCameraMedia;
use Carbon\CarbonImmutable;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Symfony\Component\HttpFoundation\Response;

final class CameraSimulationController
{
    public function show(Camera $camera, FamilyCameraMedia $service): JsonResponse
    {
        Gate::authorize('viewMonitoring');

        return response()->json(self::metadata($camera, $service), headers: FamilyCameraMedia::HEADERS);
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

    public static function metadata(Camera $camera, FamilyCameraMedia $service, bool $preview = false): array
    {
        $room = $camera->loadMissing('room')->room;
        $active = $camera->is_active && $room?->is_active;
        $media = $active || $preview ? $service->open($camera) : null;
        $available = $media !== null;
        if ($available) {
            fclose($media['stream']);
        }
        $clock = DB::selectOne('SELECT statement_timestamp() AS as_of,
            (SELECT opened_at FROM camera_operating_periods WHERE camera_id=? AND room_id=?
                AND source_type=\'uploaded_video\' AND closed_at IS NULL AND opened_at<=statement_timestamp()
                ORDER BY opened_at DESC LIMIT 1) AS started_at', [$camera->id, $camera->room_id]);

        return [
            'kind' => 'simulation_mp4',
            'name' => $camera->name,
            'room' => $room ? ['code' => $room->code, 'name' => $room->name] : null,
            'status' => ! $active ? 'inactive' : ($available ? 'active' : 'unavailable'),
            'as_of' => CarbonImmutable::parse($clock->as_of)->utc()->toISOString(),
            'started_at' => $active && $clock->started_at ? CarbonImmutable::parse($clock->started_at)->utc()->toISOString() : null,
            'media_path' => $available ? route($preview ? 'admin.cameras.simulation.preview' : 'monitoring.cameras.simulation.media',
                ['camera' => $camera->id], absolute: false) : null,
        ];
    }

    private function serve(Request $request, Camera $camera, FamilyCameraMedia $service): Response
    {
        $media = $service->open($camera);
        abort_if($media === null, 404);

        return $service->response($request, $media);
    }
}
