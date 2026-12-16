<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Http\Requests\Family\FamilyPortalRequest;
use App\Models\AiDetection;
use App\Models\Camera;
use App\Models\Room;
use App\Models\ServiceClass;
use App\Models\User;
use App\Services\CameraOperatingPeriodService;
use App\Services\CameraService;
use App\Services\FamilyCameraMedia;
use App\Services\FamilyPortalReadService;
use App\Services\ResidentService;
use App\Support\CameraVersion;
use App\Support\StaffNotification;
use Database\Seeders\ServiceClassSeeder;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Foundation\Application;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;
use Illuminate\Support\Str;
use Symfony\Component\Console\Output\BufferedOutput;
use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\PaymentR2IntegrationIdentity as Identity;
use Throwable;

final class GatewayTestWorkload
{
    private readonly string $root;

    private readonly array $roots;

    private string $stage = 'migration';

    public function __construct(private readonly Application $app, private readonly PostgresTestGuard $guard,
        #[\SensitiveParameter] private readonly string $password, private readonly array $cluster, private readonly ?string $node = null,
        private readonly bool $syntheticBrowser = false, private readonly bool $gatewayDemo = false)
    {
        $this->root = Runtime::root();
        $this->roots = GatewayTestProfile::roots();
    }

    public function run(): array
    {
        $http = new GatewayTestHttp($this->root);
        $id = $this->guard->identity;
        $result = ['passed' => false, 'preprovision_rejections' => 9, 'identity' => [
            'invocation' => $this->cluster['invocation'], 'cluster_system_id' => $this->cluster['system_id'],
            'cluster_pid' => $this->cluster['pid'], 'host' => $id['host'], 'port' => $id['port'],
            'server_address' => $id['address'], 'database' => $id['database'], 'oid' => $id['oid'], 'owner' => $id['owner'],
            'receipt_and_marker_verified' => true,
        ]];
        try {
            $this->app['config']->set('database.connections', ['silansia_testing' => GatewayTestProfile::connection($this->guard, $this->password)]);
            GatewayTestProfile::verifyServer($this->app, DB::connection(), $this->guard);
            $result['migrations'] = $this->migrate();
            DB::purge('silansia_testing'); // Concurrency tests own their session inventory.
            if (GatewayTestProfile::operational()) {
                $this->stage = 'ai_8e_phpunit';
                if ($this->gatewayDemo) {
                    $result['passed'] = true;
                } else {
                    $result['phpunit'] = $this->phpunit('(Ai8eOperationalTest|CameraSimulationUploadTest|AiAuthenticationTest|AiIngestionTest)');
                    $result['passed'] = $result['phpunit']['passed'];
                }
                if ($this->node !== null && $result['passed']) {
                    $result['passed'] = false;
                    $this->operationalSmoke($http, $result);
                    $result['passed'] = ($this->gatewayDemo ? $result['demo']['passed'] : $result['browser']['passed']) && $result['control_stopped'];
                }

                return $result + ['http_stopped' => true];
            }
            if (! $this->gatewayDemo) {
                $this->stage = 'phpunit';
                $result['phpunit'] = $this->phpunit();
                Identity::require($result['phpunit']['passed'], 'gateway_existing_suite_failed');
            }
            $workflow = $this->node === null ? null : new GatewayBrowserWorkflow($this->root, $this->node, $this->app, $this->guard);
            if ($workflow !== null) {
                if (! $this->gatewayDemo) {
                    $this->stage = 'workflow_regression';
                    $result['workflow_regression'] = $this->phpunit('(FamilyCameraAccessTest|CameraArchivingTest|CameraAuthorizationTest)', 'workflow');
                    Identity::require($result['workflow_regression']['passed'], 'gateway_camera_suite_failed');
                }
                $this->stage = 'browser_build';
                $result['browser_build'] = $workflow->build();
                $this->copyVideoArtifacts();
            }
            $this->stage = 'fixtures';
            GatewayTestProfile::verifyServer($this->app, DB::connection(), $this->guard);
            [$fixture, $actors] = $this->fixtures();
            Identity::write($this->root.'/gateway-private.json', $fixture);
            $this->stage = 'http';
            $result['http'] = $http->start($this->environment());
            $fixture['base_url'] = $result['http']['origin'];
            if (GatewayTestProfile::dualCamera()) {
                Identity::require($workflow !== null, 'gateway_dual_browser_required');
                $result = $this->dualCamera($http, $fixture, $actors, $workflow, $result);
            } else {
                Identity::write($this->root.'/gateway-client.json', $fixture);
            }
            if ($workflow !== null && ! GatewayTestProfile::dualCamera()) {
                $result['registered_source'] = $fixture['cameras']['vip'];
                $this->stage = 'browser_preflight';
                $result['browser_preflight'] = $workflow->preflight($http, $fixture, $actors);
                Identity::require($result['browser_preflight']['passed'], 'gateway_browser_preflight_failed');
                if ($this->gatewayDemo) {
                    $this->stage = 'interactive_demo';
                    $result['gait'] = $this->python($http, 'gait');
                    $result['gait_assertions'] = $this->assertGait($fixture, $result['gait'], $actors);
                    $result['demo'] = (new GatewayInteractiveDemo($this->root))->run($http, $fixture['base_url'], fn () => $this->python($http, 'demo-video'));
                    $result['passed'] = $result['demo']['passed'];
                } elseif (! $this->syntheticBrowser) {
                    $this->stage = 'video';
                    $result['before'] = $this->counts();
                    Identity::require($result['before'] === ['detections' => 0, 'incidents' => 0, 'gait' => 0, 'notifications' => 0], 'gateway_actual_baseline_not_empty');
                    $result['video'] = $this->python($http, 'video');
                    $result['after_video'] = $this->counts();
                    if ($result['video']['candidate'] === null) {
                        $result['reason'] = 'gateway_video_no_candidate';
                    } else {
                        $result['video_assertions'] = $this->assertFall($fixture, $result['video']['candidate'], $actors);
                        Identity::require($result['after_video'] === ['detections' => 1, 'incidents' => 1, 'gait' => 0, 'notifications' => 2],
                            'gateway_actual_video_count_mismatch');
                        $this->stage = 'browser_workflow';
                        $result['browser_primary_incident_source'] = 'actual_video';
                        $result['browser'] = $workflow->exercise($http, $fixture, $actors, $result['video_assertions']['incident_id'], null,
                            $result['video']['candidate']['acknowledged_at_epoch_ms'] ?? null);
                        $result['passed'] = $result['browser']['passed'] && $result['video']['end_to_end_observed'];
                    }
                }
            }
            if (! GatewayTestProfile::dualCamera() && ($workflow === null || $this->syntheticBrowser)) {
                $result = $this->syntheticBaseline($http, $fixture, $actors, $workflow, $result);
            }
        } catch (Throwable $error) {
            $result['passed'] = false;
            $result['failed_stage'] = $this->stage;
            $result['reason'] = GatewayTestProfile::reason($error);
            $result['failure_class'] = get_class($error);
            if (GatewayTestProfile::operational()) {
                $result['failure_location'] = basename($error->getFile()).':'.$error->getLine();
            }
        } finally {
            $result['http_stopped'] = $http->stop();
            DB::purge('silansia_testing');
        }

        return $result;
    }

