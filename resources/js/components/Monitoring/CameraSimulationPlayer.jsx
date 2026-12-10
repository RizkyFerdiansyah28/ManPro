import { useEffect, useEffectEvent, useRef, useState } from 'react';
import Button from '../ui/Button';
import StatusBadge from '../ui/StatusBadge';

const labels = {
    active: ['positive', 'Aktif'],
    inactive: ['neutral', 'Nonaktif'],
    unavailable: ['warning', 'Sumber belum tersedia'],
};

const playbackLabels = {
    loading: 'Memuat video…',
    buffering: 'Video sedang mengalami buffering…',
    playing: 'Video sedang diputar.',
    paused: 'Tekan Mulai video untuk memutar.',
    failed: 'Gagal memuat video.',
    unsupported: 'Format video tidak didukung atau file tidak dapat dibaca.',
};

export default function CameraSimulationPlayer({ simulation, refreshPath, mediaPath, family = false, placeholder = false }) {
    const [refreshed, setRefreshed] = useState(null);
    const current = refreshPath ? (refreshed ?? simulation) : simulation;

    useEffect(() => {
        if (!refreshPath) return;
        const request = new AbortController();
        let pending = false;
        async function refresh() {
            if (pending || document.hidden) return;
            pending = true;
            try {
                const response = await fetch(refreshPath, {
                    signal: request.signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                    headers: { Accept: 'application/json' },
                });
                const payload = response.ok ? await response.json() : null;
                const updated = family ? payload?.camera : payload;
                if (!request.signal.aborted) {
                    setRefreshed(updated?.kind === 'simulation_mp4' && (!updated.media_path || updated.media_path === mediaPath)
                        ? updated : { status: 'unavailable' });
                }
            } catch {
                if (!request.signal.aborted) setRefreshed({ status: 'unavailable' });
            } finally {
                pending = false;
            }
        }
        refresh();
        const timer = window.setInterval(refresh, 15000);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            request.abort();
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [family, mediaPath, refreshPath]);

    const { name, room, status, media_path: source, started_at: startedAt } = current ?? {};
    const playable = typeof source === 'string' && source === mediaPath;
    const [tone, label] = labels[status] ?? ['neutral', 'Memeriksa sumber'];
    return <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
            <strong>Simulasi CCTV</strong>
            <StatusBadge tone={tone}>{label}</StatusBadge>
        </div>
        {name && <p className="text-sm text-ui-text-secondary">{name}{room ? ` · ${room.code} · ${room.name}` : ''}</p>}
        {playable ? <Clip key={`${source}:${startedAt}`} source={source} startedAt={startedAt} asOf={current.as_of} />
            : placeholder && <div className="grid aspect-video place-items-center rounded-lg bg-slate-950 p-4 text-center text-sm text-white">
                {status === 'inactive' ? 'Kamera nonaktif' : label}
            </div>}
    </div>;
}

function Clip({ source, startedAt, asOf }) {
    const [attempt, setAttempt] = useState(0);

    return <VideoPlayback key={attempt} source={source} startedAt={startedAt} asOf={asOf}
        onRetry={() => setAttempt(previous => previous + 1)} />;
}

function VideoPlayback({ source, startedAt, asOf, onRetry }) {
    const video = useRef(null);
    const frame = useRef(null);
    const clock = useRef(null);
    const hasPlayed = useRef(false);
    const [fullscreenError, setFullscreenError] = useState(false);
    const [playback, setPlayback] = useState('loading');
    const mediaError = playback === 'failed' || playback === 'unsupported';

    const sync = useEffectEvent(() => {
        const player = video.current;
        const knownClock = clock.current;
        if (!hasPlayed.current || playback !== 'playing' || !player || !knownClock
            || player.paused || player.seeking || player.readyState < player.HAVE_FUTURE_DATA) return;
        const duration = player.duration;
        if (!Number.isFinite(duration) || duration <= 0) return;
        const elapsed = knownClock.elapsed + (performance.now() - knownClock.receivedAt) / 1000;
        const desired = Math.max(0, elapsed) % duration;
        const difference = Math.abs(player.currentTime - desired);
        if (Math.min(difference, duration - difference) <= Math.min(1, duration / 4)) return;

        // Keep the current playback if the correction would need unbuffered media.
        for (let index = 0; index < player.buffered.length; index++) {
            if (desired >= player.buffered.start(index) && desired < player.buffered.end(index)) {
                player.currentTime = desired;
                break;
            }
        }
    });

    useEffect(() => {
        const start = Date.parse(startedAt);
        const observed = Date.parse(asOf);
        clock.current = Number.isFinite(start) && Number.isFinite(observed)
            ? { elapsed: (observed - start) / 1000, receivedAt: performance.now() }
            : null;
    }, [asOf, startedAt]);

    useEffect(() => {
        const player = video.current;
        let mounted = true;
        player.muted = true;
        player.playbackRate = 1;
        if (player.getAttribute('src') !== source) player.setAttribute('src', source);
        player.play()?.catch(error => {
            if (!mounted || error.name === 'AbortError') return;
            if (error.name === 'NotAllowedError') setPlayback('paused');
            else setPlayback(status => status === 'unsupported' ? status : 'failed');
        });
        const timer = window.setInterval(() => sync(), 10000);
        return () => {
            mounted = false;
            window.clearInterval(timer);
            player.pause();
            player.removeAttribute('src');
            player.load();
        };
    }, [source]);

    function waitForData(event) {
        if ((hasPlayed.current || event.type === 'stalled')
            && event.currentTarget.readyState < event.currentTarget.HAVE_FUTURE_DATA) {
            setPlayback(status => ['loading', 'playing'].includes(status) ? 'buffering' : status);
        }
    }

    async function fullscreen() {
        try {
            if (document.fullscreenElement === frame.current) await document.exitFullscreen();
            else if (frame.current?.requestFullscreen) await frame.current.requestFullscreen();
            else video.current.webkitEnterFullscreen();
            setFullscreenError(false);
        } catch {
            setFullscreenError(true);
        }
    }

    return <div className="space-y-2">
        <div ref={frame} className="relative grid aspect-video place-items-center overflow-hidden rounded-lg bg-slate-950">
            <video ref={video} src={source} muted autoPlay loop playsInline preload="metadata" disablePictureInPicture disableRemotePlayback
                className="h-full w-full object-contain" aria-label="Video simulasi CCTV"
                onWaiting={waitForData} onStalled={waitForData}
                onPlaying={() => { hasPlayed.current = true; setPlayback('playing'); }}
                onRateChange={(event) => { if (event.currentTarget.playbackRate !== 1) event.currentTarget.playbackRate = 1; }}
                onError={event => setPlayback(event.currentTarget.error?.code === 4 ? 'unsupported' : 'failed')} />
            {playback !== 'playing' && <p className="absolute max-w-[90%] rounded bg-slate-950/90 px-3 py-2 text-center text-sm text-white"
                role="status">{playbackLabels[playback]}</p>}
        </div>
        {playback === 'playing' && <p className="text-sm text-ui-text-secondary" role="status">{playbackLabels.playing}</p>}
        <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={fullscreen} disabled={mediaError}>Layar penuh</Button>
            {playback === 'paused' && <Button type="button" variant="secondary"
                onClick={() => video.current?.play()?.catch(error => {
                    if (error.name !== 'AbortError' && error.name !== 'NotAllowedError') setPlayback('failed');
                })}>Mulai video</Button>}
            {(mediaError || playback === 'buffering') && <Button type="button" variant="secondary" onClick={onRetry}>Coba lagi</Button>}
        </div>
        {fullscreenError && <p role="status" className="text-sm text-ui-text-secondary">Layar penuh tidak tersedia di browser ini.</p>}
    </div>;
}
