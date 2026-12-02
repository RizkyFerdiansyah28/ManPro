<?php

declare(strict_types=1);

namespace Tests\Unit;

use App\Models\User;
use App\Policies\FallIncidentPolicy;
use App\Policies\NotificationPolicy;
use App\Services\FamilyServiceEntitlement;
use Illuminate\Container\Container;
use Illuminate\Foundation\Application;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Symfony\Component\HttpKernel\Exception\HttpException;

final class FamilyServiceEntitlementTest extends TestCase
{
    private const FAMILY = 'family-fixture';

    private const CLOCK = '2026-12-05T17:00:00.000000Z';

    private const VERIFIED_SOURCES = [
        'family_live_cctv' => true,
        'daily_gait_report' => true,
        'weekly_gait_report' => true,
        'monthly_gait_report' => true,
        'verified_incident_summary' => true,
        'instant_verified_emergency' => true,
    ];

    public static function classes(): array
    {
        return [
            'VIP' => ['vip', []],
            'Kelas 2' => ['class_2', ['family_live_cctv', 'daily_gait_report']],
            'Kelas 3' => ['class_3', ['family_live_cctv', 'daily_gait_report', 'weekly_gait_report']],
        ];
    }

    #[DataProvider('classes')]
    public function test_canonical_classes_cannot_be_overridden_by_source_readiness(string $class, array $excluded): void
    {
        $result = $this->evaluate(['class_code' => $class]);
        $this->assertSame(self::CLOCK, $result['as_of']);
        $this->assertCount(6, $result['benefits']);
        foreach ($result['benefits'] as $key => $benefit) {
            $this->assertSame(in_array($key, $excluded, true) ? 'not_in_class' : 'allowed', $benefit['status']);
            $this->assertNotEmpty($benefit['reason']);
        }
    }

    public static function billingCases(): array
    {
        return [
            'sebelum jatuh tempo' => ['unpaid', '2026-12-01T16:59:59.999999Z', 'allowed'],
            'akhir hari jatuh tempo' => ['unpaid', '2026-12-02T16:59:59.999999Z', 'allowed'],
            'awal tenggang' => ['unpaid', '2026-12-02T17:00:00.000000Z', 'allowed'],
            'akhir tenggang' => ['unpaid', '2026-12-05T16:59:59.999999Z', 'allowed'],
            'awal lewat tenggang' => ['unpaid', self::CLOCK, 'payment_restricted'],
            'lunas' => ['paid', self::CLOCK, 'allowed'],
            'batal' => ['cancelled', self::CLOCK, 'allowed'],
        ];
    }

    #[DataProvider('billingCases')]
    public function test_deadlines_use_jakarta_and_only_gate_payment_dependent_benefits(string $status, string $asOf, string $expected): void
    {
        $result = $this->evaluate(['as_of' => $asOf, 'entitlement_invoices' => [$this->invoice(['status' => $status])]])['benefits'];
        foreach (['family_live_cctv', 'daily_gait_report', 'weekly_gait_report', 'monthly_gait_report'] as $key) {
            $this->assertSame($expected, $result[$key]['status']);
        }
        $this->assertSame('allowed', $result['verified_incident_summary']['status']);
        $this->assertSame('allowed', $result['instant_verified_emergency']['status']);
    }

    public function test_payment_attempts_do_not_extend_grace_and_all_relevant_overdue_invoices_must_be_resolved(): void
    {
        $old = $this->invoice(['due_date' => '2026-11-02', 'grace_period_ends_on' => '2026-11-05', 'source_enrollment' => 'previous']);
        $new = $this->invoice(['latest_payment_status' => 'pending']);
        $this->assertSame('payment_restricted', $this->monthly(['entitlement_invoices' => [$old, $new]]));
        $new->latest_payment_status = 'rejected';
        $this->assertSame('payment_restricted', $this->monthly(['entitlement_invoices' => [$old, $new]]));
        $new->status = 'paid';
        $new->latest_payment_status = 'verified';
        $this->assertSame('payment_restricted', $this->monthly(['entitlement_invoices' => [$old, $new]]));
        $old->status = 'paid';
        $this->assertSame('allowed', $this->monthly(['entitlement_invoices' => [$old, $new]]));
        $this->assertSame('allowed', $this->monthly(['entitlement_invoices' => [$this->invoice(['status' => 'paid', 'amount' => '0.00'])]]));
    }

    public function test_status_is_per_resident_and_class_changes_apply_to_the_current_benefits(): void
    {
        $one = $this->evaluate(['id' => 'resident-overdue', 'entitlement_invoices' => [$this->invoice()]])['benefits'];
        $two = $this->evaluate(['id' => 'resident-current', 'class_code' => 'class_2'])['benefits'];
        $this->assertSame('payment_restricted', $one['weekly_gait_report']['status']);
        $this->assertSame('allowed', $two['weekly_gait_report']['status']);
        $changed = $this->evaluate(['id' => 'resident-overdue', 'class_code' => 'class_3',
            'entitlement_invoices' => [$this->invoice()]])['benefits'];
        $this->assertSame('not_in_class', $changed['weekly_gait_report']['status']);
        $this->assertSame('payment_restricted', $changed['monthly_gait_report']['status']);
    }

