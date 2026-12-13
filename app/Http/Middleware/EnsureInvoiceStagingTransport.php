<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Services\Billing\InvoiceIssuanceFailure;
use App\Services\Billing\InvoiceStagingAdmission;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

final class EnsureInvoiceStagingTransport
{
    public function handle(Request $request, Closure $next): Response
    {
        if (app()->environment(InvoiceStagingAdmission::ENVIRONMENT)) {
            abort_unless(InvoiceStagingAdmission::allowsTransport($request), 404);
            try {
                app(InvoiceStagingAdmission::class)->target();
            } catch (InvoiceIssuanceFailure) {
                abort(503);
            }
        }

        return $next($request);
    }
}
