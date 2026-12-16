<?php

declare(strict_types=1);

use Illuminate\Contracts\Http\Kernel;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\GatewayTestHttp;
use Tests\Support\GatewayTestProfile;
use Tests\Support\PaymentR2IntegrationIdentity as Identity;
use Tests\Support\PostgresTestGuard;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$gate = null;
$app = null;
$probe = false;
try {
    $root = Runtime::root();
    $port = getenv('SILANSIA_GATEWAY_HTTP_PORT') ?: '';
    Identity::require(PHP_SAPI === 'cli-server' && getenv('SILANSIA_GATEWAY_PROFILE') === '1'
        && ($_SERVER['REMOTE_ADDR'] ?? '') === '127.0.0.1' && ($_SERVER['HTTP_HOST'] ?? '') === '127.0.0.1:'.$port,
        'gateway_http_origin_denied');
    $uri = $_SERVER['REQUEST_URI'] ?? '';
    $method = $_SERVER['REQUEST_METHOD'] ?? '';
    $challenge = $_SERVER['HTTP_X_SILANSIA_GATEWAY_CHALLENGE'] ?? '';
    $probe = $uri === '/__gateway_ready' && $method === 'GET' && preg_match('/\A[a-f0-9]{32}\z/', $challenge) === 1;
    $browser = getenv('SILANSIA_GATEWAY_BROWSER') === '1';
    $apiEvent = $method === 'POST' && in_array($uri, ['/api/ai/v1/fall-detections', '/api/ai/v1/gait-observations'], true);
    if (! $probe && ! $apiEvent && (! $browser || str_starts_with($uri, '/api/') || str_starts_with($uri, '/__'))) {
        http_response_code(404);

        return;
    }
    $gate = fopen(Runtime::path($root.'/gateway-http.lock'), 'r+b');
    Identity::require(is_resource($gate) && flock($gate, LOCK_EX) && ! is_file($root.'/gateway-http.stop'), 'gateway_http_stopping');
    if ($browser && $method === 'GET' && preg_match('~\A/build/assets/[A-Za-z0-9_.-]+\.(?:js|css|woff2?|svg|png|webp|jpg)\z~', $uri)
        && is_file($root.'/public'.$uri)) {
        Runtime::path($root.'/public'.$uri);

        return false;
    }
    $app = require dirname(__DIR__, 2).'/bootstrap/app.php';
    Runtime::attach($app);
    $app->usePublicPath(Runtime::path($root.'/public', true));
    $kernel = $app->make(Kernel::class);
    $kernel->bootstrap();
    GatewayTestProfile::verifyServer($app, DB::connection(), PostgresTestGuard::fromEnvironment());
    $fixture = Identity::read($root.'/gateway-private.json');
    $operational = getenv('SILANSIA_AI_8E_HTTP') === '1' && $port === '8000';
    if (isset($fixture['credentials'])) {
        Identity::require(array_keys($fixture['credentials']) === ['vip', 'shared']
            && $fixture['cameras']['vip']['camera_id'] !== $fixture['cameras']['shared']['camera_id'], 'gateway_dual_http_scope_invalid');
        $sources = [];
        foreach ($fixture['credentials'] as $name => $credential) {
            $sources[] = ['id' => $credential['source_id'], 'enabled' => true, 'event_types' => ['fall'],
                'camera_ids' => [$fixture['cameras'][$name]['camera_id']],
                'keys' => [['id' => $credential['key_id'], 'enabled' => true, 'secret' => $credential['secret']]]];
        }
        $synthetic = $fixture['synthetic_gait_credential'];
        $sources[] = ['id' => $synthetic['source_id'], 'enabled' => true, 'event_types' => ['gait'],
            'camera_ids' => [$fixture['cameras']['vip']['camera_id']],
            'keys' => [['id' => $synthetic['key_id'], 'enabled' => true, 'secret' => $synthetic['secret']]]];
    } else {
        $sources = [[
            'id' => $fixture['source_id'], 'enabled' => true, 'event_types' => ['fall', 'gait'],
            'camera_ids' => array_column($fixture['cameras'], 'camera_id'),
            'keys' => [['id' => $fixture['key_id'], 'enabled' => true, 'secret' => $fixture['secret']]],
        ]];
    }
    config(['ai_gateway.enabled' => true, 'ai_gateway.audience' => $fixture['audience'],
        'ai_gateway.sources_json' => json_encode($sources, JSON_THROW_ON_ERROR), 'cache.stores.database.connection' => 'silansia_testing',
        'queue.default' => 'sync', 'mail.default' => 'array']);
    if ($browser) {
        config(['session.driver' => 'file', 'session.cookie' => 'silansia_gateway_'.getenv('SILANSIA_BILLING_C2_RUN'),
            'app.url' => 'http://127.0.0.1:'.$port]);
    }
    Identity::require(config('app.env') === 'testing' && config('database.default') === 'silansia_testing'
        && config('queue.default') === 'sync' && config('mail.default') === 'array', 'gateway_http_transport_not_isolated');
    if ($operational) {
        // The guarded isolated connection is verified above before exercising the local HTTP profile.
        $operation = Identity::read($root.'/ai-8e-control.json');
        $app->instance('env', 'local');
        config(['ai_gateway.local_development' => true, 'ai_gateway.audience' => 'silansia-local-development',
            'ai_gateway.sources_json' => json_encode($operation['sources'], JSON_THROW_ON_ERROR),
            'ai_operations.control_token' => $operation['token'], 'ai_operations.normalize_video' => true,
            'ai_operations.verified_clips_only' => true]);
    }
    if ($probe) {
        header('Cache-Control: no-store');
        header('X-Silansia-Gateway-Identity: '.GatewayTestHttp::proof($challenge, (string) getmypid(), $port));
        echo 'OK';

        return;
    }
    $request = Request::capture();
    $response = $kernel->handle($request);
    $response->send();
    $kernel->terminate($request, $response);
} catch (Throwable $error) {
    if ($probe && is_resource($gate) && ! is_file($root.'/gateway-router-error.json')) {
        Identity::write($root.'/gateway-router-error.json', ['reason' => GatewayTestProfile::reason($error)]);
    }
    if (! headers_sent()) {
        http_response_code(503);
        header('Cache-Control: no-store');
    }
} finally {
    if ($app !== null && $app->resolved('db')) {
        $app['db']->purge('silansia_testing');
    }
    if (is_resource($gate)) {
        fclose($gate);
    }
}
