<?php

namespace Tests\Feature\Cameras;

use App\Models\Camera;
use App\Models\Room;
use App\Models\ServiceClass;
use App\Support\CameraVersion;
use Database\Seeders\ServiceClassSeeder;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Inertia\Testing\AssertableInertia as Assert;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\CameraFeatureTestCase;

class CameraDeletionTest extends CameraFeatureTestCase
{
    public function test_admin_deletes_unused_camera_and_releases_room_and_old_urls(): void
    {
        $room = $this->room($this->vip);
        $camera = $this->camera($room);
        $resident = $this->resident();
        $this->enrollment($this->vip);
        $this->stay($room);
        $url = '/admin/cameras/'.$camera->id;
        $staffMedia = '/monitoring/cameras/'.$camera->id.'/simulation/media';
        $familyMedia = route('keluarga.residents.camera.media', ['elderly' => $resident, 'camera' => $camera], absolute: false);
        $this->get($url)->assertInertia(fn (Assert $page) => $page->where('camera.deletion_block_reason', null));
        $this->delete($url, $this->payload($camera))->assertRedirect('/admin/cameras')->assertSessionHasNoErrors();
        $this->assertModelMissing($camera);
        $this->assertModelExists($room);
        $this->assertModelExists($resident);
        $this->get('/admin/cameras')->assertInertia(fn (Assert $page) => $page->has('cameras.data', 0));
        $this->get('/admin/monitoring')->assertInertia(fn (Assert $page) => $page->has('camera_options', 0));
        $this->get($url)->assertNotFound();
        $this->head($url.'/simulation/preview')->assertNotFound();
        $this->head($staffMedia)->assertNotFound();
        $this->app['session']->driver()->flush();
        $this->actingAs($this->account('perawat'))->get('/perawat')->assertInertia(fn (Assert $page) => $page->has('camera_options', 0));
        $this->get($staffMedia, ['Range' => 'bytes=0-3'])->assertNotFound();
        $this->app['session']->driver()->flush();
        $this->actingAs($resident->family)->head($familyMedia)->assertNotFound();
        $this->app['session']->driver()->flush();
        $this->actingAs($this->admin)->post('/admin/cameras', $this->cameraPayload($room))->assertSessionHasNoErrors();
        $this->assertNotSame($camera->id, $room->camera()->sole()->id);
    }

