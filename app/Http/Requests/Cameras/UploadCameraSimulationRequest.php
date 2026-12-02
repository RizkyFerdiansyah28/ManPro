<?php

namespace App\Http\Requests\Cameras;

use Illuminate\Support\Facades\Gate;

final class UploadCameraSimulationRequest extends CameraInformationRequest
{
    public function authorize(): bool
    {
        return Gate::allows('update', $this->route('camera'));
    }

    public function rules(): array
    {
        return [
            'version' => ['required', 'string', 'regex:/\A[a-f0-9]{64}\z/'],
            'video' => $this->videoRules('required'),
            ...array_fill_keys(['room_id', 'source_reference', 'source_type', 'is_active'], ['missing']),
        ];
    }
}
