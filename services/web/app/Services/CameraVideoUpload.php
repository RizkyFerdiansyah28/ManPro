<?php

namespace App\Services;

use App\Jobs\NormalizeCameraVideo;
use App\Models\Camera;
use App\Models\User;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use RuntimeException;
use Throwable;

final class CameraVideoUpload
{
    public function __construct(private FamilyCameraMedia $media) {}

    public function queue(Camera $camera, User $admin, UploadedFile $file): void
    {
        $extension = strtolower($file->getClientOriginalExtension());
        $id = (string) Str::uuid();
        $temporary = $this->directory().DIRECTORY_SEPARATOR.$id.'.input';
        if (! $file->isValid() || ! in_array($extension, CameraVideoNormalizer::EXTENSIONS, true)) {
            throw ValidationException::withMessages(['video' => 'Pilih berkas video yang didukung.']);
        }
        $input = @fopen($file->getPathname(), 'rb');
        $output = @fopen($temporary, 'xb');
        try {
            if (! is_resource($input) || ! is_resource($output)
                || ($bytes = stream_copy_to_stream($input, $output, FamilyCameraMedia::MAX_BYTES + 1)) === false
                || $bytes < 32 || $bytes > FamilyCameraMedia::MAX_BYTES || ! fflush($output)) {
                throw new RuntimeException('camera_video_stage_failed');
            }
            $camera->video_upload_id = $id;
            $camera->video_upload_status = 'uploaded';
            $camera->saveOrFail();
            // The queue row and camera revision commit together on the default connection.
            NormalizeCameraVideo::dispatch($camera->id, $admin->id, $id, $extension)->onConnection('camera_video');
        } catch (Throwable) {
            if (is_resource($output)) {
                fclose($output);
                $this->remove($temporary);
            }
            throw ValidationException::withMessages(['video' => 'Unggahan belum dapat masuk antrean konversi.']);
        } finally {
            if (is_resource($input)) {
                fclose($input);
            }
            if (is_resource($output)) {
                fclose($output);
            }
        }
    }

    public function directory(): string
    {
        $disk = Storage::disk('local');
        $root = $disk->path('');
        $directory = $disk->path('camera-video-upload');
        if (config('filesystems.disks.local.driver') !== 'local' || $this->media->privatePath($root) === null
            || (! is_dir($directory) && ! @mkdir($directory, 0700) && ! is_dir($directory))
            || $this->media->privatePath($directory) === null) {
            throw new RuntimeException('camera_video_private_storage_unavailable');
        }

        return $directory;
    }

    public function remove(string $file): void
    {
        if (is_file($file) && ! is_link($file) && $this->media->privatePath($file) !== null) {
            @unlink($file);
        }
    }
}
