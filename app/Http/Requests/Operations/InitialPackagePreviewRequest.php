<?php

namespace App\Http\Requests\Operations;

use App\Models\ServiceEnrollment;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\Gate;

class InitialPackagePreviewRequest extends OperationRequest
{
    private ?string $minimumStartDate = null;

    public function authorize(): bool
    {
        return Gate::allows('create', [ServiceEnrollment::class, $this->route('elderly')]);
    }

    public function rules(): array
    {
        return [
            'service_class_id' => ['required_with:planned_start_on', 'nullable', 'uuid'],
            'planned_start_on' => ['required_with:service_class_id', 'nullable', 'date_format:Y-m-d', 'after_or_equal:'.$this->minimumStartDate()],
            ...$this->protectedFields(['family_id', 'amount', 'room_id']),
        ];
    }

    public function minimumStartDate(): string
    {
        return $this->minimumStartDate ??= CarbonImmutable::today('Asia/Jakarta')->toDateString();
    }

    public function messages(): array
    {
        return [...parent::messages(),
            'service_class_id.required_with' => 'Pilih kelas layanan.',
            'planned_start_on.required_with' => 'Isi rencana tanggal mulai layanan.',
            'planned_start_on.date_format' => 'Gunakan tanggal mulai layanan yang valid.',
            'planned_start_on.after_or_equal' => 'Rencana mulai tidak boleh sebelum hari ini (WIB).'];
    }
}
