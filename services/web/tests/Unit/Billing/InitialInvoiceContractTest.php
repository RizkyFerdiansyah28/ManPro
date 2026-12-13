<?php

declare(strict_types=1);

namespace Tests\Unit\Billing;

use App\Http\Requests\Operations\ConfirmInitialPackageRequest;
use App\Models\Invoice;
use App\Models\User;
use App\Policies\InvoicePolicy;
use App\Services\Billing\InitialInvoiceIssuer;
use App\Services\Billing\InitialInvoicePreview;
use App\Services\Billing\InitialPackageRead;
use App\Services\Billing\InvoiceCalculator;
use App\Services\Billing\InvoiceCanonical;
use App\Services\Billing\InvoiceSchemaContract;
use Illuminate\Auth\Access\Gate as AccessGate;
use Illuminate\Container\Container;
use Illuminate\Support\Facades\Gate;
use Illuminate\Translation\ArrayLoader;
use Illuminate\Translation\Translator;
use Illuminate\Validation\Factory;
use PHPUnit\Framework\TestCase;

class InitialInvoiceContractTest extends TestCase
{
    private const RESIDENT = '22222222-2222-4222-8222-222222222222';

    private const CLASS_ID = '33333333-3333-4333-8333-333333333333';

    private const FAMILY = '44444444-4444-4444-8444-444444444444';

    private const PERIOD = '55555555-5555-4555-8555-555555555555';

    public function test_confirm_reuses_active_admin_policy_and_rejects_financial_overrides(): void
    {
        $request = new ConfirmInitialPackageRequest;
        $container = new Container;
        try {
            foreach ([['admin', true, true], ['admin', false, false], ['keluarga', true, false], ['perawat', true, false]] as [$role, $active, $expected]) {
                $actor = (new User)->forceFill(['role' => $role, 'is_active' => $active]);
                $gate = new AccessGate($container, fn () => $actor);
                $gate->policy(Invoice::class, InvoicePolicy::class);
                Gate::swap($gate);
                $this->assertSame($expected, $request->authorize(), $role);
            }
        } finally {
            Gate::clearResolvedInstances();
            $container->forgetInstance('gate');
        }
        $validator = new Factory(new Translator(new ArrayLoader, 'en'), $container);
        $valid = ['service_class_id' => self::CLASS_ID, 'planned_start_on' => '2028-02-29', 'request_id' => self::RESIDENT,
            'quote' => str_repeat('a', 64), 'confirmed' => true];
        $this->assertSame($valid, $validator->make($valid, $request->rules())->validated());
        foreach (['amount', 'monthly_price', 'family_id', 'bill_to_family_id', 'status', 'room_id'] as $field) {
            $this->assertTrue($validator->make([...$valid, $field => null], $request->rules())->errors()->has($field));
        }
        $this->assertTrue($validator->make([...$valid, 'confirmed' => false], $request->rules())->errors()->has('confirmed'));
    }

