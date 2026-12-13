<?php

declare(strict_types=1);

namespace Tests\Unit\Billing;

use App\Services\Billing\AcademicProofScanner;
use App\Services\Billing\DevelopmentBillingAdmission;
use App\Services\Billing\InvoiceIssuanceFailure;
use App\Services\Billing\PaymentFailure;
use App\Support\Billing\PaymentCommandContext;
use Illuminate\Config\Repository;
use Illuminate\Container\Container;
use Illuminate\Encryption\Encrypter;
use Illuminate\Foundation\Application;
use Illuminate\Http\Request;
use Illuminate\Session\ArraySessionHandler;
use Illuminate\Session\Store;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Str;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class DevelopmentBillingAdmissionTest extends TestCase
{
    public static function requestCases(): array
    {
        return [
            'loopback' => [[], true],
            'cross-origin' => [['HTTP_ORIGIN' => 'http://127.0.0.1:8046'], false],
            'cross-site' => [['HTTP_SEC_FETCH_SITE' => 'cross-site'], false],
            'unexpected host port' => [['HTTP_HOST' => '127.0.0.1:8046'], false],
            'different listener' => [['SERVER_PORT' => '8046'], false],
            'remote client' => [['REMOTE_ADDR' => '192.0.2.7'], false],
            'forwarded client' => [['HTTP_X_FORWARDED_FOR' => '127.0.0.1'], false],
            'forwarded alias' => [['HTTP_X_FORWARDED_HOST' => '127.0.0.1:8000'], false],
            'forwarded header' => [['HTTP_FORWARDED' => 'for=127.0.0.1'], false],
        ];
    }

    #[DataProvider('requestCases')]
    public function test_only_direct_same_origin_loopback_admits_http(array $override, bool $allowed): void
    {
        $request = new Request(server: [
            ...[
                'REMOTE_ADDR' => '127.0.0.1',
                'SERVER_PORT' => '8000',
                'HTTP_HOST' => '127.0.0.1:8000',
                'HTTP_ORIGIN' => DevelopmentBillingAdmission::ORIGIN,
            ],
            ...$override,
        ]);

        $this->assertSame($allowed, DevelopmentBillingAdmission::allowsRequest($request));
    }

    public static function rejectedConfigurations(): array
    {
        return [
            'disabled' => ['local', 'disabled', 'active', 'pgsql'],
            'install cannot serve billing' => ['local', 'install', 'active', 'pgsql'],
            'active cannot migrate' => ['local', 'active', 'install', 'pgsql'],
            'wrong connection' => ['local', 'active', 'active', 'silansia_testing'],
            'production' => ['production', 'active', 'active', 'pgsql'],
            'owned testing' => ['testing', 'install', 'install', 'pgsql'],
        ];
    }

    #[DataProvider('rejectedConfigurations')]
    public function test_configuration_denies_before_resolving_database(string $env, string $mode, string $action, string $connection): void
    {
        $previous = Container::getInstance();
        $app = new Application(dirname(__DIR__, 3));
        $app->detectEnvironment(static fn (): string => $env);
        $app->instance('config', new Repository([
            'database' => ['default' => $connection],
            'billing_development' => ['mode' => $mode, 'database_oid' => '1', 'database_role' => 'local_owner'],
        ]));
        try {
            $this->expectException(InvoiceIssuanceFailure::class);
            $this->expectExceptionMessage('development_billing_unavailable');
            (new DevelopmentBillingAdmission)->target($action);
        } finally {
            Container::setInstance($previous);
        }
    }

    public function test_academic_intake_recognizes_only_exact_fixture_bytes(): void
    {
        foreach (['clean', 'infected', 'unknown'] as $name) {
            $bytes = AcademicProofScanner::fixtureBytes($name);
            $this->assertTrue(AcademicProofScanner::recognizes($bytes));
            $this->assertFalse(AcademicProofScanner::recognizes($bytes."\0"));
        }
        $this->assertFalse(AcademicProofScanner::recognizes(''));
    }

    public function test_hold_wait_includes_the_last_second_of_command_validity(): void
    {
        $this->assertSame(301, PaymentCommandContext::remainingHoldSeconds(1000, 1000));
        $this->assertSame(1, PaymentCommandContext::remainingHoldSeconds(1000, 1300));
        $this->assertSame(0, PaymentCommandContext::remainingHoldSeconds(1000, 1301));
    }

    public function test_hold_observation_cannot_authorize_payment_and_is_bound_to_invoice_revision_actor_and_session(): void
    {
        $previous = Container::getInstance();
        $previousFacade = Crypt::getFacadeApplication();
        $app = new Application(dirname(__DIR__, 3));
        $app->detectEnvironment(static fn () => 'testing');
        $app->instance('config', new Repository(['app' => ['key' => str_repeat('k', 32)]]));
        $app->instance('encrypter', new Encrypter(str_repeat('k', 32), 'AES-256-CBC'));
        Crypt::setFacadeApplication($app);
        Crypt::clearResolvedInstance('encrypter');
        try {
            $actor = (string) Str::uuid();
            $invoice = (string) Str::uuid();
            $revision = (string) Str::uuid();
            $request = new Request;
            $request->setUserResolver(static fn () => (object) ['id' => $actor]);
            $session = new Store('billing-unit', new ArraySessionHandler(2));
            $request->setLaravelSession($session);
            $contexts = new PaymentCommandContext;
            $token = $contexts->beginHoldInspection($request, $invoice, $revision);
            $this->assertGreaterThan(0, $contexts->checkHoldInspection($request, $token, $invoice, $revision));
            $wrongActor = clone $request;
            $wrongActor->setUserResolver(static fn () => (object) ['id' => (string) Str::uuid()]);
            $wrongSession = clone $request;
            $wrongSession->setLaravelSession(new Store('billing-unit', new ArraySessionHandler(2)));
            foreach ([
                fn () => $contexts->read($request, $token, 'command'),
                fn () => $contexts->checkHoldInspection($request, $token, $revision, $revision),
                fn () => $contexts->checkHoldInspection($request, $token, $invoice, $invoice),
                fn () => $contexts->checkHoldInspection($wrongActor, $token, $invoice, $revision),
                fn () => $contexts->checkHoldInspection($wrongSession, $token, $invoice, $revision),
            ] as $check) {
                try {
                    $check();
                    $this->fail('Hold observation was accepted outside its original scope.');
                } catch (PaymentFailure $failure) {
                    $this->assertSame('context_invalid', $failure->kind);
                }
            }
        } finally {
            Crypt::clearResolvedInstance('encrypter');
            Crypt::setFacadeApplication($previousFacade);
            Container::setInstance($previous);
        }
    }
}
