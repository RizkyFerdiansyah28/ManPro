<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Models\Camera;
use App\Models\FallIncident;
use App\Services\CameraService;
use App\Support\CameraVersion;
use Illuminate\Foundation\Application;
use Illuminate\Support\Facades\DB;
use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\PaymentR2IntegrationIdentity as Identity;

final class GatewayBrowserWorkflow
{
    public function __construct(private readonly string $root, private readonly string $node,
        private readonly Application $app, private readonly PostgresTestGuard $guard) {}

    public function build(): array
    {
        $result = $this->node('build', 100);
        Identity::require($result['passed'], 'gateway_browser_build_failed');

        return $result;
    }

    public function preflight(GatewayTestHttp $http, array $fixture, array $actors): array
    {
        GatewayTestProfile::verifyServer($this->app, DB::connection(), $this->guard);
        $http->assertListening();
        Identity::write($this->root.'/gateway-browser-ready.json', $this->browserFixture($fixture, $actors));

        return $this->node('ready', 110);
    }

    public function operationalStep(string $mode, array $fixture, array $actors): array
    {
        GatewayTestProfile::verifyServer($this->app, DB::connection(), $this->guard);
        Identity::require(in_array($mode, ['ai8e-upload', 'ai8e-control'], true), 'ai_8e_browser_stage_invalid');
        Identity::write($this->root.'/'.$mode.'.json', $this->browserFixture($fixture, $actors) + [
            'demo_clips' => [$fixture['cameras']['vip']['clip'], $fixture['cameras']['shared']['clip']],
        ]);

        return $this->node($mode, 90);
    }

    public function exercise(GatewayTestHttp $http, array $fixture, array $actors, ?string $primary, ?string $falseAlarm, ?int $acknowledgedAt): array
    {
        GatewayTestProfile::verifyServer($this->app, DB::connection(), $this->guard);
        $http->assertListening();
        $pending = FallIncident::findOrFail($primary ?? $falseAlarm);
        $source = $fixture['cameras']['vip'];
        $detection = $pending->aiDetection;
        Identity::require($detection->camera_id === $source['camera_id'] && $detection->camera_period_id === $source['camera_period_id']
            && $detection->cameraPeriod->room_id === $source['room_id'], 'gateway_browser_video_identity_mismatch');
        $creation = ['incident' => $pending->created_at?->toISOString(), 'staff' => DB::table('notifications')
            ->where('fall_incident_id', $pending->id)->orderBy('created_at')->pluck('created_at')->all()];
        Identity::write($this->root.'/gateway-browser.json', $this->browserFixture($fixture, $actors) + [
            'primary' => $primary, 'false_alarm' => $falseAlarm,
            'occurred' => $detection->occurred_at->toISOString(), 'ack_epoch_ms' => $acknowledgedAt,
            ...(GatewayTestProfile::dualCamera() || GatewayTestProfile::operational() ? ['expected_staff_count' => FallIncident::where('status', 'pending')->count()] : []),
        ]);
        $result = $this->node('workflow', 235);
        $result['creation'] = $creation;
        $result['database'] = [];
        foreach (['primary' => $primary, 'false_alarm' => $falseAlarm] as $name => $id) {
            if ($id === null) {
                continue;
            }
            $incident = FallIncident::findOrFail($id);
            $row = ['id' => $incident->id, 'elderly_id' => $incident->elderly_id,
                'state' => $incident->status, 'actions' => $incident->actions()->orderBy('sequence')->pluck('action')->all(),
                'correct_identity' => $incident->elderly_id === ($name === 'primary' ? $actors['resident']->id : null),
                'correct_caregiver' => $incident->responding_caregiver_id === $actors['perawat']->id,
                'correct_verifier' => $incident->verified_by === ($name === 'primary' ? $actors['perawat']->id : null),
                'acknowledged_at' => $incident->acknowledged_at?->toISOString(),
                'verified_at' => $incident->verified_at?->toISOString(), 'resolved_at' => $incident->resolved_at?->toISOString(),
                'notifications' => DB::table('notifications')->where('fall_incident_id', $id)->count()];
            $result['database'][$name] = $row;
            $expected = $name === 'primary' ? ['acknowledge', 'verify', 'resolve'] : ['acknowledge', 'false_alarm'];
            $result['passed'] = $result['passed'] && $row['actions'] === $expected
                && $row['state'] === ($name === 'primary' ? 'resolved' : 'false_alarm')
                && $row['correct_identity'] && $row['correct_caregiver'] && $row['correct_verifier'] && $row['notifications'] === 2;
        }
        if (GatewayTestProfile::operational()) {
            $result['screenshots'] = $this->screenshots();

            return $result;
        }
        $camera = Camera::findOrFail($source['camera_id']);
        $service = $this->app->make(CameraService::class);
        $staff = $actors['admin'];
        $service->setActive($staff, $camera, CameraVersion::of($camera), false);
        $closed = $camera->operatingPeriods()->sole()->closed_at;
        $inactive = $this->node('inactive', 80);
        $service->archive($staff, $camera->fresh(), CameraVersion::of($camera->fresh()));
        $archived = $this->node('archived', 80);
        $result['camera_lifecycle'] = ['closed' => $closed?->toISOString(), 'archived' => $camera->fresh()->archived_at !== null,
            'inactive_http' => $inactive, 'archived_http' => $archived];
        $result['passed'] = $result['passed'] && $primary !== null && $closed !== null && $result['camera_lifecycle']['archived']
            && $inactive['passed'] && $archived['passed'];
        $result['screenshots'] = $this->screenshots();

        return $result;
    }

