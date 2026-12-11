<?php

namespace Tests\Feature\Monitoring;

use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\Support\MonitoringFeatureTestCase;

class CctvDetailTest extends MonitoringFeatureTestCase
{
    public function test_detail_returns_only_the_requested_cameras_fall_and_gait_events(): void
    {
        $gait = $this->event('gait', ['occurred_at' => $this->eventTime->subMinute()], ['category' => 'walking_abnormal']);
        $fall = $this->fall();
        $other = $this->camera();
        $foreign = $this->event('gait', ['camera_id' => $other->id, 'camera_period_id' => $this->periodFor($other)->id]);
        $before = $this->monitoringSnapshot();
        $url = '/admin/monitoring/cctv/'.$this->monitorCamera->id;

        $this->get($url)->assertOk()->assertInertia(fn (Assert $page) => $page->component('Monitoring/CctvShow')
            ->where('listPath', '/admin/monitoring/cctv')->where('snapshot.camera.id', $this->monitorCamera->id)
            ->where('snapshot.camera.simulation.status', 'inactive')->has('snapshot.events', 2));
        $response = $this->getJson($url)->assertOk()->assertHeader('Cache-Control', 'no-store, private')
            ->assertJsonCount(2, 'events')->assertJsonPath('events.0.id', $fall->id)
            ->assertJsonPath('events.0.detail_url', '/monitoring/incidents/'.$fall->fallIncident->id)
            ->assertJsonPath('events.0.incident_status', 'pending')->assertJsonPath('events.1.id', $gait->id)
            ->assertJsonPath('events.1.gait_category', 'walking_abnormal')->assertDontSee($foreign->id)
            ->assertDontSee('PRIVATE-GATEWAY-SENTINEL')->assertDontSee('PRIVATE-NOTES-SENTINEL');
        parse_str(parse_url($response->json('events.1.detail_url'), PHP_URL_QUERY), $filters);
        $this->assertSame($this->monitorCamera->id, $filters['camera_id']);
        $this->assertSame('gait', $filters['event_type']);
        $this->assertSame($gait->occurred_at->setTimezone('Asia/Jakarta')->toDateString(), $filters['date_from']);
        $this->assertSame($before, $this->monitoringSnapshot());
    }

    public function test_details_are_staff_only_and_archived_cameras_are_not_available(): void
    {
        $adminUrl = '/admin/monitoring/cctv/'.$this->monitorCamera->id;
        $staffUrl = '/perawat/monitoring/cctv/'.$this->monitorCamera->id;
        $this->getJson('/admin/monitoring/cctv/12345678-1234-4234-8234-123456789abc')->assertNotFound();
        Auth::forgetGuards();
        session()->flush();
        $this->actingAs($this->account('perawat'))->getJson($staffUrl)->assertOk()->assertJsonCount(0, 'events');
        $this->getJson($adminUrl)->assertForbidden();
        Auth::forgetGuards();
        session()->flush();
        $this->actingAs($this->account('keluarga'))->getJson($staffUrl)->assertForbidden();
        $this->getJson($adminUrl)->assertForbidden();

        Auth::logout();
        session()->flush();
        Auth::forgetGuards();
        $this->getJson($staffUrl)->assertUnauthorized();
        $perawat = $this->account('perawat');
        $this->post('/login', ['email' => $perawat->email, 'password' => self::PASSWORD])->assertRedirect('/perawat');
        DB::table('users')->where('id', $perawat->id)->update(['is_active' => false]);
        Auth::forgetGuards();
        $this->get($staffUrl)->assertRedirect('/login');

        Auth::forgetGuards();
        session()->flush();
        $this->monitorCamera->forceFill(['archived_at' => now()])->save();
        $this->actingAs($this->admin)->getJson($adminUrl)->assertNotFound();
    }
}
