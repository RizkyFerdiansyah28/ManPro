<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Models\Room;
use App\Models\ServiceClass;
use App\Models\User;
use App\Services\Billing\AcademicProofScanWorker;
use App\Services\Billing\InvoiceIssuanceFailure;
use App\Services\Billing\InvoiceSchemaContract;
use App\Services\Billing\PaymentFailure;
use Database\Seeders\ServiceClassSeeder;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Vite;
use Illuminate\Support\Facades\DB;
use LogicException;
use PDO;
use PDOException;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;
use Symfony\Component\Console\Output\BufferedOutput;
use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\PaymentR2IntegrationIdentity as Identity;
use Throwable;

/** Operator entry for a real, interactive local site. No browser driver or financial scenario. */
final class BillingOnboardingWebsite
{
    private const BASE = __DIR__.'/../..';

    private string $migrationStage = 'migration_preflight';

    private function __construct(
        private readonly string $bin,
        private readonly string $node,
        private readonly string $run,
        public readonly string $databasePort,
        private readonly string $webPort,
    ) {}

    public static function entry(array $args): int
    {
        $stage = 'admission';
        try {
            Identity::require(PHP_OS_FAMILY === 'Windows', 'website_windows_required');
            if (count($args) === 3 && $args[0] === '--authorized-onboarding-website' && in_array($args[1], ['stop', 'status'], true)) {
                $root = self::rootFor($args[2]);
                Runtime::canonical($root.'/website-claim.json');
                Identity::require(is_file($root.'/website-claim.json'), 'website_invocation_not_found');
                Runtime::canonical($root.'/owner.json');
                $owner = json_decode(file_get_contents($root.'/owner.json'), true, flags: JSON_THROW_ON_ERROR);
                Identity::require(is_string($owner['token'] ?? null), 'website_owner_missing');
                self::attachEnvironment($root, $owner['token']);
                BillingC2Preflight::checkWindowsRootAcl(Runtime::root());
                $claim = Identity::read($root.'/website-claim.json');
                $mac = $claim['mac'] ?? '';
                unset($claim['mac']);
                Identity::require(($claim['root'] ?? null) === $root && ($claim['run'] ?? null) === $args[2]
                    && ($claim['mode'] ?? null) === 'interactive-onboarding'
                    && hash_equals(hash_hmac('sha256', json_encode($claim, JSON_THROW_ON_ERROR), $owner['token']), $mac), 'website_claim_mismatch');
                if ($args[1] === 'stop') {
                    Identity::writeNew(Runtime::path($root.'/website-stop'), 'stop');
                    self::emit(['status' => 'STOP_REQUESTED']);
                } else {
                    self::emit(self::status($root));
                }

                return 0;
            }
            if (count($args) === 7 && $args[0] === '--authorized-onboarding-website' && $args[1] === 'serve') {
                $website = self::fromArguments(array_slice($args, 2));
                $stage = 'website_prepare';

                return $website->launch();
            }
            Identity::require(count($args) === 7 && $args[0] === '--onboarding-website-child' && $args[1] === 'serve', 'website_invalid_command');
            $website = self::fromArguments(array_slice($args, 2));
            $root = Runtime::root();
            $website->assertOwned($root, $website->run);
            BillingC2Preflight::assertChildSettings();
            BillingC2Preflight::assertCachePreconditions();
            BillingC2Preflight::checkWindowsRootAcl($root);
            foreach ([$website->databasePort, $website->webPort] as $port) {
                $listener = @stream_socket_server('tcp://127.0.0.1:'.$port);
                Identity::require(is_resource($listener), 'website_port_in_use');
                fclose($listener);
            }
            $stage = 'website_assets';
            $website->buildAssets($root);
            $cluster = new BillingC2Cluster($website->bin, $root);
            $outcome = $cluster->verify($stage, website: $website);
            $failed = file_exists($root.'/website-failed.json');
            $status = ['status' => $failed ? 'BLOCKED' : 'STOPPED', ...$outcome, 'root_retained' => true];
            if ($failed) {
                $status += Identity::read($root.'/website-failed.json');
            }
            Identity::write($root.'/website-stopped.json', $status);
            self::emit($status);

            return $failed ? 78 : 0;
        } catch (Throwable $error) {
            self::emit(['status' => 'BLOCKED', 'stage' => $stage, 'reason' => self::reason($error)]);

            return 78;
        }
    }

