<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        DB::statement("SET LOCAL lock_timeout = '5s'");
        DB::statement('ALTER TABLE public.cameras ADD COLUMN archived_at timestamptz(6)');
        DB::statement('ALTER TABLE public.cameras ADD CONSTRAINT cameras_archived_inactive_check CHECK (archived_at IS NULL OR NOT is_active)');
        DB::statement('ALTER TABLE public.cameras DROP CONSTRAINT cameras_room_id_unique');
        DB::statement('CREATE UNIQUE INDEX cameras_room_id_unique ON public.cameras (room_id) WHERE archived_at IS NULL');
    }

    public function down(): void
    {
        DB::statement("SET LOCAL lock_timeout = '5s'");
        DB::statement('LOCK TABLE public.cameras IN ACCESS EXCLUSIVE MODE');
        if (DB::table('public.cameras')->whereNotNull('archived_at')->exists()) {
            throw new RuntimeException('Rollback pengarsipan ditolak karena terdapat kamera yang sudah diarsipkan.');
        }
        DB::statement('DROP INDEX public.cameras_room_id_unique');
        DB::statement('ALTER TABLE public.cameras ADD CONSTRAINT cameras_room_id_unique UNIQUE (room_id)');
        DB::statement('ALTER TABLE public.cameras DROP CONSTRAINT cameras_archived_inactive_check, DROP COLUMN archived_at');
    }
};
