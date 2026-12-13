<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Attributes\Hidden;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

#[Fillable(['room_id', 'name', 'source_type', 'source_reference', 'is_active'])]
#[Hidden(['source_reference'])]
class Camera extends Model
{
    use HasUuids;

    protected $dateFormat = 'Y-m-d H:i:sP';

    protected function casts(): array
    {
        return [
            'source_reference' => 'encrypted',
            'is_active' => 'boolean',
            'archived_at' => 'immutable_datetime',
        ];
    }

    public function room(): BelongsTo
    {
        return $this->belongsTo(Room::class);
    }

    public function aiDetections(): HasMany
    {
        return $this->hasMany(AiDetection::class);
    }

    public function operatingPeriods(): HasMany
    {
        return $this->hasMany(CameraOperatingPeriod::class);
    }

    public function openOperatingPeriods(): HasMany
    {
        return $this->operatingPeriods()->whereNull('closed_at');
    }

    public function archiveBlockReason(bool $hasHistory, bool $hasOpenPeriod): ?string
    {
        return match (true) {
            $this->archived_at !== null => 'Kamera sudah diarsipkan.',
            $this->is_active => 'Nonaktifkan kamera sebelum mengarsipkannya.',
            $hasOpenPeriod => 'Periode operasi masih terbuka. Periksa konfigurasi sebelum mengarsipkan.',
            ! $hasHistory => 'Kamera tanpa riwayat dapat dihapus.',
            default => null,
        };
    }

    public function deletionBlockReason(bool $hasDetections, bool $hasOperatingPeriods): ?string
    {
        return match (true) {
            $this->archived_at !== null => 'Kamera diarsipkan dan riwayatnya dipertahankan.',
            $this->is_active => 'Nonaktifkan kamera sebelum menghapusnya.',
            $hasDetections => 'Kamera memiliki riwayat deteksi yang harus dipertahankan.',
            $hasOperatingPeriods => 'Kamera memiliki riwayat periode operasi yang diperlukan untuk penelusuran dan penerimaan deteksi AI.',
            default => null,
        };
    }
}
