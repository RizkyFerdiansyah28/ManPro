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
import { monitoringRangeLabel } from '../../utils/monitoringFilters';

export default function MonitoringDashboard({ filters, as_of, stats, cameras, open_incidents, recent, pending_preview }) {
    const admin = usePage().props.auth.user.role === 'admin';
    const range = monitoringRangeLabel(filters);
    const header = <MonitoringHeader compact title={admin ? 'Ringkasan monitoring keselamatan' : 'Monitoring keselamatan lansia'} description="Pantau rekaman kejadian dan insiden yang tersimpan untuk seluruh kelas layanan. Status pembayaran tidak membatasi monitoring petugas." asOf={as_of}>
        <StatusBadge tone={admin ? 'warning' : 'info'}>{admin ? 'Pengawasan Admin · baca saja' : 'Penanganan oleh Perawat melalui detail insiden'}</StatusBadge>
    </MonitoringHeader>;
    return (
        <AppLayout brandTheme pageHeader={header} contentClassName="ui-monitoring-page ui-safety-dashboard">
            <Head title={'Monitoring ' + (admin ? 'Admin' : 'Perawat') + ' · Silansia'} />
            <dl className="ui-safety-overview" aria-label="Ringkasan keselamatan">
                <div><dt>Menunggu tindak lanjut</dt><dd><strong>{formatMonitoringCount(open_incidents.pending)}</strong><Link href="/monitoring/open-incidents?status=pending" className="ui-monitoring-link">Lihat pending</Link></dd></div>
                <div><dt>Diakui · belum selesai</dt><dd><strong>{formatMonitoringCount(open_incidents.acknowledged)}</strong><Link href="/monitoring/open-incidents?status=acknowledged" aria-label="Lihat insiden diakui di seluruh waktu" className="ui-monitoring-link">Seluruh waktu</Link></dd></div>
                <div><dt>{`Deteksi fall (${range})`}</dt><dd><strong>{formatMonitoringCount(stats.fall_detections)}</strong><span>Gait: {formatMonitoringCount(stats.gait_observations)}</span></dd></div>
                {admin && <div><dt>Kamera terdaftar</dt><dd><strong>{formatMonitoringCount(cameras.registered)}</strong><span>{formatMonitoringCount(cameras.active)} aktif · {formatMonitoringCount(cameras.inactive)} nonaktif</span></dd></div>}
            </dl>
            <MonitoringViews admin={admin} pending={pending_preview} recent={recent} filters={filters} />
            <div className={admin ? 'ui-safety-details ui-safety-details--inventory' : 'ui-safety-details'}>
                <MonitoringSection title="Aktivitas periode terpilih" description={range + ' · Maksimal 90 hari'} className="ui-safety-period"
                    actions={<MonitoringFilters compact filters={filters} url={admin ? '/admin/monitoring' : '/perawat'} mode="dashboard" />}>
                    <MonitoringStats compact stats={stats} />
                </MonitoringSection>
                {admin && <CameraAdministration cameras={cameras} />}
            </div>
        </AppLayout>
    );
}

function MonitoringViews({ admin, pending, recent, filters }) {
    const id = useId();
    const tabs = useRef([]);
    const [active, setActive] = useState(0);
    const views = ['Antrean insiden terbuka', 'Aktivitas terbaru (maks. 10)'];

    function navigate(event) {
        const target = { ArrowLeft: 1 - active, ArrowRight: 1 - active, Home: 0, End: 1 }[event.key];
        if (typeof target !== 'number') return;
        event.preventDefault();
        setActive(target);
        tabs.current[target]?.focus();
    }

    return (
        <section className="ui-safety-views" aria-label="Daftar kejadian keselamatan">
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
                <p className="ui-monitoring-copy">Pending tertua mencakup maksimal lima insiden dari seluruh waktu. {admin ? 'Admin membaca dan mengawasi. Perawat menangani insiden melalui halaman detail.' : 'Buka halaman detail untuk menangani insiden.'}</p>
                <MonitoringActivityTable records={pending} emptyMessage="Tidak ada insiden pending tercatat. Periksa juga insiden yang sudah diakui dan belum selesai." />
                {pending.length > 0 && <MonitoringContextNote />}
            </div>
            <div role="tabpanel" id={id + '-panel-1'} aria-labelledby={id + '-view-1'} tabIndex={0} hidden={active !== 1} className="ui-safety-views__panel">
                <div className="ui-safety-views__intro">
                    <p className="ui-monitoring-copy">Maksimal 10 rekaman terbaru dalam periode terpilih, berdasarkan waktu kejadian.</p>
                    <Link href={'/monitoring/records?' + new URLSearchParams(filters)} className="ui-monitoring-link">Lihat rekaman periode ini</Link>
                </div>
                <MonitoringActivityTable records={recent} />
                {recent.length > 0 && <MonitoringContextNote />}
            </div>
        </section>
    );
}

export { default as ContextNote } from './MonitoringContextNote';
