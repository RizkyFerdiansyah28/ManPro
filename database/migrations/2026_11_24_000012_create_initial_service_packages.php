<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        if (DB::getDriverName() !== 'pgsql') {
            throw new RuntimeException('Penyimpanan paket awal memerlukan PostgreSQL.');
        }

        DB::transaction(function (): void {
            DB::statement(<<<'SQL'
                CREATE TABLE public.initial_service_packages (
                    id uuid PRIMARY KEY,
                    elderly_id uuid NOT NULL REFERENCES public.elderlies(id) ON DELETE RESTRICT,
                    family_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
                    financial_ownership_period_id uuid NOT NULL,
                    service_class_id uuid NOT NULL REFERENCES public.service_classes(id) ON DELETE RESTRICT,
                    monthly_price numeric(14,2) NOT NULL,
                    planned_start_on date NOT NULL,
                    status varchar(24) NOT NULL,
                    confirmed_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
                    confirmed_at timestamptz(6) NOT NULL,
                    CONSTRAINT initial_service_packages_resident_unique UNIQUE (elderly_id),
                    CONSTRAINT initial_service_packages_owner_foreign
                        FOREIGN KEY (financial_ownership_period_id, elderly_id, family_id)
                        REFERENCES public.financial_ownership_periods(id, elderly_id, family_id) ON DELETE RESTRICT,
                    CONSTRAINT initial_service_packages_price_check
                        CHECK (monthly_price <> 'NaN'::numeric AND monthly_price >= 0),
                    CONSTRAINT initial_service_packages_status_check
                        CHECK (status IN ('confirmed', 'needs_review', 'activated')),
                    CONSTRAINT initial_service_packages_start_check
                        CHECK (planned_start_on >= (confirmed_at AT TIME ZONE 'Asia/Jakarta')::date)
                )
                SQL);
        });
    }

    public function down(): void
    {
        DB::transaction(function (): void {
            DB::statement('LOCK TABLE public.initial_service_packages IN ACCESS EXCLUSIVE MODE');
            if (DB::table('public.initial_service_packages')->exists()) {
                throw new RuntimeException('Rollback ditolak karena paket awal sudah tercatat.');
            }

            DB::statement('DROP TABLE public.initial_service_packages');
        });
    }
};
