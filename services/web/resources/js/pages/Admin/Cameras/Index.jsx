import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import OperationPagination from '../../../components/OperationPagination';
import CameraArchiveAction from '../../../components/CameraArchiveAction';
import CameraDeleteAction from '../../../components/CameraDeleteAction';
import Button from '../../../components/ui/Button';
import EmptyState from '../../../components/ui/EmptyState';
import StatusBadge from '../../../components/ui/StatusBadge';
import TableFrame from '../../../components/ui/TableFrame';
import { cameraSources } from '../../../utils/cameraSources';
import AiMonitoringPanel from '../../../components/Monitoring/AiMonitoringPanel';

export default function Index({ cameras, filters, cameraSummary, ai_monitoring_enabled: aiMonitoring }) {
    const form = useForm({ search: filters.search ?? '', status: filters.status ?? 'current', room_id: filters.room_id ?? '' });
    function search(event) { event.preventDefault(); form.get('/admin/cameras', { preserveState: true, replace: true }); }
    return <ManagementLayout brandTheme className="ui-cameras-page">
        <Head title="Kelola kamera · Silansia" />
        <ManagementPageHeader><div className="ui-management-actions">
            <div><h1 className="ui-management-title">Kelola kamera</h1><p>Kelola konfigurasi kamera per kamar. Status administrasi menunjukkan apakah kamera diaktifkan.</p></div>
            <Link href="/admin/cameras/create" className="ui-button ui-button--primary"><span aria-hidden="true">+</span> Daftarkan kamera</Link>
        </div></ManagementPageHeader>
        {cameraSummary && <dl className="ui-directory-summary ui-camera-summary" aria-label="Ringkasan kamera belum diarsipkan">
            <div><span className="ui-directory-summary__icon"><NavigationIcon name="camera" /></span><div><dt>Total kamera terdaftar</dt><dd>{cameraSummary.total} kamera</dd></div></div>
            <div><span className="ui-directory-summary__icon"><NavigationIcon name="checkCircle" /></span><div><dt>Aktif administrasi</dt><dd>{cameraSummary.active} kamera</dd></div></div>
            <div><span className="ui-directory-summary__icon"><NavigationIcon name="bed" /></span><div><dt>Kamar terpasang</dt><dd>{cameraSummary.rooms} kamar</dd></div></div>
        </dl>}
        {aiMonitoring && <AiMonitoringPanel />}
        <section className="ui-management-list ui-directory-list ui-camera-list">
            <ManagementForm label="Filter daftar" kind="filters" form={form} onSubmit={search}>
                <div>
                    <label htmlFor="camera-search" className="ui-field-label">Cari nama kamera atau kode/nama kamar</label>
                    <div className="ui-camera-search"><NavigationIcon name="search" /><ManagementControl field="search" id="camera-search" type="search" maxLength={100} placeholder="Contoh Kamera Testing atau AE2CA" value={form.data.search} onChange={(event) => form.setData('search', event.target.value)} /></div>
                </div>
                <div><label htmlFor="camera-status" className="ui-field-label">Status administrasi</label><ManagementControl field="status" as="select" id="camera-status" value={form.data.status} onChange={(event) => form.setData('status', event.target.value)}><option value="current">Belum diarsipkan</option><option value="all">Semua</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option><option value="archived">Diarsipkan</option></ManagementControl></div>
                <Button processing={form.processing} variant="primary" type="submit">{form.processing ? 'Mencari…' : 'Terapkan'}</Button>
                {form.data.room_id && <Button className="ui-camera-list__clear" variant="secondary" type="button" onClick={() => form.setData('room_id', '')}>Hapus filter kamar lalu terapkan</Button>}
            </ManagementForm>
            <TableFrame label="Daftar konfigurasi kamera" emptyState={!cameras.data.length && <EmptyState
                icon={<NavigationIcon name="camera" />} title="Belum ada kamera yang sesuai pencarian."
                description="Ubah pencarian atau filter status, atau daftarkan kamera baru."
                action={<Link href="/admin/cameras/create" className="ui-button ui-button--primary">Daftarkan kamera</Link>}
            />}>
                <table className="ui-management-table ui-directory-table ui-camera-list__table">
                    <caption className="sr-only">Daftar konfigurasi kamera</caption>
                    <thead><tr><th scope="col">Kamera</th><th scope="col">Kamar / kelas</th><th scope="col">Status</th><th scope="col">Tindakan</th></tr></thead>
                    <tbody>{cameras.data.map((camera) => <tr key={camera.id}>
                        <td><p className="font-semibold">{camera.name}</p><small>{cameraSources[camera.source_type]?.label ?? 'Jenis sumber tidak dikenali'}</small></td>
                        <td>{camera.room.code} · {camera.room.name}<small>{camera.room.service_class.name}</small></td>
                        <td><StatusBadge className="ui-camera-status" tone={camera.is_active ? 'positive' : 'neutral'}>{camera.is_archived ? 'Diarsipkan' : camera.is_active ? 'Aktif administrasi' : 'Nonaktif'}</StatusBadge></td>
                        <td><div className="ui-camera-row-actions">
                            <Link href={`/admin/cameras/${camera.id}`} aria-label={`Lihat kamera ${camera.name}`} className="ui-management-link">Detail</Link>
                            {!camera.is_archived && <CameraArchiveAction camera={camera} />}
                            {camera.deletion_block_reason === null && <CameraDeleteAction camera={camera} />}
                        </div></td>
                    </tr>)}</tbody>
                </table>
            </TableFrame>
            <OperationPagination page={cameras} label="daftar kamera" />
        </section>
        <section className="ui-camera-note ui-camera-note--warning">
            <NavigationIcon name="alert" /><div><h2>Perhatian sebelum mengarsipkan kamera</h2><p>Nonaktifkan kamera yang memiliki riwayat sebelum mengarsipkannya. Periode operasi dan deteksi tetap tersimpan untuk penelusuran.</p></div>
        </section>
    </ManagementLayout>;
}
