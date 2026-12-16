<?php

namespace App\Http\Requests\Cameras;

use App\Services\CameraVideoNormalizer;
use App\Services\FamilyCameraMedia;
use App\Support\CameraSource;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

abstract class CameraInformationRequest extends FormRequest
{
    protected function prepareForValidation(): void
    {
        if (is_string($this->input('name'))) {
            $this->merge(['name' => trim($this->input('name'))]);
        }
        foreach (['room_id', 'current_room_id'] as $field) {
            if (is_string($this->input($field))) {
                $this->merge([$field => strtolower(trim($this->input($field)))]);
            }
        }
    }

    protected function videoRules(string ...$presence): array
    {
        if (CameraVideoNormalizer::enabled()) {
            $extensions = config('ai_operations.verified_clips_only') === true ? ['mp4'] : CameraVideoNormalizer::EXTENSIONS;

            return ['bail', ...$presence, 'file', 'max:'.(FamilyCameraMedia::MAX_BYTES / 1024),
                'extensions:'.implode(',', $extensions)];
        }

        return ['bail', ...$presence, 'file', 'max:'.(FamilyCameraMedia::MAX_BYTES / 1024),
            'extensions:mp4', 'mimetypes:video/mp4', function ($attribute, $file, $fail): void {
                if (! preg_match('/\A[A-Za-z0-9][A-Za-z0-9 ._-]{0,114}\.mp4\z/i', $file->getClientOriginalName())) {
                    $fail('Gunakan nama MP4 yang terdiri dari huruf ASCII, angka, spasi, titik, garis bawah, atau tanda hubung.');
                }
            }];
    }

    public function rules(): array
    {
        return ['name' => ['required', 'string', 'max:255'], 'room_id' => ['bail', 'required', 'uuid', 'exists:rooms,id'],
            'source_type' => ['required', Rule::in(CameraSource::TYPES)], 'source_reference' => ['nullable', 'string', 'max:4096'],
            ...array_fill_keys(['id', 'is_active', 'created_at', 'updated_at', 'service_class_id', 'ai_detections', 'room'], ['missing'])];
    }

    public function messages(): array
    {
        $type = CameraVideoNormalizer::enabled() && config('ai_operations.verified_clips_only') !== true
            ? 'video MP4, MOV, AVI, MKV, WebM, atau M4V' : 'klip MP4';

        return ['required' => 'Kolom :attribute wajib diisi.', 'string' => 'Kolom :attribute harus berupa teks.',
            'name.max' => 'Nama kamera maksimal 255 karakter.', 'source_reference.max' => 'Sumber privat terlalu panjang.',
            'uuid' => 'ID kamar tidak valid.', 'exists' => 'Kamar tidak ditemukan.', 'source_type.in' => 'Jenis sumber tidak didukung.',
            'source_action.in' => 'Tindakan sumber privat tidak valid.', 'accepted' => 'Konfirmasikan tindakan ini terlebih dahulu.',
            'boolean' => 'Konfirmasi harus bernilai benar atau salah.', 'version.regex' => 'Versi konfigurasi tidak valid. Muat ulang halaman.',
            'video.required' => "Pilih $type.",
            'video.required_if' => "Pilih $type untuk sumber video.",
            'video.max' => 'Ukuran klip CCTV maksimal 100 MiB.',
            'video.uploaded' => 'Klip gagal diunggah. Periksa batas unggah yang ditampilkan dan coba lagi.',
            'video.extensions' => "Gunakan format $type.",
            'video.mimetypes' => 'Isi berkas harus berupa video MP4.',
            'video.prohibited_unless' => 'Pilih jenis sumber video privat untuk mengunggah MP4.',
            'source_reference.prohibited_if' => 'Pilih klip MP4 melalui formulir unggah.',
            'missing' => 'Kolom :attribute tidak diizinkan pada tindakan ini.'];
    }
}
