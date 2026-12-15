<?php

namespace App\Support\AiGateway;

use App\Exceptions\AiGatewayException;
use App\Services\Billing\InvoiceStagingAdmission;
use Illuminate\Cache\DatabaseStore;
use Illuminate\Cache\Repository;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

final class RemoteDemoGateway
{
    public const ORIGIN = 'https://silansia.web.id';

    public const AUDIENCE = 'silansia-remote-demo';

    public const CONTROL_AUDIENCE = 'silansia-remote-demo-control';

    public const CPU_AUDIENCE = 'silansia-vps-cpu';

    public static function cpu(): bool
    {
        return config('ai_gateway.vps_cpu') === true;
    }

    public static function requested(): bool
    {
        return self::cpu() || config('ai_gateway.remote_demo') === true;
    }

    public static function audience(bool $control = false): string
    {
        $event = self::cpu() ? self::CPU_AUDIENCE : self::AUDIENCE;

        return $control ? $event.'-control' : $event;
    }

    public static function enabled(): bool
    {
        return app()->environment(InvoiceStagingAdmission::ENVIRONMENT)
            && config('app.url') === self::ORIGIN
            && (self::cpu() !== (config('ai_gateway.remote_demo') === true))
            && config('ai_gateway.enabled') === false
            && config('ai_gateway.local_development') === false
            && config('ai_operations.gait_delivery') === false
            && (string) config('database.connections.pgsql.port') === '55481'
            && config('ai_operations.normalize_video') === true;
    }

    public static function admits(Request $request): bool
    {
        return self::enabled() && $request->isSecure()
            && InvoiceStagingAdmission::allowsTransport($request)
            && self::sourceAddressAllowed($request)
            && ! $request->headers->has('Origin') && ! $request->headers->has('Cookie');
    }

    public static function sourceAddressAllowed(Request $request): bool
    {
        return ! self::cpu() || $request->server->get('REMOTE_ADDR') === '127.0.0.1';
    }

    public static function source(): array
    {
        $id = config('ai_gateway.remote_source_id');
        $registry = app(SourceRegistry::class)->parse(config('ai_gateway.remote_sources_json'));
        $source = SourceRegistry::uuid($id) ? ($registry[$id] ?? []) : [];
        if (count($registry) !== 1 || ($source['enabled'] ?? false) !== true
            || count($source['camera_ids']) !== 1 || $source['event_types'] !== ['fall']
            || ! SourceRegistry::uuid($source['demo_perawat_id'] ?? null)
            || ! SourceRegistry::uuid($source['demo_family_id'] ?? null)
            || $source['demo_perawat_id'] === $source['demo_family_id']
            || count($source['keys']) < 1 || count($source['keys']) > 2
            || ! collect($source['keys'])->every(fn ($key) => preg_match('/\Aremote_event_[a-f0-9]{64}\z/', $key['secret']))) {
            throw AiGatewayException::unavailable();
        }

        return $source;
    }

    public static function cache(): Repository
    {
        $cache = Cache::store('database');
        if (config('ai_gateway.cache_store') !== 'database' || config('cache.stores.database.table') !== 'cache'
            || ! $cache->getStore() instanceof DatabaseStore
            || DB::connection()->getDriverName() !== 'pgsql'
            || $cache->getStore()->getConnection() !== DB::connection()) {
            throw AiGatewayException::unavailable();
        }

        return $cache;
    }

    public static function controlSecret(string $keyId): ?string
    {
        $keys = json_decode((string) config('ai_gateway.remote_control_keys_json'), true, 3);
        if (! is_array($keys) || count($keys) < 1 || count($keys) > 2) {
            return null;
        }
        foreach ($keys as $id => $key) {
            if (! SourceRegistry::uuid($id) || ! is_string($key) || ! preg_match('/\Aremote_control_[a-f0-9]{64}\z/', $key)) {
                return null;
            }
        }

        return $keys[$keyId] ?? null;
    }
}
