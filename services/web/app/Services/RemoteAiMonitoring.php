<?php

namespace App\Services;

use App\Exceptions\AiGatewayException;
use App\Models\Camera;
use App\Support\AiGateway\RemoteDemoGateway;
use Illuminate\Cache\Repository;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\StreamedResponse;

final class RemoteAiMonitoring
{
    private const CACHE_KEY = 'silansia-remote-ai:worker';

    private const STATES = ['downloading', 'starting', 'loading_models', 'warming_up', 'running', 'stopping', 'completed', 'error'];

    private const TERMINAL = ['completed', 'cancelled', 'error'];

    public function options(): array
    {
        $source = RemoteDemoGateway::source();

        return Camera::whereNull('archived_at')->whereKey($source['camera_ids'])->where('name', 'like', 'Simulasi Pameran %')->get()
            ->map(fn (Camera $camera) => ['id' => $camera->id, 'name' => $camera->name, 'active' => $camera->is_active,
                'video' => $camera->video_upload_status ?? 'unprepared'])->all();
    }

    public function status(): array
    {
        return $this->publicStatus(RemoteDemoGateway::cache()->get(self::CACHE_KEY, []));
    }

    public function ensureCameraIdle(string $camera): void
    {
        $command = RemoteDemoGateway::cache()->get(self::CACHE_KEY, [])['command'] ?? [];
        if ($this->busy($command) && $camera === $command['camera']) {
            $this->reject('Hentikan monitoring dan tunggu pelepasan kamera sebelum menonaktifkannya.');
        }
    }

    public function start(array $ids): array
    {
        $source = RemoteDemoGateway::source();
        if ($ids !== $source['camera_ids']) {
            $this->reject('Pilih satu kamera yang dipetakan ke worker demo.');
        }

        return $this->withState(function (array &$state) use ($ids, $source) {
            $status = $this->publicStatus($state);
            if (! $status['worker_online'] || $status['busy'] || ($state['idle'] ?? false) !== true) {
                $this->reject('Worker demo harus online dan siap sebelum monitoring dimulai.');
            }
            $camera = Camera::find($ids[0]);
            $period = $camera?->openOperatingPeriods()->first();
            $artifact = $this->verifiedArtifact($camera, $period);
            $stays = $camera?->room?->activeStays()->with('elderly')->get();
            if (! $artifact || $stays?->count() !== 1 || $stays->sole()->elderly?->family_id !== $source['demo_family_id']) {
                $this->reject('Siapkan kamera video aktif dan penghuni demo yang dipetakan sebelum memulai.');
            }
            $state['command'] = [
                'id' => (string) Str::uuid(), 'instance' => $state['instance'], 'camera' => $camera->id,
                'period' => $period->id, 'source' => $source['id'],
                'opened_at' => $period->opened_at->utc()->format('Y-m-d\TH:i:s.u\Z'),
                'key' => $state['key'], 'sha256' => $artifact['sha256'], 'size' => $artifact['size'],
                'expires' => time() + 20, 'deadline' => time() + 160, 'state' => 'queued', 'stop' => false,
            ];

            return $this->publicStatus($state);
        });
    }

    public function stop(): array
    {
        return $this->withState(function (array &$state) {
            if ($this->busy($state['command'] ?? [])) {
                $state['command']['stop'] = true;
                if ($state['command']['state'] === 'queued') {
                    $state['command']['state'] = 'cancelled';
                }
            }

            return $this->publicStatus($state);
        });
    }

