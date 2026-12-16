<?php

namespace App\Http\Middleware;

use App\Exceptions\AiGatewayException;
use App\Support\AiGateway\RemoteDemoGateway;
use App\Support\AiGateway\RequestSignature;
use App\Support\AiGateway\SourceRegistry;
use Closure;
use Illuminate\Cache\RateLimiter;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Throwable;

final class AuthenticateRemoteAiWorker
{
    public function handle(Request $request, Closure $next): Response
    {
        abort_unless(RemoteDemoGateway::admits($request), 404);
        abort_if((int) $request->header('Content-Length', '0') > 4096, 413);
        abort_if($request->getQueryString() !== null || $request->headers->has('Content-Encoding')
            || $request->header('Content-Type') !== 'application/json', 415);
        $input = $request->getContent(true);
        $body = stream_get_contents($input, 4097);
        abort_if($body === false || strlen($body) > 4096, 413);
        $source = RemoteDemoGateway::source();
        $sourceId = $request->header('X-Silansia-Source');
        $keyId = $request->header('X-Silansia-Key');
        $time = $request->header('X-Silansia-Timestamp', '');
        $nonce = $request->header('X-Silansia-Nonce', '');
        try {
            $cache = RemoteDemoGateway::cache();
            $limiter = new RateLimiter($cache);
            $rate = 'silansia-remote:ip:'.hash('sha256', (string) $request->ip());
            abort_if($limiter->increment($rate, decaySeconds: 60) > 90, 429);
            $secret = SourceRegistry::uuid($keyId) ? RemoteDemoGateway::controlSecret($keyId) : null;
            abort_if($sourceId !== $source['id'] || $secret === null || ! preg_match('/\A[1-9][0-9]{9}\z/', $time)
                || abs(time() - (int) $time) > 30 || ! preg_match('/\A[a-f0-9]{64}\z/', $nonce)
                || ! preg_match('/\ASilansia-HMAC-SHA256 ([a-f0-9]{64})\z/', $request->header('Authorization', ''), $signature)
                || ! hash_equals(RequestSignature::sign(RemoteDemoGateway::audience(control: true), $request->getPathInfo(),
                    $sourceId, $keyId, $time, $nonce, $body, $secret), $signature[1]), 401);
            abort_unless($cache->add('silansia-remote:nonce:'.hash('sha256', $sourceId.':'.$nonce), true, 90), 401);
            abort_if($limiter->increment('silansia-remote:source:'.$sourceId, decaySeconds: 60) > 60, 429);
        } catch (HttpExceptionInterface $error) {
            throw $error;
        } catch (Throwable) {
            throw AiGatewayException::unavailable();
        }

        return $next($request);
    }
}
