import { useEffect, useId, useRef, useState } from 'react';
import Button from '../ui/Button';
import StatusBadge from '../ui/StatusBadge';

const labels = {
    active: ['positive', 'Aktif'],
    inactive: ['neutral', 'Nonaktif'],
    unavailable: ['warning', 'Sumber belum tersedia'],
};

export default function CameraSimulationPlayer({ simulation, refreshPath, mediaPath, family = false }) {
    const [current, setCurrent] = useState(simulation);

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
                    setCurrent(updated?.kind === 'simulation_mp4' && (!updated.media_path || updated.media_path === mediaPath)
                        ? updated : { status: 'unavailable' });
                }
            } catch {
                if (!request.signal.aborted) setCurrent({ status: 'unavailable' });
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
    const [tone, label] = labels[status] ?? ['neutral', 'Memeriksa sumber'];
    return <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
            <strong>Simulasi CCTV</strong>
            <StatusBadge tone={tone}>{label}</StatusBadge>
        </div>
        {name && <p className="text-sm text-ui-text-secondary">{name}{room ? ` · ${room.code} · ${room.name}` : ''}</p>}
        {source && <Clip key={`${source}:${startedAt}`} source={source} startedAt={startedAt} asOf={current.as_of} />}
    </div>;
}

function Clip({ source, startedAt, asOf }) {
    const id = useId();
    const video = useRef(null);
    const frame = useRef(null);
    const clock = useRef(null);
    const [playError, setPlayError] = useState(false);
    const [mediaError, setMediaError] = useState(false);
    const [fullscreenError, setFullscreenError] = useState(false);

    function sync() {
        const player = video.current;
        const knownClock = clock.current;
        const duration = player?.duration;
        if (!knownClock || !Number.isFinite(duration) || duration <= 0) return;
        const elapsed = knownClock.elapsed + (performance.now() - knownClock.receivedAt) / 1000;
        const desired = Math.max(0, elapsed) % duration;
        const difference = Math.abs(player.currentTime - desired);
        if (Math.min(difference, duration - difference) > Math.min(1, duration / 4)) player.currentTime = desired;
    }

    useEffect(() => {
        const start = Date.parse(startedAt);
        const observed = Date.parse(asOf);
        clock.current = Number.isFinite(start) && Number.isFinite(observed)
            ? { elapsed: (observed - start) / 1000, receivedAt: performance.now() }
            : null;
        sync();
    }, [asOf, startedAt]);

    useEffect(() => {
        const player = video.current;
        player.muted = true;
        player.play()?.catch(() => setPlayError(true));
        const timer = window.setInterval(sync, 10000);
        return () => {
            window.clearInterval(timer);
            player.pause();
        };
    }, []);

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
        <div ref={frame} className="grid aspect-video place-items-center overflow-hidden rounded-lg bg-slate-950">
            <video ref={video} src={source} muted autoPlay loop playsInline disablePictureInPicture disableRemotePlayback
                className="h-full w-full object-contain" aria-label="Video simulasi CCTV"
                onLoadedMetadata={sync} onPlaying={() => setPlayError(false)}
                onRateChange={(event) => { if (event.currentTarget.playbackRate !== 1) event.currentTarget.playbackRate = 1; }}
                onError={() => setMediaError(true)} />
        </div>
        <Button type="button" variant="secondary" onClick={fullscreen} disabled={mediaError}>Layar penuh</Button>
        {playError && !mediaError && <Button type="button" variant="secondary"
            onClick={() => video.current?.play()?.catch(() => setPlayError(true))}>Mulai video</Button>}
        {mediaError && <p id={id} role="status" className="text-sm text-ui-text-secondary">Video tidak dapat diputar. Muat ulang halaman atau hubungi Admin.</p>}
        {fullscreenError && <p role="status" className="text-sm text-ui-text-secondary">Layar penuh tidak tersedia di browser ini.</p>}
    </div>;
}
