import { Head, Link, useForm, usePage } from '@inertiajs/react';
import AppLayout from '../../layouts/AppLayout';
import { CctvPlaceholder, CctvStatus } from '../../components/Monitoring/CctvStatus';
import MonitoringSection from '../../components/Monitoring/MonitoringSection';
import NavigationIcon from '../../components/navigation/NavigationIcon';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import OperationPagination from '../../components/OperationPagination';
import useCctvSnapshot from '../../utils/useCctvSnapshot';

export default function Cctv(props) {
    const admin = usePage().props.auth.user.role === 'admin';
    const key = JSON.stringify([props.path, props.filters, props.cameras.current_page]);
    const header = <header className="ui-management-header">
        <div className="ui-management-actions">
            <div><h1 className="ui-management-title">Monitoring CCTV</h1></div>
            {admin && <Link href="/admin/cameras" className="ui-button ui-button--secondary"><NavigationIcon name="camera" />Kelola kamera</Link>}
        </div>
    </header>;
    return <AppLayout brandTheme contentClassName="ui-monitoring-page ui-cctv" pageHeader={header}>
        <Head title="Monitoring CCTV · Silansia" />
        <CctvGrid key={key} {...props} />
    </AppLayout>;
}

function CctvGrid({ cameras, summary, rooms, classes, filters, path }) {
    const form = useForm({ search: '', class_id: '', room_id: '', status: '', ...filters });
    const query = new URLSearchParams({ ...filters, page: cameras.current_page });
    const { snapshot, failure, retry } = useCctvSnapshot(`${path}?${query}`, { cameras, summary });
    const counts = snapshot?.summary ?? summary;

    function apply(event) {
        event.preventDefault();
        form.transform((values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value)));
        form.get(path, { preserveScroll: true, replace: true });
    }

    function select(field, title, options) {
        return <label className="ui-field-group">
            <span className="ui-field-label">{title}</span>
            <select className="ui-field-control" value={form.data[field] ?? ''} onChange={(event) => form.setData(field, event.target.value)}>
                {options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
        </label>;
    }

    return <>
        <dl className="ui-cctv-summary" aria-label="Ringkasan kamera">
            {[['Kamera terkini', counts.total, 'video'], ['Aktif', counts.active, 'checkCircle'], ['Nonaktif', counts.inactive, 'pauseCircle']].map(([label, value, icon]) =>
                <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}<span><NavigationIcon name={icon} /></span></dd>
                </div>)}
        </dl>
        <MonitoringSection title="Filter kamera" className="ui-cctv-filter">
            <form onSubmit={apply} className="ui-cctv-filter__fields" aria-busy={form.processing}>
                <label className="ui-field-group">
                    <span className="ui-field-label">Nama kamera atau kamar</span>
                    <input type="search" className="ui-field-control" placeholder="Cari kamera atau kamar…" maxLength={100} value={form.data.search ?? ''}
                        onChange={(event) => form.setData('search', event.target.value)} />
                </label>
                {select('class_id', 'Kelas layanan', [['', 'Semua kelas'], ...classes.map(({ id, name }) => [id, name])])}
                {select('room_id', 'Kamar', [['', 'Semua kamar'], ...rooms.map(({ id, code, name }) => [id, `${code} · ${name}`])])}
                {select('status', 'Status kamera', [['', 'Semua status'], ['active', 'Aktif'], ['inactive', 'Nonaktif']])}
                {Object.values(form.errors).map((error) => <p key={error} role="alert" className="ui-field-error">{error}</p>)}
                <Button type="submit" processing={form.processing}>Terapkan filter</Button>
            </form>
        </MonitoringSection>

        {failure === 'denied' ? <EmptyState title="Akses CCTV ditolak." />
            : failure ? <div className="space-y-3">
                <EmptyState title="Daftar CCTV belum dapat diperbarui." description="Halaman akan mencoba memeriksa akses kembali." />
                <Button type="button" variant="secondary" onClick={retry}>Coba lagi</Button>
            </div>
            : (!snapshot || form.processing) ? <EmptyState title="Memuat kamera…" />
            : snapshot.cameras.data.length === 0
                ? <EmptyState icon={<NavigationIcon name="camera" />} title={counts.total === 0 ? 'Belum ada kamera terdaftar.' : 'Tidak ada kamera yang cocok dengan filter.'} />
                : <section className="ui-cctv-grid" aria-label="Daftar kamera">
                    {snapshot.cameras.data.map(({ id, class_name, simulation }) =>
                        <article key={id} className="ui-cctv-card" aria-label={simulation.name}>
                            <div className="ui-cctv-card__header">
                                <div>
                                    <p>{class_name}</p>
                                    <div><h2>{simulation.name}</h2><CctvStatus status={simulation.status} /></div>
                                    {simulation.room && <p>{simulation.room.code} · {simulation.room.name}</p>}
                                </div>
                                <Link href={path + '/' + id} className="ui-button ui-button--secondary" aria-label={`Detail kamera ${simulation.name}`}>Detail</Link>
                            </div>
                            <CctvPlaceholder status={simulation.status} room={simulation.room} />
                        </article>)}
                </section>}
        <div className="ui-cctv-pagination"><OperationPagination page={snapshot?.cameras ?? cameras} label="kamera CCTV" /></div>
    </>;
}