    private function browserFixture(array $fixture, array $actors): array
    {
        return ['origin' => $fixture['base_url'], 'camera' => $fixture['cameras']['vip']['camera_id'],
            'sha256' => $fixture['cameras']['vip']['cctv_sha256'],
            ...(GatewayTestProfile::dualCamera() || GatewayTestProfile::operational() ? ['second_camera' => $fixture['cameras']['shared']['camera_id'],
                'second_sha256' => $fixture['cameras']['shared']['cctv_sha256']] : []),
            'residents' => ['primary' => $actors['resident']->id, 'other' => $actors['other_resident']->id,
                'second' => $actors['second_resident']->id, 'legacy' => $actors['legacy_resident']->id]];
    }

    private function node(string $mode, int $timeout): array
    {
        $env = BillingC2Preflight::restrictedEnvironment(['TEMP' => $this->root.'/tmp', 'TMP' => $this->root.'/tmp']);
        // Chrome verifies that Playwright's temporary user-data-dir is distinct from the Windows default.
        if ($mode !== 'build') {
            foreach (['LOCALAPPDATA', 'APPDATA', 'USERPROFILE'] as $key) {
                $env[$key] = getenv($key);
            }
        }
        foreach (['ProgramFiles', 'ProgramFiles(x86)', 'ProgramData'] as $key) {
            if (($path = getenv($key)) !== false) {
                $env[$key] = $path;
            }
        }
        [$code, $output] = BillingC2Preflight::runProcess([$this->node, __DIR__.'/../Browser/gateway-workflow.mjs', $mode, $this->root],
            $this->root, $env, $timeout, 32768);
        $result = json_decode($output, true, 16, JSON_THROW_ON_ERROR);
        Identity::require(is_array($result) && isset($result['passed']) && in_array($code, [0, 1], true), 'gateway_browser_result_invalid');

        return $result;
    }

    private function screenshots(): array
    {
        $run = getenv('SILANSIA_BILLING_C2_RUN');
        $files = glob($this->root.'/browser-evidence/*.png');
        if (! $files) {
            return [];
        }
        $namePrefix = (GatewayTestProfile::operational() ? 'ai-8e-' : (GatewayTestProfile::dualCamera() ? 'ai-8d-' : 'ai-7-1-')).$run;
        $dir = GatewayTestProfile::roots()['evidence'].'/assets/'.$namePrefix;
        Runtime::canonical($dir);
        Identity::require(is_dir(dirname($dir)) && ! file_exists($dir) && mkdir($dir), 'gateway_browser_evidence_root_invalid');
        $evidence = [];
        foreach ($files as $file) {
            Runtime::path($file);
            $name = basename($file);
            Identity::require(preg_match('/\A[a-z][a-z0-9_-]+\.png\z/', $name) === 1
                && copy($file, $dir.'/'.$name), 'gateway_browser_evidence_copy_failed');
            $evidence[] = 'docs/report/assets/'.$namePrefix.'/'.$name;
        }

        return $evidence;
    }
}