    private static function fromArguments(array $args): self
    {
        Identity::require(count($args) === 5, 'website_invalid_arguments');
        [$bin, $node, $run, $databasePort, $webPort] = $args;
        Identity::databaseFor($run);
        foreach ([$databasePort, $webPort] as $port) {
            Identity::require(ctype_digit($port) && (string) (int) $port === $port && (int) $port >= 1025
                && (int) $port <= 65535 && ! in_array($port, ['5432', '5187', '8000'], true), 'website_invalid_port');
        }
        Identity::require($databasePort !== $webPort, 'website_invalid_port');
        $bin = BillingC2Cluster::windowsPath($bin);
        $node = BillingC2Cluster::windowsPath($node);
        Identity::require(is_dir($bin) && is_file($node) && basename($node) === 'node.exe', 'website_executable_missing');

        return new self($bin, $node, $run, $databasePort, $webPort);
    }

    private static function rootFor(string $run): string
    {
        Identity::databaseFor($run);
        $temp = realpath(sys_get_temp_dir());
        $hostTemp = realpath(getenv('TEMP') ?: '');
        Identity::require(is_string($temp) && is_string($hostTemp) && strcasecmp($temp, $hostTemp) === 0
            && ! str_starts_with(strtolower($temp.'\\'), strtolower(realpath(self::BASE).'\\')), 'website_temp_missing');

        return BillingC2Cluster::windowsPath($temp.'\\silansia-p94e1-'.$run);
    }

    private static function attachEnvironment(string $root, #[\SensitiveParameter] string $owner): void
    {
        putenv('SILANSIA_P94E1_VERIFY=1');
        putenv('SILANSIA_RUNTIME_ROOT='.$root);
        putenv('SILANSIA_RUNTIME_OWNER='.$owner);
    }

    private function launch(): int
    {
        $root = self::rootFor($this->run);
        Identity::require(! file_exists($root) && ! is_link($root) && mkdir($root, 0700), 'website_root_already_exists');
        BillingC2Preflight::checkWindowsRootAcl($root, true);
        $owner = bin2hex(random_bytes(32));
        Identity::writeNew($root.'/owner.json', json_encode(['root' => $root, 'token' => $owner], JSON_THROW_ON_ERROR));
        self::attachEnvironment($root, $owner);
        $snapshot = Runtime::protectedSnapshot();
        foreach ($snapshot as $entry) {
            Identity::require($entry['type'] !== 'link', 'website_protected_link');
        }
        Identity::write($root.'/protected.json', $snapshot);
        $env = BillingC2Preflight::childEnvironment($root, $this->run, $owner, null);
        Identity::write($root.'/website-claim.json', $this->claim($root));
        // The website remains available across browser logins and exits after an explicit operator stop.
        [$code, $output] = BillingC2Preflight::runProcess([PHP_BINARY, __DIR__.'/run-payment-r2-integration.php',
            '--onboarding-website-child', 'serve', $this->bin, $this->node, $this->run, $this->databasePort, $this->webPort], $root, $env, null);
        echo $output;

        return $code;
    }

    public function assertOwned(string $root, string $run): void
    {
        Identity::require($root === Runtime::root() && $run === $this->run
            && basename($root) === 'silansia-p94e1-'.$run && getenv('SILANSIA_BILLING_C2_RUN') === $run
            && Identity::read($root.'/website-claim.json') === $this->claim($root), 'website_claim_mismatch');
        Runtime::assertProtected();
    }

    private function claim(string $root): array
    {
        $claim = ['root' => $root, 'run' => $this->run, 'bin' => $this->bin, 'node' => $this->node,
            'database_port' => $this->databasePort, 'web_port' => $this->webPort, 'source' => self::sourceFingerprint(),
            'mode' => 'interactive-onboarding'];
        $claim['mac'] = hash_hmac('sha256', json_encode($claim, JSON_THROW_ON_ERROR), getenv('SILANSIA_RUNTIME_OWNER'));

        return $claim;
    }

    private static function sourceFingerprint(): string
    {
        $base = realpath(self::BASE);
        Identity::require(is_string($base), 'website_source_root');
        $paths = ['artisan', 'bootstrap/app.php', 'bootstrap/providers.php', 'composer.lock', 'package-lock.json', 'vite.config.js',
            'tests/Frontend/buildIsolated.mjs', 'tests/Frontend/isolationPreflight.mjs'];
        foreach (['app', 'config', 'database/migrations', 'database/seeders', 'routes', 'resources', 'tests/Support'] as $directory) {
            $entries = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($base.'/'.$directory, \FilesystemIterator::SKIP_DOTS));
            foreach ($entries as $entry) {
                Identity::require($entry->isFile() && ! $entry->isLink(), 'website_source_link');
                $paths[] = str_replace('\\', '/', substr($entry->getPathname(), strlen($base) + 1));
            }
        }
        sort($paths, SORT_STRING);
        $digest = hash_init('sha256');
        foreach ($paths as $path) {
            $hash = hash_file('sha256', $base.'/'.$path);
            Identity::require(is_string($hash), 'website_source_hash');
            hash_update($digest, $path."\n".$hash."\n");
        }

        return hash_final($digest);
    }

