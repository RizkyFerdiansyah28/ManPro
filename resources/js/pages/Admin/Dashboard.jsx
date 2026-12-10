import { Head, Link, router } from '@inertiajs/react';
import { useState } from 'react';
import AppLayout from '../../layouts/AppLayout';
import MonitoringSection from '../../components/Monitoring/MonitoringSection';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import formatMonitoringTime from '../../utils/formatMonitoringTime';
import formatPrice from '../../utils/formatPrice';

const number = new Intl.NumberFormat('id-ID');
const percent = new Intl.NumberFormat('id-ID', { style: 'percent', maximumFractionDigits: 1 });
const monthLabel = new Intl.DateTimeFormat('id-ID', { month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' });
const residentList = '/admin/residents?status=active';
const roomList = '/admin/rooms?status=active';
const cameraList = '/admin/cameras?status=';
const paymentList = '/admin/pembayaran';
const unpaidList = '/admin/billing/invoices?status=unpaid&sort=due_date_asc';
const actions = [
    ['Tambah lansia', '/admin/residents/create', 'plus'],
    ['Tambah akun', '/admin/accounts/create', 'people'],
    ['Kelola kamar', '/admin/rooms', 'bed'],
    ['Verifikasi pembayaran', paymentList, 'receipt'],
    ['Monitoring CCTV', '/admin/monitoring/cctv', 'camera'],
    ['Monitoring Keselamatan', '/admin/monitoring', 'shield'],
];

const icons = {
    people: 'M15 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m18 0v-2a4 4 0 0 0-3-3.9M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0m4.5-3.3a3.5 3.5 0 0 1 0 6.6',
    bed: 'M3 5v15m18 0v-6a2 2 0 0 0-2-2H3m0 5h18M7 12V9h5v3m2 0V8h4a2 2 0 0 1 2 2v2',
    camera: 'M15 10l6-3v10l-6-3M4 6h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z',
    receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6',
    plus: 'M12 5v14M5 12h14',
    refresh: 'M20 5v5h-5M4 19v-5h5m10.5-4A8 8 0 0 0 6 7l-2 3m.5 4A8 8 0 0 0 18 17l2-3',
    shield: 'M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10Zm-3-10 2 2 4-4',
    arrow: 'M5 12h14m-6-6 6 6-6 6',
    warning: 'M12 9v4m0 4h.01M10.3 3.8 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z',
};

function Icon({ name }) {
    return <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
        strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}

export default function Dashboard({ as_of, operations, finance }) {
    const { residents, rooms, cameras } = operations;
    const [refreshing, setRefreshing] = useState(false);
    const occupancy = rooms.capacity ? percent.format(rooms.occupied / rooms.capacity) : 'Belum tersedia';

    const pageHeader = <header className="ui-admin-dashboard__header">
        <div className="ui-admin-dashboard__intro">
            <div>
                <div className="ui-admin-dashboard__meta">
                    <span>Ruang kerja Admin / Beranda</span>
                    <p className="ui-admin-dashboard__time" role="status">{refreshing ? 'Memuat pembaruan…' : <>
                        Diperbarui <time dateTime={as_of}>{formatMonitoringTime(as_of)}</time>
                    </>}</p>
                </div>
                <h1>Dashboard Admin</h1>
                <p>Ringkasan lansia, fasilitas, dan pembayaran simulasi SILANSIA.</p>
            </div>
            <div className="ui-admin-dashboard__controls">
                <Button variant="secondary" processing={refreshing} onClick={() => router.reload({
                    only: ['as_of', 'operations', 'finance'], onStart: () => setRefreshing(true), onFinish: () => setRefreshing(false),
                })}>{!refreshing && <Icon name="refresh" />} Perbarui data</Button>
                <Link href={actions[0][1]} className="ui-button ui-button--primary"><Icon name="plus" /> Tambah lansia</Link>
            </div>
        </div>
    </header>;

    return <AppLayout dashboardTheme pageHeader={pageHeader} sidebarStats={{ activeResidents: residents.active, capacity: rooms.capacity, pendingPayments: finance?.pending_count }}>
        <Head title="Dashboard Admin · SILANSIA" />
        <div className="ui-admin-dashboard" aria-busy={refreshing}>
            <ul className="ui-admin-dashboard__overview" aria-label="Ringkasan operasional">
                <Metric icon="people" title="Lansia aktif" value={number.format(residents.active)} detail="Status administrasi lansia" href={residentList} />
                <Metric icon="bed" title="Keterisian kamar" value={occupancy} href={roomList} detail={rooms.capacity
                    ? `${number.format(rooms.occupied)} dari ${number.format(rooms.capacity)} tempat tidur` : 'Belum ada kapasitas aktif'} />
                <Metric icon="camera" title="Kamera aktif" value={number.format(cameras.active)} detail="Status administrasi kamera" href={cameraList + 'active'} />
                <Metric icon="receipt" title="Pembayaran menunggu verifikasi" value={finance ? number.format(finance.pending_count) : 'Tidak tersedia'}
                    detail="Pengajuan pembayaran simulasi" href={paymentList} />
            </ul>

            <div className="ui-admin-dashboard__columns">
                <Attention residents={residents} cameras={cameras} finance={finance} />
                <Finance finance={finance} />
            </div>

            <div className="ui-admin-dashboard__columns">
                <Distribution residents={residents} />
                <MonitoringSection title="Ringkasan fasilitas" description="Kapasitas dihitung dari kamar aktif. Penempatan tetap mengikuti kelas layanan.">
                    <dl className="ui-admin-dashboard__facts">
                        <Fact label="Kamar aktif" value={rooms.active} /><Fact label="Kapasitas tempat tidur" value={rooms.capacity} />
                        <Fact label="Penghuni efektif" value={rooms.occupied} /><Fact label="Tempat tidur tersisa" value={rooms.remaining} />
                        <Fact label="Kamera aktif administrasi" value={cameras.active} /><Fact label="Kamera nonaktif" value={cameras.inactive} />
                    </dl>
                </MonitoringSection>
            </div>

            <MonitoringSection title="Aksi cepat">
                <ul className="ui-admin-dashboard__actions">{actions.map(([label, href, icon]) => <li key={href}>
                    <Link href={href}><Icon name={icon} /><span>{label}</span><Icon name="arrow" /></Link>
                </li>)}</ul>
            </MonitoringSection>
        </div>
    </AppLayout>;
}

function Metric({ icon, title, value, detail, href }) {
    return <li><Link className="ui-admin-dashboard__metric" href={href}>
        <span className="ui-admin-dashboard__metric-icon"><Icon name={icon} /></span>
        <span className="ui-admin-dashboard__metric-label">{title}</span>
        <strong className="ui-admin-dashboard__value">{value}</strong>
        <span className="ui-admin-dashboard__hint">{detail}</span>
    </Link></li>;
}

function Attention({ finance, residents, cameras }) {
    const items = [
        ['Pembayaran menunggu pemeriksaan', finance?.pending_count, paymentList, 'Buka pembayaran'],
        ['Tagihan lewat masa tenggang', finance?.overdue_count, unpaidList, 'Buka daftar belum lunas'],
        ['Lansia dengan enrollment aktif menunggu kamar', residents.awaiting_room, residentList, 'Buka daftar lansia aktif'],
        ['Kamera nonaktif pada kamar aktif berpenghuni', cameras.awaiting_review, cameraList + 'inactive', 'Buka kamera nonaktif'],
    ];

    return <MonitoringSection className="ui-admin-dashboard__attention" title="Perlu tindakan">
        <ul className="ui-admin-dashboard__attention-list">{items.map(([label, value, href, hint]) => <li key={href}>
            <Link className={value > 0 ? 'ui-admin-dashboard__needs-attention' : undefined} href={href}>
                <Icon name={value > 0 ? 'warning' : 'arrow'} />
                <span><strong>{label}</strong><small>{hint}</small></span>
                <span className="ui-admin-dashboard__attention-count">{value == null ? 'Tidak tersedia' : number.format(value)}</span>
            </Link>
        </li>)}</ul>
    </MonitoringSection>;
}

function Finance({ finance }) {
    const receipts = finance?.monthly_receipts;
    const maximum = receipts ? Math.max(...receipts.map(row => Number(row.amount))) : 0;

    return <MonitoringSection className="ui-admin-dashboard__finance" title="Ringkasan keuangan" description="Pembayaran simulasi dan tagihan terkelola.">
        {!finance ? <EmptyState title="Data keuangan tidak tersedia." description="Perbarui data untuk memeriksa kembali." /> : <>
            <dl className="ui-admin-dashboard__finance-totals">
                <MoneyFact label="Terverifikasi bulan ini" amount={receipts.at(-1).amount} />
                <MoneyFact label="Tagihan belum lunas" amount={finance.unpaid_amount} count={finance.unpaid_count} />
                <MoneyFact label="Tunggakan" amount={finance.overdue_amount} count={finance.overdue_count} />
            </dl>
            <h3>Tren penerimaan enam bulan</h3>
            <ul className="ui-admin-dashboard__bars" aria-label="Penerimaan simulasi terverifikasi per bulan dalam WIB">
                {receipts.map(({ month, amount, current }) => <li key={month}>
                    <div><span>{monthLabel.format(new Date(`${month}-01T00:00:00+07:00`))}{current && <small> · sementara</small>}</span>
                        <strong>{formatPrice(amount)}</strong></div>
                    <Bar fraction={maximum ? Number(amount) / maximum : 0} />
                </li>)}
            </ul>
        </>}
    </MonitoringSection>;
}

function MoneyFact({ label, amount, count }) {
    return <div><dt>{label}</dt><dd><strong>{formatPrice(amount)}</strong>
        {count !== undefined && <small>{number.format(count)} tagihan</small>}</dd></div>;
}

function Distribution({ residents }) {
    const categories = [['VIP', 'vip'], ['Kelas 2', 'class_2'], ['Kelas 3', 'class_3'], ['Tanpa enrollment aktif', 'no_enrollment']];
    if (residents.needs_review > 0) categories.push(['Perlu ditinjau', 'needs_review']);

    return <MonitoringSection className="ui-admin-dashboard__distribution" title="Distribusi lansia" description="Berdasarkan enrollment yang berlaku untuk lansia aktif.">
        {residents.active === 0 ? <EmptyState title="Belum ada lansia aktif." /> : <ul className="ui-admin-dashboard__bars">
            {categories.map(([label, key]) => <li key={key}><div><span>{label}</span><strong>{number.format(residents[key])}</strong></div>
                <Bar fraction={residents[key] / residents.active} /></li>)}
        </ul>}
    </MonitoringSection>;
}

function Bar({ fraction }) {
    return <span className="ui-admin-dashboard__track" aria-hidden="true"><span style={{ width: `${fraction * 100}%` }} /></span>;
}

function Fact({ label, value }) {
    return <div><dt>{label}</dt><dd>{number.format(value)}</dd></div>;
}
