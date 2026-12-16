import { Head, Link, router, usePage, usePoll } from '@inertiajs/react';
import { useState } from 'react';
import AppLayout from '../../layouts/AppLayout';
import FamilyPageHeader from '../../components/Family/FamilyPageHeader';
import FamilyRefresh from '../../components/Family/FamilyRefresh';
import { FamilyBenefitStatus } from '../../components/Family/FamilyBenefitAvailability';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import StatusBadge from '../../components/ui/StatusBadge';
import OperationPagination from '../../components/OperationPagination';
import NavigationIcon from '../../components/navigation/NavigationIcon';
import formatMonitoringTime from '../../utils/formatMonitoringTime';

const screens = {
    notifications: { title: 'Notifikasi darurat', path: '/keluarga/notifikasi', description: 'Pemberitahuan dalam portal muncul setelah Perawat memverifikasi kejadian jatuh dan identitas lansia.' },
    incidents: { title: 'Riwayat insiden terverifikasi', path: '/keluarga/insiden', description: 'Lihat kejadian jatuh yang telah diverifikasi oleh Perawat untuk lansia yang Anda pilih.' },
    gait: { title: 'Laporan Gait', path: '/keluarga/laporan-gait', description: 'Lihat ringkasan observasi berjalan yang dapat dikaitkan dengan lansia yang Anda pilih.' },
};
const periods = { daily: 'Harian', weekly: 'Mingguan', monthly: 'Bulanan' };
const categories = [
    ['walking_normal', 'Berjalan normal', 'positive', 'resident'],
    ['walking_abnormal', 'Berjalan tidak normal', 'warning', 'alert'],
    ['no_walking_detected', 'Tidak terdeteksi aktivitas berjalan', 'info', 'clock'],
];
const calendarDate = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'Asia/Jakarta' });

function reportRange(from, until) {
    const days = until === from ? [from] : [from, until];
    return days.map(day => calendarDate.format(new Date(`${day}T00:00:00+07:00`))).join(' – ');
}

function NotificationRefresh() {
    usePoll(15000, { preserveScroll: true, only: ['residents', 'selected', 'access', 'records', 'as_of'] });
    return null;
}

export default function Monitoring(props) {
    return <MonitoringScreen key={`${props.mode}:${props.selected?.id}:${props.period}:${props.date}`} {...props} />;
}

