import { useCallback, useEffect, useRef, useState } from 'react';
import Button from '../ui/Button';
import StatusBadge from '../ui/StatusBadge';

const endpoint = '/admin/ai-monitoring';
const states = {
    offline: 'Offline', idle: 'Siaga', queued: 'Menunggu worker', downloading: 'Mengunduh video',
    starting: 'Menyiapkan sumber', loading_models: 'Memuat model',
    warming_up: 'Pemanasan model', running: 'Berjalan', stopping: 'Menghentikan', completed: 'Selesai', cancelled: 'Dibatalkan', error: 'Galat',
};
const videoStates = { ready: 'Siap', uploaded: 'Dalam antrean', processing: 'Diproses', failed: 'Gagal', unprepared: 'Perlu unggah klip' };
const captureStates = { idle: 'Siaga', starting: 'Membuka klip', running: 'Memutar klip', stopped: 'Berhenti', completed: 'Selesai', failed: 'Gagal' };
const errors = {
    resource_preflight: 'Sensor, suhu, atau memori GPU belum memenuhi syarat. Periksa status sebelum mencoba lagi.',
    artifact_unavailable: 'Klip privat tidak dapat diverifikasi. Buka detail kamera dan periksa klipnya.',
    artifact_duration_unverified: 'Durasi klip belum terverifikasi. Periksa FFprobe dan batas 180 detik.',
    runtime_deadline: 'Sesi dihentikan setelah mencapai batas waktu pengawasan.',
    thermal_stop: 'Monitoring dihentikan oleh proteksi suhu GPU.',
    thermal_sensor_unavailable: 'Monitoring dihentikan karena sensor suhu tidak tersedia.',
    runtime_config_invalid: 'Mapping atau kredensial Gateway lokal belum valid. Periksa profil pameran.',
    shutdown_unverified: 'AI Service belum mengonfirmasi pelepasan resource.',
    artifact_cleanup_failed: 'Salinan kerja klip belum dapat dibersihkan.',
    runtime_start_failed: 'Monitoring berhenti karena proses inferensi gagal. Periksa status GPU dan model lokal.',
    remote_command_expired: 'Perintah monitoring kedaluwarsa. Periksa koneksi worker sebelum mencoba kembali.',
};
const gaitReasons = {
    gait_validation_pending: 'Kelas hasil model belum lolos validasi gerak berjalan.',
    gait_source_not_authorized: 'Sumber yang dipilih belum memiliki izin pengiriman Gait.',
    gait_disabled: 'Pengiriman Gait belum diaktifkan untuk profil lokal.',
};

