import { Head, Link, router, useForm } from '@inertiajs/react';
import { useEffect, useRef } from 'react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import CameraStatusAction from '../../../components/CameraStatusAction';
import CameraArchiveAction from '../../../components/CameraArchiveAction';
import CameraDeleteAction from '../../../components/CameraDeleteAction';
import CameraVideoInput, { cameraUploadLimit, cameraVideoError } from '../../../components/CameraVideoInput';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import CameraSimulationPlayer from '../../../components/Monitoring/CameraSimulationPlayer';
import StatusBadge from '../../../components/ui/StatusBadge';
import { cameraSources } from '../../../utils/cameraSources';

const uploadStates = { uploaded: 'Dalam antrean', processing: 'Sedang diperiksa dan dikonversi', ready: 'Siap untuk CCTV dan AI', failed: 'Klip gagal diproses. Periksa format, durasi, dan konfigurasi FFmpeg, lalu unggah kembali.' };

export default function Show({ camera, simulation, upload_limit_bytes: limit = cameraUploadLimit, video_normalization: normalizeVideo }) {
    const videoInput = useRef(null);
    const upload = useForm({ video: null });
    const previewPath = `/admin/cameras/${camera.id}/simulation/preview`;
    const converting = ['uploaded', 'processing'].includes(camera.video_upload_status);

    useEffect(() => {
        if (!converting) return;
        const timer = setInterval(() => {
            if (!document.hidden) router.reload({ only: ['camera', 'simulation'], preserveErrors: true });
        }, 3000);
        return () => clearInterval(timer);
    }, [converting]);

    function submitVideo(event) {
        event.preventDefault();
        if (!upload.data.video || cameraVideoError(upload.data.video, limit, normalizeVideo)) return;
        upload.transform(({ video }) => ({ video, version: camera.version }));
        upload.post(`/admin/cameras/${camera.id}/simulation`, {
            forceFormData: true,
            preserveScroll: true,
            onSuccess: () => {
                upload.reset('video');
                if (videoInput.current) videoInput.current.value = '';
            },
        });
    }

    const status = <StatusBadge className="ui-camera-status" tone={camera.is_active ? 'positive' : 'neutral'}>{camera.is_archived ? 'Diarsipkan' : camera.is_active ? 'Aktif' : 'Nonaktif'}</StatusBadge>;
    const videoPanel = camera.is_active ? <p>Nonaktifkan kamera sebelum mengganti klip.</p>
        : camera.detections_count > 0 && camera.source_type !== 'uploaded_video'
            ? <p>Jenis sumber kamera dengan riwayat deteksi tidak dapat diubah.</p>
            : <form onSubmit={submitVideo} className="ui-camera-preview__upload">
                <CameraVideoInput form={upload} limit={limit} inputRef={videoInput} normalize={normalizeVideo} />
                {upload.errors.version && <p role="alert">{upload.errors.version}</p>}
                <button className="ui-button ui-button--primary" type="submit"
                    disabled={!upload.data.video || upload.processing || Boolean(cameraVideoError(upload.data.video, limit, normalizeVideo))}>
                    {!upload.processing && <NavigationIcon name="video" />}{upload.processing ? 'Mengunggah…' : 'Simpan klip'}
                </button>
            </form>;

    return <ManagementLayout brandTheme className="ui-cameras-page">
        <Head title="Detail kamera · Silansia" />
        <ManagementPageHeader><div className="ui-management-actions">
            <div className="ui-camera-banner-title"><h1 className="ui-management-title">{camera.name}</h1>{status}</div>
            <div className="ui-camera-banner-actions">
                <Link href="/admin/cameras" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Daftar kamera</Link>
                {!camera.is_archived && <>
                    <Link href={`/admin/cameras/${camera.id}/edit`} className="ui-button ui-button--primary"><NavigationIcon name="edit" />Edit konfigurasi</Link>
                    {!converting && <CameraStatusAction camera={camera} />}
                    <CameraArchiveAction camera={camera} />
                    {camera.deletion_block_reason === null && <CameraDeleteAction camera={camera} />}
                </>}
            </div>
        </div></ManagementPageHeader>
        <section className="ui-camera-card">
            <div className="ui-camera-info-heading">
                <span className="ui-camera-heading-icon"><NavigationIcon name="video" /></span>
                <div><h2>Informasi kamera</h2><p>Konfigurasi ruang, sumber video, dan kebijakan akses simulasi.</p></div>
                <Link href={`/admin/rooms/${camera.room.id}`} className="ui-button ui-button--secondary">Detail kamar <span aria-hidden="true">→</span></Link>
            </div>
            <div className="ui-camera-layout">
                <dl className="ui-camera-facts">
                    <div><dt>Kamar</dt><dd>{camera.room.code} · {camera.room.name}</dd><dd className="ui-camera-fact-note">{camera.room.is_active ? 'Kamar aktif' : 'Kamar nonaktif. Asosiasi tetap tersimpan.'}</dd></div>
                    <div><dt>Kelas</dt><dd>{camera.room.service_class.name}</dd><dd className="ui-camera-fact-note">Mengikuti hak akses kelas kamar</dd></div>
                    <div><dt>Jenis sumber</dt><dd>{cameraSources[camera.source_type]?.label ?? 'Jenis sumber tidak dikenali'}</dd></div>
                    <div><dt>Status administrasi</dt><dd>{status}</dd></div>
                    <div><dt>Sumber privat</dt><dd>{camera.has_source_reference ? 'Sudah diatur · nilai disembunyikan' : camera.source_type === 'webcam' ? 'Tidak diperlukan untuk webcam' : 'Belum diatur'}</dd></div>
                    <div><dt>Deteksi historis tertaut</dt><dd>{camera.detections_count}</dd></div>
                </dl>
                <div className="ui-camera-aside">
                    <div className="ui-camera-note ui-camera-note--warning"><NavigationIcon name="info" /><p>{camera.is_archived ? 'Riwayat kamera arsip tetap tersimpan. Kamar dapat digunakan untuk kamera pengganti.' : 'Status aktif menentukan apakah klip CCTV dapat ditayangkan kepada penonton yang berhak.'}</p></div>
                    <section className="ui-camera-access">
                        <h3>Riwayat dan hak akses simulasi</h3>
                        {!camera.is_archived && camera.has_operating_history && <p>Kamera memiliki riwayat periode operasi yang diperlukan untuk penelusuran dan penerimaan deteksi AI.</p>}
                        {!camera.is_archived && camera.deletion_block_reason && !camera.has_operating_history && <p>{camera.deletion_block_reason}</p>}
                        <p>Akses simulasi untuk Keluarga mengikuti manfaat VIP dan hak akses lansia. Petugas dapat memantau kamera dari seluruh kelas.</p>
                    </section>
                </div>
            </div>
        </section>
        {!camera.is_archived && <section className="ui-camera-card" aria-labelledby="camera-simulation">
            {camera.video_upload_status && <p role="status" className="ui-camera-note">{uploadStates[camera.video_upload_status]}</p>}
            <CameraSimulationPlayer key={camera.version} mediaPath={previewPath} previewPanel={videoPanel}
                simulation={{ ...simulation, name: camera.name, room: camera.room,
                    status: simulation?.status ?? (camera.is_active ? 'unavailable' : 'inactive'),
                    media_path: simulation?.media_path === previewPath ? previewPath : null }} />
        </section>}
    </ManagementLayout>;
}
