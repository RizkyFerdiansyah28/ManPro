import { Head, Link, router, useForm, usePoll } from '@inertiajs/react';
import { useEffect, useId, useRef, useState } from 'react';
import AppLayout from '../../layouts/AppLayout';
import OperationPagination from '../../components/OperationPagination';
import MonitoringSection from '../../components/Monitoring/MonitoringSection';
import IncidentStatus from '../../components/Incidents/IncidentStatus';
import NotificationReadAction, { notificationReadChanged } from '../../components/Notifications/NotificationReadAction';
import NavigationIcon from '../../components/navigation/NavigationIcon';
import Button from '../../components/ui/Button';
import StatusBadge from '../../components/ui/StatusBadge';
import EmptyState from '../../components/ui/EmptyState';
import focusFormErrors from '../../utils/focusFormErrors';
import formatMonitoringTime from '../../utils/formatMonitoringTime';
import { notificationReadContext, submitNotificationRead } from '../../utils/notificationRead';

const readStates = { all: 'Semua', unread: 'Belum dibaca', read: 'Sudah dibaca' };

function RefreshInbox() {
    usePoll(20000, { only: ['records', 'as_of'] });
    return null;
}

function InboxSummary({ summary, asOf, live }) {
    const counts = summary.stale ? null : summary.data;
    const metrics = [
        { title: 'Notifikasi belum dibaca', value: counts?.unread_count ?? '—', icon: 'bell', note: 'Status baca terpisah dari penanganan' },
        { title: 'Insiden pending', value: counts?.pending_count ?? '—', icon: 'incidents', note: 'Antrean staf belum diakui' },
        { title: 'Daftar dimuat', value: <time dateTime={asOf}>{formatMonitoringTime(asOf)}</time>, icon: 'clock', note: live ? 'Halaman pertama diperbarui berkala' : 'Daftar dimuat ulang secara manual' },
    ];

    return <dl className="ui-notifications__summary" aria-label="Ringkasan inbox">
        {metrics.map(({ title, value, icon, note }) => <div key={title}>
            <dt>{title}</dt>
            <dd><strong>{value}</strong><small>{note}</small><span className="ui-notifications__metric-icon"><NavigationIcon name={icon} /></span></dd>
        </div>)}
    </dl>;
}

