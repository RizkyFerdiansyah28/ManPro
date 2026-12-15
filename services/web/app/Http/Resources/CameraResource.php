<?php

namespace App\Http\Resources;

use App\Support\CameraVersion;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class CameraResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [...$this->resource->only(['id', 'name', 'source_type', 'is_active']),
            'room' => [...$this->room->only(['id', 'code', 'name', 'is_active']),
                'service_class' => $this->room->serviceClass->only(['id', 'code', 'name', 'is_active'])],
            'has_source_reference' => $this->resource->getRawOriginal('source_reference') !== null,
            'video_upload_status' => $this->video_upload_status,
            'is_archived' => $this->archived_at !== null,
            'detections_count' => (int) $this->ai_detections_count,
            'has_operating_history' => $this->whenHas('operating_periods_exists', fn () => (bool) $this->operating_periods_exists),
            'archive_block_reason' => $this->whenHas('open_operating_periods_exists', fn () => $this->resource->archiveBlockReason(
                $this->ai_detections_count > 0 || $this->operating_periods_exists, $this->open_operating_periods_exists,
            )),
            'deletion_block_reason' => $this->whenHas('operating_periods_exists', fn () => $this->resource->deletionBlockReason(
                $this->ai_detections_count > 0, $this->operating_periods_exists,
            )),
            'version' => CameraVersion::of($this->resource)];
    }
}
