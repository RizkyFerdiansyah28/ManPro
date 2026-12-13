import { Head, Link } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import FacilityStatusAction from '../../../components/FacilityStatusAction';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import ServiceBenefits from '../../../components/ServiceBenefits';
import formatPrice from '../../../utils/formatPrice';

export default function Show({ serviceClass: item }) {
    const status = item.is_active ? 'Aktif' : 'Nonaktif';
    return (
        <ManagementLayout brandTheme className="ui-service-classes" headerMeta={<span className="ui-service-class-state" data-active={item.is_active}>{status}</span>}>
            <Head title="Detail kelas layanan · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div>
                    <h1 className="ui-management-title">{item.name}</h1>
                    <p>{item.code} · {item.room_type === 'private' ? 'Kamar pribadi, kapasitas tepat 1' : 'Kamar bersama'}</p>
                </div>
                <Link href="/admin/service-classes" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Kelas layanan</Link>
            </div></ManagementPageHeader>
            {!item.is_canonical && <p role="alert" className="ui-management-note ui-management-note--danger">Konfigurasi kelas tidak sesuai ketentuan. Perubahan diblokir sampai diperiksa operator.</p>}
            <section className="ui-service-class-card ui-service-class-rate">
                <h2>Tarif bulanan</h2>
                <p className="ui-service-class-rate__amount">{formatPrice(item.monthly_price)}</p>
                <p className="ui-service-class-rate__hint">Perubahan tarif hanya berlaku pada konfigurasi kelas. Nominal enrollment dan invoice yang sudah tersimpan tetap dipertahankan.</p>
                <div className="ui-management-actions ui-service-class-rate__actions">
                    <Link href={`/admin/rooms?service_class_id=${item.id}`} className="ui-button ui-button--secondary ui-service-classes__soft-button">Lihat kamar pada kelas ini <span aria-hidden="true">→</span></Link>
                    <Link href={`/admin/service-classes/${item.id}/edit`} className="ui-button ui-button--primary"><NavigationIcon name="edit" />Edit informasi / tarif</Link>
                    <FacilityStatusAction target={item} kind="service-classes" />
                </div>
            </section>
            <dl className="ui-service-class-metrics">
                <div><dt>Kamar aktif / total</dt><dd>{item.active_rooms_count} / {item.rooms_count}</dd></div>
                <div><dt>Stay aktif</dt><dd>{item.active_stays_count}</dd></div>
                <div><dt>Enrollment aktif</dt><dd>{item.active_enrollments_count}</dd></div>
                <div><dt>Kamera tertaut</dt><dd>{item.cameras_count}</dd></div>
            </dl>
            <ServiceBenefits serviceClass={item} />
            {item.is_active && <p className="ui-service-class-note ui-service-class-note--warning"><NavigationIcon name="info" /><span>Penonaktifan ditolak selama masih ada kamar aktif, stay aktif, enrollment aktif, atau kamera tertaut. Tidak ada dependensi yang ditutup otomatis.</span></p>}
        </ManagementLayout>
    );
}
