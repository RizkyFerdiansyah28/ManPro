<?php

declare(strict_types=1);

namespace Tests\Support;

use Illuminate\Database\Connection;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Bootstrap\LoadConfiguration;
use LogicException;
use Tests\Support\FrameworkRuntimeIsolation as Runtime;
use Tests\Support\PaymentR2IntegrationIdentity as Identity;
use Throwable;

/** Admission for the Gateway workload on the existing disposable cluster lifecycle. */
final class GatewayTestProfile
{
    private const MANIFEST = 'services/web/tests/Support/gateway-test-manifest.json';

    private const DUAL_MANIFEST = 'services/web/tests/Support/gateway-ai-8d-manifest.json';

    private const OPERATIONAL_MANIFEST = 'services/web/tests/Support/gateway-ai-8e-manifest.json';

    private const HISTORICAL_DIGEST = '27bf2ff8a598b3234119445dfe17bdf5c05f8d8965c7ddea6f915d237bda5e81';

    public const SECOND_ORIGINAL = 'artifacts/samples/fall/public/nonfall-01.mp4';

    public const SECOND_CLIP = 'artifacts/samples/fall/public/nonfall-01-h264.mp4';

    private static bool $dualCamera = false;

    private static bool $operational = false;

    public const LEGACY_CLIP = 'artifacts/samples/fall/public/fall-01.mp4';

    public const COMPATIBLE_CLIP = 'artifacts/samples/fall/public/fall-01-h264.mp4';

    public function __construct(private readonly Application $app, private readonly ?string $node = null,
        private readonly bool $syntheticBrowser = false, private readonly bool $gatewayDemo = false) {}

    public static function selectDualCamera(): void
    {
        self::$dualCamera = true;
    }

    public static function dualCamera(): bool
    {
        return self::$dualCamera;
    }

    public static function selectOperational(): void
    {
        self::$operational = true;
    }

    public static function operational(): bool
    {
        return self::$operational;
    }

    private static function manifestPath(): string
    {
        return match (true) {
            self::$operational => self::OPERATIONAL_MANIFEST,
            self::$dualCamera => self::DUAL_MANIFEST,
            default => self::MANIFEST,
        };
    }

    public static function roots(): array
    {
        $repo = dirname(__DIR__, 4);
        $roots = ['repo' => $repo, 'web' => $repo.'/services/web',
            'ai' => $repo.'/services/ai-service', 'evidence' => $repo.'/docs/report'];
        foreach ([...array_values($roots), $repo.'/.git'] as $path) {
            Runtime::canonical($path);
            Identity::require(is_dir($path), 'gateway_root_invalid');
        }
        Identity::require(strcasecmp(str_replace('\\', '/', dirname(__DIR__, 2)), str_replace('\\', '/', $roots['web'])) === 0
            && ! file_exists($roots['web'].'/.git'), 'gateway_web_root_invalid');

        return $roots;
    }

    private static function head(string $repo): string
    {
        $path = $repo.'/.git/HEAD';
        Runtime::canonical($path);
        $head = trim(file_get_contents($path));
        if (preg_match('~\Aref: (refs/heads/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*)\z~', $head, $match)) {
            $path = $repo.'/.git/'.$match[1];
            Runtime::canonical($path);
            Identity::require(is_file($path), 'gateway_git_ref_unavailable');
            $head = trim(file_get_contents($path));
        }
        Identity::require(preg_match('/\A[a-f0-9]{40}\z/', $head) === 1, 'gateway_git_head_invalid');

        return $head;
    }

    public static function digest(): string
    {
        return hash_file('sha256', self::roots()['repo'].'/'.self::manifestPath());
    }

