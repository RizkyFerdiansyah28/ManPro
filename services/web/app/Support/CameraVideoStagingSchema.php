<?php

declare(strict_types=1);

namespace App\Support;

use Illuminate\Database\Connection;

final class CameraVideoStagingSchema
{
    public const MIGRATION = '2026_12_14_000017_add_camera_video_normalization';

    public static function matchesHistory(Connection $db, array $installed, array $expected): bool
    {
        return $installed === $expected
            || ($installed === [...$expected, self::MIGRATION] && self::hasVideoColumns($db));
    }

    public static function installed(Connection $db): bool
    {
        return $db->table('public.migrations')->where('migration', self::MIGRATION)->exists()
            && self::hasVideoColumns($db);
    }

    private static function hasVideoColumns(Connection $db): bool
    {
        return (int) $db->scalar(<<<'SQL'
            SELECT count(*) FROM information_schema.columns
            WHERE table_schema = 'public' AND is_nullable = 'YES' AND column_default IS NULL AND (
                (table_name = 'cameras' AND column_name = 'video_upload_id' AND data_type = 'uuid')
                OR (table_name = 'cameras' AND column_name = 'video_upload_status'
                    AND data_type = 'character varying' AND character_maximum_length = 12)
                OR (table_name = 'cameras' AND column_name = 'video_sha256'
                    AND data_type = 'character varying' AND character_maximum_length = 64)
                OR (table_name = 'camera_operating_periods' AND column_name = 'video_artifact_reference' AND data_type = 'text')
                OR (table_name = 'camera_operating_periods' AND column_name = 'video_artifact_sha256'
                    AND data_type = 'character varying' AND character_maximum_length = 64)
            )
            SQL) === 5;
    }
}