function MonitoringScreen({ mode, residents, selected, access, as_of, records, period, date, today, from, until, counts = [] }) {
    const { title, path, description } = screens[mode];
    const gait = mode === 'gait';
    const [residentId, setResidentId] = useState(selected?.id ?? '');
    const [selectedPeriod, setPeriod] = useState(period ?? 'monthly');
    const [selectedDate, setDate] = useState(date ?? '');
    const [busy, setBusy] = useState(false);
    const { errors } = usePage().props;
    const header = <FamilyRefresh asOf={as_of} showIcon renderControls={({ timestamp, button, notice }) => <div className="ui-family-monitoring-heading">
        <FamilyPageHeader title={title} description={description} details={as_of && timestamp} actions={button} />{notice}
    </div>} />;

    function applyFilters(event) {
        event.preventDefault();
        const selectedResidentChanged = residentId !== selected?.id;
        router.get(path, { resident_id: residentId, ...(gait ? { date: selectedDate, ...(!selectedResidentChanged ? { period: selectedPeriod } : {}) } : {}) },
            { onStart: () => setBusy(true), onFinish: () => setBusy(false) });
    }

    return <AppLayout pageHeader={header}><Head title={`${title} · Silansia`} />
        <div className="ui-family-page ui-family-monitoring">
            {mode === 'notifications' && selected && !busy && (!records || records.current_page === 1) && <NotificationRefresh />}
            {residents.length > 0 && <section className="ui-family-section ui-family-monitoring__filter" aria-label="Filter pemantauan keluarga">
                {errors && Object.keys(errors).length > 0 && <p className="ui-family-notice ui-family-notice--error" role="alert">Filter tidak valid. Periksa pilihan lansia atau tanggal.</p>}
                <form onSubmit={applyFilters} className="ui-family-monitoring__form" data-gait={gait} aria-busy={busy}>
                    <label className="ui-field-group"><span className="ui-field-label">Pilih lansia</span>
                        <select className="ui-field-control" value={residentId} onChange={event => setResidentId(event.target.value)} disabled={busy}>
                            {residents.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                        </select>
                    </label>
                    {gait && <>
                        <label className="ui-field-group"><span className="ui-field-label">Periode laporan</span>
                            <select className="ui-field-control" value={selectedPeriod} onChange={event => setPeriod(event.target.value)} disabled={busy}>
                                {Object.entries(periods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                            </select>
                        </label>
                        <label className="ui-field-group"><span className="ui-field-label">Tanggal acuan (WIB)</span>
                            <input className="ui-field-control" type="date" value={selectedDate} max={today} onChange={event => setDate(event.target.value)} required disabled={busy} />
                        </label>
                    </>}
                    <Button type="submit" processing={busy} disabled={busy}>Terapkan</Button>
                </form>
            </section>}
            {!selected ? <EmptyState icon={<NavigationIcon name="resident" />} title="Belum ada lansia terhubung" description="Hubungi Admin panti bila hubungan keluarga perlu diperbarui." />
                : <section className="ui-family-section" aria-labelledby="family-monitoring-result">
                    <div className="ui-family-section__header ui-family-monitoring__result-heading">
                        <div><h2 id="family-monitoring-result">{gait ? 'Ringkasan observasi' : mode === 'notifications' ? 'Pemberitahuan terbaru' : 'Kejadian terverifikasi'}</h2>
                            <p>{selected.name}{selected.class_name && ` · ${selected.class_name}`}</p>
                            {gait && access?.status === 'allowed' && from && until && <p>Periode laporan: {reportRange(from, until)} (WIB)</p>}</div>
                        <div>
                            <FamilyBenefitStatus status={access?.status} />
                            {mode === 'notifications' && access?.status === 'allowed' && records && <span aria-live="polite">
                                <StatusBadge tone="neutral">{records.total.toLocaleString('id-ID')} notifikasi terverifikasi</StatusBadge>
                            </span>}
                        </div>
                    </div>
                    {access?.status !== 'allowed' ? <div className="ui-family-context-note">
                        <p>{access?.reason ?? 'Akses perlu diperiksa oleh Admin.'}</p>
                        {access?.status === 'payment_restricted' && <Link href="/keluarga/tagihan" className="ui-family-link">Buka Tagihan</Link>}
                    </div> : gait ? <GaitSummary counts={counts} /> : <IncidentList mode={mode} records={records} residentId={selected.id} />}
                </section>}
        </div>
    </AppLayout>;
}

function IncidentList({ mode, records, residentId }) {
    const notifications = mode === 'notifications';
    return <div className="ui-family-monitoring__result">
        {records.data.length ? <ol className="ui-family-monitoring__events">{records.data.map(row => <li key={row.id}>
            <span className="ui-family-monitoring__event-icon"><NavigationIcon name={notifications ? 'shield' : 'incidents'} /></span>
            <div className="ui-family-monitoring__event-copy">
                <h3>Jatuh terverifikasi oleh Perawat</h3>
                {row.video_simulation && <StatusBadge tone="info">Simulasi berbasis video</StatusBadge>}
                <div className="ui-family-monitoring__timestamps">
                    <p>Kejadian <time dateTime={row.occurred_at}>{formatMonitoringTime(row.occurred_at)}</time></p>
                    <p>Diverifikasi <time dateTime={row.verified_at}>{formatMonitoringTime(row.verified_at)}</time></p>
                </div>
            </div>
            <StatusBadge tone={row.status === 'resolved' ? 'positive' : 'info'}>{row.status === 'resolved' ? 'Selesai ditangani' : 'Dalam penanganan'}</StatusBadge>
        </li>)}</ol> : <EmptyState icon={<NavigationIcon name="incidents" />} title="Belum ada kejadian terverifikasi yang dapat ditampilkan" />}
        <div className="ui-monitoring-pagination ui-monitoring-data-pagination ui-family-monitoring__pager">
            <OperationPagination page={records} label={notifications ? 'notifikasi darurat' : 'riwayat insiden'}
                afterSummary={notifications && <Link href={'/keluarga/insiden?' + new URLSearchParams({ resident_id: residentId })} className="ui-family-link">Lihat riwayat insiden <span aria-hidden="true">→</span></Link>} />
        </div>
    </div>;
}

function GaitSummary({ counts }) {
    const modelDemoCount = counts.reduce((total, row) => total + (row.exhibition_model_total ?? 0), 0);
    return <div className="ui-family-monitoring__result">
        {counts.length ? <dl className="ui-family-monitoring__metrics">{categories.map(([key, label, tone, icon]) => <div key={key}>
            <dt><StatusBadge tone={tone}>{label}</StatusBadge><NavigationIcon name={icon} /></dt>
            <dd>{counts.find(row => row.category === key)?.total ?? 0}</dd>
        </div>)}</dl> : <EmptyState icon={<NavigationIcon name="resident" />} title="Belum ada observasi yang dapat ditampilkan" description="Observasi yang belum dapat dikaitkan dengan lansia tidak masuk laporan ini." />}
        {modelDemoCount > 0 && <p className="ui-family-monitoring__note">{modelDemoCount} observasi berasal dari inferensi model pada klip simulasi pameran.</p>}
        <p className="ui-family-monitoring__note">Angka merangkum jumlah observasi aktivitas berjalan yang tercatat pada periode terpilih.</p>
    </div>;
}
