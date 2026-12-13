import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementForm from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import RoomFields from '../../../components/RoomFields';
import RoomRules from '../../../components/RoomRules';
import Button from '../../../components/ui/Button';
import StatusBadge from '../../../components/ui/StatusBadge';

export default function Edit({ room, classes }) {
    const form = useForm({ code: room.code, name: room.name, service_class_id: room.service_class.id,
        current_service_class_id: room.service_class.id, capacity: String(room.capacity), confirm_class_change: false });
    function save(event) {
        event.preventDefault();
        form.patch(`/admin/rooms/${room.id}`);
    }
    const detail = `/admin/rooms/${room.id}`;
    const lockClass = room.has_stay_history || room.has_camera;
    const rules = [
        { icon: 'checkCircle', text: 'Status kamar dan seluruh riwayat masa tinggal tetap dipertahankan.' },
        { icon: 'camera', text: lockClass ? 'Kelas layanan dikunci karena kamar memiliki riwayat masa tinggal atau kamera tertaut.' : 'Kelas baru harus aktif. Konfirmasi diperlukan jika kelas layanan diganti.' },
        { icon: 'people', text: room.active_occupancy ? `Kapasitas baru paling sedikit ${room.active_occupancy}, sesuai jumlah penghuni aktif.` : 'Kapasitas harus positif. Kamar VIP berkapasitas tepat satu.' },
    ];
    return (
        <ManagementLayout brandTheme className="ui-rooms-page">
            <Head title="Edit kamar · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div><h1 className="ui-management-title">Edit kamar</h1><p>Perubahan informasi kamar mempertahankan status dan seluruh riwayat.</p></div>
                <Link href={detail} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Detail kamar</Link>
            </div></ManagementPageHeader>
            <div className="ui-room-layout">
                <ManagementForm label="Edit kamar" kind="editor" form={form} onSubmit={save}
                    confirmation={form.data.service_class_id !== room.service_class.id && {
                        title: `Ubah kelas kamar ${room.code}?`, description: 'Pastikan pilihan kelas layanan dan kapasitas kamar sudah sesuai.',
                        confirmLabel: 'Ubah kelas kamar', icon: 'bed',
                    }}>
                    <RoomFields form={form} classes={classes} room={room} />
                    <div className="ui-room-form-actions">
                        <Button processing={form.processing} variant="primary" type="submit">{!form.processing && <NavigationIcon name="save" />}{form.processing ? 'Menyimpan…' : 'Simpan perubahan'}</Button>
                        <Link href={detail} className="ui-button ui-button--secondary">Batal</Link>
                    </div>
                </ManagementForm>
                <aside className="ui-room-aside">
                    <section className="ui-room-card">
                        <div className="ui-room-card__heading">
                            <h2>Kondisi kamar saat ini</h2>
                            <StatusBadge tone={room.is_active ? 'positive' : 'neutral'} className="ui-room-status">{room.is_active ? 'Aktif' : 'Nonaktif'}</StatusBadge>
                        </div>
                        <dl className="ui-room-facts">
                            <div><dt>Jenis kamar</dt><dd>{room.service_class.room_type === 'private' ? 'Pribadi / VIP' : 'Bersama'}</dd></div>
                            <div><dt>Penghuni aktif</dt><dd>{room.active_occupancy} orang</dd></div>
                        </dl>
                    </section>
                    <RoomRules title="Batasan perubahan" icon="lock" items={rules} />
                </aside>
            </div>
        </ManagementLayout>
    );
}
