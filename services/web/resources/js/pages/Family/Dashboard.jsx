import { Head, Link, usePage } from '@inertiajs/react';
import AppLayout from '../../layouts/AppLayout';
import EmptyState from '../../components/ui/EmptyState';
import FamilyPageHeader from '../../components/Family/FamilyPageHeader';
import FamilyResidentCard from '../../components/Family/FamilyResidentCard';
import FamilyRefresh from '../../components/Family/FamilyRefresh';
import NavigationIcon from '../../components/navigation/NavigationIcon';
import OperationPagination from '../../components/OperationPagination';

const counts = [['residents', 'Lansia terkait'], ['active_residents', 'Lansia aktif administratif'], ['staying', 'Masa tinggal tercatat'], ['enrolled', 'Layanan tercatat'], ['needs_review', 'Informasi perlu diperiksa']];
const quickActions = [
    ['Monitoring CCTV', '/keluarga/monitoring/cctv', 'video'],
    ['Riwayat insiden', '/keluarga/insiden', 'records'],
    ['Laporan Gait', '/keluarga/laporan-gait', 'resident'],
    ['Notifikasi darurat', '/keluarga/notifikasi', 'bell'],
];

export default function Dashboard({ summary, residents, as_of }) {
    const { auth } = usePage().props;
    const header = <FamilyRefresh asOf={as_of} renderControls={({ timestamp, button, notice }) => <>
        <FamilyPageHeader title={`Selamat datang, ${auth.user.name}.`}
            description="Lihat informasi lansia yang terhubung dengan akun Anda berdasarkan data yang tercatat saat halaman dimuat."
            details={timestamp} actions={button} />
        {notice}
    </>} />;
    return <AppLayout pageHeader={header}><Head title="Beranda Keluarga · Silansia" />
        <div className="ui-family-page ui-family-dashboard">
            <section aria-labelledby="family-summary-heading">
                <div className="ui-family-dashboard__summary-header">
                    <h2 id="family-summary-heading">Ringkasan administratif</h2>
                    <p>Jumlah berikut berasal dari data yang dimuat, terpisah dari informasi kesehatan.</p>
                </div>
                <dl className="ui-family-counts">{counts.map(([key, title]) => <div key={key}><dt>{title}</dt><dd>{summary[key]}</dd></div>)}</dl>
                {summary.needs_review > 0 && <p className="ui-family-notice ui-family-notice--warning">Sebagian informasi layanan perlu diperiksa Admin. Jumlah masa tinggal dan layanan hanya mencakup informasi yang dapat dipastikan.</p>}
            </section>
            <section className="ui-family-section" aria-labelledby="family-quick-actions-heading">
                <h2 id="family-quick-actions-heading">Aksi cepat</h2>
                <ul className="ui-family-dashboard__actions">
                    {quickActions.map(([label, href, icon]) => <li key={href}>
                        <Link href={href} className="ui-button ui-button--secondary">
                            <NavigationIcon name={icon} /><span>{label}</span><span aria-hidden="true">→</span>
                        </Link>
                    </li>)}
                </ul>
            </section>
            <section className="ui-family-section ui-family-section--list" aria-labelledby="family-residents-heading">
                <div className="ui-family-section__header">
                    <div><h2 id="family-residents-heading">Lansia keluarga Anda</h2><p>Buka detail untuk melihat biodata, layanan, dan kamar yang tercatat.</p></div>
                    <Link href="/keluarga/residents" className="ui-button ui-button--secondary">Lihat daftar lengkap <span aria-hidden="true">→</span></Link>
                </div>
                <div className="ui-family-dashboard__resident-list">
                    {residents.data.length ? <ul className="ui-family-residents">{residents.data.map((resident) => <FamilyResidentCard key={resident.id} resident={resident} headingLevel="h3" compact />)}</ul>
                        : <EmptyState icon={<NavigationIcon name="resident" />} title="Belum ada lansia yang terhubung" description="Hubungi Admin panti bila hubungan keluarga perlu diperbarui. Data akan ditampilkan sesuai hubungan dengan akun Anda." />}
                </div>
                <div className="ui-family-pagination ui-monitoring-data-pagination"><OperationPagination page={residents} label="lansia keluarga" /></div>
            </section>
            <div className="ui-family-dashboard__notes">
                <section className="ui-family-section" aria-labelledby="family-scope-heading">
                    <span className="ui-family-dashboard__note-icon"><NavigationIcon name="info" /></span>
                    <div><h2 id="family-scope-heading">Cakupan informasi portal</h2>
                        <p>Notifikasi darurat, riwayat insiden, laporan Gait, dan CCTV simulasi mengikuti hak akses tiap lansia. Tidak adanya data bukan bukti kondisi aman.</p></div>
                </section>
                <section className="ui-family-section" aria-labelledby="family-billing-heading">
                    <span className="ui-family-dashboard__note-icon"><NavigationIcon name="invoice" /></span>
                    <div><h2 id="family-billing-heading">Tagihan &amp; pembayaran</h2>
                        <p>Lihat tagihan dan status pembayaran simulasi untuk lansia yang terhubung dengan akun Anda.</p></div>
                    <Link href="/keluarga/tagihan" className="ui-button ui-button--secondary">Tagihan <span aria-hidden="true">→</span></Link>
                </section>
            </div>
        </div>
    </AppLayout>;
}

