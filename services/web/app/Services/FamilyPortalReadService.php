<?php

namespace App\Services;

use App\Http\Requests\Family\FamilyPortalRequest;
use App\Http\Resources\FamilyResidentResource;
use App\Models\Camera;
use App\Services\Billing\InitialPackageRead;
use App\Support\CanonicalServiceClasses;
use Carbon\CarbonImmutable;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\HttpException;

class FamilyPortalReadService
{
    public function __construct(
        private readonly FamilyServiceEntitlement $entitlement,
        private readonly FamilyCameraMedia $cameraMedia,
        private readonly FamilyMonitoringRead $monitoringRead,
    ) {}

    public function dashboard(FamilyPortalRequest $request): array
    {
        $page = (int) ($request->validated('page') ?? 1);
        $perPage = 3;
        $result = $this->read($request, null, $perPage, ($page - 1) * $perPage);
        $last = max(1, (int) ceil($result->total / $perPage));
        $url = fn (int $number) => route('keluarga.home', ['page' => $number], absolute: false);

        return [
            'summary' => json_decode($result->summary, true, flags: JSON_THROW_ON_ERROR),
            'residents' => [
                'data' => $this->resources($result->records, $request),
                'total' => $result->total,
                'current_page' => $page,
                'last_page' => $last,
                'prev_page_url' => $page > 1 ? $url($page - 1) : null,
                'next_page_url' => $page < $last ? $url($page + 1) : null,
            ],
            'as_of' => $this->instant($result->as_of),
        ];
    }

    public function index(FamilyPortalRequest $request): array
    {
        $page = (int) ($request->validated('page') ?? 1);
        $perPage = (int) ($request->validated('per_page') ?? 5);
        $filters = ['search' => $request->validated('search') ?? '', 'status' => $request->validated('status') ?? '', 'per_page' => $perPage];
        $result = $this->read($request, null, $perPage, ($page - 1) * $perPage);
        $last = max(1, (int) ceil($result->total / $perPage));
        $url = fn ($n) => '/keluarga/residents?'.http_build_query([...$filters, 'page' => $n]);
        $summary = json_decode($result->summary, true, flags: JSON_THROW_ON_ERROR);

        return ['residents' => ['data' => $this->resources($result->records, $request), 'total' => $result->total,
            'current_page' => $page, 'last_page' => $last, 'prev_page_url' => $page > 1 ? $url($page - 1) : null,
            'next_page_url' => $page < $last ? $url($page + 1) : null],
            'summary' => ['residents' => $result->total, 'active_residents' => $summary['active_residents'], 'staying' => $summary['staying']],
            'filters' => $filters, 'as_of' => $this->instant($result->as_of)];
    }

    public function show(FamilyPortalRequest $request, string $id): array
    {
        $resident = $this->residentSnapshot($request, $id);
        [$resident->entitlement] = $this->cameraEntitlement($request, $resident);
        $resident->camera = $this->cameraMetadata($resident, $resident->entitlement);

        return ['resident' => (new FamilyResidentResource($resident))->resolve($request), 'as_of' => $this->instant($resident->as_of)];
    }

    public function monitoring(FamilyPortalRequest $request, string $mode): array
    {
        Gate::forUser($request->user())->authorize('viewFamilyPortal');
        try {
            return DB::transaction(function () use ($request, $mode) {
                if (DB::transactionLevel() === 1) {
                    DB::statement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
                }
                $residents = $request->user()->elderlies()->orderByDesc('is_active')->orderBy('name')->orderBy('id')->get(['id', 'name']);
                $id = $request->validated('resident_id') ?? $residents->first()?->id;
                if ($id === null) {
                    return ['residents' => $residents, 'selected' => null];
                }
                $resident = $this->residentSnapshot($request, $id);
                $ownershipStart = FamilyMonitoringRead::ownershipStart($resident);
                $entitlement = $this->entitlement->evaluate($request->user(), $resident, FamilyMonitoringRead::sources($resident));
                $props = ['residents' => $residents, 'selected' => ['id' => $resident->id, 'name' => $resident->name, 'class_name' => $resident->class_name],
                    'as_of' => $entitlement['as_of']];

                if ($mode === 'gait') {
                    $available = array_filter(FamilyMonitoringRead::GAIT_BENEFITS, fn ($key) => $entitlement['benefits'][$key]['status'] === 'allowed');
                    $period = $request->validated('period') ?? (array_key_first($available) ?? 'monthly');
                    [$start, $end, $date, $today] = FamilyMonitoringRead::gaitWindow($resident->as_of, $request->validated('date'), $period);
                    $access = $entitlement['benefits'][FamilyMonitoringRead::GAIT_BENEFITS[$period]];

                    return [...$props, 'access' => $access, 'period' => $period, 'date' => $date, 'today' => $today,
                        'from' => $start->toDateString(), 'until' => $end->subDay()->toDateString(),
                        'counts' => $access['status'] === 'allowed' && $ownershipStart !== null
                            ? $this->monitoringRead->gait($resident, $request->user()->id, $ownershipStart, $start, $end) : []];
                }

                $access = $entitlement['benefits'][FamilyMonitoringRead::INCIDENT_BENEFITS[$mode]];

                return [...$props, 'access' => $access, 'records' => $access['status'] === 'allowed' && $ownershipStart !== null
                    ? $this->monitoringRead->incidents($resident, $ownershipStart, $mode, (int) ($request->validated('page') ?? 1), $request->getPathInfo()) : null];
            });
        } catch (QueryException) {
            throw new HttpException(503, 'Informasi pemantauan keluarga belum dapat dimuat. Silakan coba kembali.');
        }
    }

