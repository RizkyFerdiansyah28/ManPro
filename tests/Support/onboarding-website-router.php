<?php

declare(strict_types=1);

use App\Services\Billing\InvoiceSchemaContract;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Http\Request;
use Tests\Support\BillingC2Preflight;
use Tests\Support\BillingOnboardingWebsite;
use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\PaymentR2IntegrationIdentity as Identity;
use Tests\Support\PostgresTestGuard;

require_once dirname(__DIR__, 2).'/vendor/autoload.php';

$gate = null;
$step = 'http_admission';
$health = false;
$nonce = $_SERVER['HTTP_X_SILANSIA_WEBSITE_NONCE'] ?? '';
try {
    Identity::require(PHP_SAPI === 'cli-server' && ($_SERVER['REMOTE_ADDR'] ?? null) === '127.0.0.1', 'website_loopback_required');
    $root = Runtime::root();
    $claim = Identity::read($root.'/website-claim.json');
    $mac = $claim['mac'] ?? '';
    unset($claim['mac']);
    Identity::require($claim['mode'] === 'interactive-onboarding' && $claim['root'] === $root
        && hash_equals(hash_hmac('sha256', json_encode($claim, JSON_THROW_ON_ERROR), getenv('SILANSIA_RUNTIME_OWNER')), $mac)
        && ($_SERVER['HTTP_HOST'] ?? null) === '127.0.0.1:'.$claim['web_port'], 'website_request_origin_denied');
    $origin = 'http://127.0.0.1:'.$claim['web_port'];
    $uri = $_SERVER['REQUEST_URI'] ?? '';
    $method = $_SERVER['REQUEST_METHOD'] ?? '';
    $health = $uri === '/__silansia_onboarding_ready' && $method === 'GET' && preg_match('/\A[a-f0-9]{32}\z/', $nonce) === 1;
    $path = parse_url($uri, PHP_URL_PATH);
    Identity::require(is_string($path) && str_starts_with($path, '/') && ! str_starts_with($path, '//')
        && (! isset($_SERVER['HTTP_ORIGIN']) || $_SERVER['HTTP_ORIGIN'] === $origin), 'website_request_origin_denied');
    $gate = fopen(Runtime::path($root.'/website-requests.lock'), 'r+b');
    Identity::require(is_resource($gate) && flock($gate, LOCK_EX) && ! file_exists($root.'/website-stop'), 'website_stopping');

    if (str_starts_with($path, '/build/')) {
        Identity::require(in_array($method, ['GET', 'HEAD'], true)
            && preg_match('#\A/build/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_.-]+\.(?:js|css|woff2?|svg|png|jpg|webp|ico)\z#', $path) === 1, 'website_asset_denied');
        $file = Runtime::path($root.'/public'.$path);
        Identity::require(is_file($file) && ! is_link($file), 'website_asset_missing');
        $mime = match (pathinfo($path, PATHINFO_EXTENSION)) {
            'js' => 'text/javascript', 'css' => 'text/css', 'woff2' => 'font/woff2', 'woff' => 'font/woff',
            'svg' => 'image/svg+xml', 'png' => 'image/png', 'jpg' => 'image/jpeg', 'webp' => 'image/webp', 'ico' => 'image/x-icon',
        };
        header('Content-Type: '.$mime);
        header('X-Content-Type-Options: nosniff');
        if ($method === 'GET') {
            readfile($file);
        }

        return;
    }

    $step = 'http_framework';
    $app = BillingC2Preflight::verifyFramework(dirname(__DIR__, 2), reuseOwnedManifests: true);
    Identity::require(! $app->runningInConsole(), 'website_native_http_required');
    $step = 'http_database';
    BillingOnboardingWebsite::configure($app, PostgresTestGuard::fromEnvironment(), getenv('SILANSIA_WEBSITE_DATABASE_SECRET') ?: '');
    if ($health) {
        $step = 'http_financial_schema';
        $app->make(InvoiceSchemaContract::class)->assertOnboardingReady();
        header('Cache-Control: no-store');
        header('X-Silansia-Website-Identity: '.hash_hmac('sha256', $nonce.'|'.getmypid().'|'.$origin, getenv('SILANSIA_RUNTIME_OWNER')));
        echo 'OK';

        return;
    }
    $kernel = $app->make(Kernel::class);
    $request = Request::capture();
    $response = $kernel->handle($request);
    $response->headers->set('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
        ."img-src 'self' blob: data:; font-src 'self'; connect-src 'self' blob:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
    $response->headers->set('Cache-Control', 'no-store, private');
    $response->send();
    $kernel->terminate($request, $response);
} catch (Throwable $error) {
    if ($health && is_resource($gate) && ! is_file($root.'/website-http-error.json')) {
        Identity::write($root.'/website-http-error.json', ['step' => $step, 'reason' => BillingOnboardingWebsite::reason($error)]);
    }
    if (! headers_sent()) {
        http_response_code(503);
        header('Cache-Control: no-store');
        echo 'Website demo belum siap atau sedang dihentikan.';
    }
} finally {
    if (isset($app) && $app->resolved('db')) {
        $app['db']->purge('silansia_testing');
    }
    if (is_resource($gate)) {
        fclose($gate);
    }
}
