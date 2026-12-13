<?php

use Illuminate\Foundation\Console\ServeCommand;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

if (PHP_OS_FAMILY === 'Windows' && app()->environment('local') && config('billing_development.mode') === 'active') {
    // PHP needs the user's temporary directory to parse multipart uploads before Laravel starts.
    ServeCommand::$passthroughVariables = array_unique([...ServeCommand::$passthroughVariables, 'LOCALAPPDATA', 'TEMP', 'TMP']);
}

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

Schedule::command('silansia:reconcile-notifications --limit=100')->everyMinute()->withoutOverlapping(2);
