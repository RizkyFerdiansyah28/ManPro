<?php

namespace Tests\Unit;

use App\Http\Requests\Operations\InitialPackagePreviewRequest;
use App\Http\Resources\ServiceClassResource;
use App\Models\Elderly;
use App\Models\ServiceClass;
use App\Models\ServiceEnrollment;
use App\Models\User;
use App\Policies\ElderlyPolicy;
use App\Policies\ServiceEnrollmentPolicy;
use App\Services\ResidentOperationsReadService;
use App\Support\CanonicalServiceClasses;
use Carbon\CarbonImmutable;
use Illuminate\Auth\Access\Gate as AccessGate;
use Illuminate\Container\Container;
use Illuminate\Http\Request;
use Illuminate\Routing\Route;
use Illuminate\Support\Facades\Gate;
use Illuminate\Translation\ArrayLoader;
use Illuminate\Translation\Translator;
use Illuminate\Validation\Factory;
use PHPUnit\Framework\TestCase;

class InitialPackagePreviewTest extends TestCase
{
    private const CLASS_ID = '12345678-1234-4234-8234-123456789abc';

    public function test_options_keep_only_active_canonical_classes_with_a_configured_price(): void
    {
        $vip = new ServiceClass([...CanonicalServiceClasses::DEFINITIONS['vip'],
            'code' => 'vip', 'name' => 'VIP', 'monthly_price' => '1234567.89', 'is_active' => true]);
        $vip->id = self::CLASS_ID;
        $zero = new ServiceClass([...CanonicalServiceClasses::DEFINITIONS['class_2'],
            'code' => 'class_2', 'name' => 'Kelas 2', 'monthly_price' => '0.00', 'is_active' => true]);
        $inactive = clone $vip;
        $inactive->is_active = false;
        $unpriced = clone $vip;
        $unpriced->monthly_price = null;
        $noncanonical = clone $vip;
        $noncanonical->family_live_cctv = false;

        $options = (new ResidentOperationsReadService)->initialPackageOptions(collect([$inactive, $vip, $unpriced, $noncanonical, $zero]));

        $this->assertSame(['vip', 'class_2'], $options->pluck('code')->all());
        $this->assertSame(['1234567.89', '0.00'], $options->pluck('monthly_price')->all());
        $this->assertSame(self::CLASS_ID, $options[0]['id']);
        $this->assertSame('private', $options[0]['room_type']);
        $this->assertSame(CanonicalServiceClasses::DEFINITIONS['vip'], $options[0]['approved_benefits']);
        $this->assertArrayNotHasKey('rooms_count', $options[0]);
        $vip->rooms_count = 2;
        $this->assertSame(2, (new ServiceClassResource($vip))->toArray(new Request)['rooms_count']);
    }

    public function test_preview_accepts_a_date_for_prefill_and_uses_the_wib_calendar_without_accepting_financial_overrides(): void
    {
        $factory = new Factory(new Translator(new ArrayLoader, 'en'), new Container);
        CarbonImmutable::withTestNow(CarbonImmutable::parse('2026-11-24T17:00:00Z'), function () use ($factory): void {
            $request = new InitialPackagePreviewRequest;
            $rules = $request->rules();
            $class = ['service_class_id' => self::CLASS_ID];
            $valid = [...$class, 'planned_start_on' => '2026-11-25'];
            $dateOnly = ['planned_start_on' => '2026-11-25'];

            $this->assertSame('2026-11-25', $request->minimumStartDate());
            $this->assertTrue($factory->make([], $rules)->passes());
            $this->assertSame($valid, $factory->make($valid, $rules)->validated());
            $this->assertSame($dateOnly, $factory->make($dateOnly, $rules)->validated());
            $this->assertSame(['view' => 'saved'], $factory->make(['view' => 'saved'], $rules)->validated());
            $this->assertTrue($factory->make(['planned_start_on' => '2026-11-26'], $rules)->passes());

            foreach ([
                [$class, 'planned_start_on'],
                [['planned_start_on' => '2026-11-24'], 'planned_start_on'],
                [array_replace($valid, ['service_class_id' => 'bad']), 'service_class_id'],
                [array_replace($valid, ['planned_start_on' => '2026-11-24']), 'planned_start_on'],
                [array_replace($valid, ['planned_start_on' => '2026-11-31']), 'planned_start_on'],
                [['view' => 'edit'], 'view'],
                [[...$valid, 'monthly_price' => '0.00'], 'monthly_price'],
                [[...$valid, 'amount' => '0.00'], 'amount'],
                [[...$valid, 'family_id' => self::CLASS_ID], 'family_id'],
                [[...$valid, 'room_id' => self::CLASS_ID], 'room_id'],
            ] as [$input, $field]) {
                $this->assertTrue($factory->make($input, $rules)->errors()->has($field), $field);
            }
        });
    }

    public function test_preview_uses_the_existing_admin_policy_and_family_read_access_is_scoped(): void
    {
        $resident = new Elderly(['family_id' => self::CLASS_ID]);
        $route = (new Route('GET', '/', fn () => null))->bind(Request::create('/'));
        $route->setParameter('elderly', $resident);

        try {
            foreach ([['admin', true, true], ['admin', false, false], ['keluarga', true, false], ['perawat', true, false]] as [$role, $active, $allowed]) {
                $user = (new User)->forceFill(['role' => $role, 'is_active' => $active, 'id' => self::CLASS_ID]);
                $policy = new AccessGate(new Container, fn () => $user);
                $policy->policy(ServiceEnrollment::class, ServiceEnrollmentPolicy::class);
                Gate::swap($policy);
                $request = (new InitialPackagePreviewRequest)->setRouteResolver(fn () => $route);
                $this->assertSame($allowed, $request->authorize(), $role);
            }
        } finally {
            Gate::clearResolvedInstance('gate');
        }

        $family = (new User)->forceFill(['role' => 'keluarga', 'is_active' => true, 'id' => self::CLASS_ID]);
        $otherFamily = (clone $family)->forceFill(['id' => '12345678-1234-4234-8234-123456789abd']);
        $this->assertTrue((new ElderlyPolicy)->view($family, $resident));
        $this->assertFalse((new ElderlyPolicy)->view($otherFamily, $resident));
        $this->assertFalse((new ElderlyPolicy)->create($family));
    }
}