    public function exchange(array $input): array
    {
        $source = RemoteDemoGateway::source();
        abort_unless(($source['keys'][$input['event_key']]['enabled'] ?? false) === true, 403);

        return $this->withState(function (array &$state) use ($input, $source) {
            $now = time();
            $command = $state['command'] ?? [];
            $sameInstance = ($state['instance'] ?? null) === $input['instance'];
            if (! $sameInstance && (($state['seen'] ?? 0) + 15 > $now || $this->busy($command))) {
                abort(409);
            }
            $state['instance'] = $input['instance'];
            $state['key'] = $input['event_key'];
            $state['seen'] = $now;
            $state['status'] = $input['status'];
            $state['idle'] = ($input['session'] ?? null) === null && ($input['status']['busy'] ?? true) === false;
            $reply = ['command' => null, 'continue' => false];
            if (! $this->busy($command) || $command['instance'] !== $input['instance'] || $command['key'] !== $input['event_key']) {
                return $reply;
            }
            $periodValid = $source['id'] === $command['source'] && $source['camera_ids'] === [$command['camera']]
                && Camera::whereKey($command['camera'])->where('is_active', true)->whereNull('archived_at')
                    ->whereHas('openOperatingPeriods', fn ($query) => $query->whereKey($command['period']))->exists();
            $command['stop'] = $command['stop'] || ! $periodValid;
            $unacknowledged = ($input['session'] ?? null) === null && $command['state'] === 'downloading'
                && ! ($command['acknowledged'] ?? false) && $command['expires'] > $now;
            if ($command['state'] === 'queued' || $unacknowledged) {
                if ($command['stop'] || ! $state['idle']) {
                    $command['state'] = 'error';
                } else {
                    $command['state'] = 'downloading';
                    $command['anchor'] ??= $now;
                    $reply['command'] = [
                        'id' => $command['id'], 'expires' => $command['expires'], 'camera_id' => $command['camera'],
                        'period_id' => $command['period'], 'source_id' => $source['id'], 'opened_at' => $command['opened_at'],
                        'anchor' => gmdate('Y-m-d\TH:i:s\Z', $command['anchor']), 'sha256' => $command['sha256'], 'size' => $command['size'],
                    ];
                    $reply['continue'] = true;
                }
            } elseif (($input['session'] ?? null) === $command['id']) {
                $command['acknowledged'] = true;
                $workerState = $input['status']['state'];
                if (in_array($workerState, self::STATES, true)) {
                    $command['state'] = $workerState;
                }
                $command['status'] = $input['status'];
                $reply['continue'] = ! $command['stop'] && ! in_array($command['state'], self::TERMINAL, true);
            }
            $state['command'] = $command;

            return $reply;
        });
    }

    public function download(string $instance, string $id): StreamedResponse
    {
        $source = RemoteDemoGateway::source();
        $state = RemoteDemoGateway::cache()->get(self::CACHE_KEY, []);
        $command = $state['command'] ?? [];
        abort_unless($this->busy($command) && $command['state'] === 'downloading' && ! $command['stop']
            && $command['expires'] > time() && $command['instance'] === $instance && $command['id'] === $id
            && $source['id'] === $command['source'] && $source['camera_ids'] === [$command['camera']]
            && ($source['keys'][$command['key']]['enabled'] ?? false), 404);
        $camera = Camera::find($command['camera']);
        $period = $camera?->openOperatingPeriods()->whereKey($command['period'])->first();
        $artifact = $this->verifiedArtifact($camera, $period);
        abort_unless($artifact && hash_equals($command['sha256'], $artifact['sha256']) && $command['size'] === $artifact['size'], 404);
        $media = app(FamilyCameraMedia::class)->open($camera);
        abort_unless($media !== null, 404);
        if ($media['size'] !== $command['size']) {
            fclose($media['stream']);
            abort(404);
        }
        try {
            $this->withState(function (array &$latest) use ($id) {
                abort_unless(($latest['command']['id'] ?? null) === $id && $latest['command']['state'] === 'downloading'
                    && ! $latest['command']['stop'] && $latest['command']['expires'] > time(), 404);
                $latest['command']['artifact_sent'] = true;

                return [];
            });
        } catch (\Throwable $error) {
            fclose($media['stream']);
            throw $error;
        }

        return response()->stream(function () use ($media) {
            try {
                $left = $media['size'];
                $deadline = hrtime(true) + 45_000_000_000;
                while ($left > 0 && hrtime(true) < $deadline && ! connection_aborted()) {
                    $chunk = fread($media['stream'], min(256 * 1024, $left));
                    if ($chunk === false || $chunk === '') {
                        break;
                    }
                    echo $chunk;
                    $left -= strlen($chunk);
                    flush();
                }
            } finally {
                fclose($media['stream']);
            }
        }, 200, [...FamilyCameraMedia::HEADERS, 'Content-Type' => 'video/mp4',
            'Content-Length' => (string) $media['size'], 'X-Accel-Buffering' => 'no']);
    }

