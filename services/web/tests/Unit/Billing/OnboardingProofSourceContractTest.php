<?php

declare(strict_types=1);

namespace Tests\Unit\Billing;

use App\Services\Billing\ProofScanSchemaContract;
use Illuminate\Container\Container;
use Illuminate\Foundation\Application;
use Illuminate\Support\Facades\DB;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class OnboardingProofSourceContractTest extends TestCase
{
    public static function scannerCatalogs(): array
    {
        return ['owned testing' => [false], 'development' => [true]];
    }

    #[DataProvider('scannerCatalogs')]
    public function test_real_onboarding_readiness_source_and_existing_migration_pins_prepare_offline(bool $development): void
    {
        $previousContainer = Container::getInstance();
        $previousFacade = DB::getFacadeApplication();
        $app = new Application(dirname(__DIR__, 3));
        $app->instance('db', new class
        {
            public function transactionLevel(): int
            {
                return 0;
            }
        });
        DB::clearResolvedInstance('db');
        DB::setFacadeApplication($app);
        try {
            $this->expectNotToPerformAssertions();
            (new ProofScanSchemaContract)->prepareExpected($development);
        } finally {
            DB::clearResolvedInstance('db');
            DB::setFacadeApplication($previousFacade);
            Container::setInstance($previousContainer);
        }
    }
}
