<?php

namespace App\Http\Controllers\Admin;

use App\Http\Controllers\Controller;
use App\Http\Requests\Operations\CloseOperationRequest;
use App\Http\Requests\Operations\ConfirmInitialPackageRequest;
use App\Http\Requests\Operations\CreateEnrollmentRequest;
use App\Http\Requests\Operations\InitialPackagePreviewRequest;
use App\Http\Requests\Operations\OperationIndexRequest;
use App\Http\Requests\Operations\StartStayRequest;
use App\Http\Resources\EnrollmentResource;
use App\Http\Resources\StayResource;
use App\Models\Elderly;
use App\Models\ElderlyStay;
use App\Models\Room;
use App\Models\ServiceClass;
use App\Models\ServiceEnrollment;
use App\Services\Billing\BillingTime;
use App\Services\Billing\InitialInvoiceIssuer;
use App\Services\Billing\InitialInvoicePreview;
use App\Services\Billing\InitialPackageRead;
use App\Services\Billing\InvoiceCalculationException;
use App\Services\Billing\InvoiceIssuanceFailure;
use App\Services\Billing\InvoiceIssuanceReadiness;
use App\Services\Billing\InvoiceSchemaContract;
use App\Services\ResidentOperationsReadService;
use App\Services\ResidentOperationsService;
use App\Support\CanonicalServiceClasses;
use Carbon\CarbonImmutable;
use Illuminate\Database\QueryException;
use Illuminate\Http\RedirectResponse;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Inertia\Inertia;
use Inertia\Response;

class ResidentOperationsController extends Controller
{
    public function index(OperationIndexRequest $request, Elderly $elderly, ResidentOperationsReadService $read, InitialPackageRead $packages): Response
    {
        $stays = $elderly->stays()->with('room.serviceClass:id,code,name')->orderByDesc('started_at')->orderByDesc('id')
            ->paginate(15, ['*'], 'stays_page')->withQueryString()->through(fn ($stay) => (new StayResource($stay))->resolve($request));
        $enrollments = $elderly->serviceEnrollments()->with('serviceClass:id,code,name,is_active')->orderByDesc('started_at')->orderByDesc('id')
            ->paginate(15, ['*'], 'enrollments_page')->withQueryString()->through(fn ($item) => (new EnrollmentResource($item))->resolve($request));

        return Inertia::render('Admin/Operations/Index', ['resident' => $elderly->only(['id', 'name', 'is_active']),
            'operations' => $read->summary($elderly, $request), 'stays' => $stays, 'enrollments' => $enrollments,
            'initialPackage' => $packages->forAdmin($elderly->id),
            'initialPackageRequired' => $packages->requiresConfirmation($elderly->id)]);
    }

    public function enrollmentForm(OperationIndexRequest $request, Elderly $elderly, ResidentOperationsReadService $read, InitialPackageRead $packages): Response|RedirectResponse
    {
        Gate::authorize('create', [ServiceEnrollment::class, $elderly]);
        $operations = $read->summary($elderly, $request);
        $initialPackage = $packages->forAdmin($elderly->id);
        if ($elderly->is_active && $operations['enrollment'] === null && $operations['stay'] === null
            && $initialPackage === null && $packages->requiresConfirmation($elderly->id)) {
            return redirect()->route('admin.residents.initial-package', $elderly);
        }
        $classes = ServiceClass::orderBy('code')->get()->map(fn ($class) => [...$class->only(['id', 'code', 'name', 'monthly_price', 'is_active']),
            'is_canonical' => CanonicalServiceClasses::matches($class)])->all();

        return Inertia::render('Admin/Operations/CreateEnrollment', ['resident' => $elderly->only(['id', 'name', 'is_active']),
            'operations' => $operations, 'classes' => $classes, 'initialPackage' => $initialPackage]);
    }

