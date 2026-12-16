<?php

namespace Tests\Feature\Cameras;

use App\Models\Camera;
use App\Support\AiGateway\LocalDevelopmentGateway;
use Illuminate\Http\Client\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;
use Tests\Support\CameraFeatureTestCase;
use Tests\Support\GatewayTestProfile;

final class Ai8eOperationalTest extends CameraFeatureTestCase
{
    public function test_worker_publishes_verified_clip_and_keeps_it_after_a_failed_replacement(): void
    {
        config(['ai_operations.normalize_video' => true, 'ai_operations.verified_clips_only' => true]);
        $path = dirname(__DIR__, 4).'/ai-service/'.GatewayTestProfile::COMPATIBLE_CLIP;
        $file = new UploadedFile($path, 'demo.mp4', test: true);
        $room = $this->room($this->vip);
        $this->post('/admin/cameras', $this->cameraPayload($room, ['source_type' => 'uploaded_video', 'video' => $file]))
            ->assertSessionHasNoErrors();
        $camera = $room->camera()->sole();
        $this->assertSame('uploaded', $camera->video_upload_status);
        $this->assertNull($camera->source_reference);
        $this->post('/admin/cameras/'.$camera->id.'/activate', $this->statusPayload($camera))->assertSessionHasErrors('camera');
        $this->workVideo();
        $camera->refresh();
        $this->assertSame('ready', $camera->video_upload_status);
        $this->assertSame(hash_file('sha256', $path), $camera->video_sha256);
        $url = '/admin/cameras/'.$camera->id;
        $this->assertSame(file_get_contents($path), $this->get($url.'/simulation/preview')->assertOk()->streamedContent());
        $this->post($url.'/activate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $firstPeriod = $camera->openOperatingPeriods()->sole()->id;
        $this->post($url.'/simulation', [...$this->statusPayload($camera), 'video' => $file])->assertSessionHasErrors('video');
        $this->post($url.'/deactivate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $oldReference = $camera->fresh()->source_reference;
        $this->post($url.'/simulation', [...$this->statusPayload($camera), 'video' => UploadedFile::fake()->createWithContent('bad.mp4', str_repeat('x', 64))])
            ->assertSessionHasNoErrors();
        $this->workVideo();
        $camera->refresh();
        $this->assertSame('failed', $camera->video_upload_status);
        $this->assertSame($oldReference, $camera->source_reference);
        $this->assertSame(file_get_contents($path), $this->get($url.'/simulation/preview')->assertOk()->streamedContent());
        $this->post($url.'/simulation', [...$this->statusPayload($camera), 'video' => $file])->assertSessionHasNoErrors();
        $this->workVideo();
        $this->assertNotSame($oldReference, $camera->fresh()->source_reference);
        $this->post($url.'/activate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $this->assertNotSame($firstPeriod, $camera->openOperatingPeriods()->sole()->id);
        $previousPeriod = $camera->operatingPeriods()->findOrFail($firstPeriod);
        $this->assertNotNull($previousPeriod->closed_at);
        $this->assertSame($oldReference, $previousPeriod->video_artifact_reference);
        $this->assertSame(hash_file('sha256', $path), $previousPeriod->video_artifact_sha256);
        $this->assertArrayNotHasKey('video_artifact_reference', $previousPeriod->toArray());
        $this->assertSame($camera->fresh()->source_reference, $camera->openOperatingPeriods()->sole()->video_artifact_reference);
    }

    public function test_monitoring_control_rejects_non_admin(): void
    {
        $camera = $this->camera();
        $route = '/admin/ai-monitoring';
        $this->actingAs($this->account('perawat'));
        $this->getJson($route)->assertForbidden();
        $this->postJson($route.'/start', ['camera_ids' => [$camera->id]])->assertForbidden();
        $this->postJson($route.'/stop')->assertForbidden();
    }

    public function test_monitoring_control_rejects_invalid_selection_and_inactive_camera(): void
    {
        $camera = $this->camera();
        $route = '/admin/ai-monitoring';
        $this->getJson($route)->assertOk()->assertJsonPath('runtime.state', 'offline');
        $this->postJson($route.'/start', ['camera_ids' => [$camera->id, $camera->id, (string) Str::uuid()]])->assertUnprocessable();
        $this->postJson($route.'/start', ['camera_ids' => [$camera->id]])->assertUnprocessable();
        $this->assertFalse(LocalDevelopmentGateway::enabled());
        $this->withoutChangingDatabaseGuard(function () use ($camera, $route): void {
            config(['ai_gateway.enabled' => true, 'ai_gateway.local_development' => true,
                'ai_gateway.audience' => LocalDevelopmentGateway::AUDIENCE, 'ai_operations.control_token' => str_repeat('a', 64)]);
            $this->assertTrue(LocalDevelopmentGateway::enabled());
            $this->postJson($route.'/start', ['camera_ids' => [$camera->id]])->assertUnprocessable()
                ->assertJsonValidationErrors('camera_ids');
            $this->postJson('/api/ai/v1/fall-detections', [])->assertStatus(503); // PHPUnit is not a loopback CLI HTTP listener.
        });
        $this->assertFalse(LocalDevelopmentGateway::enabled());
    }

    public function test_admin_sends_checksum_and_controls_only_the_local_runtime(): void
    {
        config(['ai_operations.normalize_video' => true, 'ai_operations.verified_clips_only' => true]);
        $path = dirname(__DIR__, 4).'/ai-service/'.GatewayTestProfile::COMPATIBLE_CLIP;
        $camera = $this->camera();
        $url = '/admin/cameras/'.$camera->id;
        $this->post($url.'/simulation', [...$this->statusPayload($camera), 'video' => new UploadedFile($path, 'demo.mp4', test: true)])
            ->assertSessionHasNoErrors();
        $this->workVideo();
        $this->post($url.'/activate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $camera->refresh();
        $this->withoutChangingDatabaseGuard(function () use ($camera, $url): void {
            $secret = 'dev_'.str_repeat('d', 64);
            config(['ai_gateway.enabled' => true, 'ai_gateway.local_development' => true,
                'ai_gateway.audience' => LocalDevelopmentGateway::AUDIENCE, 'ai_operations.control_token' => str_repeat('a', 64),
                'ai_gateway.sources_json' => json_encode([['id' => (string) Str::uuid(), 'enabled' => true,
                    'camera_ids' => [$camera->id], 'event_types' => ['fall'], 'credential_ref' => 'SILANSIA_AI_GATEWAY_SOURCE_LOCAL_A_SECRET',
                    'keys' => [['id' => (string) Str::uuid(), 'enabled' => true, 'secret' => $secret]]]], JSON_THROW_ON_ERROR)]);
            Http::preventStrayRequests();
            Http::fake([
                '127.0.0.1:8090/monitoring/start' => Http::response(['state' => 'starting']),
                '127.0.0.1:8090/monitoring/stop' => Http::response(['state' => 'stopping']),
                '127.0.0.1:8090/monitoring' => Http::response(['state' => 'running', 'busy' => true, 'sources' => [['camera_id' => $camera->id]]]),
            ]);
            $this->postJson('/admin/ai-monitoring/start', ['camera_ids' => [$camera->id]])->assertOk()->assertJsonPath('runtime.state', 'starting');
            $this->post($url.'/deactivate', $this->statusPayload($camera))->assertSessionHasErrors('camera_ids');
            $this->assertTrue($camera->fresh()->is_active);
            $this->postJson('/admin/ai-monitoring/stop')->assertOk()->assertJsonPath('runtime.state', 'stopping');
            Http::assertSent(fn (Request $request) => $request->url() === 'http://127.0.0.1:8090/monitoring/start'
                && data_get($request->data(), 'sources.0.artifact.sha256') === $camera->video_sha256
                && data_get($request->data(), 'sources.0.mapping.camera_period_id') === $camera->openOperatingPeriods()->sole()->id
                && $request->data()['event_scope'] === ['fall'] && ! str_contains($request->body(), $secret));
            Camera::whereKey($camera->id)->update(['video_upload_status' => 'processing']);
            $this->postJson('/admin/ai-monitoring/start', ['camera_ids' => [$camera->id]])->assertUnprocessable();
            Camera::whereKey($camera->id)->update(['video_upload_status' => 'failed']);
            $this->postJson('/admin/ai-monitoring/start', ['camera_ids' => [$camera->id]])->assertUnprocessable();
            Camera::whereKey($camera->id)->update(['video_upload_status' => 'ready']);
            $camera->openOperatingPeriods()->update(['video_artifact_sha256' => str_repeat('0', 64)]);
            $this->postJson('/admin/ai-monitoring/start', ['camera_ids' => [$camera->id]])->assertUnprocessable()
                ->assertJsonValidationErrors('camera_ids');
        });
    }

    private function workVideo(): void
    {
        $this->assertSame(0, Artisan::call('queue:work', ['connection' => 'camera_video', '--once' => true, '--sleep' => 0, '--quiet' => true]));
    }

    private function withoutChangingDatabaseGuard(callable $checks): void
    {
        // Exercise the local app gate in the kernel. The guarded database binding is left intact.
        $this->app->instance('env', 'local');
        $this->withHeader('Sec-Fetch-Site', 'same-origin');
        try {
            $checks();
        } finally {
            $this->flushHeaders();
            $this->app->instance('env', 'testing');
        }
    }
}