    public function cameraInformation(FamilyPortalRequest $request, string $id): array
    {
        $resident = $this->residentSnapshot($request, $id);

        return $this->cameraAccess($request, $resident);
    }

    public function cctvResident(FamilyPortalRequest $request, string $id): array
    {
        $resident = $this->residentSnapshot($request, $id);

        return [
            'resident' => ['id' => $resident->id, 'name' => $resident->name, 'class_name' => $resident->class_name],
            ...$this->cameraAccess($request, $resident),
        ];
    }

    private function cameraAccess(FamilyPortalRequest $request, object $resident): array
    {
        [$entitlement] = $this->cameraEntitlement($request, $resident);

        return [
            'as_of' => $entitlement['as_of'],
            'access' => $entitlement['benefits']['family_live_cctv'],
            'camera' => $this->cameraMetadata($resident, $entitlement),
        ];
    }

    public function cameraMedia(FamilyPortalRequest $request, string $id, string $camera): Response
    {
        $resident = $this->residentSnapshot($request, $id);
        abort_unless($resident->camera_id === $camera && $resident->camera_is_active, 404);
        [, $media] = $this->cameraEntitlement($request, $resident, keepMedia: true);
        abort_unless($media !== null, 403);

        return $this->cameraMedia->response($request, $media);
    }

    private function residentSnapshot(FamilyPortalRequest $request, string $id): object
    {
        abort_unless(Str::isUuid($id), 404);
        $result = $this->read($request, $id, 1, 0);
        abort_unless($result->total === 1, 404);

        return json_decode($result->records, flags: JSON_THROW_ON_ERROR)[0];
    }

    private function cameraEntitlement(FamilyPortalRequest $request, object $resident, bool $keepMedia = false): array
    {
        // Evaluate domain eligibility first. Only then inspect the server-side source.
        $sources = FamilyMonitoringRead::sources($resident);
        $entitlement = $this->entitlement->evaluate($request->user(), $resident, [...$sources, 'family_live_cctv' => true]);
        if ($entitlement['benefits']['family_live_cctv']['status'] !== 'allowed') {
            return [$entitlement, null];
        }
        if (! $resident->camera_is_active) {
            $entitlement['benefits']['family_live_cctv']['reason'] = 'Kamera dinonaktifkan oleh Admin.';

            return [$entitlement, null];
        }
        $camera = (new Camera)->setRawAttributes([
            'source_type' => $resident->camera_source_type,
            'source_reference' => $resident->camera_source_reference,
        ]);
        $media = $this->cameraMedia->open($camera);
        if ($media === null) {
            return [$this->entitlement->evaluate($request->user(), $resident, $sources), null];
        }
        if (! $keepMedia) {
            fclose($media['stream']);
        }
        $entitlement['benefits']['family_live_cctv']['reason'] = 'Video simulasi kamera tersedia untuk lansia ini.';

        return [$entitlement, $keepMedia ? $media : null];
    }

