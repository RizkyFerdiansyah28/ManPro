<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Services\Billing\AcademicProofScanner;
use App\Services\Billing\AcademicProofScanWorker;
use App\Services\Billing\InvoiceStagingAdmission;
use Illuminate\Console\Command;

final class RunAcademicProofScan extends Command
{
    protected $signature = 'silansia:academic-proof-scan {--watch : Ulangi setiap empat detik pada demo akademik aktif}';

    protected $description = AcademicProofScanner::LABEL.' | Jalankan scanner akademik pada target yang terverifikasi.';

    public function handle(AcademicProofScanWorker $worker): int
    {
        $this->line(AcademicProofScanner::LABEL);
        $watch = $this->option('watch');
        if ($watch && ! InvoiceStagingAdmission::paymentsActive()
            && (! app()->environment('local') || config('billing_development.mode') !== 'active')) {
            return self::FAILURE;
        }
        do {
            $result = $worker->run();
            if (! $watch || $result['status'] !== 'idle') {
                $this->line(json_encode(['is_simulation' => true, ...$result], JSON_THROW_ON_ERROR));
            }
            if (! in_array($result['status'], ['accepted', 'expired', 'idle', 'busy'], true)) {
                return self::FAILURE;
            }
            if ($watch) {
                sleep(4);
            }
        } while ($watch);

        return self::SUCCESS;
    }
}
