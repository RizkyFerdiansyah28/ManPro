<?php

return [
    'normalize_video' => (bool) env('SILANSIA_NORMALIZE_VIDEO', false),
    'verified_clips_only' => (bool) env('SILANSIA_VERIFIED_CLIPS_ONLY', false),
    'ffmpeg' => env('SILANSIA_FFMPEG'),
    'ffprobe' => env('SILANSIA_FFPROBE'),
    'control_token' => env('SILANSIA_AI_CONTROL_TOKEN'),
    'gait_delivery' => filter_var(env('SILANSIA_AI_GATEWAY_GAIT_ENABLED', false), FILTER_VALIDATE_BOOL),
];
