<?php

namespace App\Jobs;

use App\Models\Camera;
use App\Models\User;
use App\Services\CameraService;
use App\Services\CameraVideoNormalizer;
use App\Services\CameraVideoUpload;
use App\Services\FamilyCameraMedia;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Queue\Queueable;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Str;
use RuntimeException;
use Throwable;

final class NormalizeCameraVideo implements ShouldQueue
{
    use Queueable;

    public int $tries = 0;

    public int $timeout = 175;

    public function __construct(public string $cameraId, public string $actorId, public string $uploadId, public string $extension) {}

    public function handle(CameraVideoUpload $uploads, CameraVideoNormalizer $normalizer, CameraService $cameras, FamilyCameraMedia $media): void
    {
        if (! Str::isUuid($this->uploadId)) {
            return;
        }
        $directory = $uploads->directory();
        $lockPath = $directory.DIRECTORY_SEPARATOR.'worker.lock';
        $lock = ! is_link($lockPath) ? @fopen($lockPath, 'c+b') : false;
        if ($lock === false || ! flock($lock, LOCK_EX | LOCK_NB)) {
            if (is_resource($lock)) {
                fclose($lock);
            }
            $this->release(5);

            return;
        }
        $input = $directory.DIRECTORY_SEPARATOR.$this->uploadId.'.input';
        $output = $directory.DIRECTORY_SEPARATOR.$this->uploadId.'.mp4';
        $query = fn () => Camera::query()->whereKey($this->cameraId)->where('video_upload_id', $this->uploadId)
            ->whereIn('video_upload_status', ['uploaded', 'processing']);
        $terminal = false;
        try {
            if ($query()->update(['video_upload_status' => 'processing']) !== 1) {
                $terminal = true;

                return;
            }
            try {
                if ($media->privatePath($input) === null || ! is_file($input) || is_link($input) || ! CameraVideoNormalizer::enabled()) {
                    throw new RuntimeException('camera_video_upload_unavailable');
                }
                $uploads->remove($output); // A previous interrupted attempt may have left this invocation's partial output.
                $normalizer->normalize($input, $this->extension, $output);
                $target = Camera::findOrFail($this->cameraId);
                $admin = User::findOrFail($this->actorId);
                $cameras->publishNormalizedSimulation($admin, $target, $this->uploadId, new UploadedFile($output, 'simulasi.mp4', test: true));
            } catch (QueryException $error) {
                throw $error; // A transient database failure must leave the input available for the queue retry.
            } catch (Throwable) {
                $query()->update(['video_upload_status' => 'failed']);
            }
            $terminal = true;
        } finally {
            if ($terminal) {
                $uploads->remove($input);
            }
            $uploads->remove($output);
            fclose($lock);
        }
    }
}
