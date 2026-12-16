<?php

namespace Tests\Feature\Cameras;

use App\Models\Camera;
use App\Support\CameraVersion;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Inertia\Testing\AssertableInertia as Assert;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;
use Tests\Support\CameraFeatureTestCase;

class CameraArchivingTest extends CameraFeatureTestCase
{
    public function test_admin_archives_camera_and_keeps_period_detections_and_clip_while_releasing_room(): void
    {
        $disk = Storage::fake('local');
        $clip = 'videos/family-simulation/archive-fixture.mp4';
        $disk->put($clip, file_get_contents(dirname(__DIR__, 2).'/Fixtures/cctv-simulation.mp4'));
        $room = $this->room();
        $camera = $this->camera($room, ['source_type' => 'uploaded_video', 'source_reference' => $clip]);
        $url = '/admin/cameras/'.$camera->id;
        $simulation = '/monitoring/cameras/'.$camera->id.'/simulation';
        $this->post($url.'/activate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $this->post($url.'/deactivate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $period = $camera->operatingPeriods()->sole();
        $fallEvent = $camera->aiDetections()->create(['camera_period_id' => $period->id, 'external_event_id' => 'archive-fall',
            'event_type' => 'fall', 'occurred_at' => $period->opened_at, 'received_at' => now()]);
        $gaitEvent = $camera->aiDetections()->create(['camera_period_id' => $period->id, 'external_event_id' => 'archive-gait',
            'event_type' => 'gait', 'occurred_at' => $period->opened_at, 'received_at' => now()]);
        $fall = $fallEvent->fallIncident()->create([]);
        $gait = $gaitEvent->gaitObservation()->create(['category' => 'walking_normal', 'identity_basis' => 'unknown']);
        $records = [$period, $fallEvent, $gaitEvent, $fall, $gait, $room];
        $history = array_map(fn ($record) => $record->fresh()->getRawOriginal(), $records);
        $this->head($url.'/simulation/preview')->assertOk();
        $this->get($url)->assertInertia(fn (Assert $page) => $page->where('camera.archive_block_reason', null));
        $payload = $this->payload($camera);
        $this->post($url.'/archive', $payload)->assertRedirect($url)->assertSessionHasNoErrors();
        $this->postJson($url.'/archive', $payload)->assertUnprocessable()->assertJsonValidationErrors('version');
        $camera->refresh();
        $this->assertFalse($camera->is_active);
        $this->assertNotNull($camera->archived_at);
        $this->assertSame($clip, $camera->source_reference);
        foreach ($records as $index => $record) {
            $this->assertSame($history[$index], $record->fresh()->getRawOriginal());
        }
        $disk->assertExists($clip);
        $this->get($url)->assertInertia(fn (Assert $page) => $page->where('camera.is_archived', true)->where('simulation', null));
        $this->post($url.'/activate', $this->statusPayload($camera))->assertForbidden();
        $this->get($url.'/edit')->assertForbidden();
        $this->deleteJson($url, ['version' => CameraVersion::of($camera), 'confirm_delete' => true])
            ->assertUnprocessable()->assertJsonValidationErrors('camera');
        $this->head($url.'/simulation/preview')->assertNotFound();
        $this->getJson($simulation)->assertNotFound();
        $this->head($simulation.'/media')->assertNotFound();
        $this->getJson('/admin/camera-room-options')->assertJsonPath('data.0.id', $room->id);
        $this->post('/admin/cameras', $this->cameraPayload($room))->assertSessionHasNoErrors();
        $replacement = $room->camera()->sole();
        $this->assertNotSame($camera->id, $replacement->id);
        $this->assertCount(2, $room->cameras);
        $this->get('/admin/monitoring')->assertInertia(fn (Assert $page) => $page
            ->has('camera_options', 1)->where('camera_options.0.id', $replacement->id)
            ->where('cameras.registered', 1)->where('open_incidents.pending', 1));
        $this->app['session']->driver()->flush();
        $this->actingAs($this->account('perawat'))->get('/perawat')->assertInertia(fn (Assert $page) => $page
            ->has('camera_options', 1)->where('camera_options.0.id', $replacement->id));
        $this->head($simulation.'/media')->assertNotFound();
    }

    public function test_only_nonarchived_cameras_appear_by_default_and_status_filters_are_distinct(): void
    {
        $idle = $this->camera();
        $active = $this->camera($this->room(changes: ['code' => 'ARC-ACTIVE']), ['is_active' => true]);
        $archived = $this->camera($this->room(changes: ['code' => 'ARC-ARCHIVED']));
        $archived->forceFill(['archived_at' => now()])->save();
        $summary = ['total' => 2, 'active' => 1, 'rooms' => 2];
        $this->get('/admin/cameras')->assertInertia(fn (Assert $page) => $page->where('filters.status', 'current')->has('cameras.data', 2)
            ->where('cameraSummary', $summary));
        $this->get('/admin/cameras?status=all')->assertInertia(fn (Assert $page) => $page->has('cameras.data', 3)->where('cameraSummary', $summary));
        foreach (['active' => $active, 'inactive' => $idle, 'archived' => $archived] as $status => $camera) {
            $this->get('/admin/cameras?status='.$status)->assertInertia(fn (Assert $page) => $page
                ->has('cameras.data', 1)->where('cameras.data.0.id', $camera->id)->where('cameras.data.0.is_archived', $status === 'archived'));
        }
    }

    public function test_active_and_history_free_cameras_are_not_eligible_and_archive_requires_confirmation(): void
    {
        $camera = $this->camera();
        $url = '/admin/cameras/'.$camera->id;
        $this->postJson($url.'/archive', ['version' => CameraVersion::of($camera)])
            ->assertUnprocessable()->assertJsonValidationErrors('confirm_archive');
        $this->post($url.'/archive', $this->payload($camera))->assertSessionHasErrors(['camera' => 'Kamera tanpa riwayat dapat dihapus.']);
        $this->post($url.'/activate', $this->statusPayload($camera))->assertSessionHasNoErrors();
        $this->post($url.'/archive', $this->payload($camera))->assertSessionHasErrors(['camera' => 'Nonaktifkan kamera sebelum mengarsipkannya.']);
        DB::table('cameras')->where('id', $camera->id)->update(['is_active' => false]);
        $this->post($url.'/archive', $this->payload($camera))->assertSessionHasErrors(['camera' => 'Periode operasi masih terbuka. Periksa konfigurasi sebelum mengarsipkan.']);
        $this->assertNull($camera->fresh()->archived_at);
    }

    #[DataProvider('roles')]
    public function test_non_admin_cannot_archive_camera(string $role): void
    {
        $camera = $this->camera();
        $this->app['session']->driver()->flush();
        $this->actingAs($this->account($role))->post('/admin/cameras/'.$camera->id.'/archive', $this->payload($camera))->assertForbidden();
        $this->assertNull($camera->fresh()->archived_at);
    }

    public static function roles(): array
    {
        return [['perawat'], ['keluarga']];
    }

    public function test_postgres_enforces_one_unarchived_camera_and_rejects_active_archive(): void
    {
        $camera = $this->camera();
        try {
            DB::transaction(fn () => $this->camera($camera->room));
            $this->fail('Uniqueness of current cameras must remain enforced.');
        } catch (QueryException $error) {
            $this->assertSame('23505', $error->errorInfo[0]);
            $this->assertStringContainsString('cameras_room_id_unique', $error->errorInfo[2]);
        }
        $camera->forceFill(['archived_at' => now()])->save();
        try {
            DB::transaction(fn () => $camera->update(['is_active' => true]));
            $this->fail('Archived cameras must remain inactive.');
        } catch (QueryException $error) {
            $this->assertSame('23514', $error->errorInfo[0]);
            $this->assertStringContainsString('cameras_archived_inactive_check', $error->errorInfo[2]);
        }
        $this->assertFalse($camera->fresh()->is_active);
        $this->camera($camera->room);

        $migration = require database_path('migrations/2026_12_07_000016_archive_cameras.php');
        $this->expectException(RuntimeException::class);
        $this->expectExceptionMessage('Rollback pengarsipan ditolak');
        DB::transaction(fn () => $migration->down());
    }

    public function test_migration_can_round_trip_without_archives_and_preserves_existing_camera(): void
    {
        $camera = $this->camera();
        $before = $camera->getRawOriginal();
        ksort($before);
        $migration = require database_path('migrations/2026_12_07_000016_archive_cameras.php');
        DB::transaction(function () use ($migration, $camera, $before): void {
            $migration->down();
            $legacy = $camera->fresh()->getRawOriginal();
            $this->assertArrayNotHasKey('archived_at', $legacy);
            $legacy['archived_at'] = null;
            ksort($legacy);
            $this->assertSame($before, $legacy);
            $migration->up();
            $after = $camera->fresh()->getRawOriginal();
            ksort($after);
            $this->assertSame($before, $after);
        });
    }

    private function payload(Camera $camera): array
    {
        return ['version' => CameraVersion::of($camera->fresh()), 'confirm_archive' => true];
    }
}
