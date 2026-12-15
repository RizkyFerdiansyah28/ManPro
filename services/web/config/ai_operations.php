<?php

return [
    'normalize_video' => (bool) env('SILANSIA_NORMALIZE_VIDEO', false),
    'verified_clips_only' => (bool) env('SILANSIA_VERIFIED_CLIPS_ONLY', false),
    'ffmpeg' => env('SILANSIA_FFMPEG'),
    'ffprobe' => env('SILANSIA_FFPROBE'),
];
