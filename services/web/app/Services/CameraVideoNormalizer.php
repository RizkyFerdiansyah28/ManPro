<?php

namespace App\Services;

use App\Services\Billing\InvoiceStagingAdmission;
use RuntimeException;
use Symfony\Component\Process\Process;

final class CameraVideoNormalizer
{
    public const EXTENSIONS = ['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v'];

    private const DEMO_CLIP_CHECKSUMS = [
        'da60604f056a47a8b9f65233689415f7117b6a4cdbe6dea5ace5b1ba5b51b912',
        '94f4461e926aa7c4e6aca00113f23faf0e831399fb3b7950b3cbf96e57b77d4e',
    ];

    public static function enabled(): bool
    {
        return config('ai_operations.normalize_video') === true
            && (app()->environment('local', 'testing')
                || (app()->environment(InvoiceStagingAdmission::ENVIRONMENT)
                    && config('app.url') === InvoiceStagingAdmission::HTTPS_ORIGIN && config('app.debug') === false));
    }

    public function assertTools(): void
    {
        $encoders = $this->run('ffmpeg', ['-encoders'], 8, true);
        if (! preg_match('/^\s*V\S{5}\s+libx264\s/m', $encoders)) {
            throw new RuntimeException('camera_video_h264_encoder_unavailable');
        }
        $this->run('ffprobe', ['-version'], 8, true);
    }

    public function normalize(string $input, string $extension, string $output): void
    {
        if (config('ai_operations.verified_clips_only') === true) {
            if ($extension !== 'mp4' || ! in_array(hash_file('sha256', $input), self::DEMO_CLIP_CHECKSUMS, true)) {
                throw new RuntimeException('camera_video_demo_fixture_invalid');
            }
            $destination = @fopen($output, 'xb');
            if ($destination === false) {
                throw new RuntimeException('camera_video_output_unavailable');
            }
            try {
                $source = fopen($input, 'rb');
                try {
                    if (stream_copy_to_stream($source, $destination, FamilyCameraMedia::MAX_BYTES + 1) !== filesize($input)) {
                        throw new RuntimeException('camera_video_demo_fixture_invalid');
                    }
                } finally {
                    fclose($source);
                }
            } finally {
                fclose($destination);
            }
            if (! in_array(hash_file('sha256', $output), self::DEMO_CLIP_CHECKSUMS, true)) {
                throw new RuntimeException('camera_video_demo_fixture_invalid');
            }

            return;
        }
        $before = $this->probe($input, $extension);
        [$width, $height] = $before['rotation'] % 180 === 0
            ? [$before['width'], $before['height']]
            : [$before['height'], $before['width']];
        $copy = $before['codec'] === 'h264' && $before['pix_fmt'] === 'yuv420p'
            && $before['rotation'] === 0 && $width % 2 === 0 && $height % 2 === 0;
        $encoding = $copy ? ['-c:v', 'copy'] : [
            '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0', '-c:v', 'libx264', '-preset', 'veryfast',
            '-crf', '21', '-pix_fmt', 'yuv420p', '-threads', '2', '-fps_mode', 'passthrough', '-enc_time_base:v', 'demux',
        ];
        $this->run('ffmpeg', ['-nostdin', '-n', '-xerror', '-filter_threads', '2', ...$this->inputOptions(), '-i', $input,
            '-map', '0:'.$before['index'], '-an', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
            ...$encoding, '-movflags', '+faststart', '-fs', (string) FamilyCameraMedia::MAX_BYTES, '-f', 'mp4', $output], 72);
        $after = $this->probe($output, 'mp4');
        if ($after['codec'] !== 'h264' || $after['pix_fmt'] !== 'yuv420p' || $after['rotation'] !== 0
            || $after['streams'] !== 1 || $after['width'] !== $width + $width % 2 || $after['height'] !== $height + $height % 2
            || abs($before['duration'] - $after['duration']) > max(0.08, 1 / $before['fps'])
            || ($before['frames'] !== null && $after['frames'] !== $before['frames'])) {
            throw new RuntimeException('camera_video_output_invalid');
        }
        // Decode the complete deliverable, including the stream-copy path.
        $this->run('ffmpeg', ['-nostdin', '-xerror', ...$this->inputOptions(), '-i', $output,
            '-map', '0:v:0', '-an', '-sn', '-dn', '-f', 'null', '-'], 55);
    }