    public static function admit(): array
    {
        $roots = self::roots();
        $path = $roots['repo'].'/'.self::manifestPath();
        Runtime::canonical($path);
        if (self::$dualCamera || self::$operational) {
            $historical = $roots['repo'].'/'.self::MANIFEST;
            Runtime::canonical($historical);
            Identity::require(hash_equals(self::HISTORICAL_DIGEST, hash_file('sha256', $historical)), 'gateway_historical_manifest_changed');
        }
        $profile = self::$operational ? 'ai-gateway-ai-8e' : (self::$dualCamera ? 'ai-gateway-ai-8d' : 'ai-gateway-v1');
        $manifest = json_decode(file_get_contents($path), true, 16, JSON_THROW_ON_ERROR);
        Identity::require(array_keys($manifest) === ['profile', 'head', 'files', 'migrations', 'assets', 'workflow_migrations']
            && $manifest['profile'] === $profile && $manifest['head'] === self::head($roots['repo'])
            && count($manifest['files']) >= 35 && count($manifest['assets']) === (self::$dualCamera || self::$operational ? 6 : 4)
            && isset($manifest['assets']['services/ai-service/'.self::LEGACY_CLIP], $manifest['assets']['services/ai-service/'.self::COMPATIBLE_CLIP]), 'gateway_manifest_invalid');
        if (self::$dualCamera) {
            Identity::require(isset($manifest['assets']['services/ai-service/'.self::SECOND_CLIP],
                $manifest['assets']['services/ai-service/'.self::SECOND_ORIGINAL],
                $manifest['files']['services/ai-service/src/silansia_ai/service/shared_worker.py'],
                $manifest['files']['services/web/tests/Support/gateway-ai-8d-client.py']), 'gateway_dual_pins_incomplete');
        }
        foreach ([$manifest['files'], $manifest['assets']] as $pins) {
            foreach ($pins as $file => $hash) {
                Identity::require(preg_match('~\A(?:services/(?:web|ai-service)|docs/api)/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_. -]+\z~', $file) === 1
                    && ! str_contains($file, '..') && preg_match('/\A[a-f0-9]{64}\z/', $hash) === 1, 'gateway_manifest_path_invalid');
                Runtime::canonical($roots['repo'].'/'.$file);
            }
            Identity::pins($roots['repo'], $pins);
        }
        self::assertInventory($manifest['migrations'], array_map('basename', glob($roots['web'].'/database/migrations/*.php')));
        $additional = array_values(array_filter(array_keys($manifest['migrations']), static fn (string $name): bool => preg_match('/_0000(?:0[89]|1[0-3])_/', $name) === 1));
        Identity::require(count($additional) === 6 && $manifest['workflow_migrations'] === $additional, 'gateway_workflow_migration_scope_invalid');

        return $manifest;
    }

    private static function assertInventory(array $inventory, array $actual): void
    {
        Identity::require(array_keys($inventory) === $actual, 'gateway_migration_inventory_mismatch');
        foreach ($inventory as $name => $apply) {
            $required = preg_match('/\A0001_01_01_|_00000[1-7]_|_000016_/', $name) === 1
                || (self::$operational && $name === '2026_12_14_000017_add_camera_video_normalization.php');
            Identity::require(is_bool($apply) && $apply === $required, 'gateway_migration_scope_invalid');
        }
    }

    public static function baseline(): array
    {
        self::admit();

        return Runtime::protectedSnapshot();
    }

    private static function preservation(): array
    {
        $roots = self::roots();
        $paths = [$roots['repo'].'/.git/index', $roots['web'].'/.env', $roots['web'].'/.env.testing',
            $roots['evidence'].'/SILANSIA_P9_4E_1_BASELINE.json'];
        $hashes = [];
        foreach ($paths as $path) {
            Runtime::canonical($path);
            $hashes[] = is_file($path) ? hash_file('sha256', $path) : null;
        }

        return $hashes;
    }

    public static function capturePreservation(): void
    {
        Identity::write(Runtime::root().'/gateway-preservation.json', self::preservation());
    }

    public static function verifyPreservation(): void
    {
        self::admit();
        Runtime::assertProtected();
        Identity::require(self::preservation() === Identity::read(Runtime::root().'/gateway-preservation.json'), 'gateway_preservation_mismatch');
    }

    public static function assertPrivateLocation(string $root): void
    {
        Runtime::canonical($root);
        $normalize = static fn (string $path): string => strtolower(str_replace('\\', '/', $path));
        Identity::require(! str_starts_with($normalize($root).'/', $normalize(self::roots()['repo']).'/'), 'gateway_runtime_in_repository');
    }

