import { Head, Link, usePage } from '@inertiajs/react';
import { useId, useRef, useState } from 'react';
import AppLayout from '../../layouts/AppLayout';
import StatusBadge from '../ui/StatusBadge';
import MonitoringHeader from './MonitoringHeader';
import MonitoringFilters from './MonitoringFilters';
import MonitoringStats, { CameraAdministration, formatMonitoringCount } from './MonitoringStats';
import MonitoringActivityTable from './MonitoringActivityTable';
import MonitoringSection from './MonitoringSection';
import MonitoringContextNote from './MonitoringContextNote';
import { MonitoringSnapshotPagination } from './MonitoringPagination';
import OperationPagination from '../OperationPagination';
import NavigationIcon from '../navigation/NavigationIcon';
import IncidentStatus from '../Incidents/IncidentStatus';
import EmptyState from '../ui/EmptyState';
import useMonitoringPages from '../../hooks/useMonitoringPages';
import formatMonitoringTime from '../../utils/formatMonitoringTime';
import { monitoringRangeLabel } from '../../utils/monitoringFilters';

export default function MonitoringDashboard({ filters, as_of, stats, cameras, open_incidents, recent, pending_preview, preview_limit = 30 }) {
    const role = usePage().props.auth.user.role;
    const admin = role === 'admin';
    const caregiver = role === 'perawat';
    const range = monitoringRangeLabel(filters);
    const header = caregiver
        ? <MonitoringHeader compact title="Beranda Perawat" description="Pantau aktivitas penghuni dan tangani insiden untuk seluruh kelas layanan. Status pembayaran tidak membatasi akses pemantauan petugas." asOf={as_of}
            toolbar={<Link className="ui-button ui-button--secondary" href="/perawat/monitoring/cctv"><NavigationIcon name="video" />Monitoring CCTV</Link>} />
        : <MonitoringHeader compact title={admin ? 'Ringkasan monitoring keselamatan' : 'Monitoring keselamatan lansia'}
            description="Pantau rekaman kejadian dan insiden yang tersimpan untuk seluruh kelas layanan. Status pembayaran tidak membatasi monitoring petugas." asOf={as_of}>
            <StatusBadge tone={admin ? 'warning' : 'info'}>{admin ? 'Pengawasan Admin · baca saja' : 'Penanganan oleh Perawat melalui detail insiden'}</StatusBadge>
        </MonitoringHeader>;
    return (
        <AppLayout brandTheme pageHeader={header} contentClassName="ui-monitoring-page ui-safety-dashboard">
            <Head title={caregiver ? 'Beranda Perawat · Silansia' : 'Monitoring Admin · Silansia'} />
            {caregiver ? <CaregiverPriorityView filters={filters} range={range} open={open_incidents} pending={pending_preview} recent={recent} stats={stats} /> : <>
                <dl className="ui-safety-overview" aria-label="Ringkasan keselamatan">
                    <SafetyMetric label="Menunggu tindak lanjut" value={open_incidents.pending} icon="incidents" tone="warning">
                        <Link href="/monitoring/open-incidents?status=pending" className="ui-monitoring-link">Lihat pending</Link>
                    </SafetyMetric>
                    <SafetyMetric label="Diakui · belum selesai" value={open_incidents.acknowledged} icon="clock" tone="info">
                        <Link href="/monitoring/open-incidents?status=acknowledged" aria-label="Lihat insiden diakui di seluruh waktu" className="ui-monitoring-link">Seluruh waktu</Link>
                    </SafetyMetric>
                    <SafetyMetric label={`Deteksi fall (${range})`} value={stats.fall_detections} icon="alert" tone="danger">
                        <span>Gait: {formatMonitoringCount(stats.gait_observations)}</span>
                    </SafetyMetric>
                    {admin && <SafetyMetric label="Kamera terdaftar" value={cameras.registered} icon="video" tone="positive">
                        <span>{formatMonitoringCount(cameras.active)} aktif · {formatMonitoringCount(cameras.inactive)} nonaktif</span>
                    </SafetyMetric>}
                </dl>
                <MonitoringViews admin={admin} pending={pending_preview} recent={recent} filters={filters} limit={preview_limit} />
                <div className={admin ? 'ui-safety-details ui-safety-details--inventory' : 'ui-safety-details'}>
                    <MonitoringSection title="Aktivitas periode terpilih" description={range + ' · Maksimal 90 hari'} className="ui-safety-period"
                        actions={<MonitoringFilters compact filters={filters} url={admin ? '/admin/monitoring' : '/perawat'} mode="dashboard" />}>
                        <MonitoringStats compact stats={stats} />
                    </MonitoringSection>
                    {admin && <CameraAdministration cameras={cameras} />}
                </div>
            </>}
        </AppLayout>
    );
}

