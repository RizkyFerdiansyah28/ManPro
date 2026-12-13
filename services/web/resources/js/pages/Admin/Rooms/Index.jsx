import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import EmptyState from '../../../components/ui/EmptyState';
import StatusBadge from '../../../components/ui/StatusBadge';
import TableFrame from '../../../components/ui/TableFrame';

export default function Index({ rooms, filters, classes, roomSummary }) {
    const form = useForm({ search: filters.search ?? '', service_class_id: filters.service_class_id ?? '', status: filters.status ?? '' });
    function filter(event) {
        event.preventDefault();
        form.get('/admin/rooms', { preserveState: true, replace: true });
    }
    return (
        <ManagementLayout brandTheme className="ui-rooms-page">
            <Head title="Kelola kamar · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions"><div><h1 className="ui-management-title">Kelola kamar</h1><p>Kelola identitas kamar, kelas layanan, kapasitas, dan status.</p></div><Link href="/admin/rooms/create" className="ui-button ui-button--primary"><span aria-hidden="true">+</span> Tambah kamar</Link></div></ManagementPageHeader>
            {roomSummary && <dl className="ui-directory-summary ui-room-summary" aria-label="Ringkasan kamar aktif">
                <div><span className="ui-directory-summary__icon"><NavigationIcon name="bed" /></span><div><dt>Total kamar aktif</dt><dd>{roomSummary.active} kamar</dd></div></div>
                <div><span className="ui-directory-summary__icon"><NavigationIcon name="people" /></span><div><dt>Total penghuni / kapasitas</dt><dd>{roomSummary.occupied} / {roomSummary.capacity} tempat</dd></div></div>
                <div><span className="ui-directory-summary__icon"><NavigationIcon name="bed" /></span><div><dt>Kamar VIP / Kelas 1</dt><dd>{roomSummary.vip} kamar</dd></div></div>
            </dl>}
            <section className="ui-management-list ui-directory-list ui-room-list">
                <ManagementForm label="Filter daftar" kind="filters" form={form} onSubmit={filter}>
                    <div>
                        <label htmlFor="room-search" className="ui-field-label">Cari kode / nama</label>
                        <div className="ui-room-search">
                            <NavigationIcon name="search" />
                            <ManagementControl field="search" id="room-search" type="search" maxLength={100} placeholder="Contoh AE2CA atau VIP2" value={form.data.search} onChange={(event) => form.setData('search', event.target.value)} />
                        </div>
                    </div>
                    <div><label htmlFor="room-class" className="ui-field-label">Kelas layanan</label><ManagementControl field="service_class_id" as="select" id="room-class" value={form.data.service_class_id} onChange={(event) => form.setData('service_class_id', event.target.value)}><option value="">Semua kelas</option>{classes.map((item) => <option key={item.id} value={item.id}>{item.name}{!item.is_active ? ' (nonaktif)' : ''}</option>)}</ManagementControl></div>
                    <div><label htmlFor="room-status" className="ui-field-label">Status</label><ManagementControl field="status" as="select" id="room-status" value={form.data.status} onChange={(event) => form.setData('status', event.target.value)}><option value="">Semua status</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option></ManagementControl></div>
                    <Button processing={form.processing} variant="primary" type="submit" disabled={form.processing}>{form.processing ? 'Mencari…' : 'Terapkan'}</Button>

                </ManagementForm>
                <TableFrame label="Daftar kamar dan okupansi aktif" emptyState={!rooms.data.length && <EmptyState
                    icon={<NavigationIcon name="bed" />}
                    title="Belum ada kamar yang sesuai filter atau terdaftar"
                    description="Tambahkan kamar baru atau ubah kata kunci pencarian, kelas layanan, dan status untuk menampilkan data."
                    action={<Link href="/admin/rooms/create" className="ui-button ui-button--primary"><span aria-hidden="true">+</span> Tambah kamar</Link>}
                />}>
                    <table className="ui-management-table ui-directory-table ui-room-list__table">
                        <caption className="sr-only">Daftar kamar dan okupansi aktif</caption>
                        <thead><tr><th scope="col">Kamar</th><th scope="col">Kelas</th><th scope="col">Penghuni / kapasitas</th><th scope="col">Status</th><th scope="col">Tindakan</th></tr></thead>
                        <tbody>{rooms.data.map((room) => <tr key={room.id}>
                            <td><p className="font-semibold">{room.code}</p><small>{room.name}</small></td>
                            <td>{room.service_class.name}<small>{room.service_class.room_type === 'private' ? 'Pribadi' : 'Bersama'}</small></td>
                            <td>{room.active_occupancy} / {room.capacity}</td>
                            <td><StatusBadge className="ui-room-status" tone={room.is_active ? 'positive' : 'neutral'}>{room.is_active ? 'Aktif' : 'Nonaktif'}</StatusBadge></td>
                            <td><Link href={`/admin/rooms/${room.id}`} aria-label={`Lihat kamar ${room.code}`} className="ui-management-link">Detail</Link></td>
                        </tr>)}</tbody>
                    </table>
                </TableFrame>
                <div className="ui-management-pagination ui-directory-pagination"><p>{rooms.total} kamar · Halaman {rooms.current_page} dari {rooms.last_page}</p><nav aria-label="Halaman daftar kamar">{rooms.prev_page_url ? <Link href={rooms.prev_page_url} preserveState className="ui-button ui-button--secondary">Sebelumnya</Link> : <span aria-disabled="true">Sebelumnya</span>}{rooms.next_page_url ? <Link href={rooms.next_page_url} preserveState className="ui-button ui-button--secondary">Berikutnya</Link> : <span aria-disabled="true">Berikutnya</span>}</nav></div>
            </section>
        </ManagementLayout>
    );
}
