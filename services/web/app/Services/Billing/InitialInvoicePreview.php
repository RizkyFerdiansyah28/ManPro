<?php

declare(strict_types=1);

namespace App\Services\Billing;

use DateTimeImmutable;

final class InitialInvoicePreview
{
    public function __construct(private readonly InvoiceCalculator $calculator) {}

    /** @return array{period_ends_on: string, chargeable_days: int, days_in_month: int, amount: string, due_date: string, grace_period_ends_on: string} */
    public function calculate(string $plannedStartOn, string $monthlyRate, string $asOf, bool $fullCycle = false): array
    {
        $result = $this->price($plannedStartOn, $monthlyRate, $asOf, $fullCycle);

        return $this->estimate($plannedStartOn, $asOf, $result);
    }

    public function estimate(string $plannedStartOn, string $asOf, InvoiceCalculationResult $result): array
    {
        [$monthStart] = BillingTime::month(substr($plannedStartOn, 0, 7).'-01');
        $periodEnd = BillingTime::instant($result->effectiveEndedAt)->setTimezone($monthStart->getTimezone());
        [$dueDate, $graceEndsOn] = InvoiceDueDates::fromIssuedAt($asOf);

        return [
            'period_ends_on' => $periodEnd->modify('-1 day')->format('Y-m-d'),
            'policy_version' => $result->policyVersion,
            'chargeable_days' => $result->chargeableDays,
            'days_in_month' => $result->daysInMonth,
            'amount' => $result->amount,
            'due_date' => $dueDate,
            'grace_period_ends_on' => $graceEndsOn,
        ];
    }

    public function price(string $plannedStartOn, string $monthlyRate, string $asOf, bool $fullCycle = false): InvoiceCalculationResult
    {
        if (! preg_match('/\A(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}\z/', $plannedStartOn)) {
            throw new InvoiceCalculationException(InvoiceReason::InvalidInterval);
        }

        $month = substr($plannedStartOn, 0, 7).'-01';
        [$monthStart] = BillingTime::month($month);
        $zone = $monthStart->getTimezone();
        $start = DateTimeImmutable::createFromFormat('!Y-m-d', $plannedStartOn, $zone);
        if ($start === false || $start->format('Y-m-d') !== $plannedStartOn
            || $plannedStartOn < BillingTime::instant($asOf)->setTimezone($zone)->format('Y-m-d')) {
            throw new InvoiceCalculationException(InvoiceReason::InvalidInterval);
        }

        $result = $this->calculator->calculate(new InvoiceCalculationInput(
            $month, BillingTime::format($start), null, $monthlyRate,
            $fullCycle ? InvoiceCalculator::FULL_CYCLE_POLICY : InvoiceCalculator::POLICY_VERSION,
        ));
        if ($result->amount === null) {
            throw new InvoiceCalculationException(InvoiceReason::InvalidInterval);
        }

        return $result;
    }
}
