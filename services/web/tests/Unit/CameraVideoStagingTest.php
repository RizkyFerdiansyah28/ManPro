<?php

declare(strict_types=1);

namespace Tests\Unit;

use App\Services\Billing\InvoiceStagingAdmission;
use App\Services\CameraVideoNormalizer;
use App\Support\CameraVideoStagingSchema;
use Illuminate\Config\Repository;
use Illuminate\Container\Container;
use Illuminate\Database\Connection;
use Illuminate\Foundation\Application;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class CameraVideoStagingTest extends TestCase
{
    public static function profiles(): array
    {
        return [
            'local development' => ['local', 'http://127.0.0.1:8000', true, true, true],
            'isolated testing' => ['testing', 'http://localhost', false, true, true],
            'demo opt-in' => [InvoiceStagingAdmission::ENVIRONMENT, InvoiceStagingAdmission::HTTPS_ORIGIN, false, true, true],
            'demo default off' => [InvoiceStagingAdmission::ENVIRONMENT, InvoiceStagingAdmission::HTTPS_ORIGIN, false, false, false],
            'demo debug' => [InvoiceStagingAdmission::ENVIRONMENT, InvoiceStagingAdmission::HTTPS_ORIGIN, true, true, false],
            'demo preview' => [InvoiceStagingAdmission::ENVIRONMENT, InvoiceStagingAdmission::ORIGIN, false, true, false],
            'other origin' => [InvoiceStagingAdmission::ENVIRONMENT, 'https://example.test', false, true, false],
            'other environment' => ['production', InvoiceStagingAdmission::HTTPS_ORIGIN, false, true, false],
        ];
    }

    #[DataProvider('profiles')]
    public function test_normalization_is_opt_in_and_limited_to_approved_profiles(string $environment, string $url, bool $debug, bool $enabled, bool $expected): void
    {
        $previous = Container::getInstance();
        $app = new Application(dirname(__DIR__, 2));
        $app->detectEnvironment(static fn (): string => $environment);
        $app->instance('config', new Repository([
            'app' => ['url' => $url, 'debug' => $debug],
            'ai_operations' => ['normalize_video' => $enabled],
        ]));
        try {
            $this->assertSame($expected, CameraVideoNormalizer::enabled());
        } finally {
            Container::setInstance($previous);
        }
    }

    public static function histories(): array
    {
        $m17 = CameraVideoStagingSchema::MIGRATION;

        return [
            'existing exact history' => [['base', 'payments'], null, true],
            'single approved append' => [['base', 'payments', $m17], 5, true],
            'incomplete schema' => [['base', 'payments', $m17], 4, false],
            'different order' => [['base', $m17, 'payments'], null, false],
            'missing payment migration' => [['base', $m17], null, false],
            'other appended migration' => [['base', 'payments', $m17, 'unapproved'], null, false],
        ];
    }

    #[DataProvider('histories')]
    public function test_staging_history_allows_only_the_exact_video_append(array $history, ?int $columnCount, bool $expected): void
    {
        $db = $this->createMock(Connection::class);
        if ($columnCount === null) {
            $db->expects($this->never())->method('scalar');
        } else {
            $db->expects($this->once())->method('scalar')->willReturn($columnCount);
        }

        $this->assertSame($expected, CameraVideoStagingSchema::matchesHistory($db, $history, ['base', 'payments']));
    }
}
