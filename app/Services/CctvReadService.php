<?php

namespace App\Services;

use App\Models\AiDetection;
use App\Models\Camera;
use App\Models\CameraOperatingPeriod;
use App\Models\Room;
use App\Models\ServiceClass;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\DB;

final class CctvReadService
{
    public function __construct(private readonly FamilyCameraMedia $media) {}

    public function page(array $filters): array
    {
        $current = Camera::query()->whereNull('archived_at');
        $summary = (clone $current)->selectRaw('count(*)::int AS total,
            count(*) FILTER (WHERE is_active)::int AS active,
            count(*) FILTER (WHERE NOT is_active)::int AS inactive')->toBase()->first();
        $openedAt = CameraOperatingPeriod::query()->select('opened_at')
            ->whereColumn('camera_id', 'cameras.id')->whereColumn('room_id', 'cameras.room_id')
            ->where('source_type', 'uploaded_video')->whereNull('closed_at')
            ->whereRaw('opened_at <= statement_timestamp()')->limit(1);
        $query = $current->select('cameras.*')->selectRaw('statement_timestamp() AS simulation_as_of')
            ->addSelect(['simulation_started_at' => $openedAt])->with('room.serviceClass:id,name');

        $search = trim($filters['search'] ?? '');
        if ($search !== '') {
            $pattern = '%'.addcslashes($search, '\\%_').'%';
            $query->where(fn ($q) => $q->where('name', 'ilike', $pattern)
                ->orWhereHas('room', fn ($room) => $room->where('name', 'ilike', $pattern)->orWhere('code', 'ilike', $pattern)));
        }
        if ($roomId = $filters['room_id'] ?? null) {
            $query->where('room_id', $roomId);
        }
        if ($classId = $filters['class_id'] ?? null) {
            $query->whereHas('room', fn ($room) => $room->where('service_class_id', $classId));
        }
        if ($status = $filters['status'] ?? null) {
            $query->where('is_active', $status === 'active');
        }
        $page = $query->orderBy('name')->orderBy('id')->paginate(6)->appends($filters)
            ->through(fn (Camera $camera) => [
                'id' => $camera->id,
                'class_name' => $camera->room->serviceClass->name,
                'simulation' => $this->simulation($camera, clock: (object) [
                    'as_of' => $camera->simulation_as_of,
                    'started_at' => $camera->simulation_started_at,
                ]),
            ]);

        return ['summary' => $summary, 'cameras' => $page];
    }

    public function simulation(Camera $camera, bool $preview = false, ?object $clock = null): array
    {
        $room = $camera->loadMissing('room')->room;
        $active = $camera->is_active && $room?->is_active;
        $clip = $active || $preview ? $this->media->open($camera) : null;
        if ($clip !== null) {
            fclose($clip['stream']);
        }
        $clock ??= DB::selectOne('SELECT statement_timestamp() AS as_of,
            (SELECT opened_at FROM camera_operating_periods WHERE camera_id=? AND room_id=?
                AND source_type=\'uploaded_video\' AND closed_at IS NULL AND opened_at<=statement_timestamp()
                ORDER BY opened_at DESC LIMIT 1) AS started_at', [$camera->id, $camera->room_id]);

        return [
            'kind' => 'simulation_mp4',
            'name' => $camera->name,
            'room' => $room ? ['code' => $room->code, 'name' => $room->name] : null,
            'status' => ! $active ? 'inactive' : ($clip !== null ? 'active' : 'unavailable'),
            'as_of' => CarbonImmutable::parse($clock->as_of)->utc()->toISOString(),
            'started_at' => $active && $clock->started_at ? CarbonImmutable::parse($clock->started_at)->utc()->toISOString() : null,
            'media_path' => $clip !== null ? route($preview ? 'admin.cameras.simulation.preview' : 'monitoring.cameras.simulation.media',
                ['camera' => $camera->id], absolute: false) : null,
        ];
    }

    public function detail(Camera $camera): array
    {
        $camera->loadMissing('room.serviceClass:id,name');
        $simulation = $this->simulation($camera);
        $events = $camera->aiDetections()
            ->leftJoin('fall_incidents as f', fn ($join) => $join->on('f.ai_detection_id', '=', 'ai_detections.id')->where('ai_detections.event_type', 'fall'))
            ->leftJoin('gait_observations as g', fn ($join) => $join->on('g.ai_detection_id', '=', 'ai_detections.id')->where('ai_detections.event_type', 'gait'))
            ->whereIn('ai_detections.event_type', ['fall', 'gait'])
            ->where('ai_detections.occurred_at', '<=', $simulation['as_of'])
            ->orderByDesc('ai_detections.occurred_at')->orderByDesc('ai_detections.id')
            ->limit(30)
            ->get(['ai_detections.id', 'ai_detections.event_type', 'ai_detections.occurred_at', 'f.id as incident_id',
                'f.status as incident_status', 'g.category as gait_category'])
            ->map(function (AiDetection $event) use ($camera) {
                $day = $event->occurred_at->setTimezone('Asia/Jakarta')->toDateString();

                return [
                    'id' => $event->id,
                    'type' => $event->event_type,
                    'occurred_at' => $event->occurred_at->utc()->toISOString(),
                    'incident_status' => $event->incident_status,
                    'gait_category' => $event->gait_category,
                    'detail_url' => $event->incident_id !== null
                        ? route('monitoring.incidents.show', ['incident' => $event->incident_id], absolute: false)
                        : route('monitoring.records', ['camera_id' => $camera->id, 'event_type' => $event->event_type,
                            'range' => 'custom', 'date_from' => $day, 'date_to' => $day], absolute: false),
                    'has_incident' => $event->incident_id !== null,
                ];
            });

        return ['camera' => ['id' => $camera->id, 'class_name' => $camera->room?->serviceClass?->name, 'simulation' => $simulation],
            'events' => $events];
    }

    public function options(): array
    {
        return [
            'rooms' => Room::whereHas('camera')->orderBy('code')->get(['id', 'code', 'name']),
            'classes' => ServiceClass::orderBy('name')->get(['id', 'name']),
        ];
    }
}