    public function assertObservation(array $values, array $source, int $occurred): void
    {
        $command = RemoteDemoGateway::cache()->get(self::CACHE_KEY, [])['command'] ?? [];
        if (! self::allowsObservation($command, $values, $source, $occurred, time())) {
            throw new AiGatewayException(403, 'remote_session_denied', 'Event di luar sesi simulasi yang diizinkan.');
        }
    }

    public static function allowsObservation(array $command, array $values, array $source, int $occurred, int $now): bool
    {
        return isset($command['anchor']) && ($command['artifact_sent'] ?? false) === true
            && ($command['stop'] ?? true) === false && $now <= $command['deadline'] + 120
            && $command['source'] === $source['id'] && $command['key'] === $source['key_id'] && $values['event_type'] === 'fall'
            && $command['camera'] === $values['camera_id'] && $command['period'] === $values['camera_period_id']
            && $occurred >= $command['anchor'] && $occurred <= $command['anchor'] + 15;
    }

    private function verifiedArtifact(?Camera $camera, ?object $period): ?array
    {
        if (! $camera || ! $period || ! $camera->is_active || $camera->archived_at !== null
            || ! str_starts_with($camera->name, 'Simulasi Pameran ') || $camera->room?->is_active !== true
            || $period->room_id !== $camera->room_id || $period->source_type !== 'uploaded_video') {
            return null;
        }
        try {
            $artifact = app(FamilyCameraMedia::class)->monitoringArtifact($camera);

            return $artifact && preg_match('/\A[a-f0-9]{64}\z/', $artifact['sha256'])
                && $period->video_artifact_reference === $artifact['reference'] && $period->video_artifact_sha256 === $artifact['sha256']
                ? $artifact : null;
        } catch (DecryptException) {
            return null;
        }
    }

    private function withState(callable $operation): array
    {
        $cache = RemoteDemoGateway::cache();
        $lock = $cache->lock(self::CACHE_KEY.':lock', 10);
        abort_unless($lock->get(), 409);
        try {
            $state = $cache->get(self::CACHE_KEY, []);
            $result = $operation($state);
            $this->store($cache, $state);

            return $result;
        } finally {
            $lock->release();
        }
    }

    private function store(Repository $cache, array $state): void
    {
        if (! $cache->put(self::CACHE_KEY, $state, 360)) {
            throw AiGatewayException::unavailable();
        }
    }

    private function publicStatus(array $state): array
    {
        $online = ($state['seen'] ?? 0) + 15 > time();
        $command = $state['command'] ?? [];
        $busy = $this->busy($command);
        $expired = isset($command['deadline']) && ! $busy && ! in_array($command['state'], self::TERMINAL, true);
        $status = $online ? ($command['status'] ?? $state['status'] ?? []) : [];
        $stateName = match (true) {
            ! $online => 'offline',
            $busy && $command['stop'] => 'stopping',
            $expired => 'error',
            default => $command['state'] ?? 'idle',
        };
        if (! empty($status['sources'])) {
            $status['sources'] = array_map(fn ($row) => $row + ['camera_id' => $command['camera'] ?? ''],
                array_slice($status['sources'], 0, 1));
        }

        return [...$status, 'state' => $stateName, 'busy' => $busy || ($online && ($state['status']['busy'] ?? false)),
            'worker_online' => $online, 'last_heartbeat' => isset($state['seen']) ? gmdate(DATE_ATOM, $state['seen']) : null,
            'sources' => $status['sources'] ?? [], 'error' => $expired ? 'remote_command_expired' : ($status['error'] ?? null),
            'remote' => true, 'compute' => RemoteDemoGateway::cpu() ? 'vps_cpu' : 'remote_gpu',
            'playback_limit_seconds' => 15, 'gait_delivery' => false, 'gait_delivery_reason' => 'gait_disabled'];
    }

    private function busy(array $command): bool
    {
        return isset($command['deadline']) && $command['deadline'] > time()
            && ($command['state'] !== 'queued' || $command['expires'] > time())
            && ! in_array($command['state'], self::TERMINAL, true);
    }

    private function reject(string $message): never
    {
        throw ValidationException::withMessages(['camera_ids' => $message]);
    }
}
