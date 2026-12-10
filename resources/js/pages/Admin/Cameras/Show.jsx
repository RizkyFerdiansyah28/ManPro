import { Head, Link, useForm } from '@inertiajs/react';
import { useRef } from 'react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import CameraStatusAction from '../../../components/CameraStatusAction';
import CameraArchiveAction from '../../../components/CameraArchiveAction';
import CameraDeleteAction from '../../../components/CameraDeleteAction';
import CameraVideoInput, { cameraUploadLimit, cameraVideoError } from '../../../components/CameraVideoInput';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import CameraSimulationPlayer from '../../../components/Monitoring/CameraSimulationPlayer';
import StatusBadge from '../../../components/ui/StatusBadge';

const types = { webcam: 'Webcam browser', uploaded_video: 'Berkas video privat', rtsp: 'Referensi RTSP' };
export default function Show({ camera, simulation, upload_limit_bytes: limit = cameraUploadLimit }) {
    const videoInput = useRef(null);
    const upload = useForm({ video: null });
    const previewPath = `/admin/cameras/${camera.id}/simulation/preview`;

    function submitVideo(event) {
        event.preventDefault();
        if (!upload.data.video || cameraVideoError(upload.data.video, limit)) return;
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

    return <ManagementLayout>
        <Head title="Detail kamera · Silansia" />
        <ManagementPageHeader><Link href="/admin/cameras" className="ui-management-link">← Daftar kamera</Link>
        <h1 className="ui-management-title">{camera.name}</h1></ManagementPageHeader>
        <section className="ui-management-panel">
            <h2 className="ui-management-section-title">Informasi kamera</h2>
            <dl className="ui-management-facts"><div><dt className="ui-management-facts__label">Kamar</dt><dd className="ui-management-facts__value">{camera.room.code} · {camera.room.name}</dd><dd className="ui-management-facts__value">{camera.room.is_active ? 'Kamar aktif' : 'Kamar nonaktif; asosiasi dipertahankan'}</dd></div><div><dt className="ui-management-facts__label">Kelas</dt><dd className="ui-management-facts__value">{camera.room.service_class.name}</dd></div><div><dt className="ui-management-facts__label">Jenis sumber</dt><dd className="ui-management-facts__value">{types[camera.source_type] ?? 'Jenis sumber tidak dikenali'}</dd></div><div><dt className="ui-management-facts__label">Status administrasi</dt><dd className="ui-management-facts__value"><StatusBadge tone={camera.is_active ? 'positive' : 'neutral'}>{camera.is_archived ? 'Diarsipkan' : camera.is_active ? 'Aktif' : 'Nonaktif'}</StatusBadge></dd></div><div><dt className="ui-management-facts__label">Sumber privat</dt><dd className="ui-management-facts__value">{camera.has_source_reference ? 'Sudah diatur · nilai disembunyikan' : camera.source_type === 'webcam' ? 'Tidak diperlukan untuk webcam' : 'Belum diatur'}</dd></div><div><dt className="ui-management-facts__label">Deteksi historis tertaut</dt><dd className="ui-management-facts__value">{camera.detections_count}</dd></div></dl>
            {camera.is_archived ? <p className="ui-management-note">Riwayat kamera arsip tetap tersimpan. Kamar dapat digunakan untuk kamera pengganti.</p> : <>
                <p className="ui-management-note">Status aktif menentukan apakah klip CCTV dapat ditayangkan kepada penonton yang berhak.</p>
                <div className="ui-management-actions">
                    <Link href={`/admin/cameras/${camera.id}/edit`} className="ui-button ui-button--primary">Edit konfigurasi</Link>
                    <CameraStatusAction camera={camera} />
                    <CameraArchiveAction camera={camera} />
                </div>
                <CameraDeleteAction camera={camera} />
            </>}
            <Link href={`/admin/rooms/${camera.room.id}`} className="ui-management-link">Detail kamar →</Link>
            <p className="text-xs leading-6 text-ui-text-secondary">Akses simulasi untuk Keluarga mengikuti manfaat VIP dan hak akses pilihannya. Petugas dapat memantau kamera dari seluruh kelas.</p>
        </section>
        {!camera.is_archived && <section className="ui-management-panel" aria-labelledby="camera-simulation">
            <h2 id="camera-simulation" className="ui-management-section-title">Sumber simulasi CCTV</h2>
            {simulation && <CameraSimulationPlayer key={camera.version} mediaPath={previewPath}
                simulation={{ ...simulation, media_path: simulation.media_path === previewPath ? previewPath : null }} />}
            {camera.is_active ? <p className="ui-management-note">Nonaktifkan kamera sebelum mengganti klip.</p> :
                camera.detections_count > 0 && camera.source_type !== 'uploaded_video'
                    ? <p className="ui-management-note">Jenis sumber kamera dengan riwayat deteksi tidak dapat diubah.</p>
                    : <form onSubmit={submitVideo} className="space-y-3">
                        <CameraVideoInput form={upload} limit={limit} inputRef={videoInput} />
                        {upload.errors.version && <p role="alert">{upload.errors.version}</p>}
                        <button className="ui-button ui-button--primary" type="submit"
                            disabled={!upload.data.video || upload.processing || Boolean(cameraVideoError(upload.data.video, limit))}>
                            {upload.processing ? 'Mengunggah…' : 'Simpan klip'}
                        </button>
                    </form>}
        </section>}
    </ManagementLayout>;
}