    private function probe(string $path, string $extension): array
    {
        $size = @filesize($path);
        if ($size === false || $size < 32 || $size > FamilyCameraMedia::MAX_BYTES || ! in_array($extension, self::EXTENSIONS, true)) {
            throw new RuntimeException('camera_video_size_or_extension_invalid');
        }
        $raw = $this->run('ffprobe', [...$this->inputOptions(), '-show_entries',
            'format=format_name,duration:format_tags=major_brand:stream=index,codec_name,codec_type,codec_tag_string,width,height,pix_fmt,avg_frame_rate,r_frame_rate,nb_frames,duration:stream_disposition=attached_pic:stream_side_data=rotation:stream_tags=rotate',
            '-of', 'json', $path], 12, true);
        $metadata = json_decode($raw, true, 16, JSON_THROW_ON_ERROR);
        $format = $metadata['format'] ?? [];
        $streams = $metadata['streams'] ?? [];
        $video = array_values(array_filter($streams, fn ($stream) => ($stream['codec_type'] ?? '') === 'video'
            && (int) ($stream['disposition']['attached_pic'] ?? 0) === 0));
        $containers = explode(',', $format['format_name'] ?? '');
        $brand = $format['tags']['major_brand'] ?? '';
        $matched = match ($extension) {
            'avi' => in_array('avi', $containers, true),
            'mov' => in_array('mov', $containers, true) && trim($brand) === 'qt',
            'mp4', 'm4v' => in_array('mp4', $containers, true) && $brand !== '' && trim($brand) !== 'qt',
            'mkv', 'webm' => in_array('matroska', $containers, true) && $this->ebmlType($path, $extension),
        };
        if (! $matched || count($video) !== 1 || count($streams) > 8) {
            throw new RuntimeException('camera_video_container_invalid');
        }
        $stream = $video[0];
        [$width, $height] = [(int) ($stream['width'] ?? 0), (int) ($stream['height'] ?? 0)];
        $duration = $stream['duration'] ?? $format['duration'] ?? null;
        $rotation = $stream['side_data_list'][0]['rotation'] ?? $stream['tags']['rotate'] ?? 0;
        $fps = $this->frameRate($stream['avg_frame_rate'] ?? '') ?: $this->frameRate($stream['r_frame_rate'] ?? '');
        $peakFps = $this->frameRate($stream['r_frame_rate'] ?? '');
        $frames = filter_var($stream['nb_frames'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        if (! isset($stream['index'], $stream['codec_name'], $stream['pix_fmt'])
            || in_array($stream['codec_tag_string'] ?? '', ['encv', 'enca'], true)
            || $width < 16 || $height < 16 || max($width, $height) > 1920 || min($width, $height) > 1080
            || ! is_numeric($duration) || (float) $duration <= 0 || (float) $duration > 180
            || $fps < 1 || $fps > 60 || $peakFps > 60 || $frames > 10800
            || ! is_numeric($rotation) || ! in_array((float) $rotation, [0.0, 90.0, -90.0, 180.0, -180.0, 270.0, -270.0], true)) {
            throw new RuntimeException('camera_video_metadata_invalid');
        }

        return ['index' => $stream['index'], 'codec' => $stream['codec_name'], 'pix_fmt' => $stream['pix_fmt'],
            'width' => $width, 'height' => $height, 'duration' => (float) $duration, 'rotation' => (int) $rotation,
            'fps' => $fps, 'frames' => $frames ?: null, 'streams' => count($streams)];
    }

    private function frameRate(string $rate): float
    {
        if (! preg_match('/\A([0-9]{1,10})\/([1-9][0-9]{0,9})\z/', $rate, $parts)) {
            return 0;
        }

        return (int) $parts[1] / (int) $parts[2];
    }

    private function ebmlType(string $path, string $extension): bool
    {
        $header = file_get_contents($path, length: 4096);
        $type = $extension === 'webm' ? "\x84webm" : "\x88matroska";

        return is_string($header) && str_starts_with($header, "\x1a\x45\xdf\xa3") && str_contains($header, "\x42\x82".$type);
    }

    private function inputOptions(): array
    {
        return ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,avi,matroska,webm', '-max_alloc', '134217728',
            '-probesize', '8388608', '-analyzeduration', '5000000', '-max_streams', '8', '-err_detect', 'explode', '-threads', '2'];
    }

    private function run(string $binary, array $arguments, int $timeout, bool $readOutput = false): string
    {
        $path = config('ai_operations.'.$binary);
        if (! is_string($path) || ! is_file($path) || ! is_executable($path) || ! in_array(strtolower(basename($path)), [$binary, $binary.'.exe'], true)
            || realpath($path) !== $path) {
            throw new RuntimeException('camera_video_tool_unavailable');
        }
        $process = new Process([$path, '-v', 'error', ...$arguments], timeout: $timeout);
        $result = '';
        $stderr = false;
        $process->run(function (string $type, string $chunk) use (&$result, &$stderr, $process, $readOutput): void {
            if ($type === Process::ERR && trim($chunk) !== '') {
                $stderr = true;
            } elseif ($type === Process::OUT && $readOutput && strlen($result) < 65536) {
                $result .= $chunk;
            }
            $process->clearOutput();
            $process->clearErrorOutput();
        });
        if (! $process->isSuccessful() || $stderr || strlen($result) >= 65536) {
            throw new RuntimeException('camera_video_decode_or_conversion_failed');
        }

        return $result;
    }
}
