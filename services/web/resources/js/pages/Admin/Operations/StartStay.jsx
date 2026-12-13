import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import OperationPagination from '../../../components/OperationPagination';
import Button from '../../../components/ui/Button';
import EmptyState from '../../../components/ui/EmptyState';
import StatusBadge from '../../../components/ui/StatusBadge';

const roomAvailable = (room) => room.eligible_capacity && room.available > 0;

export default function StartStay({ resident, operations, rooms, filters }) {
    const filter = useForm({ search: filters.search });
    const form = useForm({ room_id: '', enrollment_id: operations.enrollment?.id ?? '', confirm_start: false });
    const blocked = !resident.is_active || !operations.enrollment || Boolean(operations.stay);
    const availableRooms = rooms.data.filter(roomAvailable);
    const canStart = !blocked && form.data.confirm_start && availableRooms.some((room) => room.id === form.data.room_id);
    function search(event) { event.preventDefault(); filter.get(`/admin/residents/${resident.id}/stays/create`); }
    function save(event) { event.preventDefault(); form.post(`/admin/residents/${resident.id}/stays`); }
    return <ManagementLayout brandTheme className="ui-resident-start-stay">
        <Head title="Mulai masa tinggal · Silansia" />
        <ManagementPageHeader><div className="ui-management-actions ui-resident-start-stay__header">
            <div>
                <h1 className="ui-management-title">Mulai masa tinggal</h1>
                <div className="ui-resident-start-stay__identity">
                    <StatusBadge className="ui-resident-start-stay__name">{resident.name}</StatusBadge>
                    <StatusBadge>{operations.enrollment?.service_class.name ?? 'Belum ada enrollment aktif'}</StatusBadge>
                </div>
            </div>
            <Link href={`/admin/residents/${resident.id}/operations`} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Masa tinggal dan layanan</Link>
        </div></ManagementPageHeader>
        {blocked && <p role="alert" className="ui-management-note ui-management-note--warning">Lansia harus aktif, memiliki enrollment aktif, dan belum mempunyai masa tinggal aktif.</p>}
        <ManagementForm label="Cari kamar sesuai enrollment" kind="filters" form={filter} onSubmit={search}>
            <div>
                <label htmlFor="search" className="ui-field-label">Cari kode / nama kamar</label>
                <div className="ui-resident-start-stay__search">
                    <NavigationIcon name="search" />
                    <ManagementControl field="search" id="search" type="search" maxLength={100} placeholder="Ketik kode atau nama kamar…"
                        value={filter.data.search} onChange={(event) => filter.setData('search', event.target.value)} />
                </div>
            </div>
            <Button processing={filter.processing} variant="secondary" type="submit">{filter.processing ? 'Mencari…' : 'Cari'}</Button>
        </ManagementForm>

        <ManagementForm label="Mulai masa tinggal" kind="editor" form={form} onSubmit={save}>
            <fieldset className="ui-resident-start-stay__rooms" disabled={blocked || form.processing}>
                <legend className="ui-management-legend">
                    <span>Kamar aktif sesuai kelas enrollment <span className="ui-field-required" aria-hidden="true">Wajib</span></span>
                    <small>{availableRooms.length} kamar tersedia{rooms.last_page > 1 ? ' di halaman ini' : ''}</small>
                </legend>
                {rooms.data.length ? <div className="ui-resident-start-stay__choices">{rooms.data.map((room) => <label key={room.id} className="ui-management-choice">
                    <ManagementControl field="room_id" type="radio" required value={room.id} checked={form.data.room_id === room.id}
                        disabled={!roomAvailable(room)} onChange={() => form.setData('room_id', room.id)} />
                    <span className="ui-resident-start-stay__room-info">
                        <strong>{room.code} · {room.name}</strong>
                        <small>Penghuni aktif {room.occupancy} / {room.capacity}{!room.eligible_capacity && ' · Kapasitas perlu diperiksa operator'}</small>
                    </span>
                    <StatusBadge tone={!room.eligible_capacity ? 'warning' : roomAvailable(room) ? 'positive' : 'neutral'}>
                        {!room.eligible_capacity ? 'Perlu diperiksa' : roomAvailable(room) ? `Tersedia ${room.available}` : 'Penuh'}
                    </StatusBadge>
                </label>)}</div> : <EmptyState title="Belum ada kamar aktif yang sesuai." description="Periksa kelas, status kamar, atau pencarian." icon={<NavigationIcon name="bed" />} />}
            </fieldset>
            <div className="ui-resident-start-stay__pages"><OperationPagination page={rooms} label="pilihan kamar" /></div>
            <p className="ui-resident-notice ui-resident-notice--info"><NavigationIcon name="info" /><span>Ketersediaan diperiksa ulang saat disimpan. Penghuni tidak dipindahkan dari kamar lain secara otomatis. Waktu mulai menggunakan waktu server.</span></p>
            <label className="ui-management-choice ui-resident-start-stay__confirmation">
                <ManagementControl field="confirm_start" type="checkbox" required disabled={blocked}
                    checked={form.data.confirm_start} onChange={(event) => form.setData('confirm_start', event.target.checked)} />
                <span>Saya mengonfirmasi penempatan pada kamar yang dipilih.</span>
            </label>
            <Button processing={form.processing} type="submit" disabled={!canStart}><NavigationIcon name="checkCircle" />{form.processing ? 'Menyimpan…' : 'Mulai masa tinggal'}</Button>
        </ManagementForm>
    </ManagementLayout>;
}