function CaregiverPriorityView({ filters, range, open, pending, recent, stats }) {
    const { rows, page, changePage } = useMonitoringPages(pending, 2);
    return <>
        <div className="ui-caregiver-priority">
            <MonitoringSection title="Antrean prioritas" icon="incidents" description="Insiden yang belum diakui, diurutkan dari kejadian tertua." className="ui-caregiver-priority__panel"
                actions={<Link href="/monitoring/open-incidents" className="ui-button ui-button--secondary">Lihat antrean lengkap <span aria-hidden="true">→</span></Link>}>
                {rows.length ? <ol className="ui-caregiver-priority__queue">{rows.map((record) => <li key={record.id}>
                    <span className="ui-caregiver-priority__icon ui-caregiver-priority__icon--warning"><NavigationIcon name="alert" /></span>
                    <div className="ui-caregiver-priority__entry">
                        <p><strong>{record.context.state === 'tracked' ? record.context.room.name : record.camera.name}</strong>
                            <IncidentStatus status={record.fall.status} /></p>
                        <p>{record.context.state === 'tracked' && <>{record.camera.name} <span aria-hidden="true">·</span> </>}
                            <time dateTime={record.occurred_at}>{formatMonitoringTime(record.occurred_at)}</time></p>
                    </div>
                    <Link href={record.fall.detail_url} className="ui-button ui-button--secondary">Buka detail insiden <span aria-hidden="true">→</span></Link>
                </li>)}</ol> : <EmptyState icon={<NavigationIcon name="incidents" />} title="Tidak ada insiden yang belum diakui." description="Insiden yang sedang ditangani tetap tersedia di antrean." />}
                <div className="ui-monitoring-data-pagination">
                    <OperationPagination page={page} label="antrean prioritas" onPageChange={changePage} />
                </div>
            </MonitoringSection>
            <MonitoringSection title="Status antrean" description="Insiden terbuka dari seluruh waktu.">
                <dl className="ui-caregiver-priority__status">
                    <SafetyMetric label="Belum diakui" value={open.pending} icon="alert" tone="warning">
                        <Link href="/monitoring/open-incidents?status=pending" className="ui-monitoring-link">Lihat antrean</Link>
                    </SafetyMetric>
                    <SafetyMetric label="Dalam penanganan" value={open.acknowledged} icon="clock" tone="info">
                        <Link href="/monitoring/open-incidents?status=acknowledged" className="ui-monitoring-link">Lanjutkan penanganan</Link>
                    </SafetyMetric>
                </dl>
            </MonitoringSection>
        </div>
        <div className="ui-safety-details ui-caregiver-priority__activity">
            <MonitoringSection title="Aktivitas terbaru" icon="records" description={range} className="ui-monitoring-data"
                summary={<div className="ui-caregiver-priority__activity-meta">
                    <span><strong>{formatMonitoringCount(stats.fall_detections)}</strong> Deteksi Fall</span>
                    <span><strong>{formatMonitoringCount(stats.gait_observations)}</strong> Observasi Gait</span>
                </div>}
                actions={<div className="ui-caregiver-priority__activity-actions">
                    <MonitoringFilters compact filters={filters} url="/perawat" mode="dashboard" />
                    <Link href={'/monitoring/records?' + new URLSearchParams(filters)} className="ui-monitoring-link">Lihat rekaman periode ini <span aria-hidden="true">→</span></Link>
                </div>}>
                <SnapshotTable records={recent} label="aktivitas terbaru" />
            </MonitoringSection>
        </div>
    </>;
}

