<?php

namespace App\Http\Controllers;

use App\Support\CanonicalServiceClasses;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Inertia\Response;

class HomeController extends Controller
{
    public function landing(Request $request): RedirectResponse|Response
    {
        if ($request->user()) {
            return $this->redirect($request);
        }

        $publicFields = array_flip([
            'room_type',
            'family_live_cctv',
            'instant_verified_emergency',
            'verified_incident_summary',
            'daily_gait_report',
            'weekly_gait_report',
            'monthly_gait_report',
        ]);

        return Inertia::render('Landing', [
            'servicePackages' => array_map(
                fn (array $definition): array => array_intersect_key($definition, $publicFields),
                CanonicalServiceClasses::DEFINITIONS,
            ),
        ]);
    }

    public function redirect(Request $request): RedirectResponse
    {
        return redirect()->route($request->user()?->homeRoute() ?? 'login');
    }

    public function show(Request $request): Response
    {
        return Inertia::render('Dashboard', ['roleLabel' => match ($request->user()->role) {
            'admin' => 'Admin', 'perawat' => 'Perawat', 'keluarga' => 'Keluarga',
        }]);
    }
}
