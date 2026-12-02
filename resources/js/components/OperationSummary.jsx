import { Link } from '@inertiajs/react';
import formatOperationalTime from '../utils/formatOperationalTime';
import formatPrice from '../utils/formatPrice';

export default function OperationSummary({ resident, operations, initialPackage = null, initialPackageRequired = false }) {
    const { stay, enrollment } = operations;
    const onboarding = initialPackage && initialPackage.activation_status !== 'activated';
    const canActivate = initialPackage?.activation_status === 'awaiting_activation'
        && initialPackage.invoice.status === 'paid' && initialPackage.activation_today === true;
    const needsInitialPackage = initialPackageRequired && !initialPackage;
    return (
        <section className="ui-management-two-column" aria-label="Penempatan dan layanan saat ini">
            <div className="ui-management-panel">
                <h2 className="ui-management-section-title">Kamar saat ini</h2>
                {stay ? <><p className="mt-4 text-lg font-semibold">{stay.room.code} · {stay.room.name}</p><p className="mt-2 text-sm text-ui-neutral">{stay.room.service_class.name}</p><p className="mt-2 text-xs text-ui-text-secondary">Mulai {formatOperationalTime(stay.started_at)} WIB</p></> : <p className="mt-4 text-sm text-ui-text-secondary">Belum ada masa tinggal aktif.</p>}
                {!stay && resident.is_active && enrollment && <Link href={`/admin/residents/${resident.id}/stays/create`} className="ui-management-link">{initialPackage ? 'Tentukan kamar' : 'Mulai masa tinggal'}</Link>}
            </div>
            <div className="ui-management-panel">
                <h2 className="ui-management-section-title">Enrollment saat ini</h2>
                {enrollment ? <><p className="mt-4 text-lg font-semibold">{enrollment.service_class.name}</p><p className="mt-2 text-sm text-ui-neutral">Snapshot tarif: {formatPrice(enrollment.monthly_price)} / bulan</p><p className="mt-2 text-xs text-ui-text-secondary">Mulai {formatOperationalTime(enrollment.started_at)} WIB</p></> : <p className="mt-4 text-sm text-ui-text-secondary">{needsInitialPackage ? 'Konfirmasi paket awal dan lunasi tagihan pertama sebelum aktivasi.' : 'Belum ada enrollment aktif. Buat enrollment sebelum penempatan.'}</p>}
                {!enrollment && resident.is_active && needsInitialPackage &&
                    <Link href={`/admin/residents/${resident.id}/initial-package`} className="ui-management-link">Pilih paket awal</Link>}
                {!enrollment && resident.is_active && !needsInitialPackage && (!onboarding || canActivate) &&
                    <Link href={`/admin/residents/${resident.id}/enrollments/create`} className="ui-management-link">{onboarding ? 'Aktifkan layanan' : 'Buat enrollment'}</Link>}
                {!enrollment && resident.is_active && onboarding && !canActivate &&
                    <p className="ui-field-hint">{initialPackage.activation_status === 'awaiting_activation'
                        ? 'Aktivasi tersedia pada rencana tanggal mulai WIB.'
                        : 'Aktivasi memerlukan tagihan Lunas dan rencana layanan yang sah.'}</p>}
            </div>
        </section>
    );
}