    private static function reject(callable $operation, string $expected): void
    {
        try {
            $operation();
        } catch (LogicException $error) {
            if ($error->getMessage() === $expected) {
                return;
            }
            throw $error;
        }
        throw new LogicException('gateway_negative_admission_accepted');
    }

    public static function check(): int
    {
        try {
            $manifest = self::admit();
            self::sourceAndInventoryProbes($manifest);
            echo json_encode(['status' => 'PASS', 'manifest_sha256' => self::digest(), 'source_and_asset_pins' => count($manifest['files']) + count($manifest['assets']), 'negative_probes' => 2], JSON_THROW_ON_ERROR).PHP_EOL;

            return 0;
        } catch (Throwable $error) {
            echo json_encode(['status' => 'BLOCKED', 'reason' => self::reason($error)], JSON_THROW_ON_ERROR).PHP_EOL;

            return 78;
        }
    }

    private static function sourceAndInventoryProbes(array $manifest): void
    {
        self::reject(fn () => Identity::pins(self::roots()['repo'], [array_key_first($manifest['files']) => str_repeat('0', 64)]),
            'source_pin_mismatch');
        self::reject(fn () => self::assertInventory($manifest['migrations'], [...array_keys($manifest['migrations']), 'unexpected.php']),
            'gateway_migration_inventory_mismatch');
    }

    public function beforeProvisioning(): void
    {
        self::verifyPreservation();
        $root = Runtime::root();
        self::assertPrivateLocation($root);
        $run = getenv('SILANSIA_BILLING_C2_RUN');
        $owner = getenv('SILANSIA_RUNTIME_OWNER');
        self::sourceAndInventoryProbes(self::admit());
        putenv('SILANSIA_RUNTIME_OWNER='.str_repeat('0', 64));
        try {
            self::reject(fn () => Runtime::root(), 'runtime_owner_invalid');
        } finally {
            putenv('SILANSIA_RUNTIME_OWNER='.$owner);
        }
        $identity = ['database' => Identity::databaseFor($run), 'oid' => '16384', 'owner' => 'silansia_c2_'.$run,
            'address' => '127.0.0.1/32', 'port' => '60240', 'host' => '127.0.0.1', 'connection_port' => '60240',
            'token' => bin2hex(random_bytes(32)), 'cache' => BillingC2Preflight::assertCachePreconditions(), 'runtime_root' => $root];
        self::assertIdentity($identity, $run);
        foreach (['manpro_db', 'silansia_production', Identity::HISTORICAL_DATABASE] as $badName) {
            self::reject(fn () => self::assertIdentity(array_replace($identity, ['database' => $badName]), $run),
                'gateway_database_identity_denied');
        }
        self::reject(fn () => self::assertIdentity(array_replace($identity, ['port' => '5432']), $run), 'gateway_database_identity_denied');
        $receipt = Identity::receipt($run, $identity, $owner);
        self::reject(fn () => Identity::verifyReceipt(array_replace($receipt, ['oid' => '0']), $run, $identity, $owner),
            'receipt_mismatch');
        $foreign = ['root' => $root, 'invocation' => $run, 'port' => $identity['port'], 'host' => $identity['host'],
            'owner' => $identity['owner'], 'data' => dirname($root).'\\another-test\\postgres-data', 'pid' => '4321'];
        $foreign['digest'] = hash_hmac('sha256', json_encode($foreign, JSON_THROW_ON_ERROR), $owner);
        self::reject(fn () => self::assertClusterReceipt($foreign, $root, $run, $owner, $identity),
            'gateway_cluster_receipt_mismatch');
    }

