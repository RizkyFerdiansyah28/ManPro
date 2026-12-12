<?php

namespace App\Http\Controllers\Family;

use App\Http\Controllers\Controller;
use App\Http\Requests\Family\FamilyPortalRequest;
use App\Services\FamilyPortalReadService;
use Illuminate\Http\RedirectResponse;
use Inertia\Inertia;
use Inertia\Response;

class DashboardController extends Controller
{
    public function __invoke(FamilyPortalRequest $request, FamilyPortalReadService $service): Response|RedirectResponse
    {
        $props = $service->dashboard($request);
        $page = $props['residents'];
        if ($page['current_page'] > $page['last_page']) {
            return to_route('keluarga.home', ['page' => $page['last_page']]);
        }

        return Inertia::render('Family/Dashboard', $props);
    }
}
