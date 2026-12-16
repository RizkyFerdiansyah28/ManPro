<?php

namespace App\Console\Commands;

use App\Services\Billing\DevelopmentBillingAdmission;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Throwable;

final class CheckExhibitionDatabase extends Command
{
    protected $signature = 'silansia:exhibition-db {--database=} {--port=} {--oid=}';

    protected $description = 'Periksa identitas dan schema PostgreSQL lokal secara baca saja';

    public function handle(): int
    {
        try {
            $connection = DB::connection();
            if (! app()->environment('local') || $connection->getDriverName() !== 'pgsql'
                || $connection->getConfig('host') !== '127.0.0.1'
                || $connection->getConfig('url') || $connection->getConfig('read') || $connection->getConfig('write')
                || ($this->option('database') !== null && $connection->getDatabaseName() !== $this->option('database'))
                || ($this->option('port') !== null && (string) $connection->getConfig('port') !== $this->option('port'))
                || array_filter(['PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGSERVICE', 'PGSERVICEFILE', 'PGOPTIONS'],
                    fn ($key) => getenv($key) !== false)) {
                $this->line(json_encode(['status' => 'loopback_postgresql_required']));

                return self::FAILURE;
            }
            $identity = $connection->transaction(function () use ($connection) {
                $connection->statement('SET TRANSACTION READ ONLY');

                return $connection->selectOne(<<<'SQL'
                    SELECT host(inet_server_addr()) AS host, inet_server_port() AS port,
                      current_database() AS database, oid::text AS oid, pg_get_userbyid(datdba) AS owner,
                      current_user AS role, session_user AS session_role,
                      to_regclass('jobs') IS NOT NULL AS jobs,
                      (SELECT count(*) FROM pg_attribute
                        WHERE attrelid = to_regclass('cameras') AND NOT attisdropped
                          AND attname IN ('video_upload_id', 'video_upload_status', 'video_sha256')) = 3
                      AND (SELECT count(*) FROM pg_attribute
                        WHERE attrelid = to_regclass('camera_operating_periods') AND NOT attisdropped
                          AND attname IN ('video_artifact_reference', 'video_artifact_sha256')) = 2 AS video_schema
                    FROM pg_database WHERE datname = current_database()
                    SQL);
            });
            if ($this->option('oid') !== null && $identity?->oid !== $this->option('oid')) {
                $this->line(json_encode(['status' => 'database_oid_mismatch']));

                return self::FAILURE;
            }
            $scanner = 'disabled';
            if (config('billing_development.mode') === 'active') {
                try {
                    app(DevelopmentBillingAdmission::class)->target('active');
                    $scanner = 'admitted';
                } catch (Throwable) {
                    $scanner = 'not_admitted';
                }
            }
            $this->line(json_encode(['status' => 'verified', ...((array) $identity), 'scanner' => $scanner]));

            return self::SUCCESS;
        } catch (Throwable) {
            $this->line(json_encode(['status' => 'database_unavailable']));

            return self::FAILURE;
        }
    }
}
