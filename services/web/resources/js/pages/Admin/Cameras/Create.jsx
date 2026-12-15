import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import CameraFields from '../../../components/CameraFields';
import { cameraUploadLimit, cameraVideoError } from '../../../components/CameraVideoInput';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import { cameraSources } from '../../../utils/cameraSources';

export default function Create({ upload_limit_bytes: limit = cameraUploadLimit, video_normalization: normalizeVideo }) {
    const form = useForm({ room_id: '', name: '', source_type: 'webcam', source_reference: '', confirm_create: false, video: null });
    const uploadedVideo = form.data.source_type === 'uploaded_video';
    const videoInvalid = uploadedVideo && (!form.data.video || cameraVideoError(form.data.video, limit, normalizeVideo));

    function save(event) {
        event.preventDefault();
        if (videoInvalid) return;
        form.transform(({ video, source_reference, ...fields }) => ({
            ...fields,
            ...(uploadedVideo ? { video } : {}),
            ...(fields.source_type === 'rtsp' ? { source_reference } : {}),
        }));
        form.post('/admin/cameras', {
            forceFormData: uploadedVideo,
            onError: () => form.reset('source_reference'),
            onSuccess: () => form.reset('source_reference', 'video'),
        });
    }
    return <ManagementLayout brandTheme className="ui-cameras-page">
        <Head title="Daftarkan kamera · Silansia" />
        <ManagementPageHeader><div className="ui-management-actions">
            <div><h1 className="ui-management-title">Daftarkan kamera</h1><p>Kamera baru nonaktif. Pilih kamar aktif yang belum memiliki kamera.</p></div>
            <Link href="/admin/cameras" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Daftar kamera</Link>
        </div></ManagementPageHeader>
        <div className="ui-camera-layout">
            <ManagementForm label="Daftarkan kamera" kind="editor" form={form} onSubmit={save}>
                <CameraFields form={form} uploadLimit={limit} normalizeVideo={normalizeVideo} />
                <label className="ui-management-choice ui-camera-confirm">
                    <ManagementControl field="confirm_create" type="checkbox" required checked={form.data.confirm_create} onChange={(event) => form.setData('confirm_create', event.target.checked)} />
                    <span>Saya mengonfirmasi pendaftaran kamera nonaktif. Aktivasi dilakukan melalui tindakan terpisah.</span>
                </label>
                <div className="ui-camera-form-actions">
                    <Button processing={form.processing} variant="primary" type="submit" disabled={!form.data.room_id || Boolean(videoInvalid)}>{!form.processing && <NavigationIcon name="camera" />}{form.processing ? 'Menyimpan…' : 'Daftarkan kamera'}</Button>
                    <Link href="/admin/cameras" className="ui-button ui-button--secondary">Batal</Link>
                </div>
            </ManagementForm>
            <aside className="ui-camera-aside">
                <section className="ui-camera-card">
                    <h2 className="ui-camera-card-title"><span className="ui-camera-heading-icon"><NavigationIcon name="video" /></span>3 jenis sumber kamera</h2>
                    <ol className="ui-camera-source-guide">
                        {Object.entries(cameraSources).map(([type, { label, description }], index) => <li key={type}><h3>{index + 1}. {label}</h3><p>{description}</p></li>)}
                    </ol>
                </section>
                <section className="ui-camera-card ui-camera-card--notice">
                    <span className="ui-camera-heading-icon ui-camera-heading-icon--warm"><NavigationIcon name="info" /></span>
                    <div><h2>Status awal nonaktif</h2><p>Periksa lokasi kamar dan sumber kamera sebelum mengaktifkannya.</p></div>
                </section>
            </aside>
        </div>
    </ManagementLayout>;
}
