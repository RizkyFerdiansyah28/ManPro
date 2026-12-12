import { Link } from '@inertiajs/react';
import StatusBadge from '../ui/StatusBadge';

const benefits = [
    ['instant_verified_emergency', 'Notifikasi keluarga setelah verifikasi'],
    ['verified_incident_summary', 'Riwayat insiden terverifikasi'],
    ['monthly_gait_report', 'Rekap gait bulanan'],
    ['weekly_gait_report', 'Rekap gait mingguan'],
    ['daily_gait_report', 'Laporan gait harian'],
    ['family_live_cctv', 'CCTV keluarga (simulasi)'],
];

const decisions = {
    allowed: ['positive', 'Tersedia'],
    not_in_class: ['neutral', 'Tidak termasuk paket'],
    unavailable: ['neutral', 'Belum tersedia'],
    payment_restricted: ['warning', 'Dibatasi karena tunggakan'],
    needs_review: ['warning', 'Perlu pemeriksaan'],
};

const benefitsLinks = {
    instant_verified_emergency: '/keluarga/notifikasi',
    verified_incident_summary: '/keluarga/insiden',
    monthly_gait_report: '/keluarga/laporan-gait',
    weekly_gait_report: '/keluarga/laporan-gait',
    daily_gait_report: '/keluarga/laporan-gait',
    family_live_cctv: '/keluarga/monitoring/cctv',
};

export function FamilyBenefitStatus({ status }) {
    const [tone, summary] = Object.hasOwn(decisions, status) ? decisions[status] : decisions.needs_review;
    return <StatusBadge tone={tone}>{summary}</StatusBadge>;
}

export default function FamilyBenefitAvailability({ catalog, entitlement, camera, residentId }) {
    const benefitsRestricted = benefits.some(([key]) => entitlement?.benefits?.[key]?.status === 'payment_restricted');
    const roomType = { private: 'Kamar privat', shared: 'Kamar bersama' };
    return <section className="ui-family-section" aria-labelledby="family-benefits-heading">
        <h2 id="family-benefits-heading">Ketentuan kelas dan ketersediaan fitur</h2>
        <p className="ui-family-section-description">Monitoring keselamatan dan notifikasi petugas berlaku untuk semua kelas, terlepas dari pembayaran.</p>
        {Object.hasOwn(roomType, catalog?.room_type) && <p className="ui-family-context-note">Tipe kamar dalam paket: <strong>{roomType[catalog.room_type]}</strong></p>}
        {(entitlement || catalog) && <p className="ui-family-section-description">Status pada setiap baris menunjukkan apakah fitur bisa digunakan untuk lansia ini.</p>}
        {entitlement ? <dl className="ui-family-benefits">{benefits.map(([key, label]) => {
            const source = entitlement.benefits?.[key];
            const cctv = key === 'family_live_cctv';
            const decision = cctv && source?.status === 'allowed' && !camera
                ? { status: 'unavailable', reason: 'Sumber video belum tersedia.' } : source;
            const showReason = ['payment_restricted', 'needs_review'].includes(decision?.status)
                || (cctv && decision?.status === 'unavailable');
            const path = benefitsLinks[key];
            const period = key.endsWith('_gait_report') ? key.split('_')[0] : null;
            const url = path && residentId && decision?.status === 'allowed' ? `${path}?${new URLSearchParams({ resident_id: residentId, ...(period ? { period } : {}) })}` : null;
            return <div key={key} className={decision?.status === 'unavailable' ? 'ui-family-benefit--unavailable' : undefined}>
                <dt>{url ? <Link href={url} className="ui-family-link">{label}</Link> : label}</dt>
                <dd><FamilyBenefitStatus status={decision?.status} /></dd>
                {cctv && camera?.status === 'inactive' && <dd className="ui-family-muted">Kamera nonaktif</dd>}
                {showReason && decision?.reason && <dd className="ui-family-muted">{decision.reason}</dd>}
                {catalog?.[key] === true && ['unavailable', 'needs_review', 'payment_restricted'].includes(decision?.status) && <dd className="ui-family-muted">Termasuk paket layanan</dd>}
            </div>;
        })}</dl> : catalog ? <>
            <p className="ui-family-section-description">Daftar ini menunjukkan manfaat yang tercantum dalam kelas layanan. Fitur tambahan keluarga berikut belum tersedia di portal ini.</p>
            <dl className="ui-family-benefits">{benefits.map(([key, label]) => <div key={key}>
                <dt>{label}</dt>
                <dd><StatusBadge tone="neutral">{catalog[key] === true ? 'Tercantum dalam kelas' : catalog[key] === false ? 'Tidak tercantum dalam kelas' : 'Ketentuan belum tersedia'}</StatusBadge><span className="ui-family-muted">Belum tersedia di portal</span></dd>
            </div>)}</dl>
        </> : <p className="ui-family-section-description">Ketentuan kelas belum dapat ditampilkan sampai informasi layanan tersedia dan dapat dipastikan.</p>}
        {benefitsRestricted && <p className="ui-family-context-note"><Link href="/keluarga/tagihan" className="ui-family-link">Lihat Tagihan untuk menyelesaikan tunggakan</Link>.</p>}
        {!entitlement && <>
            <p className="ui-family-context-note">Ketersediaan fitur untuk lansia ini belum dapat dipastikan. Tidak adanya data bukan bukti kondisi aman atau pembayaran lunas.</p>
            <p className="ui-family-context-note">Informasi pembayaran dapat dilihat melalui menu <Link href="/keluarga/tagihan" className="ui-family-link">Tagihan</Link> saat layanannya tersedia pada lingkungan ini.</p>
        </>}
    </section>;
}

