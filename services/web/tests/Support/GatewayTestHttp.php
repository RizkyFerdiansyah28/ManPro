<?php

declare(strict_types=1);

namespace Tests\Support;

use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\PaymentR2IntegrationIdentity as Identity;

/** Dedicated loopback listener, proved by native PID and authenticated readiness response. */
final class GatewayTestHttp
{
    private $process = null;

    private $gate = null;

    private string $port;

    private string $pid;

    public function __construct(private readonly string $root) {}

    public function start(array $environment): array
    {
        $operational = GatewayTestProfile::operational();
        $socket = stream_socket_server('tcp://127.0.0.1:'.($operational ? '8000' : '0'));
        Identity::require(is_resource($socket), 'gateway_http_port_unavailable');
        try {
            $binding = stream_socket_get_name($socket, false);
            Identity::require(preg_match('/\A127\.0\.0\.1:([0-9]{4,5})\z/', $binding, $match) === 1
                && ($operational ? $match[1] === '8000' : ! in_array($match[1], ['8000', '5432', '5187'], true)), 'gateway_http_port_invalid');
            $this->port = $match[1];
        } finally {
            fclose($socket);
        }
        $environment['SILANSIA_GATEWAY_HTTP_PORT'] = $this->port;
        if ($operational) {
            $environment['SILANSIA_AI_8E_HTTP'] = '1';
        }
        $this->gate = fopen(Runtime::path($this->root.'/gateway-http.lock'), 'x+b');
        Identity::require(is_resource($this->gate), 'gateway_request_gate_missing');
        $this->process = proc_open([PHP_BINARY, '-S', $binding, '-t', $this->root.'/public', __DIR__.'/gateway-test-router.php'],
            [['file', 'NUL', 'r'], ['file', Runtime::path($this->root.'/storage/logs/gateway-http.stdout'), 'ab'],
                ['file', Runtime::path($this->root.'/storage/logs/gateway-http.stderr'), 'ab']],
            $pipes, $this->root, $environment, ['bypass_shell' => true, 'create_process_group' => true]);
        Identity::require(is_resource($this->process), 'gateway_http_launch_failed');
        $this->pid = (string) proc_get_status($this->process)['pid'];
        $origin = 'http://'.$binding;
        $challenge = bin2hex(random_bytes(16));
        $proof = self::proof($challenge, $this->pid, $this->port);
        $context = stream_context_create(['http' => ['follow_location' => 0, 'ignore_errors' => true,
            'timeout' => 2, 'header' => ['X-Silansia-Gateway-Challenge: '.$challenge]]]);
        $deadline = hrtime(true) + 15_000_000_000;
        do {
            Identity::require(proc_get_status($this->process)['running'], 'gateway_http_unexpected_exit');
            $headers = @get_headers($origin.'/__gateway_ready', false, $context);
            if (is_array($headers) && str_contains($headers[0], ' 200 ')
                && in_array('X-Silansia-Gateway-Identity: '.$proof, $headers, true)) {
                $this->assertListening();

                return ['origin' => $origin, 'pid' => (int) $this->pid, 'verified' => true];
            }
            if (is_file($this->root.'/gateway-router-error.json')) {
                $error = Identity::read($this->root.'/gateway-router-error.json');
                throw new \LogicException($error['reason']);
            }
            usleep(100_000);
        } while (hrtime(true) < $deadline);
        throw new \LogicException('gateway_http_readiness_timeout');
    }

    public static function proof(string $nonce, string $pid, string $port): string
    {
        return hash_hmac('sha256', $nonce.'|'.$pid.'|'.$port, getenv('SILANSIA_RUNTIME_OWNER'));
    }

    private function listenerFacts(): string
    {
        $netstat = BillingC2Cluster::windowsPath(getenv('SystemRoot').'\\System32\\netstat.exe');
        [$code, $rows] = BillingC2Preflight::runProcess([$netstat, '-ano'], $this->root,
            BillingC2Preflight::restrictedEnvironment([]), 10, 1_048_576);
        Identity::require($code === 0, 'gateway_http_listener_unverified');

        return $rows;
    }

    public function assertListening(): void
    {
        Identity::require(is_resource($this->process) && proc_get_status($this->process)['running'], 'gateway_http_not_running');
        BillingC2Cluster::assertListenerFacts($this->listenerFacts(), $this->port, $this->pid);
    }

    public function stop(): bool
    {
        if (! is_resource($this->process)) {
            if (is_resource($this->gate)) {
                fclose($this->gate);
            }

            return true;
        }
        Identity::writeNew(Runtime::path($this->root.'/gateway-http.stop'), 'stop');
        $deadline = hrtime(true) + 15_000_000_000;
        while (! flock($this->gate, LOCK_EX | LOCK_NB)) {
            Identity::require(hrtime(true) < $deadline, 'gateway_http_request_exit_unconfirmed');
            usleep(50_000);
        }
        try {
            if (proc_get_status($this->process)['running']) {
                Identity::require(proc_terminate($this->process), 'gateway_http_stop_failed');
                $deadline = hrtime(true) + 5_000_000_000;
                while (proc_get_status($this->process)['running'] && hrtime(true) < $deadline) {
                    usleep(50_000);
                }
                Identity::require(! proc_get_status($this->process)['running'], 'gateway_http_exit_unconfirmed');
            }
            proc_close($this->process);
            $this->process = null;
            BillingC2Cluster::assertAbsentListenerFacts($this->listenerFacts(), $this->port, $this->pid);

            return true;
        } finally {
            fclose($this->gate);
        }
    }
}
