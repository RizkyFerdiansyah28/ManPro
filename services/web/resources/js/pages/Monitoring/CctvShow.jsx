import { Head, Link } from '@inertiajs/react';
import { useId, useState } from 'react';
import AppLayout from '../../layouts/AppLayout';
import IncidentStatus, { incidentStatuses } from '../../components/Incidents/IncidentStatus';
import CameraSimulationPlayer from '../../components/Monitoring/CameraSimulationPlayer';
import { CctvStatus } from '../../components/Monitoring/CctvStatus';
import MonitoringSection from '../../components/Monitoring/MonitoringSection';
import { MonitoringSnapshotPagination } from '../../components/Monitoring/MonitoringPagination';
import NavigationIcon from '../../components/navigation/NavigationIcon';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import StatusBadge from '../../components/ui/StatusBadge';
import formatMonitoringTime from '../../utils/formatMonitoringTime';
import useCctvSnapshot from '../../utils/useCctvSnapshot';
import useMonitoringPages from '../../hooks/useMonitoringPages';

const gaitLabels = {
    walking_normal: 'Berjalan normal',
    walking_abnormal: 'Berjalan tidak normal',
    no_walking_detected: 'Tidak terdeteksi aktivitas berjalan',
};
const eventTypes = { all: 'Semua', fall: 'Fall', gait: 'Gait' };

function eventStatus(event) {
    if (event.type === 'fall') return event.incident_status ?? 'missing';
    return gaitLabels[event.gait_category] ? 'recorded' : 'missing';
}

export default function CctvShow(props) {
    return <CameraDetail key={props.snapshot.camera.id} {...props} />;
}

function CameraDetail({ snapshot: initial, path, listPath }) {
    const { snapshot, failure, retry } = useCctvSnapshot(path, initial);
    const camera = snapshot?.camera?.id === initial.camera.id ? snapshot.camera : null;
    const simulation = camera?.simulation;
    const title = simulation?.name ?? 'Detail kamera';
    const header = <header className="ui-management-header">
        <div className="ui-management-actions">
            <div>
                <div className="ui-cctv-title"><h1 className="ui-management-title">{title}</h1>{simulation && <CctvStatus status={simulation.status} />}</div>
                {camera && <p>{[camera.class_name, simulation.room?.code, simulation.room?.name].filter(Boolean).join(' · ')}</p>}
            </div>
            <Link href={listPath} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Kembali ke Monitoring CCTV</Link>
        </div>
    </header>;

    return <AppLayout brandTheme contentClassName="ui-monitoring-page ui-cctv ui-cctv-detail" pageHeader={header}>
        <Head title={title + ' · Monitoring CCTV'} />
        {camera ? <>
            <section className="ui-cctv-video" aria-label="Tayangan kamera">
                <CameraSimulationPlayer detail simulation={simulation} mediaPath={`/monitoring/cameras/${camera.id}/simulation/media`} onRefresh={retry} />
            </section>
            <CameraEvents events={snapshot.events} name={title} />
        </> : <div className="ui-cctv-unavailable">
            <EmptyState title={failure === 'denied' ? 'Akses CCTV ditolak.' : failure ? 'Data kamera belum dapat diperbarui.' : 'Memeriksa kamera…'} />
            {failure && failure !== 'denied' && <Button variant="secondary" onClick={retry}>Coba lagi</Button>}
        </div>}
    </AppLayout>;
}

function CameraEvents({ events, name }) {
    const groupId = useId();
    const [type, setType] = useState('all');
    const [status, setStatus] = useState('');
    const counts = { all: events.length, fall: 0, gait: 0 };
    for (const event of events) counts[event.type]++;
    const visibleEvents = events.filter(event => (type === 'all' || event.type === type) && (!status || eventStatus(event) === status));
    const { rows, ...pagination } = useMonitoringPages(visibleEvents);
    const statuses = {
        ...(type !== 'gait' ? incidentStatuses : {}),
        ...(type !== 'fall' ? { recorded: 'Tercatat' } : {}),
        missing: 'Rincian belum tersedia',
    };

    const filters = <div className="ui-cctv-event-filters">
        <fieldset>
            <legend className="sr-only">Jenis kejadian</legend>
            {Object.entries(eventTypes).map(([value, label]) => <label key={value}>
                <input type="radio" name={groupId} value={value} className="sr-only" checked={type === value}
                    onChange={() => { setType(value); setStatus(''); pagination.changePage(1); }} />
                <span>{label} ({counts[value]})</span>
            </label>)}
        </fieldset>
        <select aria-label="Status kejadian" className="ui-field-control" value={status} onChange={event => { setStatus(event.target.value); pagination.changePage(1); }}>
            <option value="">Semua status</option>
            {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
    </div>;

    return <MonitoringSection title="Notifikasi kamera ini" description={`Hingga 30 kejadian Fall dan Gait terbaru untuk ${name}. Diperbarui setiap 15 detik saat halaman aktif.`}
        actions={filters} className="ui-cctv-events">
        {!visibleEvents.length ? <EmptyState icon={<NavigationIcon name="records" />} title={events.length ? 'Tidak ada kejadian yang cocok dengan filter.' : 'Belum ada kejadian tercatat untuk kamera ini.'} />
            : <ol className="ui-cctv-event-list">{rows.map(event => <CameraEvent key={event.id} event={event} />)}</ol>}
        <MonitoringSnapshotPagination label="notifikasi kamera" {...pagination} />
    </MonitoringSection>;
}

function CameraEvent({ event }) {
    const fall = event.type === 'fall';
    const status = eventStatus(event);
    return <li data-attention={status === 'pending'}>
        <span className="ui-cctv-event__icon" data-type={event.type}><NavigationIcon name={fall ? 'alert' : 'resident'} /></span>
        <div>
            <div className="ui-cctv-event__tags">
                <StatusBadge tone={fall ? 'danger' : 'info'}>{fall ? 'Deteksi Fall' : 'Observasi Gait'}</StatusBadge>
                {fall && event.incident_status ? <IncidentStatus status={status} /> : <StatusBadge>{status === 'recorded' ? 'Tercatat' : 'Rincian belum tersedia'}</StatusBadge>}
                <time dateTime={event.occurred_at}>{formatMonitoringTime(event.occurred_at)}</time>
            </div>
            <p>{fall ? 'Dugaan jatuh terdeteksi.' : gaitLabels[event.gait_category] ?? 'Kategori observasi belum tersedia.'}</p>
        </div>
        <Link href={event.detail_url} className="ui-monitoring-link">{event.has_incident ? 'Buka detail insiden' : 'Lihat rekaman'} <span aria-hidden="true">→</span></Link>
    </li>;
}
