<?php

namespace App\Services;

use App\Models\Camera;
use App\Support\CameraSource;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use RuntimeException;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Throwable;

final class FamilyCameraMedia
{
    public const MAX_BYTES = 100 * 1024 * 1024;

    public const DIRECTORY = 'videos/family-simulation';

    public const HEADERS = [
        'Cache-Control' => 'private, no-store',
        'Cross-Origin-Resource-Policy' => 'same-origin',
        'X-Content-Type-Options' => 'nosniff',
    ];

    /** @return array{stream: resource, size: int}|null */
    public function open(Camera $camera, bool $approvedFolderOnly = true): ?array
    {
        if ($camera->archived_at !== null || $camera->source_type !== 'uploaded_video' || config('filesystems.disks.local.driver') !== 'local') {
            return null;
        }
        try {
            $reference = $camera->source_reference;
            if (! is_string($reference) || ! str_ends_with(strtolower($reference), '.mp4')
                || ($approvedFolderOnly && ! preg_match('~\Avideos/family-simulation/[A-Za-z0-9_-][A-Za-z0-9_.-]*(?i:\.mp4)\z~', $reference))) {
                return null;
            }
            CameraSource::validate('uploaded_video', $reference, required: true);
        } catch (DecryptException|ValidationException) {
            return null;
        }

        $path = Storage::disk('local')->path($reference);
        clearstatcache(true);
        $canonical = $this->privatePath($path);
        if ($canonical === null) {
            return null;
        }
        $stream = @fopen($path, 'rb');
        if ($stream === false) {
            return null;
        }
        $stat = fstat($stream);
        clearstatcache(true);
        $current = @stat($path);
        if ($stat === false || $current === false || realpath($path) !== $canonical
            || $stat['dev'] !== $current['dev'] || $stat['ino'] !== $current['ino'] || $stat['size'] !== $current['size']
            || ($stat['mode'] & 0170000) !== 0100000 || $stat['nlink'] > 1 || ! $this->validMp4($stream, $stat['size'])) {
            fclose($stream);

            return null;
        }

        return ['stream' => $stream, 'size' => $stat['size']];
    }

    /** Exposes only a verified private artifact reference to the local controller. */
    public function monitoringArtifact(Camera $camera): ?array
    {
        if ($camera->video_upload_status !== 'ready' || ! is_string($camera->video_sha256)) {
            return null;
        }
        $media = $this->open($camera);
        if ($media === null) {
            return null;
        }
        fclose($media['stream']);

        return ['reference' => $camera->source_reference, 'sha256' => $camera->video_sha256, 'size' => $media['size']];
    }

    public function withStoredSimulation(UploadedFile $file, callable $attach): mixed
    {
        $reference = $this->storeSimulation($file);
        try {
            return $attach($reference);
        } catch (Throwable $error) {
            // Called inside the transaction, before a commit can make the reference visible.
            $this->discardUnattached($reference);
            throw $error;
        }
    }

