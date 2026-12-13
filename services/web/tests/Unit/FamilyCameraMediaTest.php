<?php

namespace Tests\Unit;

use App\Models\Camera;
use App\Services\FamilyCameraMedia;
use Illuminate\Config\Repository;
use Illuminate\Container\Container;
use Illuminate\Encryption\Encrypter;
use Illuminate\Filesystem\FilesystemManager;
use Illuminate\Foundation\Application;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Facade;
use Illuminate\Translation\ArrayLoader;
use Illuminate\Translation\Translator;
use Illuminate\Validation\Factory;
use Illuminate\Validation\ValidationException;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class FamilyCameraMediaTest extends TestCase
{
    public function test_application_bootstrap_does_not_prepend_output_to_binary_responses(): void
    {
        $bootstrap = file_get_contents(dirname(__DIR__, 2).'/bootstrap/app.php');

        $this->assertStringStartsWith('<?php', $bootstrap);
    }

    public static function ranges(): array
    {
        return [
            'full' => ['GET', [], 200, null, '0123456789'],
            'fixed' => ['GET', ['HTTP_RANGE' => 'bytes=2-4'], 206, 'bytes 2-4/10', '234'],
            'open' => ['GET', ['HTTP_RANGE' => 'bytes=7-'], 206, 'bytes 7-9/10', '789'],
            'suffix' => ['GET', ['HTTP_RANGE' => 'bytes=-3'], 206, 'bytes 7-9/10', '789'],
            'maximum' => ['GET', ['HTTP_RANGE' => 'bytes=7-1000'], 206, 'bytes 7-9/10', '789'],
            'outside' => ['GET', ['HTTP_RANGE' => 'bytes=10-'], 416, 'bytes */10', ''],
            'multiple' => ['GET', ['HTTP_RANGE' => 'bytes=0-2,5-8'], 416, 'bytes */10', ''],
            'invalid' => ['GET', ['HTTP_RANGE' => 'bytes=-0'], 416, 'bytes */10', ''],
            'head' => ['HEAD', ['HTTP_RANGE' => 'bytes=2-4'], 200, null, ''],
            'if-range' => ['GET', ['HTTP_RANGE' => 'bytes=2-4', 'HTTP_IF_RANGE' => '"old"'], 200, null, '0123456789'],
        ];
    }

    #[DataProvider('ranges')]
    public function test_private_response_serves_only_the_requested_bytes(string $method, array $headers, int $status, ?string $range, string $body): void
    {
        $handle = tmpfile();
        fwrite($handle, '0123456789');
        $response = (new FamilyCameraMedia)->response(Request::create('/media', $method, server: $headers), ['stream' => $handle, 'size' => 10]);
        $this->assertSame($status, $response->getStatusCode());
        $this->assertSame($range, $response->headers->get('Content-Range'));
        $this->assertSame('video/mp4', $response->headers->get('Content-Type'));
        $this->assertSame('same-origin', $response->headers->get('Cross-Origin-Resource-Policy'));
        $this->assertStringContainsString('no-store', $response->headers->get('Cache-Control'));
        $this->assertFalse($response->headers->has('Location'));
        $this->assertFalse($response->headers->has('ETag'));
        if ($status !== 416) {
            $this->assertSame((string) ($method === 'HEAD' ? 10 : strlen($body)), $response->headers->get('Content-Length'));
        }
        ob_start();
        try {
            $response->sendContent();
            $this->assertSame($body, ob_get_contents());
        } finally {
            ob_end_clean();
        }
        $this->assertFalse(is_resource($handle));
    }

    public function test_only_explicit_private_mp4_is_opened(): void
    {
        $oldContainer = Container::getInstance();
        $oldFacade = Facade::getFacadeApplication();
        $oldEncrypter = Camera::$encrypter;
        $root = realpath(sys_get_temp_dir()).'/silansia-camera-unit-'.bin2hex(random_bytes(8));
        $directory = $root.'/videos/family-simulation';
        mkdir($directory, 0700, true);
        $clip = $directory.'/fixture.mp4';
        try {
            $app = new Application(dirname(__DIR__, 2));
            Facade::clearResolvedInstances();
            Facade::setFacadeApplication($app);
            $app->instance('config', new Repository(['filesystems' => ['disks' => ['local' => ['driver' => 'local', 'root' => $root]]]]));
            $app->instance('filesystem', new FilesystemManager($app));
            $app->instance('validator', new Factory(new Translator(new ArrayLoader, 'id'), $app));
            Camera::encryptUsing(new Encrypter(random_bytes(32), 'AES-256-CBC'));
            $camera = new Camera(['source_type' => 'uploaded_video', 'source_reference' => 'videos/family-simulation/fixture.mp4']);
            $media = new FamilyCameraMedia;
            $fixture = file_get_contents(dirname(__DIR__).'/Fixtures/cctv-simulation.mp4');
            file_put_contents($clip, $fixture);
            $opened = $media->open($camera);
            $this->assertNotNull($opened);
            $this->assertSame(strlen($fixture), $opened['size']);
            fclose($opened['stream']);

            $limit = FamilyCameraMedia::MAX_BYTES;
            $this->assertSame(104857600, $limit);
            $padding = fopen($clip, 'r+b');
            try {
                fseek($padding, strlen($fixture));
                fwrite($padding, pack('N', $limit - strlen($fixture)).'free');
                $this->assertTrue(ftruncate($padding, $limit));
            } finally {
                fclose($padding);
            }
            $opened = $media->open($camera);
            $this->assertNotNull($opened);
            $this->assertSame($limit, $opened['size']);
            fclose($opened['stream']);
            file_put_contents($clip, 'x', FILE_APPEND);
            $this->assertNull($media->open($camera));

            file_put_contents($clip, substr($fixture, 0, 24));
            $this->assertNull($media->open($camera));
            file_put_contents($clip, '<svg></svg>');
            $this->assertNull($media->open($camera));
            foreach (['videos/fixture.mp4', 'videos/family-simulation/../../fixture.mp4', 'https://example.test/fixture.mp4'] as $reference) {
                $camera->source_reference = $reference;
                $this->assertNull($media->open($camera));
            }
            $camera->setRawAttributes(['source_type' => 'uploaded_video', 'source_reference' => 'invalid-ciphertext']);
            $this->assertNull($media->open($camera));
            foreach (['webcam', 'rtsp'] as $type) {
                $camera->source_type = $type;
                $this->assertNull($media->open($camera));
            }

            $managedReference = 'videos/family-simulation/83db6d50-c0af-42b0-bbe5-6403dd460962.mp4';
            $managedPath = $root.'/'.$managedReference;
            try {
                file_put_contents($managedPath, $fixture);
                $media->removeUnusedSimulation($managedReference, [$managedReference]);
                $this->assertFileExists($managedPath);
                $media->removeUnusedSimulation('videos/family-simulation/fixture.mp4', []);
                $this->assertFileExists($clip);
                try {
                    $media->removeUnusedSimulation($managedReference, ['../../Unowned.mp4']);
                    $this->fail('Referensi tersisa yang tak dapat diverifikasi harus menahan cleanup.');
                } catch (ValidationException) {
                    $this->assertFileExists($managedPath);
                }
                $media->removeUnusedSimulation($managedReference, ['videos/family-simulation/fixture.mp4']);
                $this->assertFileDoesNotExist($managedPath);
                $this->assertFileExists($clip);
            } finally {
                if (is_file($managedPath)) {
                    unlink($managedPath);
                }
            }
        } finally {
            Camera::encryptUsing($oldEncrypter);
            Facade::clearResolvedInstances();
            Facade::setFacadeApplication($oldFacade);
            Container::setInstance($oldContainer);
            if (is_file($clip)) {
                unlink($clip);
            }
            rmdir($directory);
            rmdir($root.'/videos');
            rmdir($root);
        }
    }
}
