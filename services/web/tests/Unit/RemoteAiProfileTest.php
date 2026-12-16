<?php

namespace Tests\Unit;

use App\Http\Middleware\AuthenticateRemoteAiWorker;
use App\Services\RemoteAiMonitoring;
use App\Support\AiGateway\RemoteDemoGateway;
use App\Support\AiGateway\RequestSignature;
use Illuminate\Config\Repository;
use Illuminate\Container\Container;
use Illuminate\Foundation\Application;
use Illuminate\Http\Request;
use PHPUnit\Framework\TestCase;
use Symfony\Component\HttpKernel\Exception\HttpException;

final class RemoteAiProfileTest extends TestCase
{
    public function test_remote_api_is_disabled_and_signed_audiences_are_separate(): void
    {
        $previous = Container::getInstance();
        try {
            $app = new Application;
            $app->instance('env', 'testing');
            $app->instance('config', new Repository(['app' => ['url' => RemoteDemoGateway::ORIGIN]]));
            foreach ([false, true] as $enabled) {
                config(['ai_gateway.remote_demo' => $enabled]);
                self::assertFalse(RemoteDemoGateway::enabled());
                foreach (['exchange', 'artifact'] as $action) {
                    try {
                        (new AuthenticateRemoteAiWorker)->handle(
                            Request::create(RemoteDemoGateway::ORIGIN.'/api/ai/remote/v1/'.$action, 'POST'),
                            fn () => self::fail('Request di luar staging harus ditolak.'),
                        );
                    } catch (HttpException $error) {
                        self::assertSame(404, $error->getStatusCode());
                    }
                }
            }
        } finally {
            Container::setInstance($previous);
        }
        $id = 'a41d1189-df8e-4326-9a52-9a735740cbfd';
        $suffix = ['/api/ai/remote/v1/exchange', $id, $id, '1800000000', str_repeat('a', 64), '{}', str_repeat('b', 64)];
        self::assertNotSame(
            RequestSignature::sign(RemoteDemoGateway::AUDIENCE, ...$suffix),
            RequestSignature::sign(RemoteDemoGateway::CONTROL_AUDIENCE, ...$suffix),
        );
    }

    public function test_session_scope_rejects_wrong_artifact_camera_period_key_category_and_time(): void
    {
        $command = ['anchor' => 1000, 'deadline' => 1160, 'stop' => false, 'artifact_sent' => true,
            'key' => 'key', 'source' => 'source', 'camera' => 'camera', 'period' => 'period'];
        $values = ['camera_id' => 'camera', 'camera_period_id' => 'period', 'event_type' => 'fall'];
        $source = ['key_id' => 'key', 'id' => 'source'];
        self::assertTrue(RemoteAiMonitoring::allowsObservation($command, $values, $source, 1015, 1030));
        foreach ([['artifact_sent' => false], ['stop' => true], ['camera' => 'other'], ['period' => 'other'], ['key' => 'other'], ['source' => 'other']] as $change) {
            self::assertFalse(RemoteAiMonitoring::allowsObservation(array_replace($command, $change), $values, $source, 1010, 1030));
        }
        self::assertFalse(RemoteAiMonitoring::allowsObservation($command, [...$values, 'event_type' => 'gait'], $source, 1010, 1030));
        self::assertFalse(RemoteAiMonitoring::allowsObservation($command, $values, $source, 1016, 1030));
        self::assertFalse(RemoteAiMonitoring::allowsObservation($command, $values, $source, 999, 1030));
        self::assertFalse(RemoteAiMonitoring::allowsObservation($command, $values, $source, 1010, 1281));
    }

    public function test_remote_opt_in_keeps_the_standard_staging_gateway_disabled(): void
    {
        $previous = Container::getInstance();
        try {
            $app = new Application;
            $app->instance('env', 'invoice-staging');
            $app->instance('config', new Repository);
            config([
                'app.url' => RemoteDemoGateway::ORIGIN,
                'database.connections.pgsql.port' => '55481',
                'ai_operations.normalize_video' => true,
                'ai_operations.gait_delivery' => false,
                'ai_gateway.enabled' => false,
                'ai_gateway.local_development' => false,
                'ai_gateway.remote_demo' => true,
            ]);
            self::assertTrue(RemoteDemoGateway::enabled());
            self::assertFalse(RemoteDemoGateway::admits(Request::create(RemoteDemoGateway::ORIGIN)));
            config(['ai_gateway.vps_cpu' => true]);
            self::assertFalse(RemoteDemoGateway::enabled());
            config(['ai_gateway.remote_demo' => false]);
            self::assertTrue(RemoteDemoGateway::enabled());
            self::assertSame('silansia-vps-cpu-control', RemoteDemoGateway::audience(control: true));
            self::assertTrue(RemoteDemoGateway::sourceAddressAllowed(Request::create(
                RemoteDemoGateway::ORIGIN, server: ['REMOTE_ADDR' => '127.0.0.1'],
            )));
            self::assertFalse(RemoteDemoGateway::sourceAddressAllowed(Request::create(
                RemoteDemoGateway::ORIGIN, server: ['REMOTE_ADDR' => '192.0.2.1', 'HTTP_X_FORWARDED_FOR' => '127.0.0.1'],
            )));
            config(['ai_gateway.enabled' => true]);
            self::assertFalse(RemoteDemoGateway::enabled());
            config(['ai_gateway.enabled' => false, 'ai_operations.gait_delivery' => true]);
            self::assertFalse(RemoteDemoGateway::enabled());
        } finally {
            Container::setInstance($previous);
        }
    }
}