function SafetyMetric({ label, value, icon, tone, children }) {
    return <div>
        <dt>{label}<span className="ui-safety-overview__icon" data-tone={tone}><NavigationIcon name={icon} /></span></dt>
        <dd><strong>{formatMonitoringCount(value)}</strong>{children}</dd>
    </div>;
}

function MonitoringViews({ admin, pending, recent, filters, limit }) {
    const id = useId();
    const tabs = useRef([]);
    const [active, setActive] = useState(0);
    const views = ['Antrean insiden terbuka', `Aktivitas terbaru (maks. ${limit})`];

    function navigate(event) {
        const target = { ArrowLeft: 1 - active, ArrowRight: 1 - active, Home: 0, End: 1 }[event.key];
        if (typeof target !== 'number') return;
        event.preventDefault();
        setActive(target);
        tabs.current[target]?.focus();
    }

    return (
        <section className="ui-safety-views ui-monitoring-data" aria-label="Daftar kejadian keselamatan">
            <div className="ui-safety-views__header">
                <div role="tablist" aria-label="Tampilan kejadian">
                    {views.map((label, index) => <button key={label} id={id + '-view-' + index} type="button" role="tab"
                        ref={(element) => { tabs.current[index] = element; }} aria-selected={active === index} aria-controls={id + '-panel-' + index}
                        tabIndex={active === index ? 0 : -1} onClick={() => setActive(index)} onKeyDown={navigate}>{label}</button>)}
                </div>
                <nav aria-label="Daftar monitoring">
                    <Link href="/monitoring/records" className="ui-monitoring-link">Semua rekaman</Link>
                    <Link href="/monitoring/incidents" className="ui-monitoring-link">Seluruh insiden</Link>
                </nav>
            </div>
            <div role="tabpanel" id={id + '-panel-0'} aria-labelledby={id + '-view-0'} tabIndex={0} hidden={active !== 0} className="ui-safety-views__panel">
                <p className="ui-monitoring-copy">Menampilkan hingga {limit} insiden pending tertua dari seluruh waktu. {admin ? 'Admin membaca dan mengawasi. Perawat menangani insiden melalui halaman detail.' : 'Buka halaman detail untuk menangani insiden.'}</p>
                <SnapshotTable records={pending} label="antrean insiden terbuka"
                    emptyMessage="Tidak ada insiden pending tercatat. Periksa juga insiden yang sudah diakui dan belum selesai." />
            </div>
            <div role="tabpanel" id={id + '-panel-1'} aria-labelledby={id + '-view-1'} tabIndex={0} hidden={active !== 1} className="ui-safety-views__panel">
                <div className="ui-safety-views__intro">
                    <p className="ui-monitoring-copy">Maksimal {limit} rekaman terbaru dalam periode terpilih, berdasarkan waktu kejadian.</p>
                    <Link href={'/monitoring/records?' + new URLSearchParams(filters)} className="ui-monitoring-link">Lihat rekaman periode ini</Link>
                </div>
                <SnapshotTable records={recent} label="aktivitas terbaru" />
            </div>
        </section>
    );
}

function SnapshotTable({ records, label, emptyMessage }) {
    const { rows, ...pagination } = useMonitoringPages(records);

    return <>
        <MonitoringActivityTable records={rows} emptyMessage={emptyMessage} />
        <MonitoringSnapshotPagination label={label} {...pagination} />
        {records.length > 0 && <MonitoringContextNote />}
    </>;
}

export { default as ContextNote } from './MonitoringContextNote';