export default function Index({ records, filters, as_of, errors = {}, liveInbox = false }) {
    const [state, setState] = useState(filters.state);
    const [perPage, setPerPage] = useState(filters.per_page);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const context = notificationReadContext(filters, records);
    const all = useForm({ ...context, confirm: false });
    const id = useId();
    const filterRef = useRef(null);
    const allRef = useRef(null);
    const summaryRef = useRef(null);
    const allLock = useRef(false);
    const live = liveInbox && records.current_page === 1;
    const fieldErrors = { ...errors, ...all.errors };
    const signature = JSON.stringify(fieldErrors);
    const fail = () => { setError('Permintaan belum dapat dipastikan. Muat ulang daftar lalu coba kembali.'); return false; };
    useEffect(() => { setState(filters.state); setPerPage(filters.per_page); }, [filters.state, filters.per_page]);
    useEffect(() => {
        if (!Object.keys(fieldErrors).length || all.processing || loading) return;
        focusFormErrors(fieldErrors.confirm ? allRef.current : filterRef.current, summaryRef.current, fieldErrors);
    }, [signature, all.processing, loading]);
    function load(event) {
        event.preventDefault();
        setError('');
        router.get('/notifications', { state, per_page: perPage }, { onStart: () => setLoading(true), onFinish: () => setLoading(false), onNetworkError: fail, onHttpException: fail });
    }
    function readAll(event) {
        event.preventDefault();
        if (all.processing || allLock.current) return;
        setError('');
        submitNotificationRead({
            form: all, lock: allLock, onSuccess: () => { notificationReadChanged(); all.reset('confirm'); },
            onFailure: () => { fail(); },
        });
    }
    const filterId = id + '-filter';
    const header = <header className="ui-incident-page-header ui-notifications__header">
        <h1>Notifikasi saya</h1>
        <p>Pemberitahuan dugaan jatuh untuk staf. Membaca notifikasi tidak mengakui atau menyelesaikan insiden. Status penanganan dapat berubah setelah notifikasi dibuat.</p>
        <Button type="submit" form={filterId} processing={loading}><NavigationIcon name="refresh" /> {loading ? 'Memuat…' : 'Terapkan / muat ulang daftar'}</Button>
    </header>;
    const filter = <form id={filterId} ref={filterRef} onSubmit={load} aria-busy={loading} className="ui-notifications__filters">
        <fieldset className="ui-notifications__status-filter" disabled={loading}>
            <legend className="sr-only">Status baca</legend>
            <div>
                {Object.entries(readStates).map(([value, label]) => <label key={value}>
                    <input className="sr-only" type="radio" name="state" value={value} checked={state === value} onChange={() => setState(value)}
                        aria-invalid={Boolean(fieldErrors.state)} aria-describedby={fieldErrors.state ? id + '-state-error' : undefined} />
                    <span>{label}</span>
                </label>)}
            </div>
            {fieldErrors.state && <p id={id + '-state-error'} className="ui-field-error">{fieldErrors.state}</p>}
        </fieldset>
        <div className="ui-notifications__page-size"><label htmlFor={id + '-per-page'} className="ui-field-label">Per halaman</label>
            <select id={id + '-per-page'} name="per_page" value={perPage} onChange={(event) => setPerPage(event.target.value)} disabled={loading}
                aria-invalid={Boolean(fieldErrors.per_page)} aria-describedby={fieldErrors.per_page ? id + '-per-page-error' : undefined} className="ui-field-control">
                {[15, 30, 50].map((n) => <option key={n}>{n}</option>)}
            </select>
            {fieldErrors.per_page && <p id={id + '-per-page-error'} className="ui-field-error">{fieldErrors.per_page}</p>}
        </div>
    </form>;

    return <AppLayout brandTheme contentClassName="ui-incident-page ui-notifications" pageHeader={header}>{(summary) => <>
            <Head title="Notifikasi saya · Silansia" />
            {live && !loading && !all.processing && <RefreshInbox />}
            {error && <p role="alert" className="ui-incident-error">{error}</p>}
            {Object.keys(fieldErrors).length > 0 && <div ref={summaryRef} role="alert" tabIndex={-1} className="ui-incident-error">{[...new Set(Object.values(fieldErrors))].map((message, index) => <p key={index}>{message}</p>)}</div>}
            <InboxSummary summary={summary} asOf={as_of} live={live} />
            <MonitoringSection title="Inbox insiden" description="Status baca notifikasi terpisah dari status penanganan insiden."
                actions={filter} className="ui-notifications__inbox">
                {!records.data.length
                    ? <EmptyState icon={<NavigationIcon name="bell" />} title="Tidak ada notifikasi pada halaman dan filter ini." description="Periksa juga antrean insiden terbuka." />
                    : <ul className="ui-notification-list">{records.data.map((record) => <li key={record.id} className={record.read_at ? 'ui-notification-item' : 'ui-notification-item ui-notification-item--unread'}>
                    <div className="ui-notification-item__content">
                        <div className="ui-notification-item__meta">
                            <StatusBadge tone={record.read_at ? 'neutral' : 'info'}>{record.read_at ? 'Sudah dibaca' : 'Belum dibaca'}</StatusBadge>
                            <time dateTime={record.created_at} className="ui-incident-time">{formatMonitoringTime(record.created_at)}</time>
                        </div>
                        <p className="ui-notification-message">{record.message}</p>
                        {record.incident && <div className="ui-notification-incident">
                            <span>Status insiden saat ini</span><IncidentStatus status={record.incident.status} />
                            <span className="ui-notification-item__verification">{record.incident.is_verified ? 'Terverifikasi manusia' : 'Belum/tidak terverifikasi'}</span>
                        </div>}
                    </div>
                    <NotificationReadAction key={record.id + ':' + (record.read_at || 'unread')} record={record} context={context}>
                        {record.incident && <Link href={record.incident.detail_url} className="ui-monitoring-link">Buka detail insiden <span aria-hidden="true">→</span></Link>}
                    </NotificationReadAction>
                </li>)}</ul>}
                <div className="ui-notifications__pager"><OperationPagination page={records} label="notifikasi" /></div>
            </MonitoringSection>
            <MonitoringSection title="Tandai seluruh notifikasi saya" className="ui-notifications__mark-all">
                <form ref={allRef} onSubmit={readAll} aria-busy={all.processing} className="ui-notification-read-all">
                    <label htmlFor={id + '-all-confirm'} className="ui-incident-confirm"><input id={id + '-all-confirm'} name="confirm" type="checkbox" required checked={all.data.confirm} disabled={all.processing} onChange={(event) => all.setData('confirm', event.target.checked)} aria-invalid={Boolean(fieldErrors.confirm)} aria-describedby={fieldErrors.confirm ? id + '-all-confirm-error' : undefined} /><span>Tandai seluruh notifikasi insiden saya yang sudah tersimpan saat tindakan diproses, termasuk halaman dan filter lain, sebagai dibaca.</span></label>
                    {fieldErrors.confirm && <p id={id + '-all-confirm-error'} className="ui-field-error">{fieldErrors.confirm}</p>}
                    <Button type="submit" variant="secondary" processing={all.processing}><NavigationIcon name="checkCircle" /> {all.processing ? 'Menyimpan…' : 'Tandai semua sebagai dibaca'}</Button>
                </form>
            </MonitoringSection>
    </>}</AppLayout>;
}