    private static function assertIdentity(array $id, string $run): void
    {
        Identity::require($id['runtime_root'] === Runtime::root() && $id['database'] === Identity::databaseFor($run)
            && $id['owner'] === 'silansia_c2_'.$run && ctype_digit($id['oid']) && (int) $id['oid'] > 0
            && $id['host'] === '127.0.0.1' && in_array($id['address'], ['127.0.0.1', '127.0.0.1/32'], true)
            && preg_match('/\A[0-9]{4,5}\z/', $id['port']) === 1 && (int) $id['port'] > 1024 && (int) $id['port'] <= 65535
            && ! in_array($id['port'], ['5432', '5187', '8000'], true) && $id['port'] === $id['connection_port']
            && $id['cache'] === BillingC2Preflight::assertCachePreconditions(), 'gateway_database_identity_denied');
        (new PostgresTestGuard($id))->assertCacheIsolated();
    }

    public static function connection(PostgresTestGuard $guard, #[\SensitiveParameter] string $password): array
    {
        $root = Runtime::root();
        $run = getenv('SILANSIA_BILLING_C2_RUN');
        $owner = getenv('SILANSIA_RUNTIME_OWNER');
        $id = $guard->identity;
        self::assertIdentity($id, $run);
        Identity::verifyReceipt(Identity::read($root.'/database-receipt.json'), $run, $id, $owner);
        self::assertClusterReceipt(Identity::read($root.'/cluster-receipt.json'), $root, $run, $owner, $id);
        Identity::require(preg_match('/\A[a-f0-9]{64}\z/', $password) === 1, 'gateway_database_secret_invalid');

        return ['driver' => 'pgsql', 'url' => null, 'host' => $id['host'], 'port' => $id['port'],
            'database' => $id['database'], 'username' => $id['owner'], 'password' => $password,
            'charset' => 'utf8', 'prefix' => '', 'search_path' => 'public', 'sslmode' => 'disable', 'timezone' => 'UTC'];
    }

    private static function assertClusterReceipt(array $cluster, string $root, string $run, string $owner, array $id): void
    {
        $mac = $cluster['digest'] ?? '';
        unset($cluster['digest']);
        Identity::require(hash_equals(hash_hmac('sha256', json_encode($cluster, JSON_THROW_ON_ERROR), $owner), $mac)
            && $cluster['root'] === $root && $cluster['invocation'] === $run && $cluster['port'] === $id['port']
            && $cluster['host'] === $id['host'] && $cluster['owner'] === $id['owner']
            && $cluster['data'] === $root.'\\postgres-data' && ctype_digit($cluster['pid']), 'gateway_cluster_receipt_mismatch');
    }

    public static function verifyServer(Application $app, Connection $db, PostgresTestGuard $guard): void
    {
        $guard->assertSafe($app, $db);
        $proof = Identity::read(Runtime::root().'/cluster-receipt.json');
        $facts = $db->selectOne("SELECT system_identifier::text AS identifier,
            current_setting('data_directory') AS data_directory,
            floor(extract(epoch FROM pg_postmaster_start_time()))::bigint::text AS started FROM pg_control_system()");
        Identity::require($facts->identifier === $proof['system_id']
            && strcasecmp(str_replace('/', '\\', $facts->data_directory), $proof['data']) === 0
            && abs((int) $facts->started - (int) $proof['started']) <= 2, 'gateway_server_identity_mismatch');
    }

    public static function attach(Application $app): void
    {
        $config = self::connection(PostgresTestGuard::fromEnvironment(), getenv('SILANSIA_TEST_DB_PASSWORD') ?: '');
        $app->useEnvironmentPath(Runtime::path(Runtime::root().'/environment', true));
        $app->loadEnvironmentFrom('gateway-absent.env');
        $app->afterBootstrapping(LoadConfiguration::class, static function (Application $app) use ($config): void {
            $app['config']->set('database.connections', ['silansia_testing' => $config]);
        });
    }

    public function exercise(PostgresTestGuard $guard, #[\SensitiveParameter] string $password, array $cluster): array
    {
        return (new GatewayTestWorkload($this->app, $guard, $password, $cluster, $this->node, $this->syntheticBrowser, $this->gatewayDemo))->run();
    }

    public static function reason(Throwable $error): string
    {
        return $error instanceof LogicException && preg_match('/\A[a-z][a-z0-9_]{2,79}\z/', $error->getMessage()) === 1
            ? $error->getMessage() : 'gateway_workload_failed';
    }
}
