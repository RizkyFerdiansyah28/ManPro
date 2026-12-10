<?php

namespace App\Http\Requests\Cameras;

use Illuminate\Support\Facades\Gate;

class DeleteCameraRequest extends CameraInformationRequest
{
    public function authorize(): bool
    {
        return Gate::allows('delete', $this->route('camera'));
    }

    public function rules(): array
    {
        return [
            'version' => ['required', 'string', 'regex:/\A[a-f0-9]{64}\z/'],
            'confirm_delete' => ['accepted'],
        ];
    }

    public function messages(): array
    {
        return ['confirm_delete.accepted' => 'Konfirmasikan penghapusan kamera.', ...parent::messages()];
    }
}
