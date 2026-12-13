<?php

namespace App\Http\Requests\Cameras;

use App\Models\Camera;
use Illuminate\Support\Facades\Gate;

class StoreCameraRequest extends CameraInformationRequest
{
    public function authorize(): bool
    {
        return Gate::allows('create', Camera::class);
    }

    public function rules(): array
    {
        $rules = parent::rules();
        $rules['source_reference'][] = 'prohibited_if:source_type,uploaded_video';

        return [...$rules, 'video' => $this->videoRules('required_if:source_type,uploaded_video', 'prohibited_unless:source_type,uploaded_video'),
            'confirm_create' => ['accepted'], 'source_action' => ['missing'], 'version' => ['missing'], 'current_room_id' => ['missing']];
    }
}