    public function test_legacy_without_unpaid_invoice_can_proceed_but_ambiguous_billing_needs_review(): void
    {
        $legacy = ['entitlement_ownership' => (object) ['known' => false, 'current' => []]];
        $this->assertSame('allowed', $this->monthly($legacy));
        $this->assertSame('needs_review', $this->monthly($legacy + ['entitlement_invoices' => [$this->invoice(['schema_version' => null])]]));
        $this->assertSame('needs_review', $this->monthly(['entitlement_invoices' => [$this->invoice(['source_valid' => false])]]));
        $this->assertSame('needs_review', $this->monthly(['entitlement_invoices' => [$this->invoice(['grace_period_ends_on' => null])]]));
        $unavailable = $this->evaluate(['billing_unavailable' => true])['benefits'];
        $this->assertSame('needs_review', $unavailable['monthly_gait_report']['status']);
        $this->assertSame('allowed', $unavailable['verified_incident_summary']['status']);
    }

    public function test_past_ownership_is_excluded_even_for_the_same_returning_family(): void
    {
        foreach (['old-family', self::FAMILY] as $prior) {
            $debt = $this->invoice(['family_id' => $prior, 'period_id' => 'closed-period', 'past_owner' => true]);
            $this->assertSame('allowed', $this->monthly(['entitlement_invoices' => [$debt]]));
            $debt->past_owner = false;
            $this->assertSame('needs_review', $this->monthly(['entitlement_invoices' => [$debt]]));
        }
        $legacy = $this->invoice(['schema_version' => null, 'legacy_ends_on' => '2026-11-01T00:00:00+07:00']);
        $this->assertSame('allowed', $this->monthly(['entitlement_invoices' => [$legacy]]));
    }

    public function test_cctv_requires_active_stay_room_camera_and_verified_source(): void
    {
        foreach ([['service_state' => 'enrollment_only'], ['room_is_active' => false], ['has_active_camera' => false]] as $missing) {
            $result = $this->evaluate($missing)['benefits'];
            $this->assertSame('unavailable', $result['family_live_cctv']['status']);
            $this->assertSame('allowed', $result['monthly_gait_report']['status']);
        }
        $this->assertSame('unavailable', $this->evaluate(['service_state' => 'none'])['benefits']['monthly_gait_report']['status']);
        $this->assertSame('needs_review', $this->evaluate(['service_state' => 'needs_review'])['benefits']['monthly_gait_report']['status']);
        $this->assertSame('unavailable', $this->evaluate(['is_active' => false])['benefits']['verified_incident_summary']['status']);
        $this->assertSame('unavailable', $this->evaluate(['class_is_active' => false])['benefits']['family_live_cctv']['status']);
        $this->assertSame('unavailable', $this->evaluate(sources: [])['benefits']['family_live_cctv']['status']);
        $this->assertSame('needs_review', $this->evaluate(sources: ['family_live_cctv' => 'needs_review'])['benefits']['family_live_cctv']['status']);
    }

    public function test_other_account_inactive_user_and_staff_cannot_use_family_entitlement(): void
    {
        $previous = Container::getInstance();
        new Application;
        try {
            foreach ([[$this->actor(['id' => 'other-family']), 404], [$this->actor(['is_active' => false]), 403],
                [$this->actor(['role' => 'admin']), 403]] as [$actor, $status]) {
                try {
                    (new FamilyServiceEntitlement)->evaluate($actor, $this->snapshot());
                    $this->fail('Family entitlement requires an active owner.');
                } catch (HttpException $error) {
                    $this->assertSame($status, $error->getStatusCode());
                }
            }
        } finally {
            Container::setInstance($previous);
        }
    }

    public function test_staff_safety_policies_keep_their_role_rules_while_family_benefits_are_restricted(): void
    {
        $this->assertSame('payment_restricted', $this->monthly(['entitlement_invoices' => [$this->invoice()]]));
        $admin = $this->actor(['role' => 'admin']);
        $nurse = $this->actor(['role' => 'perawat']);
        $fall = new FallIncidentPolicy;
        $alerts = new NotificationPolicy;
        $this->assertTrue($fall->viewAny($admin));
        $this->assertTrue($fall->viewAny($nurse));
        $this->assertFalse($fall->handle($admin));
        $this->assertTrue($fall->handle($nurse));
        $this->assertTrue($alerts->viewAny($nurse));
    }

    private function monthly(array $facts): string
    {
        return $this->evaluate($facts)['benefits']['monthly_gait_report']['status'];
    }

    private function evaluate(array $facts = [], array $sources = self::VERIFIED_SOURCES): array
    {
        return (new FamilyServiceEntitlement)->evaluate($this->actor(), $this->snapshot($facts), $sources);
    }

    private function actor(array $changes = []): User
    {
        return (new User)->forceFill([...['id' => self::FAMILY, 'role' => 'keluarga', 'is_active' => true], ...$changes]);
    }

    private function snapshot(array $facts = []): object
    {
        return (object) [
            'id' => 'resident', 'family_id' => self::FAMILY, 'as_of' => self::CLOCK, 'is_active' => true,
            'service_state' => 'staying', 'class_code' => 'vip', 'class_is_active' => true, 'room_is_active' => true,
            'has_active_camera' => true, 'billing_unavailable' => false,
            'entitlement_ownership' => (object) ['known' => true, 'current' => [
                (object) ['id' => 'current-period', 'family_id' => self::FAMILY, 'effective_from' => '2026-11-01T00:00:00+07:00'],
            ]],
            'entitlement_invoices' => [],
            ...$facts,
        ];
    }

    private function invoice(array $changes = []): object
    {
        return (object) [
            'status' => 'unpaid', 'schema_version' => '1', 'family_id' => self::FAMILY, 'period_id' => 'current-period',
            'past_owner' => false, 'source_valid' => true, 'due_date' => '2026-12-02', 'grace_period_ends_on' => '2026-12-05',
            'legacy_ends_on' => null,
            ...$changes,
        ];
    }
}
