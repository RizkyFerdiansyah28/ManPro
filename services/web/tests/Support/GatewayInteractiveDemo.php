<?php

declare(strict_types=1);

namespace Tests\Support;

use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\PaymentR2IntegrationIdentity as Identity;
use Throwable;

final class GatewayInteractiveDemo
{
    private const SESSION_SECONDS = 600;

    public function __construct(private readonly string $root) {}

    public function run(GatewayTestHttp $http, string $origin, callable $infer): array
    {
        $deadline = hrtime(true) + self::SESSION_SECONDS * 1_000_000_000;
        $http->assertListening();
        $ready = ['origin' => $origin, 'expires_at_utc' => gmdate(DATE_ATOM, time() + self::SESSION_SECONDS),
            'login_file' => 'gateway-login.json', 'start_file' => 'gateway-demo-start.request',
            'stop_file' => 'gateway-demo-stop.request', 'inference_result_file' => 'gateway-demo-inference.json'];
        Identity::write($this->root.'/gateway-demo-ready.json', $ready);
        $video = null;
        while (hrtime(true) < $deadline && ! $this->requested($ready['stop_file'])) {
            if ($video === null && $this->requested($ready['start_file'])) {
                if ($deadline - hrtime(true) < 85_000_000_000) {
                    $video = ['passed' => false, 'reason' => 'gateway_demo_too_close_to_session_end'];
                } else {
                    try {
                        $result = $infer();
                        $video = ['passed' => $result['candidate'] !== null && $result['cleanup'], ...$result];
                    } catch (Throwable $error) {
                        $video = ['passed' => false, 'reason' => GatewayTestProfile::reason($error)];
                    }
                }
                Identity::write($this->root.'/'.$ready['inference_result_file'], $video);
            }
            usleep(250_000);
        }

        return ['passed' => $video['passed'] ?? true, 'ready' => true, 'duration_limit_seconds' => self::SESSION_SECONDS,
            'ended_by' => $this->requested($ready['stop_file']) ? 'owner_stop' : 'expiry', 'inference_requested' => $video !== null,
            'inference' => $video];
    }

    public function runMonitoring(GatewayTestHttp $http, string $origin, callable $workVideo): array
    {
        $http->assertListening();
        $stop = 'gateway-demo-stop.request';
        $deadline = microtime(true) + self::SESSION_SECONDS;
        Identity::write($this->root.'/gateway-demo-ready.json', [
            'origin' => $origin, 'expires_at_utc' => gmdate(DATE_ATOM, (int) $deadline),
            'login_file' => 'gateway-login.json', 'stop_file' => $stop, 'start_monitoring' => 'admin_browser',
        ]);
        while (microtime(true) < $deadline && ! $this->requested($stop)) {
            $workVideo();
            usleep(500000);
        }

        return ['passed' => true, 'ready' => true, 'duration_limit_seconds' => self::SESSION_SECONDS,
            'ended_by' => $this->requested($stop) ? 'owner_stop' : 'expiry'];
    }

    private function requested(string $name): bool
    {
        $path = Runtime::path($this->root.'/'.$name);
        clearstatcache(true, $path);

        return is_file($path) && filesize($path) === 0;
    }
}
