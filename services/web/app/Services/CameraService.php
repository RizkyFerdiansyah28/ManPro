<?php

namespace App\Services;

use App\Models\Camera;
use App\Models\Room;
use App\Models\ServiceClass;
use App\Models\User;
use App\Support\CameraSource;
use App\Support\CameraVersion;
use Closure;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Database\QueryException;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;
use RuntimeException;
use Throwable;

class CameraService
{
    public function create(User $actor, #[\SensitiveParameter] array $data): Camera
    {
        return $this->locked($actor, [$data['room_id']], null,
            function ($admin, $rooms, $classes) use ($data) {
                Gate::forUser($admin)->authorize('create', Camera::class);
                $room = $rooms->get($data['room_id']);
                $this->eligibleRoom($room, $classes);
                if ($room->camera()->exists()) {
                    $this->reject('room_id', 'Kamar sudah memiliki kamera, termasuk kamera nonaktif.');
                }
                $camera = new Camera;
                $camera->room_id = $room->id;
                $camera->name = $data['name'];
                $camera->source_type = $data['source_type'];
                $camera->is_active = false;
                if ($camera->source_type === 'uploaded_video') {
                    $file = $data['video'] ?? null;
                    if (! $file instanceof UploadedFile) {
                        $this->reject('video', 'Pilih klip untuk sumber video.');
                    }

                    if (CameraVideoNormalizer::enabled()) {
                        $camera = $this->saveNewCamera($camera, null);
                        app(CameraVideoUpload::class)->queue($camera, $admin, $file);

                        return $camera;
                    }

                    $this->lockVideoReferences();

                    return app(FamilyCameraMedia::class)->withStoredSimulation($file,
                        fn (string $source): Camera => $this->saveNewCamera($camera, $source));
                }

                return $this->saveNewCamera($camera, CameraSource::validate($camera->source_type, $data['source_reference'] ?? null));
            });
    }

    private function saveNewCamera(Camera $camera, ?string $source): Camera
    {
        $camera->source_reference = $source;
        if (! $camera->save()) {
            $this->reject('name', 'Kamera belum tersimpan. Muat ulang halaman dan coba lagi.');
        }

        return $camera->fresh();
    }

    public function update(User $actor, Camera $target, #[\SensitiveParameter] array $data): void
    {
        $this->locked($actor, [$data['current_room_id'], $data['room_id']], $target,
            function ($admin, $rooms, $classes, Camera $camera) use ($data) {
                Gate::forUser($admin)->authorize('update', $camera);
                CameraVersion::ensureMatches($camera, $data['version']);
                if ($camera->room_id !== $data['current_room_id']) {
                    $this->reject('room_id', 'Kamar kamera sudah berubah. Muat ulang halaman.');
                }
                $room = $rooms->get($data['room_id']);
                $history = $camera->aiDetections()->exists();
                if ($room->id !== $camera->room_id) {
                    if (! filter_var($data['confirm_reassignment'] ?? false, FILTER_VALIDATE_BOOLEAN)) {
                        $this->reject('confirm_reassignment', 'Konfirmasikan pemindahan kamera.');
                    }
                    if ($camera->is_active || $history) {
                        $this->reject('room_id', 'Pemindahan memerlukan kamera nonaktif tanpa riwayat deteksi.');
                    }
                    $this->eligibleRoom($room, $classes);
                    if ($room->camera()->whereKeyNot($camera->id)->exists()) {
                        $this->reject('room_id', 'Kamar tujuan sudah memiliki kamera.');
                    }
                }
                $changingType = $data['source_type'] !== $camera->source_type;
                $action = $data['source_action'];
                if (! in_array($action, ['keep', 'replace', 'clear'], true)) {
                    $this->reject('source_action', 'Tindakan sumber tidak valid.');
                }
                if ($changingType || $action !== 'keep') {
                    if ($camera->is_active) {
                        $this->reject('source_action', 'Nonaktifkan kamera sebelum mengubah konfigurasi sumber.');
                    }
                    if ($changingType && $history) {
                        $this->reject('source_type', 'Jenis sumber tidak dapat diubah setelah ada riwayat deteksi.');
                    }
                    if ($action === 'keep') {
                        $this->reject('source_action', 'Pilih ganti atau kosongkan sumber ketika mengubah jenisnya.');
                    }
                }
                if ($action === 'keep' && ($data['source_reference'] ?? null) !== null) {
                    $this->reject('source_reference', 'Pilih tindakan ganti untuk mengirim sumber baru.');
                }
                if ($action === 'clear' && ($data['source_reference'] ?? null) !== null) {
                    $this->reject('source_reference', 'Jangan kirim nilai sumber ketika memilih kosongkan.');
                }
                if ($action === 'replace') {
                    if (($data['source_reference'] ?? null) === null || $data['source_reference'] === '') {
                        $this->reject('source_reference', 'Isi sumber pengganti secara eksplisit.');
                    }
                    if ($data['source_type'] === 'uploaded_video') {
                        $this->lockVideoReferences();
                    }
                    $camera->source_reference = CameraSource::validate($data['source_type'], $data['source_reference']);
                } elseif ($action === 'clear') {
                    $camera->source_reference = null;
                }
                if (($changingType || $action !== 'keep') && $camera->video_upload_status !== null) {
                    $camera->video_upload_id = $camera->video_upload_status = $camera->video_sha256 = null;
                }
                if (! in_array($data['source_type'], CameraSource::TYPES, true)) {
                    $this->reject('source_type', 'Jenis sumber tidak didukung.');
                }
                $camera->name = $data['name'];
                $camera->room_id = $room->id;
                $camera->source_type = $data['source_type'];
                // Bandingkan ciphertext mentah agar sumber rusak tetap dapat diganti
                // tanpa mendekripsi nilai lama pada pemeriksaan dirty encrypted cast.
                $attributes = $camera->getAttributes();
                $changes = [];
                foreach (['name', 'room_id', 'source_type', 'source_reference', 'video_upload_id', 'video_upload_status', 'video_sha256'] as $field) {
                    if (($attributes[$field] ?? null) !== $camera->getRawOriginal($field)) {
                        $changes[$field] = $attributes[$field];
                    }
                }
                if ($changes !== []) {
                    $changes['updated_at'] = $camera->freshTimestampString();
                    Camera::whereKey($camera->id)->toBase()->update($changes);
                }
            });
    }

    public function setActive(User $actor, Camera $target, string $version, bool $active): bool
    {
        return $this->locked($actor, [$target->room_id], $target,
            function ($admin, $rooms, $classes, Camera $camera) use ($target, $version, $active) {
                Gate::forUser($admin)->authorize('updateStatus', $camera);
                CameraVersion::ensureMatches($camera, $version);
                if ($camera->room_id !== $target->room_id) {
                    $this->reject('room_id', 'Kamar kamera berubah. Muat ulang halaman.');
                }
                if ($active) {
                    if (in_array($camera->video_upload_status, ['uploaded', 'processing'], true)) {
                        $this->reject('camera', 'Tunggu konversi klip selesai sebelum mengaktifkan kamera.');
                    }
                    $this->eligibleRoom($rooms->get($camera->room_id), $classes);
                }
                if ($camera->is_active === $active) {
                    return false;
                }
                if (! $active) {
                    app(AiMonitoringControl::class)->ensureCameraIdle($camera->id);
                }
                if ($active) {
                    try {
                        $source = $camera->source_reference;
                    } catch (DecryptException) {
                        $this->reject('source_reference', 'Sumber privat tidak dapat dibaca. Perbarui saat kamera nonaktif.');
                    }
                    CameraSource::validate($camera->source_type, $source, true);
                    if ($camera->source_type === 'uploaded_video') {
                        $media = app(FamilyCameraMedia::class)->open($camera, approvedFolderOnly: false);
                        if ($media === null) {
                            $this->reject('source_reference', 'Klip simulasi tidak tersedia atau rusak. Unggah klip baru saat kamera nonaktif.');
                        }
                        fclose($media['stream']);
                    }
                }
                $camera->is_active = $active;
                $camera->save();

                $periods = app(CameraOperatingPeriodService::class);
                if ($active) {
                    $room = $rooms->get($camera->room_id);
                    $periods->open($camera, $room, $classes->get($room->service_class_id));
                } else {
                    $periods->close($camera);
                }

                return true;
            });
    }

    public function uploadSimulation(User $actor, Camera $target, string $version, UploadedFile $file, FamilyCameraMedia $media): void
    {
        $this->locked($actor, [$target->room_id], $target,
            function ($admin, $rooms, $classes, Camera $camera) use ($target, $version, $file, $media): void {
                Gate::forUser($admin)->authorize('update', $camera);
                CameraVersion::ensureMatches($camera, $version);
                if ($camera->room_id !== $target->room_id || $camera->is_active) {
                    $this->reject('video', 'Nonaktifkan kamera dan muat ulang halaman sebelum mengganti sumber simulasi.');
                }
                $this->eligibleRoom($rooms->get($camera->room_id), $classes);
                if ($camera->source_type !== 'uploaded_video' && $camera->aiDetections()->exists()) {
                    $this->reject('video', 'Jenis sumber kamera yang memiliki riwayat deteksi tidak dapat diubah.');
                }
                if (CameraVideoNormalizer::enabled()) {
                    app(CameraVideoUpload::class)->queue($camera, $admin, $file);

                    return;
                }
                $this->lockVideoReferences();
                $media->withStoredSimulation($file, function (string $source) use ($camera): void {
                    $camera->source_reference = $source;
                    $changes = [
                        'source_type' => 'uploaded_video',
                        'source_reference' => $camera->getAttributes()['source_reference'],
                        'updated_at' => $camera->freshTimestampString(),
                    ];
                    if ($camera->video_upload_status !== null) {
                        $changes += ['video_upload_id' => null, 'video_upload_status' => null, 'video_sha256' => null];
                    }
                    if (Camera::whereKey($camera->id)->toBase()->update($changes) !== 1) {
                        $this->reject('video', 'Penggantian klip belum tersimpan. Muat ulang halaman dan coba lagi.');
                    }
                });
            });
    }

    public function publishNormalizedSimulation(User $actor, Camera $target, string $uploadId, UploadedFile $output): void
    {
        $this->locked($actor, [$target->room_id], $target,
            function ($admin, $rooms, $classes, Camera $camera) use ($target, $uploadId, $output): void {
                Gate::forUser($admin)->authorize('update', $camera);
                if ($camera->video_upload_id !== $uploadId || $camera->video_upload_status !== 'processing') {
                    return;
                }
                if ($camera->is_active || $camera->room_id !== $target->room_id
                    || ($camera->source_type !== 'uploaded_video' && $camera->aiDetections()->exists())) {
                    $this->reject('video', 'Konfigurasi kamera berubah selama konversi.');
                }
                $this->eligibleRoom($rooms->get($camera->room_id), $classes);
                $this->lockVideoReferences();
                $checksum = hash_file('sha256', $output->getPathname());
                if ($checksum === false) {
                    $this->reject('video', 'Checksum klip belum dapat diverifikasi.');
                }
                app(FamilyCameraMedia::class)->withStoredSimulation($output, function (string $source) use ($camera, $checksum): void {
                    $camera->source_reference = $source;
                    Camera::whereKey($camera->id)->toBase()->update([
                        'source_type' => 'uploaded_video',
                        'source_reference' => $camera->getAttributes()['source_reference'],
                        'video_sha256' => $checksum,
                        'video_upload_status' => 'ready',
                        'updated_at' => $camera->freshTimestampString(),
                    ]);
                });
            });
    }

    public function archive(User $actor, Camera $target, string $version): void
    {
        $this->locked($actor, [$target->room_id], $target, function ($admin, $rooms, $classes, Camera $camera) use ($target, $version): void {
            Gate::forUser($admin)->authorize('archive', $camera);
            CameraVersion::ensureMatches($camera, $version);
            if ($camera->room_id !== $target->room_id) {
                $this->reject('room_id', 'Kamar kamera berubah. Muat ulang halaman.');
            }
            $reason = $camera->archiveBlockReason(
                $camera->operatingPeriods()->exists() || $camera->aiDetections()->exists(),
                $camera->openOperatingPeriods()->exists(),
            );
            if ($reason !== null) {
                $this->reject('camera', $reason);
            }
            $camera->archived_at = CameraOperatingPeriodService::serverTime();
            if (! $camera->save()) {
                $this->reject('camera', 'Kamera belum diarsipkan. Muat ulang halaman.');
            }
        });
    }

    public function delete(User $actor, Camera $target, string $version): void
    {
        try {
            $this->locked($actor, [$target->room_id], $target, function ($admin, $rooms, $classes, Camera $camera) use ($target, $version): void {
                Gate::forUser($admin)->authorize('delete', $camera);
                CameraVersion::ensureMatches($camera, $version);
                if ($camera->room_id !== $target->room_id) {
                    $this->reject('room_id', 'Kamar kamera berubah. Muat ulang halaman.');
                }
                $reason = $camera->deletionBlockReason($camera->aiDetections()->exists(), $camera->operatingPeriods()->exists());
                if ($reason !== null) {
                    $this->reject('camera', $reason);
                }
                if (! $camera->delete()) {
                    $this->reject('camera', 'Kamera belum terhapus. Muat ulang halaman.');
                }
                if ($camera->source_type === 'uploaded_video' && $camera->getRawOriginal('source_reference') !== null) {
                    DB::afterCommit(fn () => $this->cleanDeletedVideo($camera));
                }
            });
        } catch (QueryException $error) {
            if (($error->errorInfo[0] ?? null) === '23503') {
                $this->reject('camera', 'Kamera masih dirujuk oleh data yang harus dipertahankan.');
            }
            throw $error;
        }
    }

    private function cleanDeletedVideo(Camera $camera): void
    {
        $reference = null;
        try {
            $reference = $camera->source_reference;
            DB::transaction(function () use ($camera, $reference): void {
                $this->lockVideoReferences();
                if (Camera::whereKey($camera->id)->exists()) {
                    throw new RuntimeException('Penghapusan kamera belum terverifikasi.');
                }
                // Pemasangan referensi baru mengambil lock yang sama sebelum memvalidasi sumber.
                $references = Camera::query()->where('source_type', 'uploaded_video')
                    ->whereNotNull('source_reference')->select('source_reference')->cursor()
                    ->map(fn (Camera $other) => $other->source_reference);
                app(FamilyCameraMedia::class)->removeUnusedSimulation($reference, $references);
            });
        } catch (Throwable) {
            Log::warning('Pembersihan klip setelah penghapusan kamera perlu diperiksa.', [
                'camera_id' => $camera->id,
                'reference_sha256' => is_string($reference) ? hash('sha256', $reference) : null,
            ]);
        }
    }

    private function lockVideoReferences(): void
    {
        DB::select('SELECT pg_advisory_xact_lock(1397312580, 1)');
    }

    private function locked(User $actor, array $roomIds, ?Camera $target, Closure $operation): mixed
    {
        try {
            return DB::transaction(function () use ($actor, $roomIds, $target, $operation) {
                if (DB::connection()->getDriverName() !== 'pgsql' || DB::selectOne('SHOW transaction_isolation')->transaction_isolation !== 'read committed') {
                    throw new RuntimeException('Pengelolaan kamera memerlukan PostgreSQL READ COMMITTED.');
                }
                $admin = User::whereKey($actor->id)->lockForUpdate()->firstOrFail();
                abort_unless($admin->isActiveAdmin(), 403);
                $roomIds = array_values(array_unique($roomIds));
                $observed = Room::whereIn('id', $roomIds)->orderBy('id')->get()->keyBy('id');
                if ($observed->count() !== count($roomIds)) {
                    $this->reject('room_id', 'Kamar tidak tersedia. Muat ulang halaman.');
                }
                $classes = ServiceClass::whereIn('id', $observed->pluck('service_class_id'))->orderBy('id')->lockForUpdate()->get()->keyBy('id');
                $rooms = Room::whereIn('id', $roomIds)->orderBy('id')->lockForUpdate()->get()->keyBy('id');
                foreach ($rooms as $room) {
                    if ($room->service_class_id !== $observed->get($room->id)->service_class_id) {
                        $this->reject('room_id', 'Kelas kamar berubah. Muat ulang halaman.');
                    }
                }
                if ($rooms->count() !== count($roomIds)) {
                    $this->reject('room_id', 'Kamar tidak tersedia.');
                }
                $camera = $target ? Camera::whereKey($target->id)->lockForUpdate()->firstOrFail() : null;

                return $operation($admin, $rooms, $classes, $camera);
            });
        } catch (QueryException $exception) {
            if (($exception->errorInfo[0] ?? null) === '23505' && str_contains($exception->errorInfo[2] ?? '', '"cameras_room_id_unique"')) {
                $this->reject('room_id', 'Kamar sudah memiliki kamera.');
            }
            throw $exception;
        }
    }

    private function eligibleRoom(?Room $room, $classes): void
    {
        if (! $room || ! $room->is_active) {
            $this->reject('room_id', 'Pilih kamar aktif. Kamar tidak diaktifkan otomatis.');
        }
        if (! $classes->get($room->service_class_id)?->is_active) {
            $this->reject('room_id', 'Kelas kamar tidak aktif.');
        }
        // Tidak memeriksa CCTV/benefit keluarga: konfigurasi keselamatan berlaku bagi semua kelas.
    }

    private function reject(string $field, string $message): never
    {
        throw ValidationException::withMessages([$field => $message]);
    }
}
