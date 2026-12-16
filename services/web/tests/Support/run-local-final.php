<?php

declare(strict_types=1);

use App\Services\Billing\InvoiceSchemaContract;
use App\Services\Billing\MonthlyCycleSchemaDelta;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Support\Facades\DB;
use Symfony\Component\Console\Output\BufferedOutput;
use Symfony\Component\Process\Process;
use Tests\Support\BillingC2Cluster;
use Tests\Support\BillingC2Preflight;
use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\PaymentR2IntegrationIdentity;
use Tests\Support\PostgresTestGuard;

$web = realpath(__DIR__.'/../..');
require $web.'/vendor/autoload.php';

function requireFact(bool $ok, string $reason): void
{
    if (! $ok) {
        throw new LogicException($reason);
    }
}

function snapshot(string $web): array
{
    $paths = ['artisan', 'bootstrap/app.php', 'bootstrap/providers.php', 'composer.json', 'composer.lock',
        'package.json', 'package-lock.json', 'phpunit.xml', 'phpunit.pgsql.xml', 'vite.config.js'];
    foreach (['app', 'config', 'database', 'resources', 'routes', 'tests'] as $directory) {
        $files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($web.'/'.$directory, FilesystemIterator::SKIP_DOTS));
        foreach ($files as $file) {
            requireFact($file->isFile() && ! $file->isLink(), 'snapshot_path_invalid');
            $paths[] = str_replace('\\', '/', substr($file->getPathname(), strlen($web) + 1));
        }
    }
    sort($paths, SORT_STRING);
    $pins = [];
    foreach ($paths as $path) {
        Runtime::canonical($web.'/'.$path);
        $pins[$path] = hash_file('sha256', $web.'/'.$path);
        requireFact(is_string($pins[$path]), 'snapshot_hash_failed');
    }

    return $pins;
}

if (($argv[1] ?? '') === 'snapshot' && count($argv) === 2) {
    $pins = snapshot($web);
    echo json_encode(['profile' => 'LOCAL-FINAL', 'digest' => hash('sha256', json_encode($pins, JSON_THROW_ON_ERROR)),
        'files' => $pins], JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT).PHP_EOL;
    exit(0);
}

if (in_array($argv[1] ?? '', ['migrate-fixture', 'apply-cycle'], true)
    && (count($argv) === 2 || ($argv[1] === 'migrate-fixture' && ($argv[2] ?? '') === 'ledger-schema' && count($argv) === 3))) {
    try {
        Runtime::environment();
        $app = require $web.'/bootstrap/app.php';
        Runtime::attach($app);
        $kernel = $app->make(Kernel::class);
        $kernel->bootstrap();
        $guard = PostgresTestGuard::fromEnvironment();
        $guard->assertSafe($app, DB::connection('silansia_testing'));
        if ($argv[1] === 'apply-cycle') {
            $schema = $app->make(InvoiceSchemaContract::class);
            $digest = DB::transaction(static function () use ($schema): string {
                $schema->assertOnboardingReady();
                requireFact($schema->fingerprint() === InvoiceSchemaContract::ONBOARDING_SHA256, 'onboarding_fingerprint_mismatch');
                foreach (MonthlyCycleSchemaDelta::uniquenessStatements() as $statement) {
                    DB::statement($statement);
                }
                DB::unprepared(MonthlyCycleSchemaDelta::routines());
                DB::statement(MonthlyCycleSchemaDelta::TRIGGER_SQL);
                $schema->assertOnboardingReady();
                $digest = $schema->fingerprint();
                requireFact($digest === InvoiceSchemaContract::FULL_CYCLE_SHA256, 'cycle_fingerprint_mismatch');

                return $digest;
            });
            echo json_encode(['guard' => 'PASS', 'cycle' => $digest], JSON_THROW_ON_ERROR).PHP_EOL;
            exit(0);
        }
        requireFact(DB::scalar("SELECT to_regclass('public.migrations') IS NULL") === true, 'fixture_already_migrated');
        $paths = array_values(array_filter(glob('database/migrations/*.php'), static fn ($path) => ! preg_match('/00001[45]_/', $path)));
        if (($argv[2] ?? '') === 'ledger-schema') {
            $paths = array_values(array_filter($paths, static fn ($path) => ! preg_match('/2026_.*_0000(?:09|1[0-7])_/', $path)));
        }
        sort($paths);
        $out = new BufferedOutput;
        $exit = $kernel->call('migrate', ['--database' => 'silansia_testing', '--path' => $paths, '--no-interaction' => true], $out);
        requireFact($exit === 0 && DB::table('migrations')->orderBy('id')->pluck('migration')->all()
            === array_map(static fn ($path) => basename($path, '.php'), $paths), 'fixture_migration_failed');
        echo json_encode(['guard' => 'PASS', 'migrations' => count($paths)]).PHP_EOL;
        exit(0);
    } catch (Throwable $error) {
        echo json_encode(['stage' => 'fixture', 'reason' => $error instanceof LogicException ? $error->getMessage() : 'fixture_failed']).PHP_EOL;
        exit(1);
    }
}

