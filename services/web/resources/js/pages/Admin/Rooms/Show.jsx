import { Head, Link } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import FacilityStatusAction from '../../../components/FacilityStatusAction';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import RoomRules from '../../../components/RoomRules';
import StatusBadge from '../../../components/ui/StatusBadge';

const rules = [
    { icon: 'shield', text: 'Penonaktifan ditolak bila masih ada masa tinggal aktif atau kamera tertaut.' },
    { icon: 'class', text: 'Kelas layanan hanya dapat diubah untuk kamar tanpa riwayat masa tinggal dan tanpa kamera.' },
    { icon: 'people', text: 'Kapasitas tidak boleh kurang dari jumlah penghuni aktif.' },
];

export default function Show({ room }) {
    const editPath = `/admin/rooms/${room.id}/edit`;
    const occupancyPercent = Math.round(room.active_occupancy / room.capacity * 100);
    const status = <StatusBadge className="ui-room-status" tone={room.is_active ? 'positive' : 'neutral'}>{room.is_active ? 'Aktif' : 'Nonaktif'}</StatusBadge>;
    const editLink = <Link href={editPath} className="ui-button ui-button--primary"><NavigationIcon name="edit" />Edit kamar</Link>;
    return (
        <ManagementLayout brandTheme className="ui-rooms-page">
            <Head title="Detail kamar · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div className="ui-room-banner-title">
                    <h1 className="ui-management-title">{room.name}</h1><span className="ui-room-code">{room.code}</span>{status}
                </div>
                <div className="ui-room-banner-actions">
                    <Link href="/admin/rooms" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Daftar kamar</Link>
                    {editLink}
                </div>
            </div></ManagementPageHeader>
            <div className="ui-room-layout">
                <section className="ui-room-card">
                    <div className="ui-room-info-heading">
                        <div><h2>Informasi kamar</h2><p>Rincian kelas layanan, kapasitas, penghuni aktif, dan perangkat tertaut.</p></div>
                        <span className="ui-room-heading-icon"><NavigationIcon name="bed" /></span>
                    </div>
                    <dl className="ui-room-facts">
                        <div><dt>Kelas layanan</dt><dd><Link href={`/admin/service-classes/${room.service_class.id}`} className="ui-room-class-link">{room.service_class.name} <span aria-hidden="true">↗</span></Link>{!room.service_class.is_active && <span className="ui-room-class-warning">Kelas nonaktif</span>}</dd></div>
                        <div><dt>Jenis kamar</dt><dd>{room.service_class.room_type === 'private' ? 'Pribadi' : 'Bersama'}</dd></div>
                        <div><dt>Kapasitas</dt><dd>{room.capacity} penghuni</dd></div>
                        <div><dt>Penghuni aktif</dt><dd>{room.active_occupancy}</dd></div>
                        <div><dt>Riwayat masa tinggal</dt><dd>{room.has_stay_history ? 'Tersedia' : 'Belum ada'}</dd></div>
                        <div><dt>Kamera tertaut</dt><dd>{room.has_camera ? 'Ada' : 'Tidak ada'}</dd></div>
                    </dl>
                    <div className="ui-room-occupancy">
                        <div><h3>Okupansi kamar</h3><p>{`${room.active_occupancy} / ${room.capacity} terisi (${occupancyPercent}%)`}</p></div>
                        <progress aria-hidden="true" value={room.active_occupancy} max={room.capacity} />
                    </div>
                </section>
                <aside className="ui-room-aside">
                    <section className="ui-room-card">
                        <h2>Tindakan kamar</h2>
                        <div className="ui-room-card-actions">{editLink}<FacilityStatusAction target={room} kind="rooms" /></div>
                    </section>
                    <RoomRules title="Aturan pengelolaan" icon="shield" items={rules} />
                </aside>
            </div>
        </ManagementLayout>
    );
}
