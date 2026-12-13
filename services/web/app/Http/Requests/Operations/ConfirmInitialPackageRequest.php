<?php

namespace App\Http\Requests\Operations;

use App\Models\Invoice;
use Illuminate\Support\Facades\Gate;

class ConfirmInitialPackageRequest extends OperationRequest
{
    public function authorize(): bool
    {
        return Gate::allows('issue', Invoice::class);
    }

    public function rules(): array
    {
        return [
            'service_class_id' => ['required', 'uuid'],
            'planned_start_on' => ['required', 'date_format:Y-m-d'],
            'request_id' => ['required', 'uuid'],
            'quote' => ['required', 'regex:/\A[a-f0-9]{64}\z/'],
            'confirmed' => ['required', 'accepted'],
            ...$this->protectedFields(['family_id', 'amount', 'status', 'room_id', 'bill_to_family_id']),
        ];
    }
}
