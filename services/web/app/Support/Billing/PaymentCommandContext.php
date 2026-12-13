<?php

declare(strict_types=1);

namespace App\Support\Billing;

use App\Services\Billing\DevelopmentBillingAdmission;
use App\Services\Billing\InvoiceStagingAdmission;
use App\Services\Billing\PaymentFailure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Str;
use Throwable;

final class PaymentCommandContext
{
    private const COMMAND_LIFETIME = 300;

    // Commands issued in the same second as the observation also have to expire.
    public const HOLD_INSPECTION_WAIT = self::COMMAND_LIFETIME + 1;

    private const HOLD_INSPECTION = 'hold-inspection';

    private const HOLD_INSPECTION_LIFETIME = 900;

    public function beginHoldInspection(Request $request, string $invoice, string $revision): string
    {
        return $this->issue($request, self::HOLD_INSPECTION, ['invoice_id' => $invoice, 'revision_id' => $revision]);
    }

    public function checkHoldInspection(Request $request, string $token, string $invoice, string $revision): int
    {
        $data = $this->read($request, $token, self::HOLD_INSPECTION);
        if ($data['invoice_id'] !== $invoice || $data['revision_id'] !== $revision) {
            throw new PaymentFailure('context_invalid');
        }

        return self::remainingHoldSeconds($data['issued_at'], time());
    }

    public static function remainingHoldSeconds(int $observedAt, int $now): int
    {
        return max(0, $observedAt + self::HOLD_INSPECTION_WAIT - $now);
    }

    public function issue(Request $request, string $purpose, array $facts = []): string
    {
        $issuedAt = time();

        return Crypt::encryptString(json_encode(['v' => 1, 'purpose' => $purpose, 'actor' => $request->user()->id,
            'session' => $this->session($request), 'audience' => $this->audience(), 'issued_at' => $issuedAt,
            'expires_at' => $issuedAt + $this->lifetime($purpose),
            'request_id' => (string) Str::uuid(), ...$facts], JSON_THROW_ON_ERROR));
    }

    public function read(Request $request, string $token, string $purpose, bool $expired = false): array
    {
        try {
            $data = json_decode(Crypt::decryptString($token), true, 16, JSON_THROW_ON_ERROR);
            if (! is_array($data) || ($data['v'] ?? null) !== 1 || ($data['purpose'] ?? null) !== $purpose
                || ($data['actor'] ?? null) !== $request->user()->id || ($data['session'] ?? null) !== $this->session($request)
                || ($data['audience'] ?? null) !== $this->audience() || ! is_int($data['expires_at'] ?? null)
                || ! is_int($data['issued_at'] ?? null) || $data['issued_at'] > time()
                || $this->lifetime($purpose) !== $data['expires_at'] - $data['issued_at'] || ! Str::isUuid($data['request_id'] ?? '')) {
                throw new PaymentFailure('context_invalid');
            }
        } catch (Throwable) {
            throw new PaymentFailure('context_invalid');
        }
        if (! $expired && $data['expires_at'] < time()) {
            throw new PaymentFailure('context_expired');
        }

        return $data;
    }

    private function lifetime(string $purpose): int
    {
        return $purpose === self::HOLD_INSPECTION ? self::HOLD_INSPECTION_LIFETIME : self::COMMAND_LIFETIME;
    }

    private function session(Request $request): string
    {
        return hash_hmac('sha256', $request->session()->getId(), 'silansia.payment.session.v1|'.config('app.key'));
    }

    private function audience(): string
    {
        $scope = match (true) {
            app()->environment('local') => app(DevelopmentBillingAdmission::class)->audienceScope(),
            InvoiceStagingAdmission::paymentsActive() => InvoiceStagingAdmission::scannerBinding(),
            default => getenv('SILANSIA_TEST_IDENTITY') ?: 'operational-disabled',
        };

        return hash('sha256', 'silansia.payment.http.v1|'.$scope);
    }
}
