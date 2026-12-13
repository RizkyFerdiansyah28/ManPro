import { Head, Link, useForm } from '@inertiajs/react';
import { useState } from 'react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import CameraFields from '../../../components/CameraFields';
import ManagementForm from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import StatusBadge from '../../../components/ui/StatusBadge';
import { cameraSourceLabels, cameraSources } from '../../../utils/cameraSources';

export default function Edit({ camera }) {
    const form = useForm({ room_id: camera.room.id, current_room_id: camera.room.id, name: camera.name, source_type: camera.source_type,
        source_reference: '', source_action: 'keep', version: camera.version, confirm_reassignment: false });
    const [selectedRoom, setSelectedRoom] = useState(null);
    function save(event) {
        event.preventDefault();
        form.patch(`/admin/cameras/${camera.id}`, { onError: () => form.reset('source_reference'), onSuccess: () => form.reset('source_reference') });
    }
    const detail = `/admin/cameras/${camera.id}`;
    const keepRoom = form.data.room_id === camera.room.id;
    const roomLabel = keepRoom ? `Pertahankan ${camera.room.code} · ${camera.room.name}`
        : selectedRoom?.id === form.data.room_id ? `${selectedRoom.code} · ${selectedRoom.name}` : 'Kamar pilihan';
    return <ManagementLayout brandTheme className="ui-cameras-page ui-camera-edit">
        <Head title="Edit kamera · Silansia" />
        <ManagementPageHeader><div className="ui-management-actions">
            <div>
                <h1 className="ui-management-title">Edit konfigurasi kamera</h1>
                <p>Nilai sumber tersimpan tidak dimuat kembali. Pilih tindakan ganti atau kosongkan untuk mengubahnya.</p>
            </div>
            <Link href={detail} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Detail kamera</Link>
        </div></ManagementPageHeader>
        <ManagementForm label="Edit konfigurasi kamera" kind="editor" form={form} onSubmit={save}
            confirmation={!keepRoom && {
                title: 'Pindahkan kamera?', description: 'Kamera akan dipindahkan ke kamar yang dipilih. Kamera harus nonaktif dan belum memiliki deteksi.',
                confirmLabel: 'Pindahkan kamera', icon: 'camera',
            }}>
            <div className="ui-camera-layout">
                <div className="ui-camera-card ui-camera-edit__fields">
                    <CameraFields form={form} camera={camera} onRoomSelected={setSelectedRoom} />
                    {form.errors.version && <Button variant="secondary" type="button" onClick={() => window.location.reload()}>Muat ulang konfigurasi terbaru</Button>}
                </div>
                <aside className="ui-camera-card ui-camera-edit-summary">
                    <div className="ui-camera-heading-row">
                        <h2>Ringkasan perubahan</h2>
                        <StatusBadge tone={form.isDirty ? 'warning' : 'neutral'}>{form.isDirty ? 'Belum disimpan' : 'Tersimpan'}</StatusBadge>
                    </div>
                    <dl>
                        <div><dt>Nama kamera</dt><dd>{form.data.name.trim() || 'Nama belum diisi'}</dd></div>
                        <div><dt>Kamar</dt><dd>{roomLabel}</dd></div>
                        <div><dt>Jenis sumber</dt><dd>{cameraSources[form.data.source_type]?.label ?? 'Jenis sumber tidak dikenali'}</dd></div>
                        <div><dt>Tindakan sumber privat</dt><dd>{cameraSourceLabels[form.data.source_action]}</dd></div>
                    </dl>
                    <div className="ui-camera-note ui-camera-note--warning">
                        <div>
                            {form.isDirty && <strong>Ada perubahan yang belum disimpan.</strong>}
                            <p>{camera.has_source_reference ? 'Sumber sudah diatur dan nilainya tetap disembunyikan.' : 'Sumber privat belum diatur.'} Nonaktifkan kamera sebelum mengganti atau mengosongkan sumber.</p>
                        </div>
                    </div>
                    <div className="ui-camera-edit-summary__actions">
                        <Button processing={form.processing} variant="primary" type="submit">{!form.processing && <NavigationIcon name="save" />}{form.processing ? 'Menyimpan…' : 'Simpan perubahan'}</Button>
                        <Link href={detail} className="ui-button ui-button--secondary">Kembali ke detail kamera</Link>
                    </div>
                </aside>
            </div>
        </ManagementForm>
    </ManagementLayout>;
}