    private function cameraMetadata(object $resident, array $entitlement): ?array
    {
        if ($entitlement['benefits']['family_live_cctv']['status'] !== 'allowed') {
            return null;
        }

        return [
            'kind' => 'simulation_mp4',
            'name' => $resident->camera_name,
            'room' => ['code' => $resident->room_code, 'name' => $resident->room_name],
            'status' => $resident->camera_is_active ? 'active' : 'inactive',
            'as_of' => $entitlement['as_of'],
            'started_at' => $resident->camera_is_active && $resident->camera_started_at !== null ? $this->instant($resident->camera_started_at) : null,
            'media_path' => $resident->camera_is_active
                ? route('keluarga.residents.camera.media', ['elderly' => $resident->id, 'camera' => $resident->camera_id], absolute: false) : null,
        ];
    }

    private function read(FamilyPortalRequest $request, ?string $id, int $limit, int $offset): object
    {
        Gate::forUser($request->user())->authorize('viewFamilyPortal');
        try {
            // A detail read can reference optional Billing tables. A savepoint
            // also protects callers that already have a transaction.
            return $id === null
                ? $this->readSnapshot($request, null, $limit, $offset)
                : DB::transaction(fn () => $this->readSnapshot($request, $id, $limit, $offset));
        } catch (QueryException $error) {
            if ($id !== null && in_array($error->errorInfo[0] ?? null, ['42P01', '42703', '42501'], true)) {
                try {
                    return DB::transaction(fn () => $this->readSnapshot($request, $id, $limit, $offset, withBilling: false));
                } catch (QueryException) {
                    // Fail with the generic portal response if the base read also fails.
                }
            }
            throw new HttpException(503, 'Informasi keluarga belum dapat dimuat. Silakan coba kembali.');
        }
    }

