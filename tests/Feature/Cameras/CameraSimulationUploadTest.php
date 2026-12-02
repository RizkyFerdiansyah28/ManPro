<?php

namespace Tests\Feature\Cameras;

use App\Models\Camera;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Storage;
use Tests\Support\CameraFeatureTestCase;

class CameraSimulationUploadTest extends CameraFeatureTestCase
{
    public function test_admin_creates_inactive_camera_with_large_clip_then_can_activate_and_reactivate(): void
    {
        $disk = Storage::fake('local');
        $room = $this->room();
        $payload = $this->cameraPayload($room, ['source_type' => 'uploaded_video']);
        $clip = file_get_contents($this->upload()->getPathname());
        $length = 17 * 1024 * 1024;
        $temporary = tmpfile();
        try {
            fwrite($temporary, $clip.pack('N', $length - strlen($clip)).'free');
            $this->assertTrue(ftruncate($temporary, $length));
            $upload = new UploadedFile(stream_get_meta_data($temporary)['uri'], 'large.mp4', test: true);
            $this->post('/admin/cameras', [...$payload, 'video' => $upload])->assertSessionHasNoErrors();
        } finally {
            fclose($temporary);
        }
        $camera = $room->camera()->sole();
        $url = '/admin/cameras/'.$camera->id;
        $media = '/monitoring/cameras/'.$camera->id.'/simulation/media';
        $source = $camera->source_reference;
        $this->assertFalse($camera->is_active);
        $this->assertNotSame($camera->getRawOriginal('source_reference'), $source);
        $this->assertSame($length, $disk->size($source));
        $this->get($media)->assertNotFound();
        $this->head($url.'/simulation/preview')->assertOk()->assertHeader('Content-Length', (string) $length);
        $this->post('/admin/cameras', [...$payload, 'video' => $this->upload()])->assertSessionHasErrors('room_id');
        $this->assertSame([$source], $disk->allFiles());
        $this->post($url.'/activate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $last = $length - 1;
        $this->assertSame("\0\0\0\0", $this->get($media, ['Range' => 'bytes='.($length - 4).'-'])->assertStatus(206)
            ->assertHeader('Content-Range', 'bytes '.($length - 4)."-$last/$length")->streamedContent());
        $this->post($url.'/deactivate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $this->head($media)->assertNotFound();
        $disk->assertExists($source);
        $this->post($url.'/activate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $this->head($media)->assertOk()->assertHeader('Content-Length', (string) $length);
        $this->post($url.'/deactivate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $disk->delete($source);
        $this->post($url.'/activate', $this->statusPayload($camera))->assertSessionHasErrors('source_reference');
        $this->assertFalse($camera->fresh()->is_active);
    }

    public function test_camera_creation_requires_a_valid_upload_within_100_mib(): void
    {
        $disk = Storage::fake('local');
        $payload = $this->cameraPayload($this->room(), ['source_type' => 'uploaded_video']);
        $clip = file_get_contents($this->upload()->getPathname());
        $this->post('/admin/cameras', $payload)->assertSessionHasErrors('video');
        $this->post('/admin/cameras', [...$payload, 'source_reference' => 'videos/fixture.mp4', 'video' => $this->upload()])
            ->assertSessionHasErrors('source_reference');
        $this->post('/admin/cameras', [...$payload, 'video' => UploadedFile::fake()->createWithContent('broken.mp4', substr($clip, 0, 24))])
            ->assertSessionHasErrors('video');
        $this->post('/admin/cameras', [...$payload, 'video' => UploadedFile::fake()->createWithContent('oversize.mp4', $clip)->size(102401)])
            ->assertSessionHasErrors(['video' => 'Ukuran klip CCTV maksimal 100 MiB.']);
        $this->assertDatabaseCount('cameras', 0);
        $this->assertSame([], $disk->allFiles());
    }

    public function test_failed_camera_save_discards_only_the_unattached_upload(): void
    {
        $disk = Storage::fake('local');
        $existing = $this->camera(changes: ['source_type' => 'uploaded_video', 'source_reference' => 'videos/family-simulation/existing.mp4']);
        $disk->put($existing->source_reference, file_get_contents($this->upload()->getPathname()));
        $room = $this->room(changes: ['code' => 'TEST-02']);
        $payload = $this->cameraPayload($room, ['source_type' => 'uploaded_video', 'video' => $this->upload()]);
        $dispatcher = Camera::getEventDispatcher();
        Camera::setEventDispatcher(clone $dispatcher);
        try {
            Camera::creating(static fn (): bool => false);
            $this->post('/admin/cameras', $payload)->assertSessionHasErrors('name');
        } finally {
            Camera::setEventDispatcher($dispatcher);
        }
        $this->assertNull($room->camera()->first());
        $this->assertSame([$existing->source_reference], $disk->allFiles());
    }

    public function test_storage_failure_does_not_create_a_camera_or_remove_existing_files(): void
    {
        $disk = Storage::fake('local');
        $disk->put('videos', 'existing');
        $payload = $this->cameraPayload($this->room(), ['source_type' => 'uploaded_video', 'video' => $this->upload()]);
        $this->post('/admin/cameras', $payload)->assertSessionHasErrors('video');
        $this->assertDatabaseCount('cameras', 0);
        $this->assertSame('existing', $disk->get('videos'));
    }

    public function test_admin_upload_preview_activation_and_replacement_are_private(): void
    {
        $disk = Storage::fake('local');
        $camera = $this->camera();
        $url = '/admin/cameras/'.$camera->id;
        $preview = $url.'/simulation/preview';
        $info = '/monitoring/cameras/'.$camera->id.'/simulation';
        $file = $this->upload();
        $bytes = file_get_contents($file->getPathname());
        $this->actingAs($this->account('admin'));
        $this->post($url.'/simulation', [...$this->statusPayload($camera), 'video' => $file])->assertRedirect($url)->assertSessionHasNoErrors();
        $old = $camera->fresh()->source_reference;
        $this->assertMatchesRegularExpression('~\Avideos/family-simulation/[a-f0-9-]{36}\.mp4\z~', $old);
        $this->assertSame('uploaded_video', $camera->fresh()->source_type);
        $this->assertFalse($camera->fresh()->is_active);
        $this->assertSame($bytes, $disk->get($old));
        $this->assertSame($bytes, $this->get($preview)->assertOk()->streamedContent());
        $this->getJson($info)->assertOk()->assertJsonPath('status', 'inactive')->assertJsonPath('media_path', null);
        $this->get($info.'/media')->assertNotFound();

        $bad = UploadedFile::fake()->createWithContent('broken.mp4', substr($bytes, 0, 30));
        $this->from($url)->post($url.'/simulation', [...$this->statusPayload($camera), 'video' => $bad])->assertSessionHasErrors('video');
        $this->assertSame($old, $camera->fresh()->source_reference);
        $this->assertSame([$old], $disk->allFiles());
        $this->from($url)->post($url.'/simulation', [
            ...$this->statusPayload($camera), 'video' => new UploadedFile($file->getPathname(), 'file.html', test: true),
        ])->assertSessionHasErrors('video');
        $this->post($url.'/activate', $this->statusPayload($camera))->assertRedirect($url)->assertSessionHasNoErrors();
        $meta = $this->getJson($info)->assertOk()->assertJsonPath('status', 'active')->assertJsonPath('media_path', $info.'/media');
        $this->assertNotNull($meta->json('started_at'));
        $meta->assertDontSee($old)->assertDontSee('source_reference');
        $this->from($url)->post($url.'/simulation', [...$this->statusPayload($camera), 'video' => $this->upload()])->assertSessionHasErrors('video');
        $this->assertSame($old, $camera->fresh()->source_reference);
        $this->post($url.'/deactivate', $this->statusPayload($camera))->assertRedirect($url)->assertSessionHasNoErrors();
        $this->post($url.'/simulation', [...$this->statusPayload($camera), 'video' => $this->upload()])->assertRedirect($url)->assertSessionHasNoErrors();
        $new = $camera->fresh()->source_reference;
        $this->assertNotSame($old, $new);
        $this->assertSame($bytes, $disk->get($new));
        $this->post($url.'/activate', $this->statusPayload($camera))->assertRedirect($url)->assertSessionHasNoErrors();

        Auth::forgetGuards();
        session()->flush();
        $this->actingAs($this->account('perawat'));
        $this->head($info.'/media')->assertOk()->assertHeader('Content-Length', (string) strlen($bytes));
        $this->assertSame(substr($bytes, 4, 4),
            $this->get($info.'/media', ['Range' => 'bytes=4-7'])->assertStatus(206)->streamedContent());
        $this->get($preview)->assertForbidden();
        $disk->delete($new);
        $this->getJson($info)->assertOk()->assertJsonPath('status', 'unavailable');
        $this->get($info.'/media')->assertNotFound();
    }

    public function test_upload_and_unscoped_media_are_denied_to_other_roles(): void
    {
        $disk = Storage::fake('local');
        $camera = $this->camera();
        foreach (['perawat', 'keluarga'] as $role) {
            Auth::forgetGuards();
            session()->flush();
            $this->actingAs($this->account($role));
            $this->postJson('/admin/cameras/'.$camera->id.'/simulation', [
                ...$this->statusPayload($camera), 'video' => $this->upload(),
            ])->assertForbidden();
            $this->postJson('/admin/cameras', $this->cameraPayload($camera->room, ['source_type' => 'uploaded_video', 'video' => $this->upload()]))
                ->assertForbidden();
        }
        $this->getJson('/monitoring/cameras/'.$camera->id.'/simulation/media')->assertForbidden();
        $this->assertNull($camera->fresh()->source_reference);
        $this->assertSame([], $disk->allFiles());
    }

    private function upload(): UploadedFile
    {
        return new UploadedFile(dirname(__DIR__, 2).'/Fixtures/cctv-simulation.mp4', 'simulation.mp4', test: true);
    }
}
