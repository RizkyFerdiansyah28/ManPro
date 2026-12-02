import CameraRoomSelector from './CameraRoomSelector';
import CameraVideoInput from './CameraVideoInput';
import FormField from './FormField';
import { ManagementControl } from './Management/ManagementForm';

export default function CameraFields({ form, camera = null, uploadLimit }) {
    const sourceLocked = Boolean(camera?.is_active);
    const typeLocked = sourceLocked || Boolean(camera?.detections_count);
    const changingRoom = Boolean(camera && form.data.room_id !== camera.room.id);
    return <>
        <FormField id="name" label="Nama kamera" required maxLength={255} value={form.data.name} onChange={(event) => form.setData('name', event.target.value)} error={form.errors.name} />
        <CameraRoomSelector value={form.data.room_id} current={camera?.room} locked={Boolean(camera && (camera.is_active || camera.detections_count > 0))} onChange={(value) => form.setData({ ...form.data, room_id: value, ...(camera ? { confirm_reassignment: false } : {}) })} error={form.errors.room_id} />
        {changingRoom && <label className="ui-management-choice"><ManagementControl field="confirm_reassignment" type="checkbox" required checked={form.data.confirm_reassignment} onChange={(event) => form.setData('confirm_reassignment', event.target.checked)} /><span>Saya mengonfirmasi pemindahan kamera nonaktif tanpa riwayat ke kamar tujuan.</span></label>}
        <div className="space-y-2"><label htmlFor="source_type" className="ui-field-label">Jenis sumber</label><ManagementControl field="source_type" as="select" id="source_type" aria-describedby={typeLocked ? 'source-type-help' : undefined} disabled={typeLocked} value={form.data.source_type} onChange={(event) => form.setData({ ...form.data, source_type: event.target.value, source_reference: '', ...(camera ? { source_action: event.target.value === 'webcam' ? 'clear' : 'replace' } : { video: null }) })}><option value="webcam">Webcam browser</option><option value="uploaded_video">Berkas video privat</option><option value="rtsp">Referensi RTSP</option></ManagementControl>
            {typeLocked && <p id="source-type-help" className="text-xs leading-6 text-ui-text-secondary">Jenis sumber dipertahankan selama kamera aktif atau sudah memiliki deteksi.</p>}
        </div>
        {camera && <div className="space-y-2"><label htmlFor="source_action" className="ui-field-label">Tindakan sumber privat</label><ManagementControl field="source_action" as="select" id="source_action" aria-describedby="source-action-help" disabled={sourceLocked} value={form.data.source_action} onChange={(event) => form.setData({ ...form.data, source_action: event.target.value, source_reference: '' })}><option value="keep">Pertahankan sumber tersimpan</option>{form.data.source_type !== 'webcam' && <option value="replace">Ganti sumber secara eksplisit</option>}<option value="clear">Kosongkan sumber</option></ManagementControl><p id="source-action-help" className="text-xs leading-6 text-ui-text-secondary">{camera.has_source_reference ? 'Sumber sudah diatur; nilainya tidak ditampilkan kembali.' : 'Sumber belum diatur.'} Nonaktifkan kamera sebelum mengganti atau mengosongkannya.</p></div>}
        {!camera && form.data.source_type === 'uploaded_video' && <CameraVideoInput form={form} limit={uploadLimit} preview />}
        {((!camera && form.data.source_type === 'rtsp') || (camera && form.data.source_type !== 'webcam' && form.data.source_action === 'replace')) && <FormField id="source_reference" label={form.data.source_type === 'rtsp' ? 'URL sumber privat baru' : 'Referensi berkas privat baru'} type="password" autoComplete="new-password" spellCheck={false} maxLength={4096} value={form.data.source_reference} onChange={(event) => form.setData('source_reference', event.target.value)} error={form.errors.source_reference} hint={form.data.source_type === 'rtsp' ? 'Hanya rtsp/rtsps. Disimpan terenkripsi tanpa koneksi atau uji jaringan. Boleh kosong saat pendaftaran nonaktif.' : 'Gunakan path relatif pada penyimpanan privat. Untuk mengunggah berkas baru, buka detail kamera.'} />}
        {form.data.source_type === 'webcam' && <p className="text-xs leading-6 text-ui-text-secondary">Webcam tidak menggunakan referensi sumber. Halaman ini tidak meminta akses webcam atau merekam video.</p>}
    </>;
}