    private function operationalSmoke(GatewayTestHttp $http, array &$result): void
    {
        $this->stage = 'ai_8e_build';
        $workflow = new GatewayBrowserWorkflow($this->root, $this->node, $this->app, $this->guard);
        $result['browser_build'] = $workflow->build();
        $this->copyVideoArtifacts();
        GatewayTestProfile::verifyServer($this->app, DB::connection(), $this->guard);
        [$fixture, $actors] = $this->fixtures();
        $service = $this->app->make(CameraService::class);
        $sources = [];
        $token = bin2hex(random_bytes(32));
        foreach (['vip' => 'A', 'shared' => 'B'] as $name => $slot) {
            $camera = Camera::findOrFail($fixture['cameras'][$name]['camera_id']);
            $service->setActive($actors['admin'], $camera, CameraVersion::of($camera), false);
            $credential = $this->testCredential();
            $credential['secret'] = 'dev_'.$credential['secret'];
            $fixture['credentials'][$name] = $credential;
            $sources[] = ['id' => $credential['source_id'], 'enabled' => true, 'event_types' => ['fall'],
                'camera_ids' => [$camera->id], 'credential_ref' => 'SILANSIA_AI_GATEWAY_SOURCE_LOCAL_'.$slot.'_SECRET',
                'keys' => [['id' => $credential['key_id'], 'enabled' => true, 'secret' => $credential['secret']]]];
        }
        $control = new GatewayOperationalControl($this->root, $token);
        Identity::write($this->root.'/ai-8e-control.json', ['token' => $token, 'sources' => $sources]);
        Identity::write($this->root.'/gateway-private.json', $fixture);
        $result['http'] = $http->start($this->environment());
        $fixture['base_url'] = $result['http']['origin'];
        try {
            if ($this->gatewayDemo) {
                $this->stage = 'ai_8e_interactive';
                $this->operationalDemo($http, $fixture, $actors, $control, $sources, $result);

                return;
            }
            $this->stage = 'ai_8e_upload';
            $result['upload'] = $workflow->operationalStep('ai8e-upload', $fixture, $actors);
            Identity::require($result['upload']['passed'], 'ai_8e_browser_upload_failed');
            config(['ai_operations.normalize_video' => true, 'ai_operations.verified_clips_only' => true]);
            for ($job = 0; $job < 2; $job++) {
                $this->workVideo();
            }
            foreach ($fixture['cameras'] as &$row) {
                $camera = Camera::findOrFail($row['camera_id']);
                Identity::require($camera->video_upload_status === 'ready' && $camera->video_sha256 === $row['ai_sha256'], 'ai_8e_queue_checksum_invalid');
            }
            unset($row);
            $result['video_ready'] = true;
            $this->stage = 'ai_8e_control';
            Identity::require($control->start($sources), 'ai_8e_control_start_failed');
            $this->stage = 'ai_8e_control_browser';
            $result['control'] = $workflow->operationalStep('ai8e-control', $fixture, $actors);
            Identity::require($result['control']['passed'], 'ai_8e_browser_control_failed');
            foreach ($fixture['cameras'] as &$row) {
                $period = Camera::findOrFail($row['camera_id'])->openOperatingPeriods()->sole();
                $row['camera_period_id'] = $period->id;
                $row['opened_at'] = $period->opened_at->utc()->format('Y-m-d\TH:i:s.u\Z');
                $row['closed_at'] = null;
            }
            unset($row);
            $this->stage = 'ai_8e_actual_delivery';
            $path = Runtime::path($this->root.'/ai/artifacts/state/local-development-outbox.sqlite3');
            Identity::require(is_file($path), 'ai_8e_outbox_missing');
            $outbox = new \PDO('sqlite:'.$path);
            $result['outbox'] = $outbox->query('SELECT id AS event_id, local_source_id, state, attempts, acknowledgment AS detection_id, response_status AS http, round((updated_at-created_at)*1000,1) AS outbox_ack_ms FROM events')->fetchAll(\PDO::FETCH_ASSOC);
            $outbox = null;
            $result['incidents'] = $this->dualFallAttribution($fixture, $result['outbox'], $actors);
            $actual = $result['incidents']['local-video-1'][0]['incident_id'] ?? null;
            Identity::require($actual !== null && DB::table('gait_observations')->count() === 0, 'ai_8e_actual_incident_missing');
            $this->stage = 'ai_8e_browser_workflow';
            $result['browser'] = $workflow->exercise($http, $fixture, $actors, $actual, null, null);
        } finally {
            $result['control_stopped'] = $control->stop();
        }
    }

