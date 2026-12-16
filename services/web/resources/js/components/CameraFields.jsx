import CameraRoomSelector from './CameraRoomSelector';
import CameraVideoInput from './CameraVideoInput';
import FormField from './FormField';
import { ManagementControl } from './Management/ManagementForm';
import NavigationIcon from './navigation/NavigationIcon';
import { cameraSourceLabels, cameraSources } from '../utils/cameraSources';

export default function CameraFields({ form, camera = null, uploadLimit, onRoomSelected, normalizeVideo }) {
    const sourceLocked = Boolean(camera?.is_active);
    const typeLocked = sourceLocked || Boolean(camera?.detections_count);
    const changingRoom = Boolean(camera && form.data.room_id !== camera.room.id);
    return <>
        <FormField id="name" label="Nama kamera" required maxLength={255} placeholder={camera ? undefined : 'Contoh Kamera Kamar VIP'} value={form.data.name} onChange={(event) => form.setData('name', event.target.value)} error={form.errors.name} />
        <CameraRoomSelector value={form.data.room_id} current={camera?.room} locked={Boolean(camera && (camera.is_active || camera.detections_count > 0))} onChange={(value, room) => {
            form.setData({ ...form.data, room_id: value, ...(camera ? { confirm_reassignment: false } : {}) });
            onRoomSelected?.(room);
        }} error={form.errors.room_id} />
        {changingRoom && <label className="ui-management-choice ui-camera-confirm"><ManagementControl field="confirm_reassignment" type="checkbox" required checked={form.data.confirm_reassignment} onChange={(event) => form.setData('confirm_reassignment', event.target.checked)} /><span>Saya mengonfirmasi pemindahan kamera nonaktif tanpa riwayat ke kamar tujuan.</span></label>}
        {camera ? <div className="ui-camera-source-fields">
            <div className="ui-field-group">
                <label htmlFor="source_type" className="ui-field-label">Jenis sumber</label>
                <ManagementControl field="source_type" as="select" id="source_type" aria-describedby={typeLocked ? 'source-type-help' : undefined} disabled={typeLocked} value={form.data.source_type}
                    onChange={(event) => form.setData({ ...form.data, source_type: event.target.value, source_reference: '', source_action: event.target.value === 'webcam' ? 'clear' : 'replace' })}>
                    {Object.entries(cameraSources).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
                </ManagementControl>
                {typeLocked && <p id="source-type-help" className="ui-field-hint">Jenis sumber dipertahankan selama kamera aktif atau sudah memiliki deteksi.</p>}
            </div>
            <div className="ui-field-group">
                <label htmlFor="source_action" className="ui-field-label">Tindakan sumber privat</label>
                <ManagementControl field="source_action" as="select" id="source_action" aria-describedby="source-action-help" disabled={sourceLocked} value={form.data.source_action}
                    onChange={(event) => form.setData({ ...form.data, source_action: event.target.value, source_reference: '' })}>
                    <option value="keep">{cameraSourceLabels.keep}</option>
                    {form.data.source_type !== 'webcam' && <option value="replace">{cameraSourceLabels.replace}</option>}
                    <option value="clear">{cameraSourceLabels.clear}</option>
                </ManagementControl>
                <p id="source-action-help" className="ui-field-hint">Nonaktifkan kamera sebelum mengganti atau mengosongkan sumber.</p>
            </div>
        </div> : <fieldset className="ui-camera-source-options">
            <legend className="ui-field-label">Jenis sumber</legend>
            <div>
                {Object.entries(cameraSources).map(([type, { label, icon }]) => <label key={type} className="ui-camera-source-choice">
                    <ManagementControl field="source_type" type="radio" value={type} checked={form.data.source_type === type}
                        onChange={() => form.setData({ ...form.data, source_type: type, source_reference: '', video: null })} />
                    <span><NavigationIcon name={icon} />{label}</span>
                </label>)}
            </div>
        </fieldset>}
        {!camera && form.data.source_type === 'uploaded_video' && <CameraVideoInput form={form} limit={uploadLimit} normalize={normalizeVideo} preview />}
        {((!camera && form.data.source_type === 'rtsp') || (camera && form.data.source_type !== 'webcam' && form.data.source_action === 'replace')) && <FormField id="source_reference" label={form.data.source_type === 'rtsp' ? 'URL sumber privat baru' : 'Referensi berkas privat baru'} type="password" autoComplete="new-password" spellCheck={false} maxLength={4096} value={form.data.source_reference} onChange={(event) => form.setData('source_reference', event.target.value)} error={form.errors.source_reference} hint={form.data.source_type === 'rtsp' ? 'Hanya rtsp/rtsps. Disimpan terenkripsi tanpa koneksi atau uji jaringan. Boleh kosong saat pendaftaran nonaktif.' : 'Gunakan path relatif pada penyimpanan privat. Untuk mengunggah berkas baru, buka detail kamera.'} />}
        {form.data.source_type === 'webcam' && <p className="ui-camera-note">Webcam tidak menggunakan referensi sumber. Izin kamera diminta saat pengguna menyalakan webcam di halaman pemantauan.</p>}
    </>;
}
