import { Head, useForm } from '@inertiajs/react';
import AppLayout from '../../layouts/AppLayout';
import CameraSimulationPlayer from '../../components/Monitoring/CameraSimulationPlayer';
import MonitoringSection from '../../components/Monitoring/MonitoringSection';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import OperationPagination from '../../components/OperationPagination';
import useCctvSnapshot from '../../utils/useCctvSnapshot';

export default function Cctv(props) {
    const key = JSON.stringify([props.path, props.filters, props.cameras.current_page]);
    return <AppLayout>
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

    return <div className="ui-monitoring-page">
        <header className="ui-family-header"><h1>Monitoring CCTV</h1></header>
        <dl className="grid grid-cols-3 gap-3">
            {[['Kamera terkini', counts.total], ['Aktif', counts.active], ['Nonaktif', counts.inactive]].map(([label, value]) =>
                <div key={label} className="rounded-lg border border-ui-border bg-white p-3">
                    <dt className="text-xs text-ui-text-secondary">{label}</dt>
                    <dd className="mt-1 text-xl font-semibold">{value}</dd>
                </div>)}
        </dl>
        <MonitoringSection title="Filter kamera">
            <form onSubmit={apply} className="grid gap-3 md:grid-cols-2 xl:grid-cols-4" aria-busy={form.processing}>
                <label className="ui-field-group">
                    <span className="ui-field-label">Nama kamera atau kamar</span>
                    <input type="search" className="ui-field-control" maxLength={100} value={form.data.search ?? ''}
                        onChange={(event) => form.setData('search', event.target.value)} />
                </label>
                {select('class_id', 'Kelas layanan', [['', 'Semua kelas'], ...classes.map(({ id, name }) => [id, name])])}
                {select('room_id', 'Kamar', [['', 'Semua kamar'], ...rooms.map(({ id, code, name }) => [id, `${code} · ${name}`])])}
                {select('status', 'Status kamera', [['', 'Semua status'], ['active', 'Aktif'], ['inactive', 'Nonaktif']])}
                {Object.values(form.errors).map((error) => <p key={error} role="alert" className="ui-field-error">{error}</p>)}
                <div><Button type="submit" processing={form.processing}>Terapkan filter</Button></div>
            </form>
        </MonitoringSection>

        {failure === 'denied' ? <EmptyState title="Akses CCTV ditolak." />
            : failure ? <div className="space-y-3">
                <EmptyState title="Pemantauan CCTV belum dapat diperbarui." description="Video dihentikan sementara. Halaman akan mencoba memeriksa akses kembali." />
                <Button type="button" variant="secondary" onClick={retry}>Coba lagi</Button>
            </div>
            : (!snapshot || form.processing) ? <EmptyState title="Memuat kamera…" />
            : snapshot.cameras.data.length === 0
                ? <EmptyState title={counts.total === 0 ? 'Belum ada kamera terdaftar.' : 'Tidak ada kamera yang cocok dengan filter.'} />
                : <div className="grid gap-4 lg:grid-cols-2" aria-label="Tayangan kamera">
                    {snapshot.cameras.data.map(({ id, class_name, simulation }) =>
                        <article key={id} className="min-w-0 rounded-xl border border-ui-border bg-white p-3 sm:p-4" aria-label={simulation.name}>
                            <p className="mb-2 text-sm font-semibold">{class_name}</p>
                            <CameraSimulationPlayer simulation={simulation} mediaPath={`/monitoring/cameras/${id}/simulation/media`} placeholder />
                        </article>)}
                </div>}
        <OperationPagination page={snapshot?.cameras ?? cameras} label="kamera CCTV" />
    </div>;
}
