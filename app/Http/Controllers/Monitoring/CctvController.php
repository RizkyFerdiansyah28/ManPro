<?php

namespace App\Http\Controllers\Monitoring;

use App\Http\Requests\Monitoring\CctvIndexRequest;
use App\Services\CctvReadService;
use App\Services\FamilyCameraMedia;
use Illuminate\Http\JsonResponse;
use Inertia\Inertia;
use Inertia\Response;

final class CctvController
{
    public function __invoke(CctvIndexRequest $request, CctvReadService $service): Response|JsonResponse
    {
        $filters = array_filter($request->safe()->except('page'), fn ($value) => $value !== null && $value !== '');
        $page = $service->page($filters);
        if ($request->wantsJson()) {
            return response()->json($page, headers: FamilyCameraMedia::HEADERS);
        }

        return Inertia::render('Monitoring/Cctv', [...$page, ...$service->options(),
            'filters' => $filters, 'path' => $request->getPathInfo(),
        ]);
    }
}
