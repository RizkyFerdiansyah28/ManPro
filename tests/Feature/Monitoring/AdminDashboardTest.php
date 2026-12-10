<?php

namespace Tests\Feature\Monitoring;

use App\Services\AdminDashboardReadService;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Inertia\Testing\AssertableInertia as Assert;
use ReflectionMethod;
use Tests\Support\BillingIntegrityFixtures;
use Tests\Support\CameraFeatureTestCase;

class AdminDashboardTest extends CameraFeatureTestCase
{
    use BillingIntegrityFixtures;

    public function test_overview_requires_active_admin_and_preserves_the_home_route(): void
    {
        $this->assertSame('/admin', route('admin.home', absolute: false));
        $this->get('/admin')->assertOk()->assertInertia(fn (Assert $page) => $page->component('Admin/Dashboard')->has('operations')->missing('camera_options'));
        foreach (['perawat', 'keluarga'] as $role) {
            $this->flushSession();
            $this->actingAs($this->account($role))->get('/admin')->assertForbidden();
        }
        $this->flushSession();
        $this->actingAs($this->account('admin', false))->get('/admin')->assertRedirect('/login');
        Auth::logout();
        $this->get('/admin')->assertRedirect('/login');
    }

    public function test_empty_dashboard_keeps_operational_zeroes_and_finance_unavailable(): void
    {
        config(['payment_core.enabled' => false]);
        $this->get('/admin')->assertOk()->assertInertia(fn (Assert $page) => $page
            ->component('Admin/Dashboard')->has('as_of')->where('operations.residents.active', 0)
            ->where('operations.rooms.capacity', 0)->where('operations.rooms.occupied', 0)
            ->where('operations.cameras.active', 0)->where('finance', null));
    }

    public function test_overview_counts_effective_records_capacity_and_current_cameras(): void
    {
        $room = $this->room(changes: ['code' => 'ADM1', 'capacity' => 4]);
        $roomTwo = $this->room($this->vip, ['code' => 'ADM2']);
        $roomInactive = $this->room(changes: ['code' => 'ADM3', 'is_active' => false]);
        $this->camera($room);
        $this->camera($roomTwo, ['is_active' => true]);
        $this->camera($roomInactive)->forceFill(['archived_at' => now()->subDay()])->save();

        $placed = $this->enrollment($this->shared)->elderly;
        $placed->stays()->create(['room_id' => $room->id, 'started_at' => '2026-01-02T00:00:00+00:00']);
        $waiting = $this->enrollment($this->vip)->elderly;
        $waiting->stays()->create(['room_id' => $roomTwo->id, 'started_at' => '2026-01-02T00:00:00+00:00', 'ended_at' => '2026-02-01T00:00:00+00:00']);
        $this->resident(); // Onboarding without an effective enrollment.
        $this->enrollment($this->basic, active: false);
        $this->enrollment($this->basic);
        $unexpected = $this->enrollment($this->vip)->elderly;
        $unexpected->stays()->create(['room_id' => $room->id, 'started_at' => '2026-01-02T00:00:00+00:00']);
        $this->resident()->update(['is_active' => false]);

        $this->get('/admin')->assertOk()->assertInertia(fn (Assert $page) => $page
            ->where('operations.residents.active', 6)->where('operations.residents.vip', 1)
            ->where('operations.residents.class_2', 1)->where('operations.residents.class_3', 1)
            ->where('operations.residents.no_enrollment', 2)->where('operations.residents.needs_review', 1)
            ->where('operations.residents.awaiting_room', 2)
            ->where('operations.rooms', ['active' => 2, 'capacity' => 5, 'occupied' => 2, 'remaining' => 3])
            ->where('operations.cameras', ['active' => 1, 'inactive' => 1, 'awaiting_review' => 1]));
    }

    public function test_finance_counts_only_managed_graphs_and_uses_wib_for_days_and_months(): void
    {
        $pending = $this->billingGraph();
        $this->billingSubmit($pending);
        $this->billingReview($this->billingSubmit($this->billingGraph()), 'rejected');
        $this->billingReview($this->billingSubmit($this->billingGraph()), 'verified');
        $this->billingGraph('0.00');
        $cancelled = $this->billingGraph();
        $at = '2026-11-04 00:00:00.123456+07';
        DB::table('invoices')->where('id', $cancelled['invoice']['id'])->update([
            'status' => 'cancelled', 'cancelled_by' => $cancelled['p']['admin'], 'cancelled_at' => $at,
            'cancellation_reason' => 'Fixture correction',
        ]);
        $request = $this->billingRequest($cancelled, 'cancel', $cancelled['p']['admin'], $cancelled['revision']['id']);
        $this->billingAction($cancelled, $request, 'invoice_cancelled', $cancelled['revision']['id'], null, $at);
        $this->billingGraph(); // A different valid invoice stays in the active scope.

        $legacy = $this->enrollment($this->shared);
        DB::table('invoices')->insert([
            'id' => $this->billingId(), 'number' => 'DASH-LEGACY', 'elderly_id' => $legacy->elderly_id,
            'service_enrollment_id' => $legacy->id, 'billing_month' => '2026-10-01', 'amount' => '777.00',
            'due_date' => '2026-11-08', 'grace_period_ends_on' => '2026-11-11', 'status' => 'unpaid',
        ]);

        $dashboard = app(AdminDashboardReadService::class);
        $finance = new ReflectionMethod($dashboard, 'finance');
        $dueDay = $finance->invoke($dashboard, '2026-11-08 16:59:59+00');
        $lastGraceMoment = $finance->invoke($dashboard, '2026-11-11 16:59:59+00');
        $firstOverdueMoment = $finance->invoke($dashboard, '2026-11-11 17:00:00+00');
        $newMonth = $finance->invoke($dashboard, '2026-11-30 17:00:00+00');

        $this->assertSame(1, $dueDay['pending_count']);
        $this->assertSame(3, $dueDay['unpaid_count']);
        $this->assertSame('9300.00', $dueDay['unpaid_amount']);
        $this->assertSame(0, $lastGraceMoment['overdue_count']);
        $this->assertSame(3, $firstOverdueMoment['overdue_count']);
        $this->assertSame('9300.00', $firstOverdueMoment['overdue_amount']);
        $this->assertSame(['month' => '2026-11', 'current' => true, 'amount' => '3100.00'], $dueDay['monthly_receipts'][5]);
        $this->assertSame(['month' => '2026-11', 'current' => false, 'amount' => '3100.00'], $newMonth['monthly_receipts'][4]);
        $this->assertSame(['month' => '2026-12', 'current' => true, 'amount' => '0.00'], $newMonth['monthly_receipts'][5]);

        config(['payment_core.enabled' => true, 'invoice_issuance.enabled' => true, 'financial_ownership.enabled' => true]);
        $this->get('/admin')->assertOk()->assertInertia(fn (Assert $page) => $page
            ->where('finance.unpaid_amount', '9300.00')->has('finance.monthly_receipts', 6));
    }
}
