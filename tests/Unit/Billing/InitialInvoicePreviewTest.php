<?php

declare(strict_types=1);

namespace Tests\Unit\Billing;

use App\Services\Billing\InitialInvoicePreview;
use App\Services\Billing\InvoiceCalculationException;
use App\Services\Billing\InvoiceCalculator;
use App\Services\Billing\InvoiceReason;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class InitialInvoicePreviewTest extends TestCase
{
    public function test_first_bill_uses_the_full_snapshot_and_inclusive_anniversary_end(): void
    {
        $quote = (new InitialInvoicePreview(new InvoiceCalculator))->calculate(
            '2026-11-25', '1000000.00', '2026-11-25T05:00:00Z', fullCycle: true);

        $this->assertSame('2026-12-24', $quote['period_ends_on']);
        $this->assertSame('1000000.00', $quote['amount']);
        $this->assertSame(InvoiceCalculator::FULL_CYCLE_POLICY, $quote['policy_version']);
        $this->assertSame('2026-12-02', $quote['due_date']);
        $this->assertSame('2026-12-05', $quote['grace_period_ends_on']);
    }

    public static function periods(): array
    {
        return [
            'awal bulan' => ['2028-02-01', '290000.00', '2028-01-29T03:00:00Z', '2028-02-29', 29, 29, '290000.00'],
            'akhir bulan kabisat' => ['2028-02-28', '290000.00', '2028-02-16T03:00:00Z', '2028-02-29', 2, 29, '20000.00'],
            'Februari biasa' => ['2026-02-28', '280000.00', '2026-02-01T03:00:00Z', '2026-02-28', 1, 28, '10000.00'],
            'tengah bulan' => ['2026-11-26', '1234567.89', '2026-11-23T17:00:00Z', '2026-11-30', 5, 30, '205761.32'],
            'half-up satu hari' => ['2026-11-30', '0.15', '2026-11-24T03:00:00Z', '2026-11-30', 1, 30, '0.01'],
            'tarif nol' => ['2026-11-30', '0.00', '2026-11-24T03:00:00Z', '2026-11-30', 1, 30, '0.00'],
            'akhir tahun' => ['2026-12-31', '310000.00', '2026-12-31T16:59:59.999999Z', '2026-12-31', 1, 31, '10000.00'],
        ];
    }

    #[DataProvider('periods')]
    public function test_prepaid_proration_counts_only_the_planned_calendar_month(
        string $start, string $snapshot, string $at, string $lastDay, int $charged, int $total, string $amount,
    ): void {
        $quote = (new InitialInvoicePreview(new InvoiceCalculator))->calculate($start, $snapshot, $at);

        $this->assertSame($lastDay, $quote['period_ends_on']);
        $this->assertSame($charged, $quote['chargeable_days']);
        $this->assertSame($total, $quote['days_in_month']);
        $this->assertSame($amount, $quote['amount']);
    }

    public function test_due_dates_use_issue_day_in_wib_even_when_service_starts_later(): void
    {
        $preview = new InitialInvoicePreview(new InvoiceCalculator);
        $previous = $preview->calculate('2026-12-03', '310000.00', '2026-11-24T16:59:59.999999Z');
        $next = $preview->calculate('2026-12-03', '310000.00', '2026-11-24T17:00:00.000000Z');

        $this->assertSame('2026-12-01', $previous['due_date']);
        $this->assertSame('2026-12-04', $previous['grace_period_ends_on']);
        $this->assertSame('2026-12-02', $next['due_date']);
        $this->assertSame('2026-12-05', $next['grace_period_ends_on']);
        $this->assertSame($previous['amount'], $next['amount']);
    }

    public static function rejectedQuotes(): array
    {
        return [
            'tanggal sudah lewat di WIB' => ['2026-11-24', '1.00', '2026-11-24T17:00:00Z', InvoiceReason::InvalidInterval],
            'tanggal di luar bulan' => ['2026-11-31', '1.00', '2026-11-24T03:00:00Z', InvoiceReason::InvalidInterval],
            'waktu alih-alih tanggal' => ['2026-11-26T00:00:00Z', '1.00', '2026-11-24T03:00:00Z', InvoiceReason::InvalidInterval],
            'tarif NaN' => ['2026-11-26', 'NaN', '2026-11-24T03:00:00Z', InvoiceReason::InvalidRate],
            'tarif negatif' => ['2026-11-26', '-1.00', '2026-11-24T03:00:00Z', InvoiceReason::InvalidRate],
        ];
    }

    #[DataProvider('rejectedQuotes')]
    public function test_invalid_inputs_do_not_produce_an_estimate(string $start, string $rate, string $at, InvoiceReason $reason): void
    {
        try {
            (new InitialInvoicePreview(new InvoiceCalculator))->calculate($start, $rate, $at);
            $this->fail('Kalkulasi seharusnya ditolak.');
        } catch (InvoiceCalculationException $error) {
            $this->assertSame($reason, $error->reason);
        }
    }
}