    /** @param iterable<string> $remainingReferences */
    public function removeUnusedSimulation(#[\SensitiveParameter] string $reference, #[\SensitiveParameter] iterable $remainingReferences): void
    {
        // Referensi legacy di luar pola unggahan terkelola perlu diperiksa operator.
        if (! preg_match('~\Avideos/family-simulation/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.mp4\z~', $reference)) {
            return;
        }
        CameraSource::validate('uploaded_video', $reference, required: true);
        $disk = Storage::disk('local');
        $path = $disk->path($reference);
        clearstatcache(true);
        $canonical = $this->privatePath($path);
        $stat = @lstat($path);
        if ($canonical === null || $stat === false || ($stat['mode'] & 0170000) !== 0100000 || $stat['nlink'] !== 1) {
            throw new RuntimeException('Identitas klip privat belum aman untuk dibersihkan.');
        }
        foreach ($remainingReferences as $other) {
            CameraSource::validate('uploaded_video', $other, required: true);
            $otherPath = realpath($disk->path($other));
            if ($otherPath === false) {
                throw new RuntimeException('Referensi klip privat belum terverifikasi.');
            }
            if ($this->normalize($otherPath) === $this->normalize($canonical)) {
                return;
            }
        }
        clearstatcache(true);
        $current = @lstat($path);
        if ($current !== $stat || $this->privatePath($path) !== $canonical || ! @unlink($path)) {
            throw new RuntimeException('Klip privat belum dapat dibersihkan.');
        }
    }

    private function storeSimulation(UploadedFile $file): string
    {
        $input = $file->isValid() ? @fopen($file->getPathname(), 'rb') : false;
        if ($input === false) {
            $this->rejectUpload();
        }
        try {
            $stat = fstat($input);
            if ($stat === false || ! $this->validMp4($input, $stat['size'])
                || config('filesystems.disks.local.driver') !== 'local') {
                $this->rejectUpload();
            }
            $disk = Storage::disk('local');
            if ($this->privatePath($disk->path('')) === null) {
                $this->rejectUpload();
            }
            foreach (['videos', self::DIRECTORY] as $directory) {
                $path = $disk->path($directory);
                if (! is_dir($path) && ! @mkdir($path, 0700) && ! is_dir($path)) {
                    $this->rejectUpload();
                }
                if ($this->privatePath($path) === null) {
                    $this->rejectUpload();
                }
            }
            $reference = self::DIRECTORY.'/'.Str::uuid().'.mp4';
            $path = $disk->path($reference);
            $output = @fopen($path, 'xb');
            if ($output === false) {
                $this->rejectUpload();
            }
            try {
                try {
                    $written = rewind($input)
                        && @stream_copy_to_stream($input, $output, $stat['size'] + 1) === $stat['size']
                        && @fflush($output);
                } finally {
                    fclose($output);
                }
                if (! $written || $this->privatePath($path) === null) {
                    $this->rejectUpload();
                }
            } catch (Throwable $error) {
                $this->discardUnattached($reference);
                throw $error;
            }

            return $reference;
        } finally {
            fclose($input);
        }
    }

    private function discardUnattached(string $reference): void
    {
        $path = Storage::disk('local')->path($reference);
        clearstatcache(true);
        // The caller owns this fresh name from a successful exclusive create.
        if (is_file($path) && $this->privatePath($path) !== null) {
            @unlink($path);
        }
    }

    private function rejectUpload(): never
    {
        throw ValidationException::withMessages(['video' => 'Klip MP4 rusak atau tidak dapat disimpan pada penyimpanan privat.']);
    }

    /** @param resource $stream */
    private function validMp4($stream, int $size): bool
    {
        if ($size < 32 || $size > self::MAX_BYTES || ! class_exists(\finfo::class)) {
            return false;
        }
        $header = @fread($stream, 8192);
        if ($header === false || substr($header, 4, 4) !== 'ftyp' || (new \finfo(FILEINFO_MIME_TYPE))->buffer($header) !== 'video/mp4') {
            return false;
        }
        $offset = 0;
        $boxes = [];
        for ($index = 0; $offset < $size && $index < 4096; $index++) {
            if ($size - $offset < 8 || fseek($stream, $offset) !== 0 || strlen($box = (string) @fread($stream, 8)) !== 8) {
                return false;
            }
            $length = unpack('N', $box)[1];
            $type = substr($box, 4);
            $minimum = 8;
            if ($length === 1) {
                $extended = (string) @fread($stream, 8);
                if (strlen($extended) !== 8 || substr($extended, 0, 4) !== "\0\0\0\0") {
                    return false;
                }
                $length = unpack('N', substr($extended, 4))[1];
                $minimum = 16;
            } elseif ($length === 0) {
                $length = $size - $offset;
            }
            if ($length < $minimum || $length > $size - $offset) {
                return false;
            }
            if ($length > $minimum) {
                $boxes[$type] = true;
            }
            $offset += $length;
        }

        return $offset === $size && isset($boxes['ftyp'], $boxes['moov'], $boxes['mdat']);
    }

    public function privatePath(string $path): ?string
    {
        $canonical = realpath($path);
        $publicDisk = config('filesystems.disks.public.root');
        if ($canonical === false || $this->normalize($canonical) !== $this->normalize($path)) {
            return null;
        }
        foreach (array_filter([public_path(), $publicDisk], 'is_string') as $root) {
            $public = realpath($root);
            if ($public !== false && str_starts_with($this->normalize($canonical).'/', $this->normalize($public).'/')) {
                return null;
            }
        }

        return $canonical;
    }

    /** @param array{stream: resource, size: int} $media */
    public function response(Request $request, array $media): Response
    {
        ['stream' => $stream, 'size' => $size] = $media;
        $headers = self::HEADERS + [
            'Content-Type' => 'video/mp4',
            'Content-Disposition' => 'inline; filename="simulasi.mp4"',
            'Accept-Ranges' => 'bytes',
        ];
        // Representations have no cache validator. If-Range falls back to the complete file.
        $range = $request->isMethod('GET') && ! $request->headers->has('If-Range') ? $request->headers->get('Range') : null;
        $start = 0;
        $end = $size - 1;
        if ($range !== null) {
            if (preg_match('/\Abytes=(\d*)-(\d*)\z/i', $range, $parts) === 1 && ($parts[1] !== '' || $parts[2] !== '')) {
                if ($parts[1] === '') {
                    $start = max(0, $size - (int) $parts[2]);
                } else {
                    $start = (int) $parts[1];
                    $end = $parts[2] === '' ? $end : min($end, (int) $parts[2]);
                }
            } else {
                $start = $size;
            }
            if ($start > $end) {
                fclose($stream);

                return new Response('', 416, $headers + ['Content-Range' => "bytes */$size"]);
            }
            $headers['Content-Range'] = "bytes $start-$end/$size";
        }
        $length = $end - $start + 1;
        $headers['Content-Length'] = (string) $length;
        if ($request->isMethod('HEAD')) {
            fclose($stream);

            return new Response('', 200, $headers);
        }

        return new StreamedResponse(static function () use ($stream, $start, $length): void {
            try {
                if (fseek($stream, $start) !== 0) {
                    return;
                }
                $remaining = $length;
                while ($remaining > 0 && ! connection_aborted()) {
                    $chunk = @fread($stream, min($remaining, 65536));
                    if ($chunk === false || $chunk === '') {
                        break;
                    }
                    echo $chunk;
                    $remaining -= strlen($chunk);
                }
            } finally {
                fclose($stream);
            }
        }, $range === null ? 200 : 206, $headers);
    }

    private function normalize(string $path): string
    {
        $path = rtrim(str_replace('\\', '/', $path), '/');

        return PHP_OS_FAMILY === 'Windows' ? strtolower($path) : $path;
    }
}
