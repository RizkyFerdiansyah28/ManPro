<?php

namespace App\Services;

use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Illuminate\Support\Facades\DB;

final class FamilyMonitoringRead
{
    public const GAIT_BENEFITS = ['daily' => 'daily_gait_report', 'weekly' => 'weekly_gait_report', 'monthly' => 'monthly_gait_report'];

    public const INCIDENT_BENEFITS = ['notifications' => 'instant_verified_emergency', 'incidents' => 'verified_incident_summary'];

    public static function ownershipStart(object $resident): ?string
    {
        $current = $resident->entitlement_ownership->current;
        $period = count($current) === 1 ? $current[0] : null;

        return $period?->family_id === $resident->family_id ? $period->effective_from : null;
    }

    public static function sources(object $resident): array
    {
        return array_fill_keys([...array_values(self::INCIDENT_BENEFITS), ...array_values(self::GAIT_BENEFITS)],
            self::ownershipStart($resident) !== null ? true : 'needs_review');
    }

    public function incidents(object $resident, string $ownershipStart, string $mode, int $page, string $path): array
    {
        $query = DB::table('fall_incidents as f')->join('ai_detections as d', 'd.id', '=', 'f.ai_detection_id')
            ->where('f.elderly_id', $resident->id)->where('d.event_type', 'fall')
            ->whereRaw("(d.metadata #>> '{gateway,demo_family_id}' IS NULL OR (d.metadata #>> '{gateway,demo_family_id}' = ?
                AND EXISTS (SELECT 1 FROM users demo_family WHERE demo_family.id = ? AND demo_family.email LIKE '%@silansia-demo.test')))",
                [$resident->family_id, $resident->family_id])
            ->whereIn('f.status', ['acknowledged', 'resolved'])->whereNotNull('f.verified_by')
            ->where('d.occurred_at', '>=', $ownershipStart)->where('f.verified_at', '<=', $resident->as_of)
            ->whereColumn('d.occurred_at', '<=', 'f.verified_at')
            ->whereExists(fn ($actions) => $actions->selectRaw('1')->from('fall_incident_actions as a')
                ->whereColumn('a.fall_incident_id', 'f.id')->whereColumn('a.elderly_id', 'f.elderly_id')
                ->whereColumn('a.actor_id', 'f.verified_by')->whereColumn('a.acted_at', 'f.verified_at')->where('a.action', 'verify'));

        $result = $query->select(['f.id', 'f.status', 'd.occurred_at', 'f.verified_at'])
            ->selectRaw("CASE WHEN d.metadata #>> '{gateway,origin}' = 'remote_demo_video' THEN true END AS video_simulation")
            ->orderByDesc($mode === 'notifications' ? 'f.verified_at' : 'd.occurred_at')->orderByDesc('f.id')
            ->paginate(10, ['*'], 'page', $page)
            ->withPath($path)->appends(['resident_id' => $resident->id]);
        $rows = $result->toArray();
        foreach ($rows['data'] as $row) {
            if ($row->video_simulation === null) {
                unset($row->video_simulation);
            }
        }

        return array_intersect_key($rows, array_flip(['data', 'total', 'current_page', 'last_page', 'prev_page_url', 'next_page_url']));
    }

    public static function gaitWindow(string $asOf, ?string $date, string $period): array
    {
        $today = CarbonImmutable::parse($asOf)->setTimezone('Asia/Jakarta')->startOfDay();
        $selected = $date ? CarbonImmutable::parse($date, 'Asia/Jakarta')->min($today) : $today;
        [$start, $end] = match ($period) {
            'daily' => [$selected, $selected->addDay()],
            'weekly' => [$selected->startOfWeek(CarbonInterface::MONDAY), $selected->startOfWeek(CarbonInterface::MONDAY)->addWeek()],
            'monthly' => [$selected->startOfMonth(), $selected->startOfMonth()->addMonth()],
        };

        return [$start, $end, $selected->toDateString(), $today->toDateString()];
    }

    public function gait(object $resident, string $familyId, string $ownershipStart, CarbonImmutable $start, CarbonImmutable $end): array
    {
        $query = MonitoringReadService::recordContextSql()."
            SELECT gait_category AS category, count(*)::int AS total,
                count(*) FILTER (WHERE d.metadata #>> '{gateway,origin}' = 'exhibition_model')::int AS exhibition_model_total
            FROM context JOIN ai_detections d ON d.id=context.id
            WHERE identity_basis='vip_room_single_resident' AND identity_elderly_id=?
                AND context.occurred_at>=? AND context.occurred_at<? AND context.occurred_at>=? AND context.occurred_at<=?
                AND gait_category IN ('walking_normal','walking_abnormal','no_walking_detected')
                AND (d.metadata #>> '{gateway,demo_family_id}' IS NULL OR (d.metadata #>> '{gateway,demo_family_id}' = ?
                    AND EXISTS (SELECT 1 FROM users demo_family WHERE demo_family.id = ? AND demo_family.email LIKE '%@silansia-demo.test')))
            GROUP BY gait_category";

        return DB::select($query, [$resident->id, $start->utc()->toIso8601String(), $end->utc()->toIso8601String(), $ownershipStart, $resident->as_of, $familyId, $familyId]);
    }
}
