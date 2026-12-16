<?php

declare(strict_types=1);

use App\Http\Requests\Api\V1\FallDetectionRequest;
use App\Http\Requests\Api\V1\GaitObservationRequest;
use App\Support\AiGateway\EventPayload;
use App\Support\AiGateway\RequestSignature;
use Illuminate\Translation\ArrayLoader;
use Illuminate\Translation\Translator;
use Illuminate\Validation\Factory;

// Vector sintetis dari stdin. Laravel application dan koneksi DB tidak di-bootstrap.
require dirname(__DIR__, 2).'/vendor/autoload.php';

try {
    $cases = json_decode(stream_get_contents(STDIN, 32768), true, 16, JSON_THROW_ON_ERROR);
    $validator = new Factory(new Translator(new ArrayLoader, 'en'));
    $verified = [];
    foreach ($cases as $vector) {
        $body = $vector['body'];
        $headers = $vector['headers'];
        $decoded = json_decode($body, true, 8, JSON_THROW_ON_ERROR);
        $type = $decoded['event_type'] ?? '';
        [$request, $path] = match ($type) {
            'fall' => [new FallDetectionRequest, '/api/ai/v1/fall-detections'],
            'gait' => [new GaitObservationRequest, '/api/ai/v1/gait-observations'],
            default => throw new RuntimeException('fixture_type_invalid'),
        };
        $sign = static fn (string $bytes): string => 'Silansia-HMAC-SHA256 '.RequestSignature::sign(
            $vector['audience'], $path, $headers['X-Silansia-Source'], $headers['X-Silansia-Key'],
            $headers['X-Silansia-Timestamp'], $headers['X-Silansia-Nonce'], $bytes, $vector['secret'],
        );
        if (! hash_equals($sign($body), $headers['Authorization'])
            || hash_equals($sign($body.' '), $headers['Authorization'])
            || $vector['path'] !== $path) {
            throw new RuntimeException('signature_vector_mismatch');
        }
        $request->attributes->set('ai_payload', $decoded);
        $validated = $validator->make($request->validationData(), $request->rules())->validate();
        $payload = new EventPayload($validated);
        if ($payload->externalId($headers['X-Silansia-Source']) !== $vector['external_id']
            || $payload->values['occurred_at'] !== $decoded['occurred_at']
            || $payload->values['confidence'] !== $decoded['confidence']
            || $payload->values['category'] !== ($decoded['category'] ?? null)) {
            throw new RuntimeException('payload_vector_mismatch');
        }
        $verified[] = $type;
    }
    if ($verified !== ['fall', 'gait']) {
        throw new RuntimeException('fixture_coverage_invalid');
    }
    echo json_encode(['ok' => true, 'verified' => $verified], JSON_THROW_ON_ERROR).PHP_EOL;
} catch (Throwable $error) {
    echo json_encode(['ok' => false, 'failure_class' => $error::class], JSON_THROW_ON_ERROR).PHP_EOL;
    exit(1);
}