    private function readSnapshot(FamilyPortalRequest $request, ?string $id, int $limit, int $offset, bool $withBilling = true): object
    {
        $fields = array_keys(CanonicalServiceClasses::DEFINITIONS['vip']);
        $definitions = [];
        foreach (CanonicalServiceClasses::DEFINITIONS as $code => $definition) {
            $definitions[] = ['code' => $code, ...$definition];
        }
        $shape = implode(',', array_map(fn ($f) => $f.($f === 'room_type' ? ' text' : ' boolean'), $fields));
        $match = implode(' AND ', array_map(fn ($f) => "sc.$f=c.$f", $fields));
        $where = '';
        $bindings = [json_encode($definitions, JSON_THROW_ON_ERROR), $request->user()->id];
        if ($id !== null) {
            $where .= ' AND e.id=?';
            $bindings[] = $id;
        }
        if ($request->routeIs('keluarga.residents.index')) {
            $search = $request->validated('search') ?? '';
            if ($search !== '') {
                $where .= ' AND e.name ILIKE ?';
                $bindings[] = '%'.addcslashes($search, '\\%_').'%';
            }
            if ($status = $request->validated('status')) {
                $where .= ' AND e.is_active=?';
                $bindings[] = $status === 'active';
            }
        }
        // Scope, clock, layanan, paket awal, total/page dan actor eligibility memakai satu snapshot.
        $detailProjection = match (true) {
            $id === null => '',
            $withBilling => $this->detailProjection(),
            default => $this->unavailableBillingProjection(),
        };
        $cameraJoin = $id !== null && $withBilling ? 'LEFT JOIN public.cameras fc ON fc.room_id=r.id AND fc.archived_at IS NULL' : '';
        $sql = "WITH clock AS MATERIALIZED (SELECT statement_timestamp() AS as_of),
            canonical AS (SELECT * FROM jsonb_to_recordset(?::jsonb) AS d(code text,$shape)),
            eligible AS MATERIALIZED (SELECT id FROM users WHERE id=? AND role='keluarga' AND is_active),
            owned AS MATERIALIZED (
                SELECT e.id,e.family_id,e.name,e.birth_date::text,e.is_active FROM elderlies e
                JOIN eligible u ON u.id=e.family_id WHERE true $where
            ), context AS (
                SELECT o.*,clock.as_of,$detailProjection st.effective_count AS stay_count,en.effective_count AS enrollment_count,
                    st.future_count+en.future_count AS future_count,cs.started_at AS stay_started_at,
                    ce.started_at AS enrollment_started_at,ce.monthly_price::text AS monthly_price,
                    r.code AS room_code,r.name AS room_name,r.capacity,r.service_class_id AS room_class_id,
                    sc.id AS class_id,sc.code AS class_code,sc.name AS class_name,sc.room_type,
                    (c.code IS NOT NULL AND $match) AS canonical_match,
                    (SELECT count(*) FROM elderly_stays rs WHERE rs.room_id=r.id
                        AND rs.started_at<=clock.as_of AND (rs.ended_at IS NULL OR rs.ended_at>clock.as_of)) AS room_occupancy
                FROM owned o CROSS JOIN clock
                CROSS JOIN LATERAL (
                    SELECT count(*) FILTER (WHERE started_at<=clock.as_of AND (ended_at IS NULL OR ended_at>clock.as_of)) AS effective_count,
                        count(*) FILTER (WHERE started_at>clock.as_of OR ended_at>clock.as_of) AS future_count
                    FROM elderly_stays WHERE elderly_id=o.id
                ) st
                CROSS JOIN LATERAL (
                    SELECT count(*) FILTER (WHERE started_at<=clock.as_of AND (ended_at IS NULL OR ended_at>clock.as_of)) AS effective_count,
                        count(*) FILTER (WHERE started_at>clock.as_of OR ended_at>clock.as_of) AS future_count
                    FROM service_enrollments WHERE elderly_id=o.id
                ) en
                LEFT JOIN LATERAL (SELECT room_id,started_at FROM elderly_stays WHERE elderly_id=o.id
                    AND ended_at IS NULL AND started_at<=clock.as_of ORDER BY id LIMIT 1) cs ON true
                LEFT JOIN LATERAL (SELECT service_class_id,started_at,monthly_price FROM service_enrollments WHERE elderly_id=o.id
                    AND ended_at IS NULL AND started_at<=clock.as_of ORDER BY id LIMIT 1) ce ON true
                LEFT JOIN rooms r ON r.id=cs.room_id LEFT JOIN service_classes sc ON sc.id=ce.service_class_id
                $cameraJoin
                LEFT JOIN canonical c ON c.code=sc.code
            ), projection AS MATERIALIZED (
                SELECT *,CASE
                    WHEN future_count>0 OR stay_count>1 OR enrollment_count>1
                        OR (enrollment_count=1 AND (enrollment_started_at IS NULL OR NOT COALESCE(canonical_match,false)))
                        OR (stay_count=1 AND (stay_started_at IS NULL OR enrollment_count<>1 OR room_class_id IS DISTINCT FROM class_id
                            OR stay_started_at<enrollment_started_at OR room_occupancy>capacity OR (room_type='private' AND capacity<>1)))
                    THEN 'needs_review'
                    WHEN stay_count=1 THEN 'staying'
                    WHEN enrollment_count=1 THEN 'enrollment_only'
                    ELSE 'none' END AS service_state
                FROM context
            )
            SELECT clock.as_of,EXISTS(SELECT 1 FROM eligible) AS authorized,
                (SELECT count(*)::int FROM projection) AS total,
                (SELECT jsonb_build_object('residents',count(*)::int,'active_residents',count(*) FILTER (WHERE is_active)::int,
                    'staying',count(*) FILTER (WHERE service_state='staying')::int,
                    'enrolled',count(*) FILTER (WHERE service_state IN ('staying','enrollment_only'))::int,
                    'needs_review',count(*) FILTER (WHERE service_state='needs_review')::int,
                    'without_service',count(*) FILTER (WHERE service_state='none')::int)::text FROM projection) AS summary,
                COALESCE((SELECT jsonb_agg(to_jsonb(page)) FROM
                    (SELECT * FROM projection ORDER BY name,id LIMIT ? OFFSET ?) page),'[]'::jsonb)::text AS records FROM clock";
        $result = DB::selectOne($sql, [...$bindings, $limit, $offset]);
        abort_unless($result->authorized, 403);

        return $result;
    }

    private function resources(string $json, FamilyPortalRequest $request): array
    {
        return array_map(fn ($resident) => (new FamilyResidentResource($resident))->resolve($request),
            json_decode($json, flags: JSON_THROW_ON_ERROR));
    }

