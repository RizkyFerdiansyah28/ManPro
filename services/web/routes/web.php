<?php

require __DIR__.'/payments.php';
require __DIR__.'/payment-pages.php';

use App\Http\Controllers\Admin\AccountController;
use App\Http\Controllers\Admin\AiMonitoringController;
use App\Http\Controllers\Admin\Billing\InvoiceController;
use App\Http\Controllers\Admin\Billing\InvoiceIssuanceController;
use App\Http\Controllers\Admin\CameraController;
use App\Http\Controllers\Admin\DashboardController as AdminDashboardController;
use App\Http\Controllers\Admin\ResidentController as AdminResidentController;
use App\Http\Controllers\Admin\ResidentOperationsController;
use App\Http\Controllers\Admin\RoomController;
use App\Http\Controllers\Admin\ServiceClassController;
use App\Http\Controllers\Auth\ProfileController;
use App\Http\Controllers\Auth\SessionController;
use App\Http\Controllers\Family\CameraController as FamilyCameraController;
use App\Http\Controllers\Family\DashboardController as FamilyDashboardController;
use App\Http\Controllers\Family\MonitoringController as FamilyMonitoringController;
use App\Http\Controllers\Family\ResidentController as FamilyResidentController;
use App\Http\Controllers\HomeController;
use App\Http\Controllers\Monitoring\CameraSimulationController;
use App\Http\Controllers\Monitoring\CctvController;
use App\Http\Controllers\Monitoring\IncidentActionController;
use App\Http\Controllers\Monitoring\IncidentController;
use App\Http\Controllers\Monitoring\MonitoringDashboardController;
use App\Http\Controllers\Monitoring\MonitoringRecordsController;
use App\Http\Controllers\Monitoring\OpenIncidentController;
use App\Http\Controllers\NotificationController;
use App\Http\Middleware\RequireInvoiceJson;
use Illuminate\Support\Facades\Route;

Route::get('/', [HomeController::class, 'landing'])->name('home');

Route::middleware('guest')->group(function () {
    Route::get('/login', [SessionController::class, 'create'])->name('login');
    Route::post('/login', [SessionController::class, 'store'])->middleware('throttle:login')->name('login.store');
});

