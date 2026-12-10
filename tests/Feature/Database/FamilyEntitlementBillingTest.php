<?php

namespace Tests\Feature\Database;

use App\Models\Camera;
use App\Models\Elderly;
use App\Models\User;
use App\Services\Billing\InvoiceCalculator;
use App\Services\Billing\InvoiceSchemaContract;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use PHPUnit\Framework\Attributes\Group;
use Tests\Support\BillingIntegrityFixtures;
use Tests\Support\FamilyPortalFeatureTestCase;

#[Group('billing-integrity')]
class FamilyEntitlementBillingTest extends FamilyPortalFeatureTestCase
{
    use BillingIntegrityFixtures;

    public function test_managed_invoice_restricts_only_its_resident_until_payment_is_verified(): void
    {
        $graph = $this->managedInvoice();
        $family = User::findOrFail($graph['p']['family']);
        $resident = Elderly::findOrFail($graph['p']['elderly']);
        $room = $this->room('vip');
        $this->stay($resident, $room);
        $disk = Storage::fake('local');
        $reference = 'videos/family-simulation/billing-fixture.mp4';
        $clip = file_get_contents(dirname(__DIR__, 2).'/Fixtures/cctv-simulation.mp4');
        $disk->put($reference, $clip);
        $camera = Camera::create(['room_id' => $room->id, 'name' => 'Kamera billing fixture',
            'source_type' => 'uploaded_video', 'source_reference' => $reference, 'is_active' => true]);
        $cameraInfo = '/keluarga/residents/'.$resident->id.'/camera';
        $cctvPage = '/keluarga/monitoring/cctv?resident_id='.$resident->id;
        $mediaPath = $cameraInfo.'/'.$camera->id.'/media';
        $otherResident = $this->resident($family);
        $this->enrollment($otherResident, $this->room());
        $this->signIn($family);

        $benefits = $this->detail($resident)['resident']['entitlement']['benefits'];
        $this->assertSame('payment_restricted', $benefits['monthly_gait_report']['status']);
        $this->assertSame('unavailable', $benefits['verified_incident_summary']['status']);
        $this->assertSame('unavailable', $benefits['instant_verified_emergency']['status']);
        $this->assertMonthlyStatus('unavailable', $otherResident);
        $this->getJson($cameraInfo)->assertOk()->assertJsonPath('access.status', 'payment_restricted')->assertJsonPath('camera', null);
        $this->getJson($cctvPage)->assertOk()->assertJsonPath('access.status', 'payment_restricted')->assertJsonPath('camera', null);
        $this->get($mediaPath)->assertForbidden();

        $this->signIn($this->account('perawat'));
        $this->get('/monitoring/records')->assertOk();
        $this->get('/monitoring/open-incidents')->assertOk();
        $this->getJson('/notifications/summary')->assertOk();
        $staffMedia = '/monitoring/cameras/'.$camera->id.'/simulation/media';
        $this->getJson('/perawat/monitoring/cctv')->assertOk()->assertJsonPath('cameras.data.0.simulation.media_path', $staffMedia);
        $this->assertSame($clip, $this->get($staffMedia)->assertOk()->streamedContent());
        $this->signIn($this->admin);
        $this->assertSame($clip, $this->get($staffMedia)->assertOk()->streamedContent());
        $this->signIn($family);

        $graph = $this->billingSubmit($graph);
        $this->assertMonthlyStatus('payment_restricted', $resident);
        $this->billingReview($graph, 'verified');
        DB::selectOne('SELECT public.billing_validate_invoice(?::uuid)', [$graph['invoice']['id']]);
        $this->assertMonthlyStatus('unavailable', $resident);
        $this->assertMonthlyStatus('unavailable', $otherResident);
        $this->getJson($cameraInfo)->assertOk()->assertJsonPath('access.status', 'allowed')->assertJsonPath('camera.media_path', $mediaPath);
        $this->getJson($cctvPage)->assertOk()->assertJsonPath('access.status', 'allowed')->assertJsonPath('camera.media_path', $mediaPath);
        $this->head($mediaPath)->assertOk()->assertHeader('Content-Type', 'video/mp4');
        $this->assertSame($clip, $this->get($mediaPath)->assertOk()->streamedContent());
    }

    public function test_closed_financial_ownership_is_excluded_and_old_family_loses_access(): void
    {
        $graph = $this->managedInvoice();
        $resident = Elderly::findOrFail($graph['p']['elderly']);
        $this->signIn(User::findOrFail($graph['p']['family']));
        $this->assertMonthlyStatus('payment_restricted', $resident);

        $this->billingTransfer($graph);
        $this->get('/keluarga/residents/'.$resident->id)->assertNotFound();
        $this->signIn(User::findOrFail($graph['p']['next_family']));
        $this->assertMonthlyStatus('unavailable', $resident);
    }

    private function assertMonthlyStatus(string $expected, Elderly $resident): void
    {
        $this->assertSame($expected, $this->detail($resident)['resident']['entitlement']['benefits']['monthly_gait_report']['status']);
    }

    private function managedInvoice(): array
    {
        $schema = app(InvoiceSchemaContract::class);
        $graph = $schema->hasMonthlyCycles()
            ? $this->billingGraph(policyVersion: InvoiceCalculator::FULL_CYCLE_POLICY)
            : $this->billingGraph();
        DB::selectOne('SELECT public.billing_validate_invoice(?::uuid)', [$graph['invoice']['id']]);

        return $graph;
    }
}
