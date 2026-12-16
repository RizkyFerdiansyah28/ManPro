<?php

namespace App\Support\AiGateway;

use Illuminate\Http\Request;

final class LocalDevelopmentGateway
{
    public const AUDIENCE = 'silansia-local-development';

    // Hanya kategori dari kelas dengan bukti model aktual yang dapat diaktifkan pada profil ini.
    private const VALIDATED_GAIT_CATEGORIES = [];

    public static function enabled(): bool
    {
        return app()->environment('local') && config('ai_gateway.enabled') === true
            && config('ai_gateway.local_development') === true && config('ai_gateway.audience') === self::AUDIENCE;
    }

    public static function admits(Request $request): bool
    {
        return self::enabled() && PHP_SAPI === 'cli-server' && $request->server('REMOTE_ADDR') === '127.0.0.1'
            && $request->headers->all('host') === ['127.0.0.1:8000'] && ! $request->isSecure()
            && ! array_intersect(array_keys($request->headers->all()), [
                'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-port', 'x-forwarded-proto',
                'x-forwarded-prefix', 'x-real-ip', 'via', 'origin', 'referer',
            ]);
    }

    public static function admitsSource(array $source): bool
    {
        return count($source['camera_ids']) === 1
            && ($source['event_types'] === ['fall']
                || (config('ai_operations.gait_delivery') === true && self::VALIDATED_GAIT_CATEGORIES !== []
                    && $source['event_types'] === ['fall', 'gait']
                    && SourceRegistry::uuid($source['demo_perawat_id'] ?? null)
                    && SourceRegistry::uuid($source['demo_family_id'] ?? null)));
    }

    public static function admitsGaitCategory(mixed $category): bool
    {
        return in_array($category, self::VALIDATED_GAIT_CATEGORIES, true);
    }
}