    public function initialPackage(InitialPackagePreviewRequest $request, Elderly $elderly, ResidentOperationsReadService $read, InitialInvoicePreview $pricing, InitialPackageRead $packages): Response|RedirectResponse
    {
        $saved = $packages->forAdmin($elderly->id);
        if ($request->validated('view') === 'saved') {
            abort_if($saved === null, 404);
            $operations = $read->summary($elderly, $request);

            return Inertia::render('Admin/Operations/InitialPackage', [
                'resident' => $elderly->only(['id', 'name']),
                'savedPackage' => $saved,
                'serviceState' => match (true) {
                    $operations['enrollment'] === null => 'none',
                    $operations['stay'] !== null => 'staying',
                    default => 'enrollment_only',
                },
            ]);
        }

        $replacement = ($saved['invoice']['status'] ?? null) === 'cancelled'
            ? $packages->replacementSource($elderly->id, $elderly->family_id)
            : null;
        if ($saved !== null && $replacement === null) {
            return redirect()->route('admin.residents.show', $elderly);
        }
        $operations = $read->summary($elderly, $request);
        abort_if(! $elderly->is_active || $operations['enrollment'] !== null || $operations['stay'] !== null, 409);

        $classes = $read->initialPackageOptions(ServiceClass::orderBy('code')->get());
        if ($replacement !== null) {
            $classes = $classes->where('id', $replacement->service_class_id)->values();
        }
        $selection = $request->safe()->only(['service_class_id', 'planned_start_on']);
        $firstInvoicePreview = null;
        $confirmation = null;
        if (isset($selection['service_class_id'])) {
            $package = $classes->firstWhere('id', $selection['service_class_id']);
            if ($package === null) {
                throw ValidationException::withMessages(['service_class_id' => 'Pilih paket aktif dengan tarif yang sudah diatur dan manfaat sesuai ketentuan.']);
            }
            try {
                $firstInvoicePreview = $pricing->calculate($selection['planned_start_on'], $package['monthly_price'],
                    BillingTime::format(CarbonImmutable::now()), app(InvoiceSchemaContract::class)->hasMonthlyCycles());
            } catch (InvoiceCalculationException) {
                throw ValidationException::withMessages(['planned_start_on' => 'Perkiraan tagihan belum dapat dihitung. Periksa tanggal mulai dan tarif paket.']);
            }
            try {
                app(InvoiceIssuanceReadiness::class)->entry();
                app(InvoiceSchemaContract::class)->assertOnboardingReady();
                $period = DB::table('public.financial_ownership_periods')->where('elderly_id', $elderly->id)
                    ->where('family_id', $elderly->family_id)->whereNull('effective_to')->value('id');
                if ($period !== null) {
                    $confirmation = [
                        'quote' => InitialInvoiceIssuer::quote($elderly->id, $elderly->family_id, $period, $package['id'],
                            $selection['planned_start_on'], $package['monthly_price'], $firstInvoicePreview, $replacement?->id),
                        'request_id' => (string) Str::uuid(),
                    ];
                }
            } catch (InvoiceIssuanceFailure|QueryException) {
                // Estimasi tetap tersedia saat penerbitan dibatasi.
            }
        }

        return Inertia::render('Admin/Operations/InitialPackage', [
            'resident' => $elderly->only(['id', 'name']),
            'classes' => $classes,
            'selection' => $selection,
            'minimumStartDate' => $request->minimumStartDate(),
            'firstInvoicePreview' => $firstInvoicePreview,
            'confirmation' => $confirmation,
            'replacement' => $replacement !== null,
        ]);
    }

