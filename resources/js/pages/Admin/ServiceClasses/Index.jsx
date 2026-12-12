import { Head, Link } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import EmptyState from '../../../components/ui/EmptyState';
import StatusBadge from '../../../components/ui/StatusBadge';
import formatPrice from '../../../utils/formatPrice';

export default function Index({ classes }) {
    return (
        <ManagementLayout brandTheme className="ui-service-classes">
            <Head title="Kelas layanan · Silansia" />
            <ManagementPageHeader>
                <h1 className="ui-management-title">Kelas layanan</h1>
                <p>Atur nama, tarif bulanan, dan ketersediaan tiga kelas layanan.</p>
            </ManagementPageHeader>
            {classes.length ? <div className="ui-service-classes__grid">{classes.map((item) => (
                <section key={item.id} className="ui-service-class-card ui-service-class-card--catalog" data-vip={item.code === 'vip'}>
                    <div className="ui-service-class-card__badges">
                        <span className="ui-service-class-code">{item.code}</span>
                        <StatusBadge tone={item.is_active ? 'positive' : 'neutral'} className="ui-service-class-card__status">{item.is_active ? 'Aktif' : 'Nonaktif'}</StatusBadge>
                    </div>
                    <div>
                        <h2>{item.name}</h2>
                        <p className="ui-service-class-card__room">
                            <NavigationIcon name={item.room_type === 'private' ? 'bed' : 'people'} />
                            Kamar {item.room_type === 'private' ? 'pribadi, kapasitas 1' : 'bersama'}
                        </p>
                    </div>
                    <dl className="ui-service-class-card__price">
                        <div><dt>Tarif per bulan</dt><dd>{formatPrice(item.monthly_price)}</dd></div>
                    </dl>
                    <div className="ui-service-class-card__rooms">
                        <p>{item.active_rooms_count} kamar aktif dari {item.rooms_count} kamar</p>
                        <progress aria-hidden="true" value={item.active_rooms_count} max={item.rooms_count || 1} />
                    </div>
                    {!item.is_canonical && <p role="alert" className="ui-management-note ui-management-note--danger">Konfigurasi manfaat perlu diperiksa operator.</p>}
                    <Link href={`/admin/service-classes/${item.id}`} aria-label={`Lihat kelas layanan ${item.name}`} className="ui-button ui-button--primary">Lihat detail <span aria-hidden="true">→</span></Link>
                </section>
            ))}</div> : <EmptyState icon={<NavigationIcon name="class" />} title="Belum ada kelas layanan" description="Hubungi operator untuk menyiapkan data kelas resmi." />}
        </ManagementLayout>
    );
}