$groups = [
    'management' => '(BootstrapAdminTest|SessionAuthenticationTest|AccountManagementTest|ProfileManagementTest|ResidentManagementTest|FamilyResidentAccessTest|RoomManagementTest|ServiceClassManagementTest|ServiceBenefitRevisionTest|FacilityAuthorizationTest|Operations.*Test|(?<!Family)Camera.*Test|Ai8eOperationalTest|FamilyPortalPrivacyTest|Incident.*Test|Notification.*Test|Monitoring.*Test|Cctv.*Test|AdminDashboardTest|AiAttributionTest)',
    'family' => '(FamilyPortalAccessTest|FamilyPortalConsistencyTest|FamilyEntitlementBillingTest|FamilyCurrentServiceTest|FamilyCameraAccessTest)',
    'workflow' => 'LocalFinalWorkflowTest',
    'ledger' => '(FinancialOwnershipLedgerTest|FinancialOwnershipConcurrencyTest)',
    'ledger-schema' => 'FinancialOwnershipActivationSchemaTest',
];
$group = $argv[3] ?? 'management';
requireFact(PHP_OS_FAMILY === 'Windows' && in_array(count($argv), [3, 4], true) && $argv[1] === 'run'
    && isset($groups[$group])
    && preg_match('/\A[a-f0-9]{64}\z/', $argv[2]) === 1, 'invocation_not_authorized');
$pins = snapshot($web);
requireFact(hash_equals($argv[2], hash('sha256', json_encode($pins, JSON_THROW_ON_ERROR))), 'local_final_snapshot_mismatch');
$id = bin2hex(random_bytes(8));
$root = realpath(sys_get_temp_dir()).'\\silansia-p94e1-'.$id;
$data = $root.'\\postgres';
$bin = 'C:\\Program Files\\PostgreSQL\\18\\bin';
$netstat = getenv('SystemRoot').'\\System32\\netstat.exe';
$database = 'silansia_test_'.$id;
$owner = 'silansia_local_'.$id;
$ownerToken = bin2hex(random_bytes(32));
$marker = bin2hex(random_bytes(32));
$password = bin2hex(random_bytes(32));
$result = ['invocation' => $id, 'status' => 'BLOCKED', 'shutdown' => 'NOT STARTED'];
$receipt = null;
$admin = null;
$stage = 'private_root';

function native(array $argv, string $root, int $seconds = 20): string
{
    [$exit, $output] = BillingC2Preflight::runProcess($argv, $root, BillingC2Preflight::restrictedEnvironment([
        'TEMP' => $root, 'TMP' => $root, 'LC_ALL' => 'C',
    ]), $seconds, 1_048_576);
    requireFact($exit === 0, 'native_process_failed');

    return $output;
}

