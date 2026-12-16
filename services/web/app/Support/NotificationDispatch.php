<?php

namespace App\Support;

use App\Jobs\ReconcileFallNotifications;
use Illuminate\Support\Facades\Bus;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

final class NotificationDispatch
{
    public static function afterCommit(string $incidentId, bool $demo = false): void
    {
        try {
            DB::afterCommit(function () use ($incidentId, $demo) {
                try {
                    $job = new ReconcileFallNotifications($incidentId);
                    if ($demo) {
                        Bus::dispatchSync($job);
                    } else {
                        Bus::dispatch($job);
                    }
                } catch (Throwable) {
                    self::warning();
                }
            });
        } catch (Throwable) {
            self::warning();
        }
    }

    private static function warning(): void
    {
        try {
            Log::warning('notifications_dispatch_failed');
        } catch (Throwable) {
            // Kegagalan logger juga tidak boleh mengubah hasil commit keselamatan.
        }
    }
}
