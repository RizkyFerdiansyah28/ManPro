<?php

namespace Tests\Support;

use Illuminate\Support\Facades\Storage;
use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\PaymentR2IntegrationIdentity as Identity;

final class GatewayOperationalControl
{
    private $process = null;

    public function __construct(private readonly string $root, #[\SensitiveParameter] private readonly string $token) {}

    public function start(#[\SensitiveParameter] array $sources): bool
    {
        $ai = GatewayTestProfile::roots()['ai'];
        $python = $ai.'/.venv/Scripts/python.exe';
        Runtime::canonical($python);
        Identity::require(is_file($python) && $this->portClosed(), 'ai_8e_control_port_unavailable');
        $env = BillingC2Preflight::restrictedEnvironment(['TMP' => $this->root.'/tmp', 'TEMP' => $this->root.'/tmp',
            'PYTHONPATH' => $ai.'/src', 'PYTHONNOUSERSITE' => '1', 'ProgramFiles' => getenv('ProgramFiles'),
            'SILANSIA_RUNTIME_OWNER' => getenv('SILANSIA_RUNTIME_OWNER'), 'SILANSIA_AI_LOCAL_CONTROL' => '1',
            'SILANSIA_AI_CONTROL_TOKEN' => $this->token,
            'SILANSIA_WEB_PRIVATE_ROOT' => Runtime::path(rtrim(Storage::disk('local')->path(''), '\\/'), true)]);
        foreach ($sources as $source) {
            $env[$source['credential_ref']] = $source['keys'][0]['secret'];
        }
        $output = Runtime::path($this->root.'/ai-8e-control.log');
        $this->process = proc_open([$python, '-B', __DIR__.'/gateway-ai-8e-control.py', $this->root],
            [['file', 'NUL', 'r'], ['file', $output, 'ab'], ['redirect', 1]],
            $pipes, $this->root, $env, ['bypass_shell' => true, 'create_process_group' => true]);
        Identity::require(is_resource($this->process), 'ai_8e_control_launch_failed');
        $deadline = microtime(true) + 12;
        while (microtime(true) < $deadline && proc_get_status($this->process)['running']) {
            if (($this->request('/monitoring')['state'] ?? null) === 'idle') {
                return true;
            }
            usleep(150000);
        }

        return false;
    }

    private function request(string $path, bool $post = false): ?array
    {
        $context = stream_context_create(['http' => ['method' => $post ? 'POST' : 'GET', 'timeout' => 2,
            'follow_location' => 0, 'header' => ['Authorization: Bearer '.$this->token]]]);
        $body = @file_get_contents('http://127.0.0.1:8090'.$path, context: $context);

        return $body === false ? null : json_decode($body, true, 10, JSON_THROW_ON_ERROR);
    }

    public function stop(): bool
    {
        if (! is_resource($this->process)) {
            return $this->portClosed();
        }
        if (proc_get_status($this->process)['running']) {
            $this->request('/monitoring/stop', true);
            $deadline = microtime(true) + 25;
            do {
                $status = $this->request('/monitoring');
                if (($status['busy'] ?? true) === false) {
                    $this->request('/shutdown', true);
                    break;
                }
                usleep(150000);
            } while (microtime(true) < $deadline);
        }
        $deadline = microtime(true) + 8;
        while (proc_get_status($this->process)['running'] && microtime(true) < $deadline) {
            usleep(100000);
        }
        if (proc_get_status($this->process)['running']) {
            return false;
        }
        proc_close($this->process);
        $this->process = null;

        return $this->portClosed();
    }

    private function portClosed(): bool
    {
        $stream = @stream_socket_client('tcp://127.0.0.1:8090', timeout: 1);
        if (is_resource($stream)) {
            fclose($stream);

            return false;
        }

        return true;
    }
}
