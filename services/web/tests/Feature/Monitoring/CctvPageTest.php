<?php

namespace Tests\Feature\Monitoring;

use App\Models\Camera;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Storage;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\Support\CameraFeatureTestCase;

class CctvPageTest extends CameraFeatureTestCase
{
    private const ADMIN = '/admin/monitoring/cctv';

    private const STAFF = '/perawat/monitoring/cctv';

    public function test_staff_grid_plays_private_uploads_filters_inventory_and_releases_inactive_or_archived_source(): void
    {
        Storage::fake('local');
        $file = dirname(__DIR__, 2).'/Fixtures/cctv-simulation.mp4';
        $active = [];
        foreach (['Kamera A', 'Kamera B'] as $index => $name) {
            $room = $this->room($index === 0 ? $this->shared : $this->vip, ['code' => 'CCTV-'.($index + 1)]);
            $this->post('/admin/cameras', $this->cameraPayload($room, [
                'name' => $name, 'source_type' => 'uploaded_video',
                'video' => new UploadedFile($file, 'simulasi.mp4', test: true),
            ]))->assertSessionHasNoErrors();
            $camera = $room->camera()->sole();
            $this->post('/admin/cameras/'.$camera->id.'/activate', $this->statusPayload($camera))->assertSessionHasNoErrors();
            $active[] = $camera->fresh();
        }
        [$first, $second] = $active;
        $offline = $this->camera($this->room(changes: ['code' => 'CCTV-3']), ['name' => 'Kamera C']);
        $archived = $this->camera($this->room(changes: ['code' => 'CCTV-4']), ['name' => 'Kamera arsip']);
        $archived->forceFill(['archived_at' => now()])->save();
        $media = '/monitoring/cameras/'.$first->id.'/simulation/media';

        $this->get(self::ADMIN)->assertOk()->assertInertia(fn (Assert $page) => $page->component('Monitoring/Cctv')
            ->where('path', self::ADMIN)->where('summary.total', 3)->where('summary.active', 2)->where('summary.inactive', 1)
            ->has('cameras.data', 3)->where('cameras.data.0.simulation.media_path', $media)
            ->where('cameras.data.2.id', $offline->id)->where('cameras.data.2.simulation.status', 'inactive'));
        $this->getJson(self::ADMIN.'?status=active')->assertOk()->assertHeader('Cache-Control', 'no-store, private')
            ->assertJsonCount(2, 'cameras.data')->assertJsonPath('cameras.data.1.id', $second->id)
            ->assertDontSee($first->source_reference)->assertDontSee('Kamera arsip');
        $this->getJson(self::ADMIN.'?search=CCTV-2&class_id='.$this->vip->id.'&room_id='.$second->room_id)
            ->assertJsonCount(1, 'cameras.data')->assertJsonPath('cameras.data.0.id', $second->id);
        $this->getJson(self::ADMIN.'?status=inactive')->assertJsonCount(1, 'cameras.data')
            ->assertJsonPath('cameras.data.0.simulation.media_path', null);

        Auth::forgetGuards();
        session()->flush();
        $this->actingAs($this->account('perawat'));
        $this->get(self::STAFF)->assertInertia(fn (Assert $page) => $page->component('Monitoring/Cctv')
            ->where('path', self::STAFF)->has('cameras.data', 3));
        $this->get(self::ADMIN)->assertForbidden();
        $this->post('/admin/cameras/'.$first->id.'/deactivate', $this->statusPayload($first))->assertForbidden();
        $this->assertSame('ftyp', $this->get($media, ['Range' => 'bytes=4-7'])->assertStatus(206)->streamedContent());
        $this->head('/monitoring/cameras/'.$archived->id.'/simulation/media')->assertNotFound();

        Auth::forgetGuards();
        session()->flush();
        $this->actingAs($this->admin);
        $url = '/admin/cameras/'.$first->id;
        $this->post($url.'/deactivate', $this->statusPayload($first))->assertSessionHasNoErrors();
        $this->getJson(self::ADMIN.'?room_id='.$first->room_id)->assertJsonPath('cameras.data.0.simulation.media_path', null);
        $this->head($media)->assertNotFound();
        $this->post($url.'/activate', $this->statusPayload($first))->assertSessionHasNoErrors();
        $this->getJson(self::ADMIN.'?room_id='.$first->room_id)->assertJsonPath('cameras.data.0.simulation.media_path', $media);
        $this->head($media)->assertOk()->assertHeader('Content-Length', (string) filesize($file));
    }

    public function test_staff_grid_pages_current_cameras_and_keeps_staff_routes_private(): void
    {
        $this->getJson(self::ADMIN)->assertJsonPath('summary.total', 0)->assertJsonCount(0, 'cameras.data');
        for ($index = 1; $index <= 7; $index++) {
            Camera::create(['room_id' => $this->room(changes: ['code' => 'CCTV-P'.$index])->id,
                'name' => 'Kamera '.$index, 'source_type' => 'webcam', 'is_active' => false]);
        }
        $this->getJson(self::ADMIN)->assertJsonCount(6, 'cameras.data')->assertJsonPath('cameras.last_page', 2);
        $this->getJson(self::ADMIN.'?page=2')->assertJsonCount(1, 'cameras.data')->assertJsonPath('cameras.data.0.simulation.name', 'Kamera 7');
        Auth::forgetGuards();
        session()->flush();
        $this->actingAs($this->account('keluarga'));
        $this->get(self::STAFF)->assertForbidden();
        $this->get(self::ADMIN)->assertForbidden();
    }
}
