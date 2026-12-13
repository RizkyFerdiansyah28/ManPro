<?php

declare(strict_types=1);

namespace App\Services\Billing;

use Illuminate\Database\Connection;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Throwable;

final class InvoiceStagingAdmission
{
    public const ENVIRONMENT = 'invoice-staging';

    public const ORIGIN = 'http://127.0.0.1:18081';

    public const HTTPS_ORIGIN = 'https://silansia.web.id';

    private const DATABASE = 'silansia_invoice_stage';

    private const ROLE = 'silansia_invoice_stage_app';

    public function target(): Connection
    {
        $app = app();
        $oid = config('invoice_issuance.staging_database_oid');
        $binding = config('invoice_issuance.staging_database_binding');
        $paymentMode = config('invoice_issuance.staging_payment_mode', 'disabled');
        $origin = config('app.url');
        if (! $app->environment(self::ENVIRONMENT) || $app->configurationIsCached()
            || config('app.debug') !== false || ! in_array($origin, [self::ORIGIN, self::HTTPS_ORIGIN], true)
            || ($origin === self::HTTPS_ORIGIN && ! self::hasSecureSession())
            || config('database.default') !== 'pgsql' || config('billing_development.mode') !== 'disabled'
            || ! in_array($paymentMode, ['disabled', 'install', 'active'], true)
            || ($paymentMode === 'install' && ! $app->runningInConsole())
            || config('payment_core.enabled') !== ($paymentMode === 'active') || config('payment_http.enabled') !== false
            || config('ai_gateway.enabled') !== false
            || ! is_string($oid) || ! preg_match('/\A[1-9][0-9]{0,9}\z/', $oid)
            || ! is_string($binding) || ! preg_match('/\A[a-f0-9]{64}\z/', $binding)) {
            $this->deny();
        }
        if (! $app->runningInConsole() && ! self::allowsTransport($app['request'])) {
            $this->deny();
        }

        $db = DB::connection('pgsql');
        $port = (string) $db->getConfig('port');
        if ($db->getDriverName() !== 'pgsql' || $db->getConfig('url') !== null
            || $db->getConfig('host') !== '127.0.0.1' || ! ctype_digit($port)
            || (int) $port < 1024 || (int) $port > 65535 || (int) $port === 5432
            || $db->getDatabaseName() !== self::DATABASE || $db->getConfig('username') !== self::ROLE
            || ! empty($db->getConfig('read')) || ! empty($db->getConfig('write'))) {
            $this->deny();
        }

        try {
            $identity = $db->selectOne(<<<'SQL'
                SELECT d.oid::text AS oid, d.datname AS database, current_user AS role, session_user AS session_role,
                    pg_catalog.pg_get_userbyid(d.datdba) AS owner,
                    pg_catalog.shobj_description(d.oid, 'pg_database') AS binding,
                    pg_catalog.host(pg_catalog.inet_server_addr()) AS host,
                    pg_catalog.inet_server_port()::text AS port,
                    pg_catalog.current_setting('server_version_num')::int AS version,
                    pg_catalog.current_setting('session_replication_role') AS replication_role,
                    NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
                        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid) AS restricted
                FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles r ON r.rolname=current_user
                WHERE d.datname=current_database()
                SQL, [], false);
        } catch (Throwable) {
            $this->deny();
        }
        if (! $identity || $identity->oid !== $oid || $identity->database !== self::DATABASE
            || $identity->role !== self::ROLE || $identity->session_role !== self::ROLE || $identity->owner !== self::ROLE
            || ! hash_equals('silansia-invoice-staging:'.$binding, (string) $identity->binding)
            || $identity->host !== '127.0.0.1' || $identity->port !== $port
            || $identity->version < 180000 || $identity->version >= 190000
            || $identity->replication_role !== 'origin' || $identity->restricted !== true) {
            $this->deny();
        }

        return $db;
    }

    public static function paymentsActive(): bool
    {
        return app()->environment(self::ENVIRONMENT) && config('invoice_issuance.staging_payment_mode') === 'active';
    }

    public static function scannerBinding(): string
    {
        return hash('sha256', "silansia.proof.authority.invoice-staging.v1\n".config('invoice_issuance.staging_database_oid')
            ."\nsilansia-invoice-staging:".config('invoice_issuance.staging_database_binding'));
    }

    public function bindScanner(): Connection
    {
        $db = $this->target();
        $binding = self::scannerBinding();
        if (! self::paymentsActive() || $db->transactionLevel() !== 0
            || $db->scalar("SELECT set_config('silansia.invoice_staging', ?, false)", [$binding], false) !== $binding) {
            $this->deny();
        }

        return $db;
    }

    public static function allowsRequest(Request $request): bool
    {
        return $request->server->get('REMOTE_ADDR') === '127.0.0.1'
            && (string) $request->server->get('SERVER_PORT') === '18081'
            && $request->server->get('HTTP_HOST') === '127.0.0.1:18081'
            && self::sameOrigin($request, self::ORIGIN);
    }

    public static function allowsHttpsRequest(Request $request): bool
    {
        return $request->server->get('HTTPS') === 'on'
            && (string) $request->server->get('SERVER_PORT') === '443'
            && $request->server->get('SERVER_NAME') === 'silansia.web.id'
            && $request->server->get('HTTP_HOST') === 'silansia.web.id'
            && $request->server->get('SILANSIA_DEMO_HTTPS_VHOST') === '1'
            && self::sameOrigin($request, self::HTTPS_ORIGIN);
    }

    public static function allowsTransport(Request $request): bool
    {
        return match (config('app.url')) {
            self::ORIGIN => PHP_SAPI === 'cli-server' && self::allowsRequest($request),
            self::HTTPS_ORIGIN => PHP_SAPI === 'fpm-fcgi' && getenv('SILANSIA_DEMO_FPM_POOL', true) === '1'
                && self::allowsHttpsRequest($request),
            default => false,
        };
    }

    private static function sameOrigin(Request $request, string $origin): bool
    {
        return (! $request->headers->has('Origin') || $request->headers->get('Origin') === $origin)
            && ! $request->headers->has('Forwarded')
            && ! $request->headers->has('X-Forwarded-For')
            && ! $request->headers->has('X-Forwarded-Host')
            && ! $request->headers->has('X-Forwarded-Port')
            && ! $request->headers->has('X-Forwarded-Prefix')
            && ! $request->headers->has('X-Forwarded-Proto')
            && ! $request->headers->has('X-Real-IP')
            && $request->headers->get('Sec-Fetch-Site') !== 'cross-site';
    }

    private static function hasSecureSession(): bool
    {
        return config('session.driver') === 'database' && config('session.secure') === true
            && config('session.http_only') === true && config('session.domain') === null
            && config('session.path') === '/' && in_array(config('session.same_site'), ['lax', 'strict'], true);
    }

    private function deny(): never
    {
        throw new InvoiceIssuanceFailure('invoice_staging_unavailable');
    }
}
