import { Head, Link, router, usePage } from '@inertiajs/react';
import { useEffect, useId, useRef, useState } from 'react';
import AppLayout from '../../../layouts/AppLayout';
import MonitoringPagination from '../../../components/Monitoring/MonitoringPagination';
import IncidentStatus, { incidentStatuses } from '../../../components/Incidents/IncidentStatus';
import IncidentContext from '../../../components/Incidents/IncidentContext';
import MonitoringHeader from '../../../components/Monitoring/MonitoringHeader';
import MonitoringListSummary from '../../../components/Monitoring/MonitoringListSummary';
import MonitoringSection from '../../../components/Monitoring/MonitoringSection';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import TableFrame from '../../../components/ui/TableFrame';
import EmptyState from '../../../components/ui/EmptyState';
import Button from '../../../components/ui/Button';
import StatusBadge from '../../../components/ui/StatusBadge';
import focusFormErrors from '../../../utils/focusFormErrors';
import formatMonitoringTime from '../../../utils/formatMonitoringTime';
import { monitoringPageSizes } from '../../../utils/monitoringFilters';

export { incidentStatuses };
const count = new Intl.NumberFormat('id-ID');

export default function Index({ records, summary, filters, as_of }) {
    const [status, setStatus] = useState(filters.status);
    const [perPage, setPerPage] = useState(filters.per_page);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const errors = usePage().props.errors ?? {};
    const id = useId();
    const formRef = useRef(null);
    const errorRef = useRef(null);
    const errorSignature = JSON.stringify(errors);
    useEffect(() => { setStatus(filters.status); setPerPage(filters.per_page); }, [filters.status, filters.per_page]);
    useEffect(() => { if (Object.keys(errors).length) focusFormErrors(formRef.current, errorRef.current, errors); }, [errorSignature]);
    function load(event) {
        event?.preventDefault();
        setError('');
        const fail = () => { setError('Pembaruan gagal. Data belum diperbarui; periksa koneksi lalu coba kembali.'); return false; };
        router.get('/monitoring/incidents', { status, per_page: perPage }, { onStart: () => setLoading(true), onFinish: () => setLoading(false), onNetworkError: fail, onHttpException: fail });
    }
    const items = [
        { label: 'Total histori insiden', value: records.total, icon: 'incidents' },
        { label: 'Insiden terbuka', value: summary.open, icon: 'alert', tone: 'warning' },
        { label: 'Selesai ditangani', value: summary.resolved, icon: 'checkCircle', tone: 'success' },
        { label: 'Alarm palsu', value: summary.false_alarm, icon: 'bellOff', tone: 'neutral' },
    ];
    const header = <MonitoringHeader title="Seluruh insiden"
        description="Histori sepanjang waktu, termasuk insiden selesai dan alarm palsu. Pembaruan dilakukan secara manual."
        asOf={as_of} currentPage="incidents">
        <Link href="/monitoring/open-incidents" className="ui-button ui-button--secondary"><NavigationIcon name="alert" />Lihat antrean terbuka</Link>
    </MonitoringHeader>;

    return <AppLayout brandTheme contentClassName="ui-monitoring-page ui-monitoring-list-page ui-incident-history-list" pageHeader={header}>
        <Head title="Seluruh insiden · Silansia" />
        <MonitoringListSummary items={items} />
        <section className="ui-monitoring-filters" aria-labelledby={id + '-filter'}>
            <div className="ui-monitoring-filters__heading">
                <h2 id={id + '-filter'}><NavigationIcon name="filter" />Filter histori insiden</h2>
                <p className="ui-monitoring-copy">Mencakup seluruh status kejadian sepanjang waktu.</p>
            </div>
            <form ref={formRef} onSubmit={load} aria-busy={loading}>
                <div className="ui-monitoring-filter-grid ui-incident-history-filter-grid">
                    <div className="ui-field-group">
                        <label htmlFor={id + '-status'} className="ui-field-label">Status</label>
                        <select id={id + '-status'} name="status" value={status} onChange={(event) => setStatus(event.target.value)}
                            aria-invalid={Boolean(errors.status)} aria-describedby={errors.status ? id + '-status-error' : undefined} className="ui-field-control">
                            <option value="">Semua status</option>
                            {Object.entries(incidentStatuses).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                        </select>
                        {errors.status && <p id={id + '-status-error'} className="ui-field-error">{errors.status}</p>}
                    </div>
                    <div className="ui-field-group">
                        <label htmlFor={id + '-per-page'} className="ui-field-label">Per halaman</label>
                        <select id={id + '-per-page'} name="per_page" value={perPage} onChange={(event) => setPerPage(event.target.value)}
                            aria-invalid={Boolean(errors.per_page)} aria-describedby={errors.per_page ? id + '-per-page-error' : undefined} className="ui-field-control">
                            {monitoringPageSizes.map((n) => <option key={n}>{n}</option>)}
                        </select>
                        {errors.per_page && <p id={id + '-per-page-error'} className="ui-field-error">{errors.per_page}</p>}
                    </div>
                    <Button type="submit" processing={loading}>{loading ? 'Memuat…' : 'Terapkan / muat ulang'}</Button>
                </div>
                {error && <p role="alert" className="ui-incident-error">{error}</p>}
                {Object.keys(errors).length > 0 && <div ref={errorRef} role="alert" tabIndex={-1} className="ui-incident-error">{Object.entries(errors).map(([key, message]) => <p key={key}>{message}</p>)}</div>}
            </form>
        </section>
        <MonitoringSection title="Kejadian terbaru" description="Urutan kejadian terbaru, sesuai data tersimpan." className="ui-monitoring-data"
            actions={<StatusBadge className="ui-monitoring-result-count">{count.format(records.total)} insiden tercatat</StatusBadge>}>
            {!records.data.length
                ? <EmptyState title="Tidak ada insiden pada halaman dan filter ini."
                    description="Histori sepanjang waktu, termasuk insiden selesai dan alarm palsu, tampil sesuai data tersimpan."
                    icon={<NavigationIcon name="incidents" />} />
                : <TableFrame label="Insiden seluruh waktu">
                    <table className="ui-incident-table"><caption className="sr-only">Insiden seluruh waktu</caption>
                        <thead><tr>{['Kejadian', 'Kamera / lokasi historis', 'Status / identitas', 'Detail'].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
                        <tbody>{records.data.map((record) => <tr key={record.id}>
                            <td><time dateTime={record.occurred_at} className="ui-incident-time">{formatMonitoringTime(record.occurred_at)}</time></td>
                            <td><p className="ui-incident-entity">{record.camera_name}</p><IncidentContext context={record.context} /></td>
                            <td><IncidentStatus status={record.status} /><p className="ui-incident-table__note">{record.is_verified ? 'Jatuh terverifikasi' : 'Belum/tidak terverifikasi'}</p><p className="ui-incident-table__note">{record.identity_name || 'Identitas belum diketahui'}</p></td>
                            <td><Link href={record.detail_url} className="ui-monitoring-link" aria-label={'Detail insiden ' + formatMonitoringTime(record.occurred_at)}>Buka detail</Link></td>
                        </tr>)}</tbody>
                    </table>
                </TableFrame>}
            <MonitoringPagination page={records} label="insiden" url="/monitoring/incidents" filters={filters} />
        </MonitoringSection>
    </AppLayout>;
}
