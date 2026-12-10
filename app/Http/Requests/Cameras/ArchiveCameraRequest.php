<?php

namespace App\Http\Requests\Cameras;

use Illuminate\Support\Facades\Gate;

class ArchiveCameraRequest extends CameraInformationRequest
{
    public function authorize(): bool
    {
        return Gate::allows('archive', $this->route('camera'));
    }

    public function rules(): array
    {
        return [
            'version' => ['required', 'string', 'regex:/\A[a-f0-9]{64}\z/'],
            'confirm_archive' => ['accepted'],
        ];
    }

    public function messages(): array
    {
        return ['confirm_archive.accepted' => 'Konfirmasikan pengarsipan kamera.', ...parent::messages()];
    }
}