    public function confirmInitialPackage(ConfirmInitialPackageRequest $request, Elderly $elderly, InitialInvoiceIssuer $issuer): RedirectResponse
    {
        try {
            $issuer->issue($request->user(), $elderly, $request->validated());
        } catch (InvoiceCalculationException) {
            throw ValidationException::withMessages(['confirmation' => 'Tanggal mulai sudah lewat atau perhitungan tidak valid. Perbarui pratinjau paket.']);
        } catch (InvoiceIssuanceFailure $failure) {
            $message = match ($failure->kind) {
                'stale_preview' => 'Data paket, penanggung, atau tanggal penerbitan berubah. Perbarui pratinjau dan tinjau kembali tagihan.',
                'onboarding_package_exists', 'existing_root_conflict' => 'Paket atau tagihan untuk periode ini sudah tercatat. Tinjau detail lansia dan tagihan sebelum melanjutkan.',
                'onboarding_invalid_resident', 'onboarding_no_ledger' => 'Data lansia atau penanggung memerlukan review Admin sebelum tagihan dapat diterbitkan.',
                'onboarding_invalid_class' => 'Kelas atau tarif sudah tidak memenuhi syarat. Perbarui pratinjau paket.',
                'idempotency_conflict' => 'Permintaan konfirmasi berbeda dari permintaan sebelumnya. Tinjau detail lansia dan tagihan.',
                default => 'Penerbitan tagihan pertama belum tersedia. Periksa detail lansia sebelum melanjutkan.',
            };
            throw ValidationException::withMessages(['confirmation' => $message]);
        } catch (\PDOException) {
            throw ValidationException::withMessages(['confirmation' => 'Hasil konfirmasi belum dapat dipastikan. Periksa detail lansia. Jika perlu, konfirmasi ulang dari pratinjau yang sama.']);
        }

        return redirect()->route('admin.residents.show', $elderly)->with('status', 'Paket awal dan tagihan pertama berhasil diterbitkan.');
    }

    public function stayForm(OperationIndexRequest $request, Elderly $elderly, ResidentOperationsReadService $read): Response
    {
        Gate::authorize('create', [ElderlyStay::class, $elderly]);
        $operations = $read->summary($elderly, $request);
        $classId = $elderly->activeServiceEnrollment?->service_class_id;
        $class = $classId ? ServiceClass::find($classId) : null;
        $query = Room::withCount('activeStays')->where('is_active', true)->where('service_class_id', $classId);
        if (! $class || ! $class->is_active || ! CanonicalServiceClasses::matches($class)) {
            $query->whereRaw('1 = 0');
        }
        $search = trim($request->validated('search') ?? '');
        if ($search !== '') {
            $pattern = '%'.addcslashes($search, '\\%_').'%';
            $query->where(fn ($query) => $query->where('code', 'ilike', $pattern)->orWhere('name', 'ilike', $pattern));
        }
        $rooms = $query->orderBy('code')->orderBy('id')->paginate(15)->withQueryString()->through(fn ($room) => [
            ...$room->only(['id', 'code', 'name', 'capacity']), 'occupancy' => (int) $room->active_stays_count,
            'available' => max(0, $room->capacity - $room->active_stays_count),
            'eligible_capacity' => $room->capacity > 0 && ($class->room_type !== 'private' || $room->capacity === 1)]);

        return Inertia::render('Admin/Operations/StartStay', ['resident' => $elderly->only(['id', 'name', 'is_active']),
            'operations' => $operations, 'rooms' => $rooms, 'filters' => ['search' => $search]]);
    }

    public function enroll(CreateEnrollmentRequest $request, Elderly $elderly, ResidentOperationsService $service): RedirectResponse
    {
        $service->enroll($request->user(), $elderly, $request->validated('service_class_id'));

        return redirect()->route('admin.residents.operations', $elderly)->with('status', 'Enrollment aktif. Admin dapat melanjutkan penempatan kamar sesuai kelas.');
    }

    public function start(StartStayRequest $request, Elderly $elderly, ResidentOperationsService $service): RedirectResponse
    {
        $service->startStay($request->user(), $elderly, $request->validated('room_id'), $request->validated('enrollment_id'));

        return redirect()->route('admin.residents.operations', $elderly)->with('status', 'Masa tinggal dimulai.');
    }

    public function closeStay(CloseOperationRequest $request, Elderly $elderly, ElderlyStay $stay, ResidentOperationsService $service): RedirectResponse
    {
        $service->endStay($request->user(), $elderly, $stay);

        return redirect()->route('admin.residents.operations', $elderly)->with('status', 'Masa tinggal ditutup. Enrollment tetap aktif.');
    }

    public function closeEnrollment(CloseOperationRequest $request, Elderly $elderly, ServiceEnrollment $enrollment, ResidentOperationsService $service): RedirectResponse
    {
        $service->endEnrollment($request->user(), $elderly, $enrollment);

        return redirect()->route('admin.residents.operations', $elderly)->with('status', 'Enrollment ditutup. Snapshot tarif dan seluruh riwayat tetap tersimpan.');
    }
}
