<?php

namespace Tests\Unit;

use App\Services\FamilyMonitoringRead;
use PHPUnit\Framework\TestCase;

final class FamilyMonitoringReadTest extends TestCase
{
    public function test_report_periods_use_local_calendar_and_clamp_future_anchors(): void
    {
        $instant = '2026-11-30T17:00:00Z';
        foreach ([
            ['daily', null, '2026-12-01', '2026-12-02', '2026-12-01'],
            ['weekly', '2026-11-29', '2026-11-23', '2026-11-30', '2026-11-29'],
            ['monthly', '2027-01-01', '2026-12-01', '2027-01-01', '2026-12-01'],
        ] as [$period, $date, $from, $until, $anchor]) {
            [$start, $end, $selected, $today] = FamilyMonitoringRead::gaitWindow($instant, $date, $period);
            $this->assertSame([$from, $until, $anchor, '2026-12-01'], [$start->toDateString(), $end->toDateString(), $selected, $today]);
            $this->assertSame('17:00:00', $start->utc()->toTimeString());
        }
    }

    public function test_history_requires_one_matching_current_ownership_period(): void
    {
        $period = (object) ['family_id' => 'owner', 'effective_from' => '2026-12-01 00:00:00+07'];
        $resident = (object) ['family_id' => 'owner', 'entitlement_ownership' => (object) ['current' => [$period]]];
        $this->assertSame($period->effective_from, FamilyMonitoringRead::ownershipStart($resident));
        $this->assertTrue(FamilyMonitoringRead::sources($resident)['verified_incident_summary']);
        foreach ([[], [$period, $period], [(object) ['family_id' => 'different', 'effective_from' => $period->effective_from]]] as $current) {
            $resident->entitlement_ownership->current = $current;
            $this->assertNull(FamilyMonitoringRead::ownershipStart($resident));
            $this->assertSame('needs_review', FamilyMonitoringRead::sources($resident)['instant_verified_emergency']);
        }
    }
}
