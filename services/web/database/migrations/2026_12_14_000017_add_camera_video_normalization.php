<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('cameras', function (Blueprint $table): void {
            $table->uuid('video_upload_id')->nullable();
            $table->string('video_upload_status', 12)->nullable();
            $table->string('video_sha256', 64)->nullable();
        });
        Schema::table('camera_operating_periods', function (Blueprint $table): void {
            $table->text('video_artifact_reference')->nullable();
            $table->string('video_artifact_sha256', 64)->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('camera_operating_periods', function (Blueprint $table): void {
            $table->dropColumn(['video_artifact_reference', 'video_artifact_sha256']);
        });
        Schema::table('cameras', function (Blueprint $table): void {
            $table->dropColumn(['video_upload_id', 'video_upload_status', 'video_sha256']);
        });
    }
};
