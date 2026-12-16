<?php

namespace App\Services;

use App\Models\Camera;
use App\Support\AiGateway\LocalDevelopmentGateway;
use App\Support\AiGateway\RemoteDemoGateway;
use App\Support\AiGateway\SourceRegistry;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

final class AiMonitoringControl
{
    private const ORIGIN = 'http://127.0.0.1:8090';

    public function configured(): bool
    {
        return RemoteDemoGateway::enabled() || (LocalDevelopmentGateway::enabled()
            && is_string($token = config('ai_operations.control_token')) && preg_match('/\A[a-f0-9]{64}\z/', $token) === 1);
    }

    public function status(): array
    {
        if (RemoteDemoGateway::enabled()) {
            return app(RemoteAiMonitoring::class)->status();
        }

        return $this->request('GET', '/monitoring') ?? ['state' => 'offline', 'sources' => [], 'gpu_available' => null];
    }

    public function options(): array
    {
        if (RemoteDemoGateway::enabled()) {
            return app(RemoteAiMonitoring::class)->options();
        }
        if (! $this->configured()) {
            return [];
        }
        $mapped = collect(app(SourceRegistry::class)->all())->where('enabled', true)->pluck('camera_ids')->flatten()->unique();

        return Camera::whereNull('archived_at')->whereIn('id', $mapped)->orderBy('name')->get()
            ->map(fn (Camera $camera) => ['id' => $camera->id, 'name' => $camera->name, 'active' => $camera->is_active,
                'video' => $camera->video_upload_status ?? 'unprepared'])->all();
    }

    public function start(array $ids, FamilyCameraMedia $media, string $profile = 'balanced'): array
    {
        if (RemoteDemoGateway::enabled()) {
            return app(RemoteAiMonitoring::class)->start($ids);
        }
        if (! $this->configured()) {
            $this->reject('Aktifkan profil Gateway development dan jalankan AI Service lokal terlebih dahulu.');
        }

        return DB::transaction(function () use ($ids, $media, $profile): array {
            $cameras = Camera::whereIn('id', $ids)->orderBy('id')->lockForUpdate()->get();
            if ($cameras->count() !== count($ids)) {
                $this->reject('Salah satu kamera tidak tersedia.');
            }
            $registry = app(SourceRegistry::class)->all();
            $sources = [];
            foreach ($cameras as $camera) {
                if (! $camera->is_active || $camera->archived_at !== null || ! $camera->room()->where('is_active', true)->exists()) {
                    $this->reject('Pilih kamera aktif yang terhubung dengan kamar aktif.');
                }
                $period = $camera->openOperatingPeriods()->first();
                if (! $period || $period->room_id !== $camera->room_id || $period->source_type !== 'uploaded_video') {
                    $this->reject('Periode video aktif tidak ditemukan. Periksa status kamera.');
                }
                $artifact = $media->monitoringArtifact($camera);
                if ($artifact === null) {
                    $this->reject('Klip belum siap. Unggah klip dan tunggu sampai berstatus Siap.');
                }
                try {
                    $matchesPeriod = $period->video_artifact_reference === $artifact['reference']
                        && $period->video_artifact_sha256 === $artifact['sha256'];
                } catch (DecryptException) {
                    $matchesPeriod = false;
                }
                if (! $matchesPeriod) {
                    $this->reject('Klip berbeda dari artefak periode aktif. Periksa klip lalu aktifkan ulang kamera.');
                }
                $matching = array_values(array_filter($registry, fn ($row) => $row['enabled']
                    && $row['camera_ids'] === [$camera->id] && LocalDevelopmentGateway::admitsSource($row)));
                $principal = count($matching) === 1 ? $matching[0] : [];
                $keys = array_values(array_filter($principal['keys'] ?? [], fn ($key) => $key['enabled']));
                $ref = $principal['credential_ref'] ?? '';
                if (count($keys) !== 1 || ! is_string($ref) || ! preg_match('/\ASILANSIA_AI_GATEWAY_SOURCE_LOCAL_([AB])_SECRET\z/', $ref, $parts)
                    || ! preg_match('/\Adev_[a-f0-9]{64}\z/', $keys[0]['secret'])) {
                    $this->reject('Mapping atau kredensial Gateway untuk kamera belum disiapkan.');
                }
                if (isset($principal['demo_family_id'])) {
                    $activeStays = $camera->room->activeStays()->with('elderly')->get();
                    if (! str_starts_with($camera->name, 'Simulasi Pameran ') || $activeStays->count() !== 1
                        || $activeStays->sole()->elderly?->family_id !== $principal['demo_family_id']) {
                        $this->reject('Tempatkan penghuni demo dari akun Keluarga yang dipetakan sebelum memulai monitoring.');
                    }
                }
                $source = ['artifact' => $artifact, 'credential_ref' => $ref, 'key_id' => $keys[0]['id'],
                    'mapping' => ['local_source_id' => $parts[1] === 'A' ? 'local-video-1' : 'local-video-2',
                        'source_type' => 'video', 'source_id' => $principal['id'], 'camera_id' => $camera->id,
                        'camera_period_id' => $period->id, 'opened_at' => $period->opened_at->utc()->format('Y-m-d\TH:i:s.u\Z'), 'enabled' => true],
                ];
                if (in_array('gait', $principal['event_types'], true)) {
                    $source['gait_authorized'] = true;
                }
                $sources[] = $source;
            }

            return $this->request('POST', '/monitoring/start', [
                'runtime_id' => (string) Str::uuid(), 'expires_at' => time() + 30,
                'profile' => $profile, 'max_duration' => 15, 'replay_policy' => 'manual', 'event_scope' => ['fall'],
                'sources' => $sources,
            ]) ?? ['state' => 'offline', 'sources' => [], 'gpu_available' => null];
        });
    }

    public function stop(): array
    {
        if (RemoteDemoGateway::enabled()) {
            return app(RemoteAiMonitoring::class)->stop();
        }

        return $this->request('POST', '/monitoring/stop') ?? $this->status();
    }

    public function ensureCameraIdle(string $camera): void
    {
        if (! $this->configured()) {
            return;
        }
        if (RemoteDemoGateway::enabled()) {
            app(RemoteAiMonitoring::class)->ensureCameraIdle($camera);

            return;
        }
        $status = $this->request('GET', '/monitoring');
        if ($status === null) {
            $this->reject('Status monitoring belum terverifikasi. Jalankan AI Service lokal dan periksa statusnya.');
        }
        if (($status['busy'] ?? false) && in_array($camera, array_column($status['sources'] ?? [], 'camera_id'), true)) {
            $this->reject('Hentikan monitoring dan tunggu pelepasan kamera sebelum menonaktifkannya.');
        }
    }

    private function request(string $method, string $path, array $body = []): ?array
    {
        if (! $this->configured()) {
            return null;
        }
        try {
            $client = Http::acceptJson()->withToken(config('ai_operations.control_token'))->withoutRedirecting()
                ->withOptions(['proxy' => ''])->connectTimeout(1)->timeout(3);
            $response = $method === 'GET' ? $client->get(self::ORIGIN.$path) : $client->post(self::ORIGIN.$path, $body);
            $data = $response->json();

            return ($response->ok() || $response->status() === 409) && is_array($data) && isset($data['state']) ? $data : null;
        } catch (ConnectionException) {
            return null;
        }
    }

    private function reject(string $message): never
    {
        throw ValidationException::withMessages(['camera_ids' => $message]);
    }
}