Route::middleware(['auth', 'auth.session'])->group(function () {
    Route::get('/profil', [ProfileController::class, 'show'])->name('profile.show');
    Route::patch('/profil', [ProfileController::class, 'update'])->name('profile.update');
    Route::middleware('can:viewNotifications')->prefix('notifications')->name('notifications.')->group(function () {
        Route::get('/', [NotificationController::class, 'index'])->name('index');
        Route::get('/summary', [NotificationController::class, 'summary'])->middleware('throttle:notification-summary')->name('summary');
        Route::post('/read-all', [NotificationController::class, 'readAll'])->name('read-all');
        Route::post('/{notification}/read', [NotificationController::class, 'read'])->name('read');
    });
    Route::middleware('can:viewMonitoring')->prefix('monitoring')->name('monitoring.')->group(function () {
        Route::get('/cameras/{camera}/simulation', [CameraSimulationController::class, 'show'])->whereUuid('camera')->name('cameras.simulation.show');
        Route::get('/cameras/{camera}/simulation/media', [CameraSimulationController::class, 'media'])->whereUuid('camera')->name('cameras.simulation.media');
        Route::get('/records', MonitoringRecordsController::class)->name('records');
        Route::get('/open-incidents', OpenIncidentController::class)->name('open-incidents');
        Route::get('/incidents', [IncidentController::class, 'index'])->name('incidents.index');
        Route::get('/incidents/{incident}', [IncidentController::class, 'show'])->name('incidents.show');
        Route::get('/incidents/{incident}/resident-options', [IncidentController::class, 'residentOptions'])->name('incidents.resident-options');
        foreach (['acknowledge', 'verify', 'resolve', 'false_alarm'] as $action) {
            Route::post('/incidents/{incident}/'.str_replace('_', '-', $action), IncidentActionController::class)
                ->defaults('action', $action)->name('incidents.'.$action);
        }
    });
    Route::get('/dashboard', [HomeController::class, 'redirect'])->name('dashboard');
    Route::post('/logout', [SessionController::class, 'destroy'])->name('logout');

    Route::prefix('admin')->name('admin.')->middleware('role:admin')->group(function () {
        Route::prefix('billing/invoices')->name('billing.invoices.')->group(function () {
            Route::get('/', [InvoiceController::class, 'index'])->middleware('throttle:invoice-read')->name('index');
            Route::get('/create', [InvoiceController::class, 'create'])->middleware('throttle:invoice-read')->name('create');
            Route::get('/resident-options', [InvoiceController::class, 'residentOptions'])->middleware('throttle:invoice-read')->name('resident-options');
            Route::post('/preview', [InvoiceIssuanceController::class, 'preview'])->middleware([RequireInvoiceJson::class, 'throttle:invoice-preview'])->name('preview');
            Route::post('/', [InvoiceIssuanceController::class, 'store'])->middleware([RequireInvoiceJson::class, 'throttle:invoice-issue'])->name('store');
            Route::post('/reconcile', [InvoiceIssuanceController::class, 'reconcile'])->middleware([RequireInvoiceJson::class, 'throttle:invoice-reconcile'])->name('reconcile');
            Route::get('/{invoice}', [InvoiceController::class, 'show'])->whereUuid('invoice')->middleware('throttle:invoice-read')->name('show');
        });
        Route::get('/camera-room-options', [CameraController::class, 'roomOptions'])->name('camera-room-options');
        Route::get('/ai-monitoring', [AiMonitoringController::class, 'status'])->name('ai-monitoring.status');
        Route::post('/ai-monitoring/start', [AiMonitoringController::class, 'start'])->name('ai-monitoring.start');
        Route::post('/ai-monitoring/stop', [AiMonitoringController::class, 'stop'])->name('ai-monitoring.stop');
        Route::get('/cameras', [CameraController::class, 'index'])->name('cameras.index');
        Route::get('/cameras/create', [CameraController::class, 'create'])->name('cameras.create');
        Route::post('/cameras', [CameraController::class, 'store'])->name('cameras.store');
        Route::get('/cameras/{camera}', [CameraController::class, 'show'])->name('cameras.show');
        Route::post('/cameras/{camera}/simulation', [CameraController::class, 'uploadSimulation'])->whereUuid('camera')->name('cameras.simulation.upload');
        Route::get('/cameras/{camera}/simulation/preview', [CameraSimulationController::class, 'preview'])->whereUuid('camera')->name('cameras.simulation.preview');
        Route::get('/cameras/{camera}/edit', [CameraController::class, 'edit'])->name('cameras.edit');
        Route::patch('/cameras/{camera}', [CameraController::class, 'update'])->name('cameras.update');
        Route::delete('/cameras/{camera}', [CameraController::class, 'destroy'])->whereUuid('camera')->name('cameras.destroy');
        Route::post('/cameras/{camera}/activate', [CameraController::class, 'activate'])->name('cameras.activate');
        Route::post('/cameras/{camera}/deactivate', [CameraController::class, 'deactivate'])->name('cameras.deactivate');
        Route::post('/cameras/{camera}/archive', [CameraController::class, 'archive'])->whereUuid('camera')->name('cameras.archive');
        Route::get('/service-classes', [ServiceClassController::class, 'index'])->name('service-classes.index');
        Route::get('/service-classes/{serviceClass}', [ServiceClassController::class, 'show'])->name('service-classes.show');
        Route::get('/service-classes/{serviceClass}/edit', [ServiceClassController::class, 'edit'])->name('service-classes.edit');
        Route::patch('/service-classes/{serviceClass}', [ServiceClassController::class, 'update'])->name('service-classes.update');
        Route::post('/service-classes/{serviceClass}/activate', [ServiceClassController::class, 'activate'])->name('service-classes.activate');
        Route::post('/service-classes/{serviceClass}/deactivate', [ServiceClassController::class, 'deactivate'])->name('service-classes.deactivate');
        Route::get('/rooms', [RoomController::class, 'index'])->name('rooms.index');
        Route::get('/rooms/create', [RoomController::class, 'create'])->name('rooms.create');
        Route::post('/rooms', [RoomController::class, 'store'])->name('rooms.store');
        Route::get('/rooms/{room}', [RoomController::class, 'show'])->name('rooms.show');
        Route::get('/rooms/{room}/edit', [RoomController::class, 'edit'])->name('rooms.edit');
        Route::patch('/rooms/{room}', [RoomController::class, 'update'])->name('rooms.update');
        Route::post('/rooms/{room}/activate', [RoomController::class, 'activate'])->name('rooms.activate');
        Route::post('/rooms/{room}/deactivate', [RoomController::class, 'deactivate'])->name('rooms.deactivate');
        Route::get('/family-options', [AdminResidentController::class, 'familyOptions'])->name('family-options');
        Route::get('/residents', [AdminResidentController::class, 'index'])->name('residents.index');
        Route::get('/residents/create', [AdminResidentController::class, 'create'])->name('residents.create');
        Route::prefix('residents/{elderly}')->name('residents.')->scopeBindings()->group(function () {
            Route::get('/operations', [ResidentOperationsController::class, 'index'])->name('operations');
            Route::get('/initial-package', [ResidentOperationsController::class, 'initialPackage'])->whereUuid('elderly')->name('initial-package');
            Route::post('/initial-package', [ResidentOperationsController::class, 'confirmInitialPackage'])->whereUuid('elderly')->middleware('throttle:invoice-issue')->name('initial-package.confirm');
            Route::get('/enrollments/create', [ResidentOperationsController::class, 'enrollmentForm'])->name('enrollments.create');
            Route::post('/enrollments', [ResidentOperationsController::class, 'enroll'])->name('enrollments.store');
            Route::get('/stays/create', [ResidentOperationsController::class, 'stayForm'])->name('stays.create');
            Route::post('/stays', [ResidentOperationsController::class, 'start'])->name('stays.store');
            Route::post('/stays/{stay}/close', [ResidentOperationsController::class, 'closeStay'])->name('stays.close');
            Route::post('/enrollments/{enrollment}/close', [ResidentOperationsController::class, 'closeEnrollment'])->name('enrollments.close');
        });
        Route::post('/residents', [AdminResidentController::class, 'store'])->name('residents.store');
        Route::get('/residents/{elderly}', [AdminResidentController::class, 'show'])->name('residents.show');
        Route::get('/residents/{elderly}/edit', [AdminResidentController::class, 'edit'])->name('residents.edit');
        Route::patch('/residents/{elderly}', [AdminResidentController::class, 'update'])->name('residents.update');
        Route::post('/residents/{elderly}/family', [AdminResidentController::class, 'reassignFamily'])->name('residents.family');
        Route::post('/residents/{elderly}/activate', [AdminResidentController::class, 'activate'])->name('residents.activate');
        Route::post('/residents/{elderly}/deactivate', [AdminResidentController::class, 'deactivate'])->name('residents.deactivate');
        Route::get('/', AdminDashboardController::class)->middleware('can:viewMonitoring')->name('home');
        Route::get('/monitoring', [MonitoringDashboardController::class, 'admin'])->middleware('can:viewMonitoring')->name('monitoring');
        Route::get('/monitoring/cctv', CctvController::class)->middleware('can:viewMonitoring')->name('cctv');
        Route::get('/monitoring/cctv/{camera}', [CctvController::class, 'show'])->middleware('can:viewMonitoring')->whereUuid('camera')->name('cctv.show');
        Route::get('/accounts', [AccountController::class, 'index'])->name('accounts.index');
        Route::get('/accounts/create', [AccountController::class, 'create'])->name('accounts.create');
        Route::post('/accounts/perawat', [AccountController::class, 'storeCaregiver'])->name('accounts.store-perawat');
        Route::post('/accounts/keluarga', [AccountController::class, 'storeFamily'])->name('accounts.store-keluarga');
        Route::post('/accounts/{user}/activate', [AccountController::class, 'activate'])->name('accounts.activate');
        Route::post('/accounts/{user}/deactivate', [AccountController::class, 'deactivate'])->name('accounts.deactivate');
        Route::get('/accounts/{user}/password', [AccountController::class, 'editPassword'])->name('accounts.password.edit');
        Route::post('/accounts/{user}/password', [AccountController::class, 'resetPassword'])
            ->middleware('throttle:admin-password-reset')->name('accounts.password.update');
    });

    Route::get('/perawat', [MonitoringDashboardController::class, 'caregiver'])->middleware(['role:perawat', 'can:viewMonitoring'])->name('perawat.home');
    Route::get('/perawat/monitoring/cctv', CctvController::class)->middleware(['role:perawat', 'can:viewMonitoring'])->name('perawat.cctv');
    Route::get('/perawat/monitoring/cctv/{camera}', [CctvController::class, 'show'])->middleware(['role:perawat', 'can:viewMonitoring'])->whereUuid('camera')->name('perawat.cctv.show');
    Route::get('/keluarga', FamilyDashboardController::class)->middleware('role:keluarga')->name('keluarga.home');
    Route::get('/keluarga/monitoring/cctv', [FamilyCameraController::class, 'index'])->middleware('role:keluarga')->name('keluarga.cctv');
    Route::prefix('keluarga')->name('keluarga.')->middleware('role:keluarga')->group(function () {
        Route::get('/notifikasi', [FamilyMonitoringController::class, 'notifications'])->name('notifications');
        Route::get('/insiden', [FamilyMonitoringController::class, 'incidents'])->name('incidents');
        Route::get('/laporan-gait', [FamilyMonitoringController::class, 'gait'])->name('gait');
    });
    Route::prefix('keluarga/residents')->name('keluarga.residents.')->middleware('role:keluarga')->group(function () {
        Route::get('/', [FamilyResidentController::class, 'index'])->name('index');
        Route::get('/{elderly}', [FamilyResidentController::class, 'show'])->name('show');
        Route::get('/{elderly}/camera', [FamilyCameraController::class, 'show'])->whereUuid('elderly')->name('camera.show');
        Route::get('/{elderly}/camera/{camera}/media', [FamilyCameraController::class, 'media'])->whereUuid(['elderly', 'camera'])->name('camera.media');
    });
});