    public function test_quote_binds_rate_date_ledger_and_the_exact_prorated_preview(): void
    {
        $pricing = new InitialInvoicePreview(new InvoiceCalculator);
        $preview = $pricing->calculate('2028-02-29', '100.00', '2028-02-27T17:00:00.000000Z');
        $this->assertSame('3.45', $preview['amount']);
        $this->assertSame('2028-03-06', $preview['due_date']);
        $this->assertSame('2028-03-09', $preview['grace_period_ends_on']);
        $quote = InitialInvoiceIssuer::quote(self::RESIDENT, self::FAMILY, self::PERIOD, self::CLASS_ID, '2028-02-29', '100.00', $preview);
        $this->assertNotSame($quote, InitialInvoiceIssuer::quote(self::RESIDENT, self::FAMILY, self::RESIDENT, self::CLASS_ID, '2028-02-29', '100.00', $preview));
        $this->assertNotSame($quote, InitialInvoiceIssuer::quote(self::RESIDENT, self::RESIDENT, self::PERIOD, self::CLASS_ID, '2028-02-29', '100.00', $preview));
        $this->assertNotSame($quote, InitialInvoiceIssuer::quote(self::RESIDENT, self::FAMILY, self::PERIOD, self::CLASS_ID, '2028-02-29', '100.01', $preview));
        $this->assertNotSame($quote, InitialInvoiceIssuer::quote(self::RESIDENT, self::FAMILY, self::PERIOD, self::CLASS_ID, '2028-02-29', '100.00',
            $pricing->calculate('2028-02-29', '100.00', '2028-02-28T17:00:00.000000Z')));
        $intent = InitialInvoiceIssuer::intent(self::RESIDENT, self::CLASS_ID, '2028-02-29', $quote);
        $this->assertSame($intent, InitialInvoiceIssuer::intent(self::RESIDENT, self::CLASS_ID, '2028-02-29', $quote));
        $this->assertNotSame($intent, InitialInvoiceIssuer::intent(self::RESIDENT, self::CLASS_ID, '2028-02-28', $quote));
    }

    public function test_replacement_quote_binds_the_cancelled_source_and_full_rate(): void
    {
        $preview = (new InitialInvoicePreview(new InvoiceCalculator))
            ->calculate('2028-02-29', '100.00', '2028-02-27T17:00:00.000000Z', fullCycle: true);
        $this->assertSame('100.00', $preview['amount']);
        $quote = fn (?string $source) => InitialInvoiceIssuer::quote(self::RESIDENT, self::FAMILY, self::PERIOD,
            self::CLASS_ID, '2028-02-29', '100.00', $preview, $source);
        $this->assertNotSame($quote(null), $quote(self::RESIDENT));
        $this->assertNotSame($quote(self::RESIDENT), $quote(self::FAMILY));
        $this->assertSame($quote(self::RESIDENT), $quote(self::RESIDENT));
    }

    public function test_catalog_fingerprint_source_is_versioned_and_ddl_declares_mutually_exclusive_sources(): void
    {
        $root = dirname(__DIR__, 3).'/database/migrations/';
        $package = str_replace("\r\n", "\n", file_get_contents($root.'2026_11_24_000012_create_initial_service_packages.php'));
        $extension = str_replace("\r\n", "\n", file_get_contents($root.'2026_11_24_000013_support_initial_package_invoices.php'));
        $v1 = '17c0f079263ed8fc89faf09acc661c52beee1447c9c75f2c1c1ea12e861048c0';
        $this->assertSame(InvoiceSchemaContract::ONBOARDING_SHA256, InvoiceCanonical::digest('silansia.invoice.schema.pg18.onboarding.v2', [
            $v1, hash('sha256', $package), hash('sha256', $extension),
        ]));
        $this->assertStringContainsString('UNIQUE (elderly_id)', $package);
        $this->assertSame(2, substr_count($extension, 'CHECK ((service_enrollment_id IS NULL) <> (initial_service_package_id IS NULL))'));
        $this->assertStringContainsString('UNIQUE (initial_service_package_id)', $extension);
        $this->assertStringContainsString('DEFERRABLE INITIALLY DEFERRED', $extension);
        $this->assertStringContainsString("root.status <> 'paid'", $extension);
    }

    public function test_family_projection_binds_current_viewer_and_financial_snapshot_without_exposing_witness(): void
    {
        $sql = InitialPackageRead::projection(family: true);
        $this->assertStringContainsString('WHERE p.elderly_id=o.id AND p.family_id = (SELECT id FROM eligible)', $sql);
        $this->assertStringContainsString('i.bill_to_family_id=p.family_id', $sql);
        $this->assertStringContainsString("THEN 'needs_review'", $sql);
        $this->assertStringContainsString("WHEN i.status='paid' THEN 'awaiting_activation'", $sql);
        $this->assertStringNotContainsString("'financial_ownership_period_id'", $sql);
        $this->assertStringNotContainsString("'family_id'", $sql);
    }
}
