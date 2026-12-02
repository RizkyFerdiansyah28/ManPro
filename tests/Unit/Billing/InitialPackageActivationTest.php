<?php

declare(strict_types=1);

namespace Tests\Unit\Billing;

use App\Services\Billing\AcademicProofScanner;
use App\Services\Billing\InitialPackageActivation;
use App\Services\Billing\PaymentImageValidator;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class InitialPackageActivationTest extends TestCase
{
    public static function conditions(): array
    {
        return [
            'paid on agreed day' => [[], 'family', true, 'vip', 'paid', '2026-11-24', null],
            'unpaid' => [[], 'family', true, 'vip', 'unpaid', '2026-11-24', 'requires_payment'],
            'missing invoice' => [[], 'family', true, 'vip', null, '2026-11-24', 'requires_payment'],
            'cancelled' => [[], 'family', true, 'vip', 'cancelled', '2026-11-24', 'needs_review'],
            'new family' => [[], 'other', true, 'vip', 'paid', '2026-11-24', 'needs_review'],
            'closed ledger even for current family' => [[], 'family', false, 'vip', 'paid', '2026-11-24', 'needs_review'],
            'wrong class' => [[], 'family', true, 'class_2', 'paid', '2026-11-24', 'needs_review'],
            'early date' => [[], 'family', true, 'vip', 'paid', '2026-11-23', 'future_start'],
            'late date' => [[], 'family', true, 'vip', 'paid', '2026-11-25', 'needs_review'],
            'review hold' => [['status' => 'needs_review'], 'family', true, 'vip', 'paid', '2026-11-24', 'needs_review'],
        ];
    }

    #[DataProvider('conditions')]
    public function test_activation_guard(array $overrides, string $family, bool $open, string $class, ?string $invoice, string $today, ?string $expected): void
    {
        $package = (object) ['status' => 'confirmed', 'family_id' => 'family', 'service_class_id' => 'vip', 'planned_start_on' => '2026-11-24', ...$overrides];
        $this->assertSame($expected, InitialPackageActivation::blockedReason($package, $family, $open, $class, $invoice, $today));
    }

    public function test_demo_download_roundtrips_png_bytes_for_the_existing_validator_and_academic_adapter(): void
    {
        $bytes = base64_decode(base64_encode(AcademicProofScanner::fixtureBytes('clean')), true);
        $mime = (new PaymentImageValidator)->validate($bytes, 'png');
        $this->assertSame('image/png', $mime);
        $this->assertSame('clean', (new AcademicProofScanner)->scan([
            'is_simulation' => true,
            'scanner_identity' => 'synthetic_mock',
            'stage_id' => 'synthetic_stage_v1',
            'adapter_timeout_seconds' => 5,
            'proof_reference' => '12345678-1234-4234-8234-123456789abc',
            'proof_sha256' => hash('sha256', $bytes),
            'proof_size_bytes' => strlen($bytes),
            'proof_mime' => $mime,
        ]));
    }
}
