<?php

declare(strict_types=1);

namespace App\Services\Billing;

use Illuminate\Database\Connection;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Throwable;

final class DevelopmentBillingAdmission
{
    public const ORIGIN = 'http://127.0.0.1:8000';

    /** Configuration and HTTP origin are checked before opening PDO. */
    public function target(string $mode): Connection
    {
        $app = app();
        $console = $app->runningInConsole();
        $request = $app->bound('request') ? $app->make('request') : null;
        $oid = config('billing_development.database_oid');
        $role = config('billing_development.database_role');
        if (! in_array($mode, ['install', 'active'], true)
            || config('billing_development.mode') !== $mode || ! $app->environment('local')
            || $app->configurationIsCached() || config('database.default') !== 'pgsql'
            || ! is_string($oid) || ! preg_match('/\A[1-9][0-9]{0,9}\z/', $oid)
            || ! is_string($role) || ! preg_match('/\A[A-Za-z_][A-Za-z0-9_.-]{0,62}\z/', $role)
            || ($mode === 'install' && ! $console)
            || (! $console && (! $request instanceof Request || ! self::allowsRequest($request)))) {
            $this->deny();
        }
        $this->bindingDigest();
        foreach (['PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGSERVICE', 'PGSERVICEFILE', 'PGOPTIONS'] as $override) {
            if (getenv($override) !== false) {
                $this->deny();
            }
        }
        $db = DB::connection('pgsql');
        if ($db->getDriverName() !== 'pgsql' || $db->getConfig('url') !== null
            || $db->getConfig('host') !== '127.0.0.1' || (string) $db->getConfig('port') !== '5432'
            || $db->getDatabaseName() !== 'manpro_db' || $db->getConfig('username') !== $role
            || ! empty($db->getConfig('read')) || ! empty($db->getConfig('write')) || ! empty($db->getConfig('sticky'))) {
            $this->deny();
        }
        try {
            $identity = $db->selectOne("SELECT current_database() AS name,d.oid::text AS oid,current_user AS role,
                session_user AS session_role,pg_get_userbyid(d.datdba) AS owner,host(inet_server_addr()) AS host,
                inet_server_port()::text AS port,current_setting('server_version_num')::int AS version,
                current_setting('TimeZone') AS timezone,current_setting('session_replication_role') AS replication_role
                FROM pg_database d WHERE datname=current_database()", [], false);
        } catch (Throwable) {
            $this->deny();
        }
        if (! $identity || $identity->name !== 'manpro_db' || $identity->oid !== $oid || $identity->role !== $role
            || $identity->session_role !== $role || $identity->owner !== $role || $identity->host !== '127.0.0.1'
            || $identity->port !== '5432' || $identity->version < 180000 || $identity->version >= 190000
            || $identity->replication_role !== 'origin') {
            $this->deny();
        }
        if ($mode === 'active') {
            $this->assertRegistration($db);
        }
        if ($identity->timezone !== 'UTC') {
            try {
                if ($db->transactionLevel() !== 0 || $db->getPdo()->inTransaction()
                    || ! $db->statement("SET TIME ZONE 'UTC'")
                    || $db->scalar("SELECT current_setting('TimeZone')", [], false) !== 'UTC') {
                    $this->deny();
                }
            } catch (Throwable) {
                $this->deny();
            }
        }

        return $db;
    }

    public static function allowsRequest(Request $request): bool
    {
        return $request->server->get('REMOTE_ADDR') === '127.0.0.1'
            && (string) $request->server->get('SERVER_PORT') === '8000'
            && $request->server->get('HTTP_HOST') === '127.0.0.1:8000'
            && (! $request->headers->has('Origin') || $request->headers->get('Origin') === self::ORIGIN)
            && ! $request->headers->has('Forwarded')
            && ! $request->headers->has('X-Forwarded-Host')
            && ! $request->headers->has('X-Forwarded-For')
            && ! $request->headers->has('X-Forwarded-Port')
            && ! $request->headers->has('X-Forwarded-Proto')
            && $request->headers->get('Sec-Fetch-Site') !== 'cross-site';
    }

    public function bind(Connection $db): void
    {
        $digest = $this->bindingDigest();
        try {
            if ($db->transactionLevel() === 0
                && $db->scalar("SELECT set_config('silansia.billing_development', ?, false)", [$digest], false) === $digest) {
                return;
            }
        } catch (Throwable) {
            $this->deny();
        }
        $this->deny();
    }

    private function assertRegistration(Connection $db): void
    {
        try {
            $valid = $db->scalar('SELECT count(*) FROM public.silansia_billing_development d
                JOIN pg_class c ON c.oid=\'public.silansia_billing_development\'::regclass
                WHERE d.singleton AND d.database_oid=(SELECT oid FROM pg_database WHERE datname=current_database())
                AND d.database_role=current_user AND d.binding_digest=? AND pg_get_userbyid(c.relowner)=current_user
                AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault(\'r\', c.relowner))) a
                        WHERE a.grantee<>c.relowner)', [$this->bindingDigest()], false);
        } catch (Throwable) {
            $this->deny();
        }
        if ((int) $valid !== 1) {
            $this->deny();
        }
    }

    public function bindingDigest(): string
    {
        $binding = config('billing_development.binding');
        if (! is_string($binding) || ! preg_match('/\A[0-9a-f]{64}\z/', $binding)) {
            $this->deny();
        }

        return hash('sha256', $binding);
    }

    public function audienceScope(): string
    {
        if (config('billing_development.mode') !== 'active') {
            $this->deny();
        }

        return 'silansia.local.billing.v1|'.self::ORIGIN.'|'.config('billing_development.database_oid').'|'.$this->bindingDigest();
    }

    private function deny(): never
    {
        throw new InvoiceIssuanceFailure('development_billing_unavailable');
    }
}