    private function operationalDemo(GatewayTestHttp $http, array $fixture, array $actors, GatewayOperationalControl $control,
        #[\SensitiveParameter] array $sources, array &$result): void
    {
        config(['ai_operations.normalize_video' => true, 'ai_operations.verified_clips_only' => true]);
        $service = $this->app->make(CameraService::class);
        $media = $this->app->make(FamilyCameraMedia::class);
        foreach ($fixture['cameras'] as $row) {
            $camera = Camera::findOrFail($row['camera_id']);
            $clip = Runtime::path($this->root.'/ai/'.$row['clip']);
            $service->uploadSimulation($actors['admin'], $camera, CameraVersion::of($camera), new UploadedFile($clip, basename($clip), test: true), $media);
            $this->workVideo();
            $camera->refresh();
            Identity::require($camera->video_upload_status === 'ready' && $camera->video_sha256 === $row['ai_sha256'], 'ai_8e_queue_checksum_invalid');
            $service->setActive($actors['admin'], $camera, CameraVersion::of($camera), true);
        }
        Identity::require($control->start($sources), 'ai_8e_control_start_failed');
        $result['demo'] = (new GatewayInteractiveDemo($this->root))->runMonitoring($http, $fixture['base_url'], $this->workVideo(...));
    }

    private function workVideo(): void
    {
        if (! DB::table('jobs')->where('queue', 'camera-video')->exists()) {
            return;
        }
        $code = $this->app->make(Kernel::class)->call('queue:work', ['connection' => 'camera_video', '--once' => true,
            '--sleep' => 0, '--quiet' => true], new BufferedOutput);
        Identity::require($code === 0, 'ai_8e_queue_failed');
    }

    private function dualCamera(GatewayTestHttp $http, array $fixture, array $actors, GatewayBrowserWorkflow $workflow, array $result): array
    {
        $routes = [];
        $environment = [];
        $clips = [];
        foreach (['vip', 'shared'] as $index => $name) {
            $camera = $fixture['cameras'][$name];
            $credential = $fixture['credentials'][$name];
            $local = 'local-video-'.($index + 1);
            $reference = 'SILANSIA_AI_GATEWAY_SOURCE_'.($index + 1).'_SECRET';
            $environment[$reference] = $credential['secret'];
            $routes[] = ['key_id' => $credential['key_id'], 'credential_ref' => $reference,
                'video_test_anchor_utc' => $fixture['video_anchor'], 'mapping' => [
                    'source_id' => $credential['source_id'], 'local_source_id' => $local, 'source_type' => 'video',
                    'camera_id' => $camera['camera_id'], 'camera_period_id' => $camera['camera_period_id'],
                    'opened_at' => $camera['opened_at'], 'enabled' => true,
                ]];
            $clips[] = ['source_id' => $local, 'path' => $camera['clip'], 'sha256' => $camera['cctv_sha256']];
        }
        $gaitCredential = $fixture['synthetic_gait_credential'];
        $gaitMapping = array_replace($routes[0]['mapping'], ['source_id' => $gaitCredential['source_id']]);
        Identity::write($this->root.'/gateway-client.json', ['base_url' => $fixture['base_url'],
            'audience' => $fixture['audience'], 'routes' => $routes, 'clips' => $clips, 'synthetic_gait' => [
                'key_id' => $gaitCredential['key_id'], 'occurred_at' => $fixture['occurred_at'], 'mapping' => $gaitMapping,
            ]]);
        $this->stage = 'dual_synthetic';
        $result['synthetic'] = $this->python($http, 'synthetic', $environment);
        $result['synthetic_incidents'] = $this->dualFallAttribution($fixture, $result['synthetic']['events'], $actors);
        Identity::require(count($result['synthetic_incidents']) === 2
            && $result['synthetic_incidents']['local-video-1'][0]['room_id'] !== $result['synthetic_incidents']['local-video-2'][0]['room_id']
            && $this->counts() === ['detections' => 2, 'incidents' => 2, 'gait' => 0, 'notifications' => 4], 'gateway_dual_synthetic_counts_invalid');
        $this->stage = 'dual_browser_preflight';
        $result['browser_preflight'] = $workflow->preflight($http, $fixture, $actors);
        Identity::require($result['browser_preflight']['passed'], 'gateway_dual_browser_preflight_failed');
        if ($this->syntheticBrowser) {
            $this->stage = 'dual_synthetic_gait';
            $result['synthetic_gait'] = $this->dualSyntheticGait($http, $fixture, $actors);
            $this->stage = 'dual_browser_synthetic_workflow';
            $result['browser_primary_incident_source'] = 'synthetic';
            $result['browser'] = $workflow->exercise($http, $fixture, $actors, $result['synthetic_incidents']['local-video-1'][0]['incident_id'],
                $result['synthetic_incidents']['local-video-2'][0]['incident_id'], null);
            $result['passed'] = $result['browser']['passed'];

            return $result;
        }
        $this->stage = 'dual_actual_video';
        $result['video'] = $this->python($http, 'video', $environment);
        $result['video_incidents'] = $this->dualFallAttribution($fixture, $result['video']['events'], $actors);
        $count = count($result['video']['events']);
        Identity::require($this->counts() === ['detections' => 2 + $count, 'incidents' => 2 + $count,
            'gait' => 0, 'notifications' => (2 + $count) * 2], 'gateway_dual_actual_counts_invalid');
        $actualA = $result['video_incidents']['local-video-1'][0]['incident_id'] ?? null;
        if ($actualA !== null) {
            $this->stage = 'dual_synthetic_gait';
            $result['synthetic_gait'] = $this->dualSyntheticGait($http, $fixture, $actors);
            $this->stage = 'dual_browser_workflow';
            $result['browser_primary_incident_source'] = 'actual_video';
            $result['browser'] = $workflow->exercise($http, $fixture, $actors, $actualA,
                $result['synthetic_incidents']['local-video-2'][0]['incident_id'], null);
        }
        $result['passed'] = $result['video']['passed'] && ($result['browser']['passed'] ?? false);

        return $result;
    }

    private function dualSyntheticGait(GatewayTestHttp $http, array $fixture, array $actors): array
    {
        $before = $this->counts();
        $credential = $fixture['synthetic_gait_credential'];
        $row = $this->python($http, 'gait-fixture', ['SILANSIA_AI_GATEWAY_SECRET' => $credential['secret']]);
        $detection = AiDetection::where('external_event_id', 'v1:'.$credential['source_id'].':'.$row['event_id'])->sole();
        $observation = $detection->gaitObservation()->sole();
        Identity::require($detection->id === $row['detection_id'] && $observation->category === 'walking_normal'
            && $detection->camera_period_id === $fixture['cameras']['vip']['camera_period_id']
            && $observation->elderly_id === $actors['resident']->id && $observation->identity_basis === 'vip_room_single_resident'
            && $this->counts() === array_replace($before, ['detections' => $before['detections'] + 1, 'gait' => $before['gait'] + 1]),
            'gateway_dual_gait_fixture_attribution_invalid');

        return $row + ['identity_basis' => $observation->identity_basis];
    }

    private function dualFallAttribution(array $fixture, array $rows, array $actors): array
    {
        $result = [];
        foreach ($rows as $row) {
            $name = match ($row['local_source_id']) {
                'local-video-1' => 'vip', 'local-video-2' => 'shared',
                default => throw new \LogicException('gateway_dual_source_identity_invalid'),
            };
            $camera = $fixture['cameras'][$name];
            $assertion = $this->assertFall(['source_id' => $fixture['credentials'][$name]['source_id']], $row, $actors);
            $detection = AiDetection::findOrFail($assertion['detection_id']);
            Identity::require($camera['camera_id'] === $assertion['camera_id']
                && $camera['camera_period_id'] === $assertion['camera_period_id']
                && $detection->cameraPeriod->room_id === $camera['room_id'], 'gateway_dual_room_attribution_invalid');
            $result[$row['local_source_id']][] = $assertion + ['room_id' => $camera['room_id']];
        }

        return $result;
    }

    private function syntheticBaseline(GatewayTestHttp $http, array $fixture, array $actors, ?GatewayBrowserWorkflow $workflow, array &$result): array
    {
        $this->stage = 'synthetic_fall';
        $result['before'] = $this->counts();
        $result['fall'] = $this->python($http, 'fall');
        $result['after_fall'] = $this->counts();
        $result['fall_assertions'] = $this->assertFall($fixture, $result['fall'], $actors);
        Identity::require($result['after_fall'] === ['detections' => 1, 'incidents' => 1, 'gait' => 0, 'notifications' => 2],
            'gateway_fall_count_mismatch');
        $this->stage = 'idempotency';
        $result['idempotency'] = $this->python($http, 'duplicate');
        $result['after_duplicate_and_conflict'] = $this->counts();
        Identity::require($result['idempotency']['detection_id'] === $result['fall']['detection_id']
            && $result['after_duplicate_and_conflict'] === $result['after_fall'], 'gateway_duplicate_database_mismatch');
        $this->stage = 'synthetic_gait';
        $result['gait'] = $this->python($http, 'gait');
        $result['gait_assertions'] = $this->assertGait($fixture, $result['gait'], $actors);
        if ($workflow === null) {
            $result['family_entitlement'] = $this->assertFamilyAccess($actors);
        }
        $result['after_gait_and_duplicate'] = $this->counts();
        Identity::require($result['after_gait_and_duplicate'] === ['detections' => 4, 'incidents' => 1, 'gait' => 3, 'notifications' => 2],
            'gateway_gait_count_mismatch');
        $primary = null;
        if ($this->syntheticBrowser) {
            $this->stage = 'browser_synthetic_fall';
            $result['browser_synthetic_fall'] = $this->python($http, 'browser-fall');
            $primary = $this->assertFall($fixture, $result['browser_synthetic_fall'], $actors);
            Identity::require($this->counts() === ['detections' => 5, 'incidents' => 2, 'gait' => 3, 'notifications' => 4],
                'gateway_browser_synthetic_count_mismatch');
            $result['browser_synthetic_fall_assertions'] = $primary;
            $result['browser_synthetic_counts'] = $this->counts();
        } else {
            $this->stage = 'video';
            if ($workflow === null) {
                $this->copyVideoArtifacts();
            }
            $result['video'] = $this->python($http, 'video');
            $result['after_video'] = $this->counts();
            if (($result['video']['candidate'] ?? null) !== null) {
                $primary = $this->assertFall($fixture, $result['video']['candidate'], $actors);
                $result['video_assertions'] = $primary;
                Identity::require($result['after_video'] === ['detections' => 5, 'incidents' => 2, 'gait' => 3, 'notifications' => 4],
                    'gateway_video_count_mismatch');
            } else {
                $result['reason'] = 'gateway_video_no_candidate';
            }
        }
        $result['passed'] = $primary !== null;
        if ($workflow !== null) {
            $this->stage = 'browser_workflow';
            $result['browser_primary_incident_source'] = $this->syntheticBrowser ? 'synthetic' : 'actual_video';
            $result['browser'] = $workflow->exercise($http, $fixture, $actors, $primary['incident_id'] ?? null, $result['fall_assertions']['incident_id'], $result['video']['candidate']['acknowledged_at_epoch_ms'] ?? null);
            $result['passed'] = $result['passed'] && $result['browser']['passed'] && $result['workflow_regression']['passed'];
        }

        return $result;
    }

    private function migrate(): array
    {
        $manifest = GatewayTestProfile::admit();
        $names = array_keys(array_filter($manifest['migrations']));
        if ($this->node !== null) {
            $names = array_merge($names, $manifest['workflow_migrations']);
            sort($names);
        }
        Identity::require(DB::scalar("SELECT to_regclass('public.migrations') IS NULL") === true, 'gateway_database_not_fresh');
        Identity::require(getenv('SILANSIA_TEST_IDENTITY') === false, 'gateway_migration_identity_already_set');
        putenv('SILANSIA_TEST_IDENTITY='.json_encode($this->guard->identity, JSON_THROW_ON_ERROR));
        try {
            $code = $this->app->make(Kernel::class)->call('migrate', ['--database' => 'silansia_testing',
                '--path' => array_map(fn ($name) => $this->roots['web'].'/database/migrations/'.$name, $names),
                '--realpath' => true, '--force' => true, '--no-interaction' => true], new BufferedOutput);
        } finally {
            putenv('SILANSIA_TEST_IDENTITY');
        }
        $ran = DB::table('migrations')->orderBy('id')->pluck('migration')->all();
        Identity::require($code === 0 && $ran === array_map(fn ($name) => basename($name, '.php'), $names),
            'gateway_migration_records_mismatch');

        return $ran;
    }

    private function environment(): array
    {
        $id = $this->guard->identity;
        $allowed = ['APP_ENV', 'APP_DEBUG', 'APP_KEY', 'DB_CONNECTION', 'SESSION_DRIVER', 'CACHE_STORE', 'QUEUE_CONNECTION',
            'MAIL_MAILER', 'FILESYSTEM_DISK', 'FINANCIAL_OWNERSHIP_LEDGER_ENABLED', 'INVOICE_ISSUANCE_ENABLED',
            'PAYMENT_CORE_ENABLED', 'SILANSIA_P94E1_VERIFY', 'SILANSIA_RUNTIME_ROOT', 'SILANSIA_RUNTIME_OWNER', 'SILANSIA_BILLING_C2_RUN',
            'TMP', 'TEMP', 'TMPDIR', 'LARAVEL_STORAGE_PATH', 'VIEW_COMPILED_PATH', 'LOG_CHANNEL', 'PHP_INI_SCAN_DIR',
            'APP_CONFIG_CACHE', 'APP_SERVICES_CACHE', 'APP_PACKAGES_CACHE', 'APP_ROUTES_CACHE', 'APP_EVENTS_CACHE'];

        return BillingC2Preflight::restrictedEnvironment(array_intersect_key(getenv(), array_flip($allowed)) + [
            'SILANSIA_GATEWAY_PROFILE' => '1', 'SILANSIA_TEST_IDENTITY' => json_encode($id, JSON_THROW_ON_ERROR),
            'SILANSIA_TEST_DB_HOST' => $id['host'], 'SILANSIA_TEST_DB_PORT' => $id['port'], 'SILANSIA_TEST_DB_DATABASE' => $id['database'],
            'SILANSIA_TEST_DB_USERNAME' => $id['owner'], 'SILANSIA_TEST_DB_PASSWORD' => $this->password,
            'SILANSIA_TEST_DB_SSLMODE' => 'disable', 'BROADCAST_CONNECTION' => 'null',
            ...($this->node === null ? [] : ['SILANSIA_GATEWAY_BROWSER' => '1']),
        ]);
    }

    private function phpunit(string $suite = '(AiAuthenticationTest|AiPayloadValidationTest|AiIngestionTest|AiAttributionTest|AiConcurrencyTest)',
        string $report = 'gateway'): array
    {
        $junit = Runtime::path($this->root.'/'.$report.'-junit.xml');
        [$code] = BillingC2Preflight::runProcess([PHP_BINARY, 'vendor/phpunit/phpunit/phpunit', '--configuration=phpunit.pgsql.xml',
            '--filter='.$suite, '--do-not-cache-result', '--fail-on-warning', '--fail-on-risky', '--fail-on-skipped', '--fail-on-empty-test-suite',
            '--log-junit', $junit], $this->root, $this->environment(), 160, 131072, $this->roots['web']);
        $xml = is_file($junit) ? simplexml_load_file($junit, options: LIBXML_NONET) : false;
        Identity::require($xml !== false && isset($xml->testsuite), 'gateway_phpunit_report_missing');
        $totals = $xml->testsuite->attributes();
        $failed = [];
        foreach ($xml->xpath('//testcase[failure or error]') as $case) {
            $details = [];
            if (GatewayTestProfile::operational()) {
                $message = (string) ($case->failure ?? $case->error);
                preg_match('/Expected response status code \[(\d{3})\] but received (\d{3})/', $message, $status);
                preg_match('/Ai8eOperationalTest\.php:(\d+)/', $message, $line);
                $details = ['status_expected_actual' => array_slice($status, 1), 'test_line' => $line[1] ?? null];
            }
            $failed[] = [(string) $case['class'], (string) $case['name'], ...$details];
        }

        return ['passed' => $code === 0 && (int) $totals['tests'] > 0, 'exit_code' => $code,
            'tests' => (int) $totals['tests'], 'assertions' => (int) $totals['assertions'],
            'failures' => (int) $totals['failures'], 'errors' => (int) $totals['errors'], 'skipped' => (int) $totals['skipped'],
            'failed_cases' => $failed];
    }

    private function fixtures(): array
    {
        Identity::require($this->counts() === ['detections' => 0, 'incidents' => 0, 'gait' => 0, 'notifications' => 0]
            && User::query()->count() === 0, 'gateway_unexpected_fixture_inventory');
        $this->app->make(ServiceClassSeeder::class)->run();
        $accounts = [];
        $login = [];
        $roles = ['admin' => 'admin', 'perawat' => 'perawat', 'keluarga' => 'keluarga'];
        if ($this->node !== null) {
            $roles['other'] = 'keluarga';
        }
        foreach ($roles as $key => $role) {
            $login[$key] = ['email' => $key.'.'.Str::uuid().'@example.test', 'password' => bin2hex(random_bytes(16))];
            $accounts[$key] = User::factory()->create(['role' => $role, 'is_active' => true,
                'name' => 'Akun Uji '.ucfirst($key), ...$login[$key]]);
        }
        $residentData = ['name' => 'Penghuni Uji Gateway', 'birth_date' => '1950-01-01'];
        if ($this->node !== null) {
            config(['financial_ownership.enabled' => true, 'financial_ownership.cutover_reference' => 'gateway-e2e-disposable']);
            $service = $this->app->make(ResidentService::class);
            $resident = $service->create($accounts['admin'], $residentData + ['family_id' => $accounts['keluarga']->id]);
            $accounts['other_resident'] = $service->create($accounts['admin'], ['name' => 'Penghuni Kamar Bersama',
                'birth_date' => '1951-01-01', 'family_id' => $accounts['other']->id]);
            $accounts['second_resident'] = $service->create($accounts['admin'], ['name' => 'Penghuni Kedua Keluarga',
                'birth_date' => '1952-01-01', 'family_id' => $accounts['keluarga']->id]);
            $accounts['legacy_resident'] = $accounts['keluarga']->elderlies()->create(['name' => 'Penghuni Konteks Belum Lengkap', 'birth_date' => '1953-01-01']);
            Identity::write($this->root.'/gateway-login.json', $login);
        } else {
            $resident = $accounts['keluarga']->elderlies()->create($residentData);
        }
        $beforePeriod = CameraOperatingPeriodService::serverTime();
        $cameras = [];
        foreach (['vip' => ['vip', 1], 'shared' => ['class_2', 4]] as $name => [$classCode, $capacity]) {
            $class = ServiceClass::where('code', $classCode)->sole();
            $room = Room::create(['code' => 'GW-'.strtoupper($name), 'name' => $name === 'vip' ? 'Ruang Uji Gateway' : 'Ruang Uji Bersama',
                'service_class_id' => $class->id, 'capacity' => $capacity]);
            $dual = GatewayTestProfile::dualCamera() || GatewayTestProfile::operational();
            $uploaded = $this->node !== null && ($name === 'vip' || $dual);
            $cameraData = ['room_id' => $room->id, 'name' => $name === 'vip' ? 'Kamera Uji Gateway' : 'Kamera Uji Bersama',
                'source_type' => $uploaded ? 'uploaded_video' : 'webcam', 'is_active' => false];
            $service = $this->app->make(CameraService::class);
            $videoPath = $name === 'vip' ? GatewayTestProfile::COMPATIBLE_CLIP : GatewayTestProfile::SECOND_CLIP;
            if ($dual) {
                $clip = Runtime::path($this->root.'/ai/'.$videoPath);
                $camera = $service->create($accounts['admin'], $cameraData + [
                    'video' => new UploadedFile($clip, basename($videoPath), 'video/mp4', test: true),
                ]);
            } else {
                $camera = Camera::create($cameraData);
            }
            if ($uploaded) {
                $clip = Runtime::path($this->root.'/ai/'.$videoPath);
                $aiHash = hash_file('sha256', $clip);
                if (! $dual) {
                    $service->uploadSimulation($accounts['admin'], $camera, CameraVersion::of($camera->fresh()),
                        new UploadedFile($clip, basename($videoPath), 'video/mp4', test: true), $this->app->make(FamilyCameraMedia::class));
                    $camera->refresh();
                }
                $cctvHash = hash_file('sha256', Runtime::path(Storage::disk('local')->path($camera->source_reference)));
                Identity::require(is_string($aiHash) && $cctvHash === $aiHash,
                    'gateway_browser_video_hash_mismatch');
            }
            $service->setActive($accounts['admin'], $camera, CameraVersion::of($camera->fresh()), true);
            $period = $camera->operatingPeriods()->sole();
            if (! $dual) {
                $period->update(['opened_at' => $beforePeriod->subHour()]);
            }
            if ($name === 'vip') {
                $resident->stays()->create(['room_id' => $room->id, 'started_at' => $beforePeriod->subMinutes(30)->startOfSecond()]);
                $resident->serviceEnrollments()->create(['service_class_id' => $class->id, 'monthly_price' => '100000.00',
                    'started_at' => $beforePeriod->subMinutes(40)->startOfSecond()]);
            } elseif ($this->node !== null) {
                $accounts['other_resident']->serviceEnrollments()->create(['service_class_id' => $class->id, 'monthly_price' => '100000.00',
                    'started_at' => $beforePeriod->subMinutes(40)->startOfSecond()]);
                $accounts['other_resident']->stays()->create(['room_id' => $room->id, 'started_at' => $beforePeriod->subMinutes(30)->startOfSecond()]);
                $accounts['legacy_resident']->serviceEnrollments()->create(['service_class_id' => $class->id, 'monthly_price' => '100000.00',
                    'started_at' => $beforePeriod->subMinutes(40)->startOfSecond()]);
            }
            $cameras[$name] = ['camera_id' => $camera->id, 'camera_period_id' => $period->id, 'room_id' => $room->id,
                'opened_at' => $period->opened_at->utc()->format('Y-m-d\TH:i:s.u\Z'),
                'closed_at' => null, 'source_type' => $camera->source_type,
                ...($uploaded ? ['ai_sha256' => $aiHash, 'cctv_sha256' => $cctvHash, 'clip' => $videoPath] : [])];
        }
        $occurred = $this->node === null ? $beforePeriod->subMinutes(2) : CameraOperatingPeriodService::serverTime();
        if (! GatewayTestProfile::dualCamera() && ! GatewayTestProfile::operational()) {
            $shared = Camera::findOrFail($cameras['shared']['camera_id']);
            $this->app->make(CameraService::class)->setActive($accounts['admin'], $shared, CameraVersion::of($shared), false);
            $cameras['shared']['closed_at'] = $shared->operatingPeriods()->sole()->closed_at->utc()->format('Y-m-d\TH:i:s.u\Z');
        }
        $accounts['resident'] = $resident;

        return [[
            'audience' => 'silansia-test.gateway', 'source_id' => (string) Str::uuid(), 'key_id' => (string) Str::uuid(),
            'secret' => bin2hex(random_bytes(32)), 'cameras' => $cameras, 'synthetic_id' => (string) Str::uuid(),
            ...(GatewayTestProfile::dualCamera() || GatewayTestProfile::operational() ? ['credentials' => $this->dualCredentials(),
                'synthetic_gait_credential' => $this->testCredential()] : []),
            'occurred_at' => $occurred->format('Y-m-d\TH:i:s.u\Z'),
            ...($this->node === null ? [] : ['video_anchor' => $occurred->format('Y-m-d\TH:i:s.u\Z'), 'video_path' => GatewayTestProfile::COMPATIBLE_CLIP]),
        ], $accounts];
    }

    private function dualCredentials(): array
    {
        $result = [];
        foreach (['vip', 'shared'] as $name) {
            $result[$name] = $this->testCredential();
        }

        return $result;
    }

    private function testCredential(): array
    {
        return ['source_id' => (string) Str::uuid(), 'key_id' => (string) Str::uuid(), 'secret' => bin2hex(random_bytes(32))];
    }

    private function counts(): array
    {
        return ['detections' => DB::table('ai_detections')->count(), 'incidents' => DB::table('fall_incidents')->count(),
            'gait' => DB::table('gait_observations')->count(), 'notifications' => DB::table('notifications')->count()];
    }

    private function assertFall(array $fixture, array $record, array $actors): array
    {
        Identity::require($record['http'] === 201 && $record['state'] === 'delivered', 'gateway_fall_not_delivered');
        $detection = AiDetection::where('external_event_id', 'v1:'.$fixture['source_id'].':'.$record['event_id'])->sole();
        $incident = $detection->fallIncident()->sole();
        $notifications = DB::table('notifications')->where('fall_incident_id', $incident->id)->get();
        $staff = $notifications->where('type', StaffNotification::KIND)->pluck('notifiable_id')->sort()->values()->all();
        $expected = [$actors['admin']->id, $actors['perawat']->id];
        sort($expected);
        $familyCount = $notifications->where('notifiable_id', $actors['keluarga']->id)->count();
        Identity::require($detection->id === $record['detection_id'] && $incident->status === 'pending'
            && $incident->elderly_id === null && $incident->verified_at === null && $incident->verified_by === null
            && $staff === $expected && $familyCount === 0 && $notifications->count() === 2, 'gateway_fall_assertion_failed');

        return ['incident_id' => $incident->id, 'detection_id' => $detection->id, 'external_event_id' => $detection->external_event_id,
            'camera_id' => $detection->camera_id, 'camera_period_id' => $detection->camera_period_id,
            'status' => $incident->status, 'elderly_attributed' => false,
            'staff_notifications' => count($staff), 'family_notifications' => $familyCount];
    }

    private function assertGait(array $fixture, array $records, array $actors): array
    {
        Identity::require(count($records) === 3, 'gateway_gait_categories_incomplete');
        $results = [];
        foreach ($records as $row) {
            $camera = $fixture['cameras'][$row['camera']];
            $detection = AiDetection::where('external_event_id', 'v1:'.$fixture['source_id'].':'.$row['event_id'])->sole();
            $observation = $detection->gaitObservation()->sole();
            $vip = $row['camera'] === 'vip';
            Identity::require($row['http'] === 201 && $row['duplicate_http'] === 200 && $detection->id === $row['detection_id']
                && $detection->camera_period_id === $camera['camera_period_id']
                && $detection->cameraPeriod->room_id === $camera['room_id'] && $observation->category === $row['category']
                && $observation->elderly_id === ($vip ? $actors['resident']->id : null)
                && $observation->identity_basis === ($vip ? 'vip_room_single_resident' : 'unknown'), 'gateway_gait_assertion_failed');
            $results[$row['category']] = ['identity_basis' => $observation->identity_basis, 'period_closed' => $camera['closed_at'] !== null];
        }

        return $results;
    }

    private function copyVideoArtifacts(): void
    {
        foreach (GatewayTestProfile::admit()['assets'] as $relative => $sha) {
            $destination = $this->root.'/ai/'.substr($relative, strlen('services/ai-service/'));
            $folder = dirname($destination);
            Runtime::canonical($folder);
            Identity::require(is_dir($folder) || mkdir($folder, 0700, true), 'gateway_video_directory_failed');
            Identity::require(copy($this->roots['repo'].'/'.$relative, Runtime::path($destination))
                && hash_file('sha256', $destination) === $sha,
                'gateway_video_artifact_copy_failed');
        }
    }

    private function assertFamilyAccess(array $actors): array
    {
        $request = FamilyPortalRequest::create('/keluarga/gait', 'GET', ['resident_id' => $actors['resident']->id, 'period' => 'daily']);
        $request->setUserResolver(fn () => $actors['keluarga']);
        $request->setValidator(Validator::make($request->all(), ['resident_id' => 'required|uuid', 'period' => 'required|in:daily']));
        $portal = $this->app->make(FamilyPortalReadService::class);
        $gait = $portal->monitoring($request, 'gait');
        $incidents = $portal->monitoring($request, 'notifications');
        Identity::require($gait['access']['status'] === 'needs_review' && $gait['counts'] === []
            && $incidents['access']['status'] === 'needs_review' && $incidents['records'] === null,
            'gateway_family_entitlement_assertion_failed');

        return ['gait' => $gait['access']['status'], 'gait_counts_exposed' => false,
            'notifications' => $incidents['access']['status'], 'notification_records_exposed' => false];
    }

    private function python(GatewayTestHttp $http, string $mode, #[\SensitiveParameter] array $credentialEnvironment = []): array
    {
        $http->assertListening();
        $python = $this->roots['ai'].'/.venv/Scripts/python.exe';
        Runtime::canonical($python);
        Identity::require(is_file($python), 'gateway_python_env_missing');
        $env = BillingC2Preflight::restrictedEnvironment(['TMP' => $this->root.'/tmp', 'TEMP' => $this->root.'/tmp',
            'PYTHONPATH' => $this->roots['ai'].'/src', 'PYTHONNOUSERSITE' => '1', ...$credentialEnvironment]);
        $video = in_array($mode, ['video', 'demo-video'], true);
        if ($video && ($programFiles = getenv('ProgramFiles')) !== false) {
            $env['ProgramFiles'] = $programFiles;
        }
        $client = GatewayTestProfile::dualCamera() ? '/gateway-ai-8d-client.py' : '/gateway-test-client.py';
        [$code, $output] = BillingC2Preflight::runProcess([$python, '-B', __DIR__.$client, $mode, $this->root],
            $this->root, $env, $video ? 80 : 28, 131072);
        // Libraries may print diagnostic text; only the explicit safe envelope crosses this boundary.
        preg_match('/^SILANSIA_RESULT (.+)$/m', $output, $match);
        $payload = json_decode($match[1] ?? 'null', true, 16, JSON_THROW_ON_ERROR);
        Identity::require($code === 0 && is_array($payload) && ($payload['ok'] ?? null) === true,
            is_array($payload) && preg_match('/\Agateway_[a-z0-9_]+\z/', $payload['reason'] ?? '') ? $payload['reason'] : 'gateway_python_failed');

        return $payload['result'];
    }
}