try {
    requireFact(mkdir($root, 0700), 'private_root_failed');
    BillingC2Preflight::checkWindowsRootAcl($root, true);
    putenv('SILANSIA_P94E1_VERIFY=1');
    putenv('SILANSIA_RUNTIME_ROOT='.$root);
    putenv('SILANSIA_RUNTIME_OWNER='.$ownerToken);
    putenv('SILANSIA_TEST_IDENTITY');
    file_put_contents($root.'/owner.json', json_encode(['root' => $root, 'token' => $ownerToken]));
    foreach (['ini', 'tmp', 'uploads', 'cache', 'tmp/silansia-phase1-'.$id, 'storage', 'storage/app', 'storage/app/private', 'storage/app/public',
        'storage/framework', 'storage/framework/cache', 'storage/framework/cache/data',
        'storage/framework/sessions', 'storage/framework/views', 'storage/logs'] as $directory) {
        requireFact(mkdir(Runtime::path($root.'/'.$directory), 0700, true), 'runtime_directory_failed');
    }
    file_put_contents($root.'/protected.json', json_encode(Runtime::protectedSnapshot(), JSON_THROW_ON_ERROR));
    $stage = 'private_snapshot';
    requireFact(mkdir($root.'/snapshot/services', 0700, true), 'snapshot_root_failed');
    $snapshot = Runtime::path($root.'/snapshot/services/web');
    foreach ($pins as $path => $hash) {
        $target = $snapshot.'/'.$path;
        if (! is_dir(dirname($target))) {
            requireFact(mkdir(dirname($target), 0700, true), 'snapshot_directory_failed');
        }
        requireFact(copy($web.'/'.$path, $target) && hash_equals($hash, hash_file('sha256', $target)), 'snapshot_copy_mismatch');
    }
    $fixture = 'artifacts/samples/fall/public/fall-01-h264.mp4';
    $cameraSource = dirname($web).'/ai-service/'.$fixture;
    $cameraTarget = dirname($snapshot).'/ai-service/'.$fixture;
    $fixtureHash = 'da60604f056a47a8b9f65233689415f7117b6a4cdbe6dea5ace5b1ba5b51b912';
    Runtime::canonical($cameraSource);
    requireFact(mkdir(dirname($cameraTarget), 0700, true) && copy($cameraSource, $cameraTarget)
        && hash_equals($fixtureHash, hash_file('sha256', $cameraTarget)), 'snapshot_video_fixture_mismatch');
    [$copied] = BillingC2Preflight::runProcess([getenv('SystemRoot').'\\System32\\robocopy.exe',
        $web.'/vendor', $snapshot.'/vendor', '/E', '/XJ', '/R:0', '/W:0', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'],
        $root, BillingC2Preflight::restrictedEnvironment(['TEMP' => $root, 'TMP' => $root]), 150, 65536);
    requireFact(in_array($copied, [0, 1], true) && is_file($snapshot.'/vendor/autoload.php')
        && snapshot($snapshot) === $pins, 'snapshot_dependency_copy_failed');
    $result['snapshot'] = ['digest' => $argv[2], 'files' => count($pins)];
    $stage = 'new_cluster';
    $version = trim(native([$bin.'/pg_ctl.exe', '--version'], $root));
    requireFact(str_ends_with($version, '18.3'), 'postgres_version_mismatch');
    $passFile = Runtime::path($root.'/initdb-password');
    file_put_contents($passFile, $password.PHP_EOL, LOCK_EX);
    native([$bin.'/initdb.exe', '-D', $data, '-U', $owner, '--encoding=UTF8', '--locale=C', '--auth=scram-sha-256', '--pwfile', $passFile], $root, 90);
    requireFact(hash_file('sha256', $passFile) === hash('sha256', $password.PHP_EOL) && unlink($passFile), 'init_secret_cleanup_failed');
    $control = BillingC2Cluster::parseControl(native([$bin.'/pg_controldata.exe', '-D', $data], $root));
    requireFact($control['state'] === 'shut down', 'initial_cluster_state_invalid');
    $socket = stream_socket_server('tcp://127.0.0.1:0');
    requireFact(is_resource($socket), 'port_reservation_failed');
    $port = substr(strrchr(stream_socket_get_name($socket, false), ':'), 1);
    requireFact(ctype_digit($port) && (int) $port >= 49152 && ! in_array($port, ['5432', '8000', '8090'], true), 'port_disallowed');
    BillingC2Cluster::assertListenerFacts(native([$netstat, '-ano'], $root), $port, (string) getmypid());
    file_put_contents($data.'/postgresql.conf', "\nlisten_addresses='127.0.0.1'\nport=$port\nunix_socket_directories=''\nssl=off\n", FILE_APPEND | LOCK_EX);
    fclose($socket);
    $started = time();
    native([$bin.'/pg_ctl.exe', 'start', '-D', $data, '-p', $bin.'\\postgres.exe',
        '-l', $root.'/storage/logs/postgres.log', '-w', '-t', '25'], $root, 35);
    $result['shutdown'] = 'UNVERIFIED';
    $pidFile = Runtime::path($data.'/postmaster.pid');
    $pid = BillingC2Cluster::parsePidFile(file($pidFile, FILE_IGNORE_NEW_LINES), $data, $port);
    requireFact((int) $pid['started'] >= $started && (int) $pid['started'] <= time(), 'postmaster_start_mismatch');
    BillingC2Cluster::assertListenerFacts(native([$netstat, '-ano'], $root), $port, $pid['pid']);
    $admin = new PDO("pgsql:host=127.0.0.1;port=$port;dbname=postgres;sslmode=disable", $owner, $password);
    $facts = $admin->query("SELECT system_identifier::text AS system_id, current_setting('data_directory') AS data,
        current_user AS role, current_database() AS db, inet_server_addr()::text AS address, inet_server_port()::text AS port FROM pg_control_system()")->fetch(PDO::FETCH_ASSOC);
    requireFact($facts['system_id'] === $control['system_id'] && strcasecmp(str_replace('/', '\\', $facts['data']), $data) === 0
        && $facts['role'] === $owner && $facts['db'] === 'postgres' && $facts['port'] === $port, 'new_cluster_identity_mismatch');
    requireFact($admin->query('SELECT datname FROM pg_database ORDER BY datname')->fetchAll(PDO::FETCH_COLUMN) === ['postgres', 'template0', 'template1'], 'new_cluster_inventory_mismatch');
    $receipt = ['system_id' => $control['system_id'], 'data' => $data, 'port' => $port, ...$pid];
    file_put_contents($root.'/cluster-receipt.json', json_encode($receipt, JSON_THROW_ON_ERROR));
    $result['cluster'] = ['address' => $facts['address'], 'port' => $port, ...$pid, 'system_id' => $control['system_id'], 'version' => $version, 'dacl' => 'private'];
    $stage = 'verified_database';
    $admin->exec('CREATE DATABASE "'.$database.'"');
    $admin->exec('COMMENT ON DATABASE "'.$database.'" IS \'silansia-phase1:'.$marker.'\'');
    $oid = $admin->query('SELECT oid::text FROM pg_database WHERE datname='.$admin->quote($database))->fetchColumn();
    $cache = str_replace('\\', '/', $root.'/tmp').'\\silansia-phase1-'.$id.'\\config.php';
    $identity = ['database' => $database, 'host' => '127.0.0.1', 'port' => $port, 'connection_port' => $port,
        'address' => $facts['address'], 'owner' => $owner, 'oid' => $oid, 'token' => $marker, 'cache' => $cache, 'runtime_root' => $root];
    $databaseReceipt = Runtime::path($root.'/database-receipt.json');
    PaymentR2IntegrationIdentity::write($databaseReceipt,
        PaymentR2IntegrationIdentity::receipt($id, $identity, $ownerToken));
    $result['database'] = ['name' => $database, 'owner' => $owner, 'oid' => $oid];
    $ini = [
        'sys_temp_dir' => $root.'/tmp', 'upload_tmp_dir' => $root.'/uploads', 'session.save_path' => $root.'/storage/framework/sessions',
        'error_log' => $root.'/storage/logs/php-error.log', 'auto_prepend_file' => $snapshot.'/tests/Support/isolated-runtime-prepend.php',
    ];
    $contents = "display_errors=0\nlog_errors=1\nzend.exception_ignore_args=1\n";
    foreach ($ini as $key => $value) {
        $contents .= $key.'="'.str_replace('\\', '/', $value)."\"\n";
    }
    file_put_contents($root.'/ini/zz-local-final.ini', $contents);
    $scan = php_ini_scanned_files();
    $scan = $scan ? array_values(array_unique(array_map('dirname', preg_split('/,\s*/', trim($scan))))) : [];
    $scan[] = $root.'/ini';
    $settings = [
        'PHP_INI_SCAN_DIR' => implode(PATH_SEPARATOR, $scan), 'SILANSIA_P94E1_VERIFY' => '1',
        'SILANSIA_RUNTIME_ROOT' => $root, 'SILANSIA_RUNTIME_OWNER' => $ownerToken,
        'SILANSIA_TEST_IDENTITY' => json_encode($identity, JSON_THROW_ON_ERROR),
        'TEMP' => $root.'/tmp', 'TMP' => $root.'/tmp', 'TMPDIR' => $root.'/tmp',
        'APP_ENV' => 'testing', 'APP_DEBUG' => 'false', 'APP_KEY' => 'base64:'.base64_encode(random_bytes(32)),
        'LOG_CHANNEL' => '"null"', 'LARAVEL_STORAGE_PATH' => $root.'/storage', 'VIEW_COMPILED_PATH' => $root.'/storage/framework/views',
        'APP_CONFIG_CACHE' => $cache, 'APP_SERVICES_CACHE' => $root.'/cache/services.php', 'APP_PACKAGES_CACHE' => $root.'/cache/packages.php',
        'APP_ROUTES_CACHE' => $root.'/cache/routes.php', 'APP_EVENTS_CACHE' => $root.'/cache/events.php',
        'DB_CONNECTION' => 'silansia_testing', 'DB_URL' => '', 'DB_HOST' => '127.0.0.1', 'DB_PORT' => $port,
        'DB_DATABASE' => 'postgres', 'DB_USERNAME' => $owner, 'DB_PASSWORD' => $password, 'DB_SSLMODE' => 'disable',
        'SILANSIA_TEST_DB_HOST' => '127.0.0.1', 'SILANSIA_TEST_DB_PORT' => $port,
        'SILANSIA_TEST_DB_DATABASE' => $database, 'SILANSIA_TEST_DB_USERNAME' => $owner,
        'SILANSIA_TEST_DB_PASSWORD' => $password, 'SILANSIA_TEST_DB_SSLMODE' => 'disable',
        'CACHE_STORE' => 'array', 'SESSION_DRIVER' => 'array', 'QUEUE_CONNECTION' => 'sync', 'MAIL_MAILER' => 'array',
        'AI_GATEWAY_ENABLED' => 'false', 'AI_GATEWAY_LOCAL_DEVELOPMENT' => 'false', 'AI_GATEWAY_SOURCES_JSON' => '[]',
        'FINANCIAL_OWNERSHIP_LEDGER_ENABLED' => 'false', 'INVOICE_ISSUANCE_ENABLED' => 'false', 'PAYMENT_CORE_ENABLED' => 'false',
        'SILANSIA_AI_GATEWAY_GAIT_ENABLED' => 'false',
        'SILANSIA_ACADEMIC_PROOF_SCAN' => '1',
        'SILANSIA_LOCAL_FINAL_FFMPEG' => getenv('SILANSIA_LOCAL_FINAL_FFMPEG') ?: '',
        'SILANSIA_LOCAL_FINAL_FFPROBE' => getenv('SILANSIA_LOCAL_FINAL_FFPROBE') ?: '',
    ];
    $child = static function (array $command, int $timeout) use ($snapshot, $settings): Process {
        Runtime::assertProtected();
        $environment = array_replace(array_fill_keys(array_keys(getenv() + $_ENV), false), BillingC2Preflight::restrictedEnvironment($settings));
        $process = new Process([PHP_BINARY, ...$command], $snapshot, $environment, timeout: $timeout);
        $process->setOptions(['create_process_group' => true]);
        $process->run();
        Runtime::assertProtected();

        return $process;
    };
    $stage = 'fixture_migrations';
    $migration = $child(['tests/Support/run-local-final.php', 'migrate-fixture', ...($group === 'ledger-schema' ? [$group] : [])], 100);
    echo $migration->getOutput();
    requireFact($migration->isSuccessful(), 'guard_or_fixture_failed');
    $result['migration'] = json_decode(trim($migration->getOutput()), true, flags: JSON_THROW_ON_ERROR);
    $stage = $group.'_phpunit';
    if (in_array($group, ['family', 'workflow'], true)) {
        $cycle = $child(['tests/Support/run-local-final.php', 'apply-cycle'], 60);
        echo $cycle->getOutput();
        requireFact($cycle->isSuccessful(), 'disposable_cycle_failed');
    }
    $tests = $child(['vendor/bin/phpunit', '--configuration=phpunit.pgsql.xml', '--do-not-cache-result',
        '--fail-on-skipped', '--fail-on-warning', '--fail-on-risky', '--fail-on-empty-test-suite',
        '--log-junit', $root.'/'.$group.'.xml', '--filter', $groups[$group]], 450);
    echo $tests->getOutput();
    $result['tests'][$group] = $tests->getExitCode();
    $result['status'] = $tests->isSuccessful() ? 'PASS' : 'PARTIAL';
    requireFact(snapshot($web) === $pins, 'source_changed_during_invocation');
} catch (Throwable $error) {
    $result['status'] = 'BLOCKED';
    $result['blocked_at'] = $stage;
    $result['reason'] = $error instanceof LogicException && preg_match('/\A[a-z0-9_]+\z/', $error->getMessage()) ? $error->getMessage() : 'verification_failed';
} finally {
    if ($receipt !== null) {
        try {
            BillingC2Preflight::checkWindowsRootAcl($root);
            $current = BillingC2Cluster::parsePidFile(file($pidFile, FILE_IGNORE_NEW_LINES), $data, $port);
            BillingC2Cluster::assertListenerFacts(native([$netstat, '-ano'], $root), $port, $current['pid']);
            requireFact($current === $pid && json_decode(file_get_contents($root.'/cluster-receipt.json'), true) === $receipt
                && BillingC2Cluster::parseControl(native([$bin.'/pg_controldata.exe', '-D', $data], $root))
                === ['system_id' => $receipt['system_id'], 'state' => 'in production'], 'shutdown_identity_mismatch');
            requireFact((int) $admin->query("SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()")->fetchColumn() === 0, 'peer_clients_present');
            if (isset($identity, $databaseReceipt)) {
                PaymentR2IntegrationIdentity::verifyReceipt(
                    PaymentR2IntegrationIdentity::read($databaseReceipt), $id, $identity, $ownerToken);
                PaymentR2IntegrationIdentity::verifyCatalog($admin, $identity);
            }
            $admin = null;
            native([$bin.'/pg_ctl.exe', 'stop', '-D', $data, '-m', 'smart', '-w', '-t', '20'], $root, 28);
            clearstatcache(true);
            requireFact(! file_exists($pidFile) && BillingC2Cluster::parseControl(native([$bin.'/pg_controldata.exe', '-D', $data], $root))
                === ['system_id' => $receipt['system_id'], 'state' => 'shut down'], 'shutdown_state_mismatch');
            BillingC2Cluster::assertAbsentListenerFacts(native([$netstat, '-ano'], $root), $port, $pid['pid']);
            $result['shutdown'] = 'VERIFIED';
        } catch (Throwable $error) {
            $result['shutdown'] = 'UNVERIFIED';
            $result['shutdown_reason'] = $error instanceof LogicException ? $error->getMessage() : 'shutdown_failed';
            $result['status'] = 'BLOCKED';
        }
    }
    echo json_encode($result, JSON_THROW_ON_ERROR).PHP_EOL;
}
exit($result['status'] === 'PASS' ? 0 : 1);
