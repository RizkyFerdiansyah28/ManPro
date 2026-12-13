<?php

declare(strict_types=1);

namespace Tests\Unit\Billing;

use App\Services\Billing\InvoiceIssuanceFailure;
use App\Services\Billing\InvoiceStagingAdmission;
use Illuminate\Config\Repository;
use Illuminate\Container\Container;
use Illuminate\Foundation\Application;
use Illuminate\Http\Request;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class InvoiceStagingAdmissionTest extends TestCase
{
    public static function requestCases(): array
    {
        return [
            'direct request' => [[], true],
            'ordinary navigation without origin' => [['HTTP_ORIGIN' => null], true],
            'remote address' => [['REMOTE_ADDR' => '192.0.2.5'], false],
            'different listener' => [['SERVER_PORT' => '443'], false],
            'public host' => [['HTTP_HOST' => 'silansia.web.id'], false],
            'cross origin' => [['HTTP_ORIGIN' => 'https://silansia.web.id'], false],
            'cross site' => [['HTTP_SEC_FETCH_SITE' => 'cross-site'], false],
            'forwarded' => [['HTTP_FORWARDED' => 'for=127.0.0.1'], false],
            'forwarded for' => [['HTTP_X_FORWARDED_FOR' => '127.0.0.1'], false],
            'forwarded host' => [['HTTP_X_FORWARDED_HOST' => '127.0.0.1:18081'], false],
            'forwarded port' => [['HTTP_X_FORWARDED_PORT' => '18081'], false],
            'forwarded prefix' => [['HTTP_X_FORWARDED_PREFIX' => '/proxy'], false],
            'forwarded protocol' => [['HTTP_X_FORWARDED_PROTO' => 'http'], false],
            'real ip' => [['HTTP_X_REAL_IP' => '127.0.0.1'], false],
        ];
    }

    #[DataProvider('requestCases')]
    public function test_only_the_direct_preview_origin_is_admitted(array $override, bool $allowed): void
    {
        $server = array_replace([
            'REMOTE_ADDR' => '127.0.0.1',
            'SERVER_PORT' => '18081',
            'HTTP_HOST' => '127.0.0.1:18081',
            'HTTP_ORIGIN' => InvoiceStagingAdmission::ORIGIN,
        ], $override);
        $request = new Request(server: array_filter($server, static fn ($value) => $value !== null));

        $this->assertSame($allowed, InvoiceStagingAdmission::allowsRequest($request));
    }

    public static function httpsCases(): array
    {
        return [
            'tls vhost' => [[], true],
            'no origin on navigation' => [['HTTP_ORIGIN' => null], true],
            'http' => [['HTTPS' => 'off'], false],
            'wrong port' => [['SERVER_PORT' => '80'], false],
            'wrong vhost' => [['SERVER_NAME' => 'example.test'], false],
            'wrong host header' => [['HTTP_HOST' => 'example.test'], false],
            'wrong origin' => [['HTTP_ORIGIN' => InvoiceStagingAdmission::ORIGIN], false],
            'cross site' => [['HTTP_SEC_FETCH_SITE' => 'cross-site'], false],
            'missing fastcgi param' => [['SILANSIA_DEMO_HTTPS_VHOST' => null], false],
            'lookalike header cannot replace fastcgi param' => [
                ['SILANSIA_DEMO_HTTPS_VHOST' => null, 'HTTP_SILANSIA_DEMO_HTTPS_VHOST' => '1'], false,
            ],
            'untrusted proxy proto' => [['HTTP_X_FORWARDED_PROTO' => 'https'], false],
            'untrusted proxy prefix' => [['HTTP_X_FORWARDED_PREFIX' => '/another-app'], false],
        ];
    }

    #[DataProvider('httpsCases')]
    public function test_https_request_requires_the_configured_vhost_metadata(array $override, bool $allowed): void
    {
        $server = array_replace([
            'REMOTE_ADDR' => '192.0.2.5',
            'HTTPS' => 'on',
            'SERVER_PORT' => '443',
            'SERVER_NAME' => 'silansia.web.id',
            'HTTP_HOST' => 'silansia.web.id',
            'HTTP_ORIGIN' => InvoiceStagingAdmission::HTTPS_ORIGIN,
            'SILANSIA_DEMO_HTTPS_VHOST' => '1',
        ], $override);
        $request = new Request(server: array_filter($server, static fn ($value) => $value !== null));

        $this->assertSame($allowed, InvoiceStagingAdmission::allowsHttpsRequest($request));
    }

    public static function rejectedSettings(): array
    {
        return [
            'public environment' => ['production', []],
            'debug enabled' => [InvoiceStagingAdmission::ENVIRONMENT, ['app.debug' => true]],
            'payment enabled' => [InvoiceStagingAdmission::ENVIRONMENT, ['payment_core.enabled' => true]],
            'payment active during install' => [InvoiceStagingAdmission::ENVIRONMENT, [
                'invoice_issuance.staging_payment_mode' => 'install', 'payment_core.enabled' => true,
            ]],
            'payment inactive in active mode' => [InvoiceStagingAdmission::ENVIRONMENT, [
                'invoice_issuance.staging_payment_mode' => 'active',
            ]],
            'payment http enabled' => [InvoiceStagingAdmission::ENVIRONMENT, ['payment_http.enabled' => true]],
            'ai enabled' => [InvoiceStagingAdmission::ENVIRONMENT, ['ai_gateway.enabled' => true]],
            'binding absent' => [InvoiceStagingAdmission::ENVIRONMENT, ['invoice_issuance.staging_database_binding' => null]],
            'https request requires secure cookies' => [InvoiceStagingAdmission::ENVIRONMENT, [
                'app.url' => InvoiceStagingAdmission::HTTPS_ORIGIN, 'session.secure' => false,
            ]],
            'https request requires host-only cookies' => [InvoiceStagingAdmission::ENVIRONMENT, [
                'app.url' => InvoiceStagingAdmission::HTTPS_ORIGIN, 'session.domain' => 'silansia.web.id',
            ]],
            'https request preserves database sessions' => [InvoiceStagingAdmission::ENVIRONMENT, [
                'app.url' => InvoiceStagingAdmission::HTTPS_ORIGIN, 'session.driver' => 'file',
            ]],
        ];
    }

    #[DataProvider('rejectedSettings')]
    public function test_unsafe_settings_never_resolve_a_database(string $environment, array $override): void
    {
        $previous = Container::getInstance();
        $app = new Application(dirname(__DIR__, 3));
        $app->detectEnvironment(static fn (): string => $environment);
        $config = new Repository;
        foreach (array_replace([
            'app.url' => InvoiceStagingAdmission::ORIGIN,
            'app.debug' => false,
            'database.default' => 'pgsql',
            'billing_development.mode' => 'disabled',
            'payment_core.enabled' => false,
            'payment_http.enabled' => false,
            'ai_gateway.enabled' => false,
            'invoice_issuance.staging_database_oid' => '12345',
            'invoice_issuance.staging_database_binding' => str_repeat('a', 64),
            'session.driver' => 'database',
            'session.secure' => true,
            'session.http_only' => true,
            'session.domain' => null,
            'session.path' => '/',
            'session.same_site' => 'lax',
        ], $override) as $key => $value) {
            $config->set($key, $value);
        }
        $app->instance('config', $config);
        try {
            $this->expectException(InvoiceIssuanceFailure::class);
            $this->expectExceptionMessage('invoice_staging_unavailable');
            (new InvoiceStagingAdmission)->target();
        } finally {
            Container::setInstance($previous);
        }
    }
}