    public function test_active_camera_and_inactive_camera_with_a_closed_operating_period_are_protected(): void
    {
        $camera = $this->camera();
        $url = '/admin/cameras/'.$camera->id;
        $this->post($url.'/activate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $camera->refresh();
        $this->delete($url, $this->payload($camera))
            ->assertSessionHasErrors(['camera' => 'Nonaktifkan kamera sebelum menghapusnya.']);
        $this->post($url.'/deactivate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $period = $camera->operatingPeriods()->sole();
        $this->assertNotNull($period->closed_at);
        $this->get('/admin/cameras')->assertInertia(fn (Assert $page) => $page->where(
            'cameras.data.0.deletion_block_reason', 'Kamera memiliki riwayat periode operasi yang diperlukan untuk penelusuran dan penerimaan deteksi AI.',
        ));
        $this->delete($url, $this->payload($camera->refresh()))
            ->assertSessionHasErrors(['camera' => 'Kamera memiliki riwayat periode operasi yang diperlukan untuk penelusuran dan penerimaan deteksi AI.']);
        $this->assertModelExists($camera);
        $this->assertModelExists($period);
    }

    public function test_legacy_detection_without_a_period_prevents_deletion(): void
    {
        $camera = $this->camera();
        $detection = $camera->aiDetections()->create([
            'external_event_id' => 'deletion-history', 'event_type' => 'fall', 'occurred_at' => now(), 'received_at' => now(),
        ]);
        $this->delete('/admin/cameras/'.$camera->id, $this->payload($camera))
            ->assertSessionHasErrors(['camera' => 'Kamera memiliki riwayat deteksi yang harus dipertahankan.']);
        $this->assertModelExists($camera);
        $this->assertModelExists($detection);
    }

    #[DataProvider('roles')]
    public function test_non_admin_cannot_delete_camera(string $role): void
    {
        $camera = $this->camera();
        $this->app['session']->driver()->flush();
        $this->actingAs($this->account($role))->delete('/admin/cameras/'.$camera->id, $this->payload($camera))->assertForbidden();
        $this->assertModelExists($camera);
    }

    public static function roles(): array
    {
        return [['perawat'], ['keluarga']];
    }

    public function test_confirmation_and_current_version_are_required(): void
    {
        $camera = $this->camera();
        $url = '/admin/cameras/'.$camera->id;
        $this->deleteJson($url, ['version' => CameraVersion::of($camera)])
            ->assertUnprocessable()->assertJsonValidationErrors('confirm_delete');
        $this->deleteJson($url, ['confirm_delete' => true, 'version' => str_repeat('0', 64)])
            ->assertUnprocessable()->assertJsonValidationErrors('version');
        $this->assertModelExists($camera);
    }

    public function test_video_is_retained_when_camera_delete_rolls_back(): void
    {
        $disk = Storage::fake('local');
        $camera = $this->uploadedCamera();
        $source = $camera->source_reference;
        $dispatcher = Camera::getEventDispatcher();
        Camera::setEventDispatcher(clone $dispatcher);
        try {
            Camera::deleted(static fn () => throw ValidationException::withMessages(['camera' => 'Rollback fixture.']));
            $this->delete('/admin/cameras/'.$camera->id, $this->payload($camera))->assertSessionHasErrors('camera');
        } finally {
            Camera::setEventDispatcher($dispatcher);
        }
        $this->assertModelExists($camera);
        $disk->assertExists($source);
    }

    public function test_video_is_retained_when_enclosing_transaction_rolls_back_after_delete(): void
    {
        $disk = Storage::fake('local');
        $camera = $this->uploadedCamera();
        DB::beginTransaction();
        try {
            $this->delete('/admin/cameras/'.$camera->id, $this->payload($camera))
                ->assertRedirect('/admin/cameras')->assertSessionHasNoErrors();
            $this->assertModelMissing($camera);
            $disk->assertExists($camera->source_reference);
        } finally {
            DB::rollBack();
        }
        $this->assertModelExists($camera);
        $disk->assertExists($camera->source_reference);
    }

    public function test_committed_deletions_only_remove_exclusive_managed_files_and_log_cleanup_failures(): void
    {
        // This case must commit. Track the fixtures created outside the default rollback lifecycle.
        DB::rollBack();
        $existingClasses = ServiceClass::pluck('id')->all();
        DB::beginTransaction();
        $this->seed(ServiceClassSeeder::class);
        $this->shared = ServiceClass::where('code', 'class_2')->sole();
        $createdClasses = ServiceClass::whereNotIn('id', $existingClasses)->pluck('id')->all();
        $this->admin = $this->account();
        $this->actingAs($this->admin);
        $disk = Storage::fake('local');
        $exclusive = $this->uploadedCamera();
        $shared = $this->uploadedCamera();
        $missing = $this->uploadedCamera();
        $retained = $this->camera($this->uniqueRoom(), [
            'source_type' => 'uploaded_video', 'source_reference' => $shared->source_reference,
        ]);
        Log::spy();
        $disk->delete($missing->source_reference);
        try {
            foreach ([$exclusive, $shared, $missing] as $camera) {
                $this->delete('/admin/cameras/'.$camera->id, $this->payload($camera))->assertRedirect('/admin/cameras')->assertSessionHasNoErrors();
            }
            $disk->assertExists($exclusive->source_reference);
            $disk->assertExists($shared->source_reference);
            DB::commit();
            $disk->assertMissing($exclusive->source_reference);
            $disk->assertExists($shared->source_reference);
            $this->assertModelExists($retained);
            Log::shouldHaveReceived('warning')->with('Pembersihan klip setelah penghapusan kamera perlu diperiksa.', [
                'camera_id' => $missing->id,
                'reference_sha256' => hash('sha256', $missing->source_reference),
            ])->once();
        } finally {
            if (DB::transactionLevel() === 0) {
                // Dedicated test database. Remove only committed fixtures from this test.
                Camera::whereKey($retained->id)->delete();
                DB::table('rooms')->whereIn('id', [$exclusive->room_id, $shared->room_id, $missing->room_id, $retained->room_id])->delete();
                $this->admin->delete();
                ServiceClass::whereKey($createdClasses)->delete();
            }
        }
    }

    private function uploadedCamera(): Camera
    {
        $room = $this->uniqueRoom();
        $this->post('/admin/cameras', $this->cameraPayload($room, [
            'source_type' => 'uploaded_video',
            'video' => new UploadedFile(dirname(__DIR__, 2).'/Fixtures/cctv-simulation.mp4', 'fixture.mp4', test: true),
        ]))->assertSessionHasNoErrors();

        return $room->camera()->sole();
    }

    private function uniqueRoom(): Room
    {
        return $this->room(changes: ['code' => 'DEL-'.strtoupper(Str::random(8))]);
    }

    private function payload(Camera $camera): array
    {
        return ['version' => CameraVersion::of($camera), 'confirm_delete' => true];
    }
}
