<?php

declare(strict_types=1);

namespace Tests\Unit\Billing;

use App\Services\Billing\InvoiceCanonical;
use App\Services\Billing\InvoiceSchemaContract;
use App\Services\Billing\MonthlyCycleSchemaDelta;
use Illuminate\Container\Container;
use Illuminate\Foundation\Application;
use PHPUnit\Framework\TestCase;

class InitialServicePackagesMigrationTest extends TestCase
{
    public function test_cycle_schema_preserves_legacy_validation_and_pins_reviewed_definitions(): void
    {
        $previous = Container::getInstance();
        $root = dirname(__DIR__, 3);
        new Application($root);
        try {
            $sql = MonthlyCycleSchemaDelta::routines();
        } finally {
            Container::setInstance($previous);
        }
        $this->assertSame(6, preg_match_all('/^CREATE (?:OR REPLACE )?FUNCTION/m', $sql));
        $this->assertStringContainsString('calendar-wib-daily-half-up-v1', $sql);
        $this->assertStringContainsString('round(package.monthly_price * days / days_in_month, 2)', $sql);
        $this->assertStringContainsString("revision.amount IS DISTINCT FROM (CASE WHEN revision.policy_version='wib-anniversary-full-v2'", $sql);
        $this->assertStringContainsString('wib-anniversary-full-v2', $sql);
        $this->assertStringContainsString('billing_cycle_overlap', $sql);
        $this->assertStringContainsString('billing_cycle_new_revision_policy', $sql);
        $this->assertStringContainsString('billing_cycle_replacement_predecessor', $sql);
        $this->assertStringContainsString("used.details->>'replaces_invoice_id'=replaces", $sql);
        $indexes = MonthlyCycleSchemaDelta::uniquenessStatements();
        $this->assertStringContainsString("WHERE status<>'cancelled'", $indexes[0]);
        $this->assertStringContainsString("WHERE status<>'needs_review'", $indexes[2]);
        $files = ['app/Services/Billing/MonthlyCycleSchemaDelta.php', 'database/migrations/2026_11_25_000015_enable_billing_anniversary_cycles.php'];
        $hashes = array_map(static fn ($file) => hash('sha256', str_replace("\r\n", "\n", file_get_contents($root.'/'.$file))), $files);
        $this->assertSame(InvoiceSchemaContract::FULL_CYCLE_SHA256,
            InvoiceCanonical::digest('silansia.invoice.schema.pg18.anniversary.v3', [InvoiceSchemaContract::ONBOARDING_SHA256, ...$hashes]));
    }

    public function test_draft_creates_only_the_new_table_with_resident_uniqueness_and_a_scoped_owner_witness(): void
    {
        // Inspect the declaration without evaluating the migration file.
        $sql = file_get_contents(__DIR__.'/../../../database/migrations/2026_11_24_000012_create_initial_service_packages.php');
        $this->assertSame(1, substr_count($sql, 'CREATE TABLE '));
        $this->assertStringContainsString('CREATE TABLE public.initial_service_packages', $sql);
        $this->assertStringNotContainsString('ALTER TABLE', $sql);
        $this->assertStringContainsString('UNIQUE (elderly_id)', $sql);
        $this->assertStringContainsString('FOREIGN KEY (financial_ownership_period_id, elderly_id, family_id)', $sql);
        $this->assertStringContainsString("monthly_price <> 'NaN'::numeric AND monthly_price >= 0", $sql);
    }
}
