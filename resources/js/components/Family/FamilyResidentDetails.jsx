import StatusBadge from '../ui/StatusBadge';
import { InvoiceStatus, useInvoiceDay } from '../Billing/InvoiceParts';
import { initialPackageProgress } from '../../utils/payments/initialPackageProgress';
import formatPrice from '../../utils/formatPrice';
import { CctvStatus } from '../Monitoring/CctvStatus';
import { FamilyBenefitStatus } from './FamilyBenefitAvailability';
import { familyCurrentService, familyRoomTypeLabel } from './FamilyServiceSummary';

export default function FamilyResidentDetails({ resident, camera, cameraDecision = resident.entitlement?.benefits?.family_live_cctv }) {
    const today = useInvoiceDay();
    const birthDate = resident.birth_date ? new Date(`${resident.birth_date}T00:00:00`) : null;
    const validDate = birthDate && !Number.isNaN(birthDate.getTime());
    const formattedDate = validDate
        ? new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }).format(birthDate)
        : 'Belum tersedia';
    const { enrollment, stay } = familyCurrentService(resident.service);
    const room = [stay?.room_code, stay?.room_name].filter(Boolean).join(' · ');
    const record = resident.initial_package;
    const invoice = record?.invoice;

    return <section className="ui-family-detail__overview" aria-label="Ringkasan lansia">
        <OverviewCard title="Biodata lansia" badge={<StatusBadge tone={resident.is_active === true ? 'positive' : 'neutral'}>{resident.is_active === true ? 'Aktif' : resident.is_active === false ? 'Nonaktif' : 'Belum tersedia'}</StatusBadge>}
            value={resident.name || 'Belum tersedia'}>
            <span className="sr-only">Tanggal lahir </span>{validDate ? <time dateTime={resident.birth_date}>{formattedDate}</time> : formattedDate}
            <span aria-hidden="true"> · </span><span className="sr-only">Usia saat data dimuat </span>{resident.age == null ? 'Belum tersedia' : `${resident.age} tahun`}
        </OverviewCard>
        <OverviewCard title="Kamar & kelas" badge={stay && <StatusBadge>{familyRoomTypeLabel(enrollment)}</StatusBadge>}
            value={room || 'Kamar belum tercatat'}>
            {enrollment?.service_class?.name || 'Kelas layanan belum tersedia'}
        </OverviewCard>
        <OverviewCard title="Tagihan pertama" badge={invoice && <InvoiceStatus invoice={invoice} today={today} />}
            value={invoice ? formatPrice(invoice.amount) : 'Tagihan belum tersedia'}>
            {invoice && initialPackageProgress(record, resident.service?.state)[1]}
        </OverviewCard>
        <OverviewCard title="Simulasi CCTV" badge={camera ? <CctvStatus status={camera.status} />
            : <FamilyBenefitStatus status={cameraDecision?.status === 'allowed' ? 'unavailable' : cameraDecision?.status ?? 'unavailable'} />}
            value={camera?.name || 'Simulasi kamera'}>
            {camera?.status === 'active' ? 'Video simulasi tersedia' : camera?.status === 'inactive' ? 'Kamera dinonaktifkan oleh Admin.'
                : cameraDecision?.status === 'allowed' ? 'Sumber video belum tersedia' : cameraDecision?.reason}
        </OverviewCard>
    </section>;
}

function OverviewCard({ title, badge, value, children }) {
    return <div className="ui-family-section ui-family-detail__metric">
        <div className="ui-family-detail__metric-heading"><h2>{title}</h2>{badge}</div>
        <p className="ui-family-detail__metric-value">{value}</p>
        {children && <p className="ui-family-detail__metric-note">{children}</p>}
    </div>;
}
