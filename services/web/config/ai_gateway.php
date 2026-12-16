<?php

return [
    'enabled' => (bool) env('AI_GATEWAY_ENABLED', false),
    'audience' => env('AI_GATEWAY_AUDIENCE', ''),
    'local_development' => (bool) env('AI_GATEWAY_LOCAL_DEVELOPMENT', false),
    'remote_demo' => (bool) env('SILANSIA_REMOTE_AI_DEMO', false),
    'vps_cpu' => (bool) env('SILANSIA_VPS_CPU_AI', false),
    'remote_source_id' => env('SILANSIA_REMOTE_AI_SOURCE_ID'),
    'remote_control_keys_json' => env('SILANSIA_REMOTE_AI_CONTROL_KEYS_JSON', '{}'),
    'remote_sources_json' => env('SILANSIA_REMOTE_AI_SOURCES_JSON', '[]'),
    // JSON privat: registry sumber/key/allowlist. Tidak dibagikan ke frontend.
    'sources_json' => env('AI_GATEWAY_SOURCES_JSON', '[]'),
    'cache_store' => 'database',
    'request_window_seconds' => 300,
    'nonce_ttl_seconds' => 660,
    'max_body_bytes' => 8192,
    'max_event_age_seconds' => 86400,
    'lock_timeout_ms' => 5000,
    'rates' => ['ip' => 120, 'fall' => 120, 'gait' => 600],
];