async function send(action, data, signal) {
    const headers = { Accept: 'application/json' };
    if (action) {
        const cookie = document.cookie.split('; ').find((item) => item.startsWith('XSRF-TOKEN='));
        if (!cookie) throw new Error('Sesi Admin perlu dimuat ulang.');
        headers['X-XSRF-TOKEN'] = decodeURIComponent(cookie.slice('XSRF-TOKEN='.length));
        headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(endpoint + (action ? `/${action}` : ''), {
        method: action ? 'POST' : 'GET', headers, signal, cache: 'no-store', redirect: 'error',
        ...(action ? { body: JSON.stringify(data) } : {}),
    });
    if ([401, 403, 419].includes(response.status)) throw new Error('Akses Admin perlu diperbarui.');
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Status AI Service belum dapat dibaca.');
    const result = await response.json();
    if (!response.ok || !result.runtime) {
        throw new Error(result.errors?.camera_ids?.[0] ?? result.errors?.profile?.[0] ?? 'Permintaan monitoring belum dapat dikonfirmasi.');
    }
    return result;
}

export default function AiMonitoringPanel() {
    const [runtime, setRuntime] = useState({ state: 'offline', sources: [] });
    const [cameras, setCameras] = useState([]);
    const [selected, setSelected] = useState([]);
    const [profile, setProfile] = useState('balanced');
    const [working, setWorking] = useState(false);
    const [message, setMessage] = useState('');
    const limit = runtime.remote ? 1 : 2;
    const request = useRef(null);

    const refresh = useCallback(async (action, data) => {
        if (request.current && !action) return;
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        if (action) {
            setWorking(true);
            setMessage('');
        }
        const timeout = setTimeout(() => controller.abort(), 6500);
        try {
            const result = await send(action, data, controller.signal);
            setRuntime(result.runtime);
            if (result.cameras) setCameras(result.cameras);
            if (result.runtime.error === 'runtime_config_invalid') setMessage(errors.runtime_config_invalid);
        } catch (error) {
            if (!controller.signal.aborted || request.current === controller) {
                if (!action) setRuntime((previous) => ({ ...previous, state: 'offline' }));
                if (action) setMessage(error.name === 'AbortError' ? 'Respons belum diterima. Periksa status AI Service.' : error.message);
            }
        } finally {
            clearTimeout(timeout);
            if (request.current === controller) {
                request.current = null;
                if (action) setWorking(false);
            }
        }
    }, []);

    useEffect(() => {
        refresh();
        const timer = setInterval(() => { if (!document.hidden) refresh(); }, 3000);
        const visible = () => { if (!document.hidden) refresh(); };
        document.addEventListener('visibilitychange', visible);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', visible);
            const pending = request.current;
            request.current = null;
            pending?.abort();
        };
    }, [refresh]);

    const eligible = cameras.filter((camera) => camera.active && camera.video === 'ready');
    const chosen = selected.filter((id) => eligible.some((camera) => camera.id === id));
    return <section className="ui-camera-card space-y-4" aria-labelledby="ai-monitoring-title">
        <div className="ui-management-actions">
            <div><h2 id="ai-monitoring-title">Monitoring AI · Simulasi</h2>
                <p>Maksimal {limit} kamera. Tiap video berhenti di akhir klip atau pada batas {runtime.playback_limit_seconds ?? 15} detik.</p>
            </div>
            <StatusBadge tone={runtime.state === 'running' ? 'positive' : 'neutral'}>{states[runtime.state] ?? 'Memeriksa'}</StatusBadge>
        </div>
        <dl className="ui-camera-facts">
            {runtime.remote && <div><dt>Worker AI</dt><dd>{runtime.worker_online ? 'Online' : 'Offline'}{runtime.last_heartbeat && ` · Heartbeat ${new Intl.DateTimeFormat('id-ID', { timeStyle: 'medium', timeZone: 'Asia/Jakarta' }).format(new Date(runtime.last_heartbeat))} WIB`}</dd></div>}
            {runtime.compute === 'vps_cpu'
                ? <div><dt>Komputasi</dt><dd>CPU VPS · FP32</dd></div>
                : <div><dt>GPU lokal</dt><dd>{runtime.gpu_available ? `Terdeteksi${runtime.temperature == null ? '' : ` · ${runtime.temperature} °C`}` : runtime.gpu_available === false ? 'Belum terdeteksi' : 'Belum diperiksa'}</dd></div>}
            <div><dt>Fall Detection</dt><dd>{runtime.fall_inference_active ? 'Inferensi aktif' : 'Siaga'}</dd></div>
            <div><dt>Gait Analysis</dt><dd>{runtime.gait_inference_active ? 'Inferensi aktif' : runtime.gait_inference_enabled === false ? 'Fall diprioritaskan' : 'Siaga'}</dd></div>
            <div><dt>Pengiriman Gait</dt><dd>{runtime.gait_delivery ? 'Aktif untuk sumber berizin' : gaitReasons[runtime.gait_delivery_reason] ?? 'Pengiriman belum aktif.'}</dd></div>
        </dl>
        {['starting', 'loading_models', 'warming_up'].includes(runtime.state) && <p role="status">Model sedang disiapkan. Pemanasan dapat berlangsung sekitar 30 detik.</p>}
        {runtime.remote && runtime.state === 'offline' && <p role="status">{runtime.compute === 'vps_cpu' ? 'Layanan AI VPS belum tersedia.' : 'Worker AI laptop belum tersedia.'} CCTV tetap dapat digunakan.</p>}
        {message && <p role="alert">{message}</p>}
        {runtime.error && runtime.error !== 'runtime_config_invalid' && <p role="alert">
            {runtime.compute === 'vps_cpu' && runtime.error === 'resource_preflight'
                ? 'RAM tersedia pada VPS belum memenuhi batas aman untuk inferensi.'
                : errors[runtime.error] ?? errors.runtime_start_failed}
        </p>}
        {!runtime.remote && <label className="ui-field-label block">
            Profil inferensi
            <select className="ui-input mt-2" value={profile} disabled={working || runtime.busy}
                onChange={(event) => setProfile(event.target.value)}>
                <option value="balanced">Balanced</option>
                <option value="eco">Eco</option>
            </select>
        </label>}
        <fieldset disabled={working || runtime.busy} className="space-y-2">
            <legend className="ui-field-label">Pilih kamera untuk monitoring</legend>
            {cameras.length === 0 && <p>Belum ada kamera yang dipetakan ke profil Gateway.</p>}
            {cameras.map((camera) => <label key={camera.id} className="ui-management-choice">
                <input type="checkbox" checked={chosen.includes(camera.id)} disabled={!eligible.includes(camera) || (chosen.length === limit && !chosen.includes(camera.id))}
                    onChange={(event) => setSelected(event.target.checked ? [...chosen, camera.id] : chosen.filter((id) => id !== camera.id))} />
                <span>{camera.name} · {camera.active ? 'Aktif' : 'Nonaktif'} · {videoStates[camera.video] ?? 'Periksa klip'}</span>
            </label>)}
        </fieldset>
        {runtime.sources?.length > 0 && <div className="ui-camera-facts">
            {runtime.sources.map((source) => <div key={source.camera_id}>
                <h3>{cameras.find((camera) => camera.id === source.camera_id)?.name ?? 'Kamera terpilih'}</h3>
                <p>{captureStates[source.capture] ?? 'Menyiapkan'} · {source.frames} frame{source.duration_seconds != null && ` · Klip ${Math.round(source.duration_seconds * 10) / 10} dtk`}</p>
                <p>Fall {source.fall} inferensi · {source.fall_candidates ?? 0} kandidat · {source.delivered - (source.gait_delivered ?? 0)} diterima Laravel</p>
                <p>Gait {source.gait} inferensi · {source.gait_raw_detections ?? 0} deteksi mentah · {source.gait_candidates ?? 0} kandidat berjalan</p>
                <p>{source.gait_delivered ?? 0} observasi Gait diterima Laravel{source.last_gait_delivery_age != null && ` · Terakhir ${Math.floor(source.last_gait_delivery_age)} dtk lalu`}</p>
                {source.delivery_error && <p role="status">Pengiriman belum tuntas. Periksa koneksi dan mapping Gateway.</p>}
            </div>)}
        </div>}
        <div className="ui-camera-form-actions">
            <Button variant="primary" type="button" disabled={!chosen.length || working || runtime.busy || runtime.state === 'offline'}
                onClick={() => refresh('start', { camera_ids: chosen, ...(runtime.remote ? {} : { profile }) })}>{runtime.state === 'completed' ? 'Mulai ulang simulasi' : 'Mulai monitoring'}</Button>
            <Button variant="secondary" type="button" disabled={working || !runtime.busy || runtime.state === 'stopping'} onClick={() => refresh('stop', {})}>Hentikan monitoring</Button>
            <Button variant="secondary" type="button" disabled={working} onClick={() => refresh()}>Muat ulang status</Button>
        </div>
    </section>;
}
