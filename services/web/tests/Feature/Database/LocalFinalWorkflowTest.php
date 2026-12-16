<?php

namespace Tests\Feature\Database;

use App\Models\Camera;
use App\Models\Elderly;
use App\Models\Room;
use App\Models\ServiceClass;
use App\Models\User;
use App\Services\Billing\AcademicProofScanner;
use App\Services\Billing\AcademicProofScanPolicy;
use App\Support\CameraVersion;
use Carbon\CarbonImmutable;
use Database\Seeders\ServiceClassSeeder;
use Illuminate\Contracts\Auth\Authenticatable;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Tests\Support\PaymentR2IntegrationFixtures;
use Tests\Support\PostgresTestGuard;
use Tests\TestCase;

final class LocalFinalWorkflowTest extends TestCase
{
    public function test_onboarding_bill_scan_payment_room_and_entitled_cctv(): void
    {
        PostgresTestGuard::fromEnvironment()->assertSafe($this->app, DB::connection());
        $this->withoutVite();
        $this->withCredentials();
        config([
            'financial_ownership.enabled' => true,
            'financial_ownership.cutover_reference' => 'local-final-owned-acceptance',
            'invoice_issuance.enabled' => true,
            'payment_core.enabled' => true,
            'payment_http.enabled' => true,
            'payment_http.synthetic_validation' => true,
            'ai_operations.normalize_video' => true,
            'ai_operations.verified_clips_only' => false,
            'ai_operations.ffmpeg' => getenv('SILANSIA_LOCAL_FINAL_FFMPEG'),
            'ai_operations.ffprobe' => getenv('SILANSIA_LOCAL_FINAL_FFPROBE'),
        ]);
        app(AcademicProofScanPolicy::class)->activate(DB::connection());
        $this->seed(ServiceClassSeeder::class);
        $class = ServiceClass::where('code', 'vip')->sole();
        $class->update(['monthly_price' => '3100000.00']);
        $admin = User::factory()->create(['role' => 'admin', 'is_active' => true]);
        $other = User::factory()->create(['role' => 'keluarga', 'is_active' => true]);
        $email = 'local-final-family@example.test';
        $password = 'PasswordUjiAman123';
        $this->actingAs($admin)->post('/admin/accounts/keluarga', [
            'name' => 'Keluarga Lokal Uji', 'email' => $email, 'password' => $password, 'password_confirmation' => $password,
        ])->assertSessionHasNoErrors();
        $family = User::where('email', $email)->sole();
        $this->assertFalse($family->is_active);
        $this->post('/admin/accounts/'.$family->id.'/activate')->assertSessionHasNoErrors();
        $this->post('/admin/residents', ['name' => 'Penghuni Lokal Uji', 'birth_date' => '1950-06-15', 'family_id' => $family->id])
            ->assertSessionHasNoErrors();
        $resident = Elderly::where('family_id', $family->id)->sole();
        $this->post('/admin/rooms', ['name' => 'Kamar Lokal VIP', 'code' => 'LOCAL-VIP', 'capacity' => 1, 'service_class_id' => $class->id])
            ->assertSessionHasNoErrors();
        $room = Room::where('code', 'LOCAL-VIP')->sole();

        $package = '/admin/residents/'.$resident->id.'/initial-package';
        $selection = ['service_class_id' => $class->id, 'planned_start_on' => CarbonImmutable::now('Asia/Jakarta')->toDateString()];
        $page = $this->get($package.'?'.http_build_query($selection), ['X-Inertia' => 'true'])->assertOk();
        $this->assertNotNull($page->json('props.confirmation'));
        $this->post($package, [...$selection, ...$page->json('props.confirmation'), 'confirmed' => true])
            ->assertSessionHasNoErrors();
        $invoice = DB::table('invoices')->where('elderly_id', $resident->id)->sole();
        $this->assertSame('unpaid', $invoice->status);
        $this->post('/admin/residents/'.$resident->id.'/enrollments', ['service_class_id' => $class->id, 'confirm_start' => true])
            ->assertSessionHasErrors();

        $invoiceUrl = '/keluarga/billing/invoices/'.$invoice->id;
        $this->actingAs($other)->getJson($invoiceUrl)->assertNotFound();
        $this->actingAs($family->refresh());
        $context = $this->getJson($invoiceUrl.'/payment-context')->assertOk()->json('command_context');
        $proof = UploadedFile::fake()->createWithContent('bukti-simulasi.png', AcademicProofScanner::fixtureBytes('clean'));
        $payment = $this->post($invoiceUrl.'/payments', ['command_context' => $context, 'confirm' => '1', 'proof' => $proof],
            ['Accept' => 'application/json', 'Content-Type' => 'multipart/form-data; boundary=synthetic-local-final'])->assertCreated()->json('payment_id');
        $scanned = PaymentR2IntegrationFixtures::scanTarget($invoice->id, $payment, ['clean', 'CLEAN_ELIGIBLE']);
        $this->assertTrue($scanned['accepted']);
        $this->actingAs($admin);
        $review = '/admin/billing/invoices/'.$invoice->id.'/payments/'.$payment;
        $download = $this->get('/billing/invoices/'.$invoice->id.'/payments/'.$payment.'/proof')->assertOk();
        $this->assertSame(AcademicProofScanner::fixtureBytes('clean'), $download->getContent());
        $verify = $this->getJson($review.'/review-context?operation=verify')->assertOk()->json('command_context');
        $decision = ['command_context' => $verify, 'confirm' => true, 'bank_receipt_checked' => true];
        $response = $this->postJson($review.'/verify', $decision);
        $this->assertSame(200, $response->status(), (string) $response->json('error.code'));
        $this->postJson($review.'/verify', $decision)->assertOk()->assertJsonPath('replayed', true);
        $this->assertSame('paid', DB::table('invoices')->where('id', $invoice->id)->value('status'));

        $operations = '/admin/residents/'.$resident->id;
        $this->post($operations.'/enrollments', ['service_class_id' => $class->id, 'confirm_start' => true])->assertSessionHasNoErrors();
        $enrollment = $resident->serviceEnrollments()->sole();
        $this->post($operations.'/stays', ['room_id' => $room->id, 'enrollment_id' => $enrollment->id, 'confirm_start' => true])
            ->assertSessionHasNoErrors();
        $stay = $resident->stays()->sole();
        $this->assertSame($room->id, $stay->room_id);
        $clip = dirname(__DIR__, 4).'/ai-service/artifacts/samples/fall/public/fall-01-h264.mp4';
        $this->post('/admin/cameras', [
            'room_id' => $room->id, 'name' => 'Kamera Lokal VIP', 'source_type' => 'uploaded_video', 'confirm_create' => true,
            'video' => new UploadedFile($clip, 'simulasi.mp4', test: true),
        ])->assertSessionHasNoErrors();
        $camera = Camera::where('room_id', $room->id)->sole();
        $this->assertSame('uploaded', $camera->video_upload_status);
        $this->assertSame(0, Artisan::call('queue:work', ['connection' => 'camera_video', '--once' => true, '--sleep' => 0]));
        $camera->refresh();
        $this->assertSame('ready', $camera->video_upload_status, (string) $camera->video_upload_error_code);
        $this->post('/admin/cameras/'.$camera->id.'/activate', [
            'version' => CameraVersion::of($camera), 'confirm_status_change' => true,
        ])->assertSessionHasNoErrors();

        $media = '/keluarga/residents/'.$resident->id.'/camera/'.$camera->id.'/media';
        $this->actingAs($family)->get($media, ['Range' => 'bytes=0-31'])->assertStatus(206);
        $this->actingAs($other)->get($media, ['Range' => 'bytes=0-31'])->assertNotFound();

        $this->actingAs($admin)->post('/admin/rooms', [
            'name' => 'Kamar Lokal VIP Kedua', 'code' => 'LOCAL-VIP-2', 'capacity' => 1, 'service_class_id' => $class->id,
        ])->assertSessionHasNoErrors();
        $nextRoom = Room::where('code', 'LOCAL-VIP-2')->sole();
        $this->post($operations.'/stays/'.$stay->id.'/close', ['confirm_end' => true])->assertSessionHasNoErrors();
        $this->post($operations.'/stays', [
            'room_id' => $nextRoom->id, 'enrollment_id' => $enrollment->id, 'confirm_start' => true,
        ])->assertSessionHasNoErrors();
        $this->assertSame($room->id, $stay->refresh()->room_id);
        $this->assertNotNull($stay->ended_at);
        $this->assertSame($nextRoom->id, $resident->stays()->whereNull('ended_at')->sole()->room_id);
        $this->actingAs($family)->get($media, ['Range' => 'bytes=0-31'])->assertNotFound();
    }

    public function actingAs(Authenticatable $user, $guard = null)
    {
        // A different actor starts a separate fixture session.
        if ($this->app['auth']->guard($guard)->id() !== $user->getAuthIdentifier()) {
            $session = $this->app['session']->driver();
            $session->invalidate();
            $this->app['auth']->guard($guard)->login($user);
            $session->put('password_hash_'.($guard ?? 'web'), $user->getAuthPassword());
            $session->regenerateToken();
            $session->save();
            $this->withCookie(config('session.cookie'), $session->getId());
        }

        return parent::actingAs($user, $guard);
    }
}
