<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Services\Billing\InvoiceStagingAdmission;
use App\Services\CameraVideoNormalizer;
use App\Services\FamilyCameraMedia;
use App\Support\CameraVideoStagingSchema;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Storage;
use Throwable;

final class CheckCameraVideoStaging extends Command
{
    protected $signature = 'silansia:check-camera-video-staging {--schema-only : Periksa M17 dan kelima kolom tanpa memulai worker}';

    protected $description = 'Periksa kesiapan normalisasi video pada demo HTTPS';

    public function handle(InvoiceStagingAdmission $admission, CameraVideoNormalizer $normalizer, FamilyCameraMedia $media): int
    {
        try {
            if (config('app.url') !== InvoiceStagingAdmission::HTTPS_ORIGIN) {
                $this->error('Pemeriksaan video memerlukan profil demo HTTPS.');

                return self::FAILURE;
            }
            $db = $admission->target();
            $installed = $db->transaction(function () use ($db): bool {
                $db->statement('SET TRANSACTION READ ONLY');

                return CameraVideoStagingSchema::installed($db);
            });
            if (! $installed) {
                $this->error('M17 atau skema video staging belum terverifikasi.');

                return self::FAILURE;
            }
            if (! $this->option('schema-only')) {
                $storage = Storage::disk('local')->path('');
                if (! CameraVideoNormalizer::enabled() || config('ai_operations.verified_clips_only') !== false
                    || ! extension_loaded('pcntl') || $media->privatePath($storage) === null || ! is_writable($storage)) {
                    $this->error('Profil normalisasi, PCNTL, atau storage privat worker belum siap.');

                    return self::FAILURE;
                }
                $normalizer->assertTools();
            }
        } catch (Throwable) {
            $this->error('Identitas staging, storage, atau perkakas video belum terverifikasi.');

            return self::FAILURE;
        }

        $this->info('Pemeriksaan video demo HTTPS lulus.');

        return self::SUCCESS;
    }
}