    private function buildAssets(string $root): void
    {
        $npm = $root.'/npm-cache';
        Identity::require(mkdir($npm, 0700), 'website_asset_root_failed');
        $fonts = self::BASE.'/node_modules/.cache/laravel-vite-plugin/fonts';
        if (is_dir($fonts)) {
            $entries = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($fonts, \FilesystemIterator::SKIP_DOTS));
            foreach ($entries as $entry) {
                Identity::require($entry->isFile() && ! $entry->isLink(), 'website_font_cache_invalid');
                $file = $root.'/font-project/node_modules/.cache/laravel-vite-plugin/fonts/'.substr($entry->getPathname(), strlen($fonts) + 1);
                $directory = dirname($file);
                Identity::require((is_dir($directory) || mkdir($directory, 0700, true)) && copy($entry->getPathname(), Runtime::path($file)),
                    'website_font_cache_copy_failed');
            }
        }
        [$code] = BillingC2Preflight::runProcess([$this->node, self::BASE.'/tests/Frontend/buildIsolated.mjs'], $root,
            BillingC2Preflight::restrictedEnvironment(['SILANSIA_P94E1_VERIFY' => '1', 'SILANSIA_RUNTIME_ROOT' => $root,
                'SILANSIA_RUNTIME_OWNER' => getenv('SILANSIA_RUNTIME_OWNER'), 'TMP' => $root.'/tmp', 'TEMP' => $root.'/tmp',
                'TMPDIR' => $root.'/tmp', 'npm_config_cache' => $npm]), 90, cwd: realpath(self::BASE));
        Identity::require($code === 0 && is_file($root.'/vite-build/manifest.json') && ! file_exists($root.'/public/build')
            && rename(Runtime::path($root.'/vite-build'), Runtime::path($root.'/public/build')), 'website_assets_unavailable');
    }

    public function serve(PostgresTestGuard $guard, #[\SensitiveParameter] string $password, callable $assertCluster): void
    {
        $root = Runtime::root();
        $this->assertOwned($root, $this->run);
        $stage = 'website_migrate';
        $process = $app = $webGate = null;
        try {
            $assertCluster();
            $app = BillingC2Preflight::verifyFramework(realpath(self::BASE));
            $identity = $guard->identity;
            putenv('SILANSIA_TEST_IDENTITY='.json_encode($identity, JSON_THROW_ON_ERROR));
            self::configure($app, $guard, $password, activate: false);
            $assertCluster();
            $migrations = PaymentR2IntegrationRuntime::migrate($app, $guard, $this);
            Identity::require($migrations['financial_sha256'] === InvoiceSchemaContract::ONBOARDING_SHA256, 'website_schema_v2_unverified');
            $stage = 'website_seed';
            self::activate($app, $root, $this->run, $this->webPort);
            $assertCluster();
            $guard->assertSafe($app, DB::connection());
            $this->seed($app, $root);
            DB::purge('silansia_testing');
            $stage = 'website_scanner';
            putenv(AcademicProofScanWorker::FLAG.'=1');
            $worker = $app->make(AcademicProofScanWorker::class);
            Identity::require($worker->run()['status'] === 'idle', 'website_scanner_unavailable');
            DB::purge('silansia_testing');
            $stage = 'website_http';
            $origin = 'http://127.0.0.1:'.$this->webPort;
            $webGate = fopen(Runtime::path($root.'/website-requests.lock'), 'x+b');
            Identity::require(is_resource($webGate), 'website_request_gate_unavailable');
            $process = $this->startHttp($root, $identity, $password, $origin);
            $this->waitForHttp($process, $origin, $root);
            Identity::write($root.'/website-ready.json', ['status' => 'READY', 'url' => $origin.'/login',
                'database' => $identity['database'], 'oid' => $identity['oid'], 'schema_v2' => $migrations['financial_sha256'],
                'migrations' => count($migrations['migrations']), 'admin_file' => $root.'/admin-login.txt']);
            $stage = 'website_scanner';
            while (! file_exists($root.'/website-stop')) {
                $status = proc_get_status($process);
                Identity::require($status['running'], 'website_http_exited');
                $scan = $worker->run();
                Identity::require(in_array($scan['status'], ['idle', 'busy', 'accepted', 'expired', 'adapter_failed'], true), 'website_scanner_unavailable');
                DB::purge('silansia_testing');
                sleep(4);
            }
        } catch (Throwable $error) {
            Identity::write($root.'/website-failed.json', [
                'stage' => $stage,
                ...($stage === 'website_migrate' ? ['migration_stage' => $this->migrationStage] : []),
                'reason' => self::reason($error),
            ]);
        } finally {
            if (is_resource($process)) {
                $this->stopHttp($process, $webGate, $root);
            }
            if (is_resource($webGate)) {
                fclose($webGate);
            }
            if ($app !== null) {
                $app['db']->purge('silansia_testing');
            }
            putenv('SILANSIA_TEST_IDENTITY');
            putenv(AcademicProofScanWorker::FLAG.'=false');
        }
    }

    public function migrationStage(string $stage): void
    {
        $this->migrationStage = $stage;
    }

    public static function configure(Application $app, PostgresTestGuard $guard, #[\SensitiveParameter] string $password, bool $activate = true): void
    {
        $id = $guard->identity;
        $root = Runtime::root();
        $run = getenv('SILANSIA_BILLING_C2_RUN') ?: '';
        $claim = Identity::read($root.'/website-claim.json');
        BillingMinimumDemo::assertTargetIdentity($id, $root, $run, BillingC2Preflight::assertCachePreconditions());
        Identity::verifyReceipt(Identity::read($root.'/database-receipt.json'), $run, $id, getenv('SILANSIA_RUNTIME_OWNER'));
        Identity::require($id['connection_port'] === $claim['database_port'] && $claim['mode'] === 'interactive-onboarding'
            && $app['config']->get('database.connections') === [] && $app['db']->getConnections() === []
            && preg_match('/\A[a-f0-9]{64}\z/', $password) === 1, 'website_connection_denied');
        $app['config']->set('database.connections', ['silansia_testing' => [
            'driver' => 'pgsql', 'url' => null, 'host' => $id['host'], 'port' => $id['connection_port'], 'database' => $id['database'],
            'username' => $id['owner'], 'password' => $password, 'charset' => 'utf8', 'prefix' => '', 'search_path' => 'public',
            'sslmode' => 'disable', 'timezone' => 'UTC', 'options' => [PDO::ATTR_PERSISTENT => false, PDO::ATTR_TIMEOUT => 5],
        ]]);
        PaymentR2IntegrationRuntime::checkDatabase($app, DB::connection(), $guard);
        if ($activate) {
            self::activate($app, $root, $run, $claim['web_port']);
        }
    }

    private static function activate(Application $app, string $root, string $run, string $webPort): void
    {
        $app['config']->set([
            'app.url' => 'http://127.0.0.1:'.$webPort,
            'session.driver' => 'file', 'session.cookie' => 'silansia_demo_'.$run, 'cache.default' => 'file',
            'financial_ownership.enabled' => true, 'financial_ownership.cutover_reference' => 'interactive-onboarding-'.$run,
            'invoice_issuance.enabled' => true, 'payment_core.enabled' => true, 'payment_http.enabled' => true,
            'payment_http.synthetic_validation' => true,
        ]);
        $app->make(Vite::class)->useHotFile(Runtime::path($root.'/vite-hot-absent'));
    }

    private function seed(Application $app, string $root): void
    {
        Identity::require($app->make(Kernel::class)->call('db:seed', ['--database' => 'silansia_testing',
            '--class' => ServiceClassSeeder::class, '--force' => true, '--no-interaction' => true], new BufferedOutput) === 0, 'website_class_seed_failed');
        $email = 'admin.'.$this->run.'@silansia-demo.test';
        $password = 'Da7-'.bin2hex(random_bytes(14));
        DB::transaction(static function () use ($email, $password): void {
            Identity::require(! User::query()->exists(), 'website_users_not_empty');
            $admin = (new User)->forceFill(['name' => 'Admin Demo', 'email' => $email, 'password' => $password, 'role' => 'admin', 'is_active' => true]);
            $admin->save();
            $vip = ServiceClass::where('code', 'vip')->sole();
            $vip->monthly_price = '3100000.00';
            $vip->save();
            Room::create(['code' => 'VIP-DEMO-01', 'name' => 'Kamar VIP Demo', 'capacity' => 1, 'service_class_id' => $vip->id, 'is_active' => true]);
            Room::create(['code' => 'K2-DEMO-01', 'name' => 'Kamar Kelas 2 Demo', 'capacity' => 2,
                'service_class_id' => ServiceClass::where('code', 'class_2')->sole()->id, 'is_active' => true]);
        });
        (new PaymentR2IntegrationFixtures)->createPolicy();
        Identity::writeNew(Runtime::path($root.'/admin-login.txt'), 'Email: '.$email.PHP_EOL.'Kata sandi: '.$password.PHP_EOL);
    }

    private function startHttp(string $root, array $identity, #[\SensitiveParameter] string $password, string $origin)
    {
        $env = BillingC2Preflight::restrictedEnvironment(array_intersect_key(getenv(), array_flip([
            'APP_ENV', 'APP_DEBUG', 'APP_KEY', 'DB_CONNECTION', 'SESSION_DRIVER', 'CACHE_STORE', 'QUEUE_CONNECTION', 'MAIL_MAILER',
            'FILESYSTEM_DISK', 'SILANSIA_ACADEMIC_PROOF_SCAN', 'FINANCIAL_OWNERSHIP_LEDGER_ENABLED', 'INVOICE_ISSUANCE_ENABLED',
            'PAYMENT_CORE_ENABLED', 'SILANSIA_P94E1_VERIFY', 'SILANSIA_RUNTIME_ROOT', 'SILANSIA_RUNTIME_OWNER', 'SILANSIA_BILLING_C2_RUN',
            'TMP', 'TEMP', 'TMPDIR', 'LARAVEL_STORAGE_PATH', 'VIEW_COMPILED_PATH', 'LOG_CHANNEL', 'PHP_INI_SCAN_DIR',
            'APP_CONFIG_CACHE', 'APP_SERVICES_CACHE', 'APP_PACKAGES_CACHE', 'APP_ROUTES_CACHE', 'APP_EVENTS_CACHE',
        ])));
        $env += ['SILANSIA_TEST_IDENTITY' => json_encode($identity, JSON_THROW_ON_ERROR), 'SILANSIA_WEBSITE_DATABASE_SECRET' => $password];
        $process = proc_open([PHP_BINARY, '-d', 'upload_max_filesize=2112K', '-d', 'post_max_size=2176K', '-S', substr($origin, 7),
            '-t', $root.'/public', __DIR__.'/onboarding-website-router.php'], [
                0 => ['file', 'NUL', 'r'], 1 => ['file', Runtime::path($root.'/storage/logs/website.stdout'), 'ab'],
                2 => ['file', Runtime::path($root.'/storage/logs/website.stderr'), 'ab'],
            ], $pipes, $root, $env, ['bypass_shell' => true, 'create_process_group' => true]);
        Identity::require(is_resource($process), 'website_http_start_failed');

        return $process;
    }

    private function waitForHttp($process, string $origin, string $root): void
    {
        $pid = (string) proc_get_status($process)['pid'];
        $nonce = bin2hex(random_bytes(16));
        $proof = hash_hmac('sha256', $nonce.'|'.$pid.'|'.$origin, getenv('SILANSIA_RUNTIME_OWNER'));
        $context = stream_context_create(['http' => ['follow_location' => 0, 'ignore_errors' => true, 'timeout' => 3,
            'header' => ['X-Silansia-Website-Nonce: '.$nonce]]]);
        $deadline = hrtime(true) + 30_000_000_000;
        do {
            Identity::require(proc_get_status($process)['running'], 'website_http_exited');
            $headers = @get_headers($origin.'/__silansia_onboarding_ready', false, $context);
            if (is_file($root.'/website-http-error.json')) {
                $failure = Identity::read($root.'/website-http-error.json');
                throw new LogicException(($failure['step'] ?? 'website_http').'__'.($failure['reason'] ?? 'failed'));
            }
            if (is_array($headers) && in_array('X-Silansia-Website-Identity: '.$proof, $headers, true)
                && preg_match('~^HTTP/1\.[01] 200\b~', $headers[0]) === 1) {
                $windows = getenv('SystemRoot');
                [$code, $listeners] = BillingC2Preflight::runProcess([BillingC2Cluster::windowsPath($windows.'\\System32\\netstat.exe'), '-ano'],
                    $root, BillingC2Preflight::restrictedEnvironment([]), 10, 1_048_576);
                Identity::require($code === 0, 'website_http_listener_unverified');
                BillingC2Cluster::assertListenerFacts($listeners, $this->webPort, $pid);

                return;
            }
            usleep(200_000);
        } while (hrtime(true) < $deadline);
        throw new LogicException('website_http_readiness_timeout');
    }

    private function stopHttp($process, $gate, string $root): void
    {
        if (! file_exists($root.'/website-stop')) {
            Identity::writeNew(Runtime::path($root.'/website-stop'), 'stop');
        }
        $deadline = hrtime(true) + 45_000_000_000;
        while (! flock($gate, LOCK_EX | LOCK_NB)) {
            Identity::require(hrtime(true) < $deadline, 'website_request_exit_unconfirmed');
            usleep(100_000);
        }
        if (proc_get_status($process)['running']) {
            Identity::require(proc_terminate($process), 'website_http_stop_failed');
            $deadline = hrtime(true) + 5_000_000_000;
            while (proc_get_status($process)['running'] && hrtime(true) < $deadline) {
                usleep(100_000);
            }
            Identity::require(! proc_get_status($process)['running'], 'website_http_exit_unconfirmed');
        }
        proc_close($process);
    }

    private static function status(string $root): array
    {
        foreach (['website-stopped', 'website-failed', 'website-ready'] as $record) {
            if (is_file($root.'/'.$record.'.json')) {
                return ($record === 'website-failed' ? ['status' => 'BLOCKED'] : []) + Identity::read($root.'/'.$record.'.json');
            }
        }

        return ['status' => 'PREPARING'];
    }

    public static function reason(Throwable $error): string
    {
        $reason = match (true) {
            $error instanceof InvoiceIssuanceFailure, $error instanceof PaymentFailure => $error->kind,
            $error instanceof PDOException => 'website_sqlstate_'.strtolower((string) ($error->errorInfo[0] ?? 'unknown')),
            $error instanceof LogicException => $error->getMessage(),
            default => 'website_operation_failed',
        };

        return preg_match('/\A[a-z][a-z0-9_]{2,80}\z/', $reason) === 1 ? $reason : 'website_operation_failed';
    }

    private static function emit(array $payload): void
    {
        echo json_encode($payload, JSON_THROW_ON_ERROR).PHP_EOL;
    }
}
