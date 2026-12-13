<?php

namespace Tests\Feature\FamilyPortal;

use App\Models\Camera;
use App\Models\User;
use App\Services\CameraService;
use App\Support\CameraVersion;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Inertia\Testing\AssertableInertia as Assert;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\FamilyPortalFeatureTestCase;

class FamilyCameraAccessTest extends FamilyPortalFeatureTestCase
{
    private const REFERENCE = 'videos/family-simulation/family-fixture.mp4';

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
    }

    public function test_vip_metadata_and_media_are_private_and_bound_to_the_current_resident_and_camera(): void
    {
        [$resident, $camera, , , $info, $media] = $this->cameraFixture();
        [$other, $otherCamera, , , $otherInfo] = $this->cameraFixture();
        $response = $this->getJson($info)->assertOk()
            ->assertJsonPath('access.status', 'allowed')
            ->assertJsonPath('camera.kind', 'simulation_mp4')
            ->assertJsonPath('camera.media_path', $media);
        $this->assertStringContainsString('no-store', $response->headers->get('Cache-Control'));
        $this->assertSame(['as_of', 'access', 'camera'], array_keys($response->json()));
        $response->assertJsonPath('camera.name', 'Kamera Uji')->assertDontSee('source_reference')->assertDontSee(self::REFERENCE);
        $detail = $this->detail($resident);
        $this->assertSame($response->json('camera.media_path'), $detail['resident']['camera']['media_path']);
        $this->assertSame($detail['as_of'], $detail['resident']['camera']['as_of']);
        $this->assertSame('allowed', $this->getJson($otherInfo)->assertOk()->json('access.status'));
        $this->getJson(str_replace($camera->id, $otherCamera->id, $media))->assertNotFound();
        $this->getJson(str_replace($camera->id, Str::uuid()->toString(), $media))->assertNotFound();

        $size = filesize(dirname(__DIR__, 2).'/Fixtures/cctv-simulation.mp4');
        $partial = $this->get($media, ['Range' => 'bytes=4-7'])->assertStatus(206)
            ->assertHeader('Content-Type', 'video/mp4')->assertHeader('Content-Range', 'bytes 4-7/'.$size)
            ->assertHeader('Cross-Origin-Resource-Policy', 'same-origin');
        $this->assertSame('ftyp', $partial->streamedContent());

        $newFamily = $this->account('keluarga');
        $resident->update(['family_id' => $newFamily->id]);
        $this->getJson($info)->assertNotFound();
        $this->getJson($media)->assertNotFound();
        $this->assertSame('allowed', $this->getJson($otherInfo)->assertOk()->json('access.status'));
        $this->signIn($newFamily);
        $this->getJson($otherInfo)->assertNotFound();
        $this->getJson($info)->assertOk()->assertJsonPath('camera.media_path', $media);
        $this->head($media)->assertOk()->assertHeader('Content-Length', (string) $size);
        $this->getJson('/keluarga/residents/'.$other->id)->assertNotFound();
    }

    public static function blockedContexts(): array
    {
        return [
            'class 2' => ['class_2', null, 'not_in_class', 403],
            'class 3' => ['class_3', null, 'not_in_class', 403],
            'stay ended' => ['vip', 'stay', 'unavailable', 404],
            'enrollment ended' => ['vip', 'enrollment', 'needs_review', 403],
            'class 2 with inactive camera' => ['class_2', 'camera', 'not_in_class', 404],
            'room not private capacity' => ['vip', 'capacity', 'needs_review', 403],
            'browser webcam' => ['vip', 'webcam', 'unavailable', 403],
            'rtsp' => ['vip', 'rtsp', 'unavailable', 403],
            'invalid clip' => ['vip', 'invalid', 'unavailable', 403],
        ];
    }

    #[DataProvider('blockedContexts')]
    public function test_metadata_and_media_fail_closed_for_invalid_service_context(string $class, ?string $changed, string $status, int $mediaStatus): void
    {
        [$resident, $camera, $stay, $enrollment, $info, $media] = $this->cameraFixture($class);
        match ($changed) {
            'stay' => $stay->update(['ended_at' => $this->time->subHour()]),
            'enrollment' => $enrollment->update(['ended_at' => $this->time->subHour()]),
            'camera' => $camera->update(['is_active' => false]),
            'capacity' => $camera->room->update(['capacity' => 2]),
            'webcam', 'rtsp' => $camera->update(['source_type' => $changed, 'source_reference' => null]),
            'invalid' => Storage::disk('local')->put(self::REFERENCE, '<svg/>'),
            default => null,
        };
        $this->getJson($info)->assertOk()->assertJsonPath('access.status', $status)->assertJsonPath('camera', null);
        $this->getJson($media, ['Range' => 'bytes=0-9'])->assertStatus($mediaStatus)->assertDontSee(self::REFERENCE);
        $this->getJson('/keluarga/monitoring/cctv?resident_id='.$resident->id)->assertOk()
            ->assertJsonPath('access.status', $status)->assertJsonPath('camera', null)->assertDontSee('media_path');
        $this->assertArrayNotHasKey('camera', $this->detail($resident)['resident']);
    }

    public function test_dedicated_page_selects_owned_residents_and_protects_other_families(): void
    {
        [$vip, , , , , $vipMedia] = $this->cameraFixture();
        [$classTwo] = $this->cameraFixture('class_2');
        [$unowned] = $this->cameraFixture('vip', $this->account('keluarga'));
        $this->get('/keluarga/monitoring/cctv?resident_id='.$vip->id)
            ->assertInertia(fn (Assert $page) => $page->component('Family/Cctv')->has('residents', 2)
                ->where('snapshot.resident.id', $vip->id)->where('snapshot.camera.media_path', $vipMedia));
        $this->getJson('/keluarga/monitoring/cctv?resident_id='.$classTwo->id)->assertOk()
            ->assertJsonPath('access.status', 'not_in_class')->assertJsonPath('camera', null);
        $this->getJson('/keluarga/monitoring/cctv?resident_id='.$unowned->id)->assertNotFound();
        $this->signIn($this->admin);
        $this->get('/keluarga/monitoring/cctv')->assertForbidden();
    }

    public function test_inactive_camera_remains_visible_in_metadata_without_serving_media(): void
    {
        [$resident, $camera, , , $info, $media] = $this->cameraFixture();
        $camera->update(['is_active' => false]);

        foreach ([$info, '/keluarga/monitoring/cctv?resident_id='.$resident->id] as $url) {
            $this->getJson($url)->assertOk()->assertJsonPath('access.status', 'allowed')->assertJsonPath('camera.status', 'inactive')
                ->assertJsonPath('camera.name', 'Kamera Uji')->assertJsonPath('camera.media_path', null)->assertDontSee(self::REFERENCE);
        }
        $this->assertSame('inactive', $this->detail($resident)['resident']['camera']['status']);
        $this->head($media)->assertNotFound();
        $this->get($media, ['Range' => 'bytes=0-9'])->assertNotFound();
        $this->signIn($this->account('keluarga'));
        $this->getJson($info)->assertNotFound();
    }

    public function test_authentication_guards_camera_without_changing_staff_monitoring(): void
    {
        [, , , , $info, $media] = $this->cameraFixture();
        $this->signIn(null);
        $this->getJson($info)->assertUnauthorized();
        $this->getJson($media)->assertUnauthorized();
        $this->signIn($this->account('keluarga', false));
        $this->getJson($info)->assertRedirect('/login');
        $this->signIn($this->account('perawat'));
        $this->getJson($media)->assertForbidden();
        $this->get('/monitoring/records')->assertOk();
    }

    public function test_family_media_switches_to_current_camera_and_rejects_archived_camera_id(): void
    {
        [, $camera, , , $info, $media] = $this->cameraFixture();
        $this->head($media)->assertOk();
        $service = app(CameraService::class);
        // This fixture starts with a legacy active camera. Create a real period by reactivating it.
        $service->setActive($this->admin, $camera, CameraVersion::of($camera->fresh()), false);
        $service->setActive($this->admin, $camera, CameraVersion::of($camera->fresh()), true);
        $service->setActive($this->admin, $camera, CameraVersion::of($camera->fresh()), false);
        $service->archive($this->admin, $camera, CameraVersion::of($camera->fresh()));
        $this->getJson($info)->assertOk()->assertJsonPath('camera', null);
        $this->head($media)->assertNotFound();

        $replacement = Camera::create(['room_id' => $camera->room_id, 'name' => 'Kamera pengganti', 'source_type' => 'uploaded_video',
            'source_reference' => self::REFERENCE, 'is_active' => true]);
        $newMedia = $info.'/'.$replacement->id.'/media';
        $this->getJson($info)->assertOk()->assertJsonPath('camera.media_path', $newMedia);
        $this->head($newMedia)->assertOk();
        $this->get($media, ['Range' => 'bytes=0-3'])->assertNotFound();
    }

    private function cameraFixture(string $class = 'vip', ?User $family = null): array
    {
        Storage::disk('local')->put(self::REFERENCE, file_get_contents(dirname(__DIR__, 2).'/Fixtures/cctv-simulation.mp4'));
        $resident = $this->resident($family);
        $room = $this->room($class);
        $enrollment = $this->enrollment($resident, $room);
        $stay = $this->stay($resident, $room);
        $camera = Camera::create(['room_id' => $room->id, 'name' => 'Kamera Uji', 'source_type' => 'uploaded_video',
            'source_reference' => self::REFERENCE, 'is_active' => true]);
        $info = '/keluarga/residents/'.$resident->id.'/camera';

        return [$resident, $camera, $stay, $enrollment, $info, $info.'/'.$camera->id.'/media'];
    }
}