    private function detailProjection(): string
    {
        $schema = DB::selectOne("SELECT
            to_regclass('public.financial_ownership_periods') IS NOT NULL
                AND to_regclass('public.invoice_revisions') IS NOT NULL
                AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.invoices')
                    AND attname='current_revision_id' AND NOT attisdropped) AS managed,
            to_regclass('public.initial_service_packages') IS NOT NULL
                AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.invoices')
                    AND attname='initial_service_package_id' AND NOT attisdropped) AS onboarding");
        $package = $schema->managed && $schema->onboarding ? '('.InitialPackageRead::projection(family: true).') AS initial_package,' : '';
        $ownership = $schema->managed ? <<<'SQL'
            SELECT jsonb_build_object('known',count(*)>0,
                'current',COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'family_id',p.family_id,'effective_from',p.effective_from)
                    ) FILTER (WHERE p.effective_from<=clock.as_of AND p.effective_to IS NULL), '[]'::jsonb))
            FROM public.financial_ownership_periods p WHERE p.elderly_id=o.id
            SQL : "SELECT '{\"known\":false,\"current\":[]}'::jsonb";
        $joins = $schema->managed ? 'LEFT JOIN public.financial_ownership_periods p
            ON p.id=i.financial_ownership_period_id AND p.elderly_id=i.elderly_id AND p.family_id=i.bill_to_family_id
            LEFT JOIN public.invoice_revisions v ON v.id=i.current_revision_id AND v.invoice_id=i.id AND v.elderly_id=i.elderly_id' : '';
        $past = $schema->managed ? 'COALESCE(p.effective_to<=clock.as_of,false)' : 'false';
        $valid = 'false';
        if ($schema->managed) {
            $validSource = 'i.service_enrollment_id IS NOT NULL AND v.service_enrollment_id=i.service_enrollment_id
                AND EXISTS(SELECT 1 FROM public.service_enrollments src WHERE src.id=i.service_enrollment_id AND src.elderly_id=i.elderly_id)';
            if ($schema->onboarding) {
                $validSource = "(i.initial_service_package_id IS NULL AND v.initial_service_package_id IS NULL AND $validSource)
                    OR (i.service_enrollment_id IS NULL AND v.service_enrollment_id IS NULL AND v.initial_service_package_id=i.initial_service_package_id
                        AND EXISTS(SELECT 1 FROM public.initial_service_packages src WHERE src.id=i.initial_service_package_id
                            AND src.elderly_id=i.elderly_id AND src.family_id=i.bill_to_family_id
                            AND src.financial_ownership_period_id=i.financial_ownership_period_id))";
            }
            $valid = "COALESCE(i.amount>0 AND i.amount<>'NaN'::numeric AND v.amount=i.amount
                AND v.due_date=i.due_date AND v.grace_period_ends_on=i.grace_period_ends_on
                AND v.effective_started_at<v.effective_ended_at AND ($validSource),false)";
        }

        return "$package sc.is_active AS class_is_active, r.is_active AS room_is_active,
            fc.id IS NOT NULL AS has_camera, COALESCE(fc.is_active,false) AS camera_is_active,
            fc.id AS camera_id, fc.name AS camera_name, fc.source_type AS camera_source_type,
            CASE WHEN fc.is_active AND fc.source_type='uploaded_video' THEN fc.source_reference END AS camera_source_reference,
            (SELECT cp.opened_at FROM public.camera_operating_periods cp WHERE cp.camera_id=fc.id
                AND cp.room_id=r.id AND cp.source_type='uploaded_video' AND cp.closed_at IS NULL
                AND cp.opened_at<=clock.as_of ORDER BY cp.opened_at DESC LIMIT 1) AS camera_started_at,
            false AS billing_unavailable, ($ownership) AS entitlement_ownership,
            (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'status',i.status,'schema_version',to_jsonb(i)->>'billing_schema_version',
                'period_id',to_jsonb(i)->>'financial_ownership_period_id','family_id',to_jsonb(i)->>'bill_to_family_id',
                'due_date',i.due_date,'grace_period_ends_on',i.grace_period_ends_on,
                'past_owner',$past,'source_valid',$valid,
                'legacy_ends_on', CASE WHEN extract(day FROM i.billing_month)=1
                    THEN ((i.billing_month + interval '1 month')::date::timestamp AT TIME ZONE 'Asia/Jakarta') END
            )), '[]'::jsonb) FROM public.invoices i $joins WHERE i.elderly_id=o.id AND i.status='unpaid') AS entitlement_invoices,";
    }

    private function unavailableBillingProjection(): string
    {
        return "sc.is_active AS class_is_active, r.is_active AS room_is_active, false AS has_camera, false AS camera_is_active,
            NULL AS camera_id,
            true AS billing_unavailable, '{\"known\":false,\"current\":[]}'::jsonb AS entitlement_ownership,
            '[]'::jsonb AS entitlement_invoices,";
    }

    private function instant(string $value): string
    {
        return CarbonImmutable::parse($value)->utc()->format('Y-m-d\TH:i:s.u\Z');
    }
}
