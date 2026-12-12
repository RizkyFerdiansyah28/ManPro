import { Head, Link, usePage } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import OperationPagination from '../../../components/OperationPagination';
import OperationSummary from '../../../components/OperationSummary';
import EmptyState from '../../../components/ui/EmptyState';
import StatusBadge from '../../../components/ui/StatusBadge';
import TableFrame from '../../../components/ui/TableFrame';
import formatOperationalTime from '../../../utils/formatOperationalTime';
import formatPrice from '../../../utils/formatPrice';

const countFormat = new Intl.NumberFormat('id-ID');

function PeriodEnd({ value }) {
    return value ? <>{formatOperationalTime(value)} WIB</> : <StatusBadge tone="positive">Masih aktif</StatusBadge>;
}

export default function Index({ resident, operations, stays, enrollments, initialPackage = null, initialPackageRequired = false }) {
    const { url } = usePage();
    const detail = `/admin/residents/${resident.id}`;
    const params = new URLSearchParams(url.split('?')[1]);
    const showEnrollments = params.get('history') === 'enrollments';
    params.delete('history');
    const staysUrl = params.size ? `${detail}/operations?${params}` : `${detail}/operations`;
    params.set('history', 'enrollments');
    const enrollmentsUrl = `${detail}/operations?${params}`;

    return <ManagementLayout brandTheme className="ui-resident-operations">
        <Head title="Masa tinggal dan layanan · Silansia" />
        <ManagementPageHeader><div className="ui-management-actions">
            <div><h1 className="ui-management-title">Masa tinggal dan layanan</h1><p>{resident.name}</p></div>
            <Link href={detail} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Detail lansia</Link>
        </div></ManagementPageHeader>

        <div className="ui-resident-operations__current">
            <OperationSummary resident={resident} operations={operations} initialPackage={initialPackage} initialPackageRequired={initialPackageRequired} withCloseActions />
            <p className="ui-resident-notice ui-resident-operations__note"><NavigationIcon name="info" /><span>Enrollment boleh aktif tanpa kamar. Masa tinggal memerlukan enrollment aktif dengan kelas yang sesuai. Penutupan dilakukan terpisah, tanpa pemindahan atau penutupan otomatis.</span></p>
        </div>

        <section className="ui-directory-list ui-resident-history" aria-label="Riwayat layanan lansia">
            <nav className="ui-resident-history__tabs" aria-label="Jenis riwayat">
                <Link href={staysUrl} preserveScroll aria-current={!showEnrollments ? 'page' : undefined}><NavigationIcon name="bed" />Riwayat masa tinggal <span>{countFormat.format(stays.total)}</span></Link>
                <Link href={enrollmentsUrl} preserveScroll aria-current={showEnrollments ? 'page' : undefined}><NavigationIcon name="class" />Riwayat enrollment <span>{countFormat.format(enrollments.total)}</span></Link>
            </nav>
            <div hidden={showEnrollments}>
                <TableFrame label="Tabel riwayat masa tinggal" emptyState={!stays.data.length && <EmptyState title="Belum ada riwayat masa tinggal." icon={<NavigationIcon name="bed" />} />}>
                    <table className="ui-management-table ui-directory-table ui-resident-history__table">
                        <thead><tr><th scope="col">Kamar</th><th scope="col">Kelas layanan</th><th scope="col">Mulai</th><th scope="col">Selesai</th></tr></thead>
                        <tbody>{stays.data.map((stay) => <tr key={stay.id}>
                            <th scope="row">{stay.room.code} · {stay.room.name}</th>
                            <td>{stay.room.service_class.name}</td>
                            <td>{formatOperationalTime(stay.started_at)} WIB</td>
                            <td><PeriodEnd value={stay.ended_at} /></td>
                        </tr>)}</tbody>
                    </table>
                </TableFrame>
                <OperationPagination page={stays} label="riwayat masa tinggal" />
            </div>
            <div hidden={!showEnrollments}>
                <TableFrame label="Tabel riwayat enrollment" emptyState={!enrollments.data.length && <EmptyState title="Belum ada riwayat enrollment." icon={<NavigationIcon name="class" />} />}>
                    <table className="ui-management-table ui-directory-table ui-resident-history__table">
                        <thead><tr><th scope="col">Kelas layanan</th><th scope="col">Snapshot tarif</th><th scope="col">Mulai</th><th scope="col">Selesai</th></tr></thead>
                        <tbody>{enrollments.data.map((enrollment) => <tr key={enrollment.id}>
                            <th scope="row">{enrollment.service_class.name}</th>
                            <td>{formatPrice(enrollment.monthly_price)}{enrollment.monthly_price != null && ' / bulan'}</td>
                            <td>{formatOperationalTime(enrollment.started_at)} WIB</td>
                            <td><PeriodEnd value={enrollment.ended_at} /></td>
                        </tr>)}</tbody>
                    </table>
                </TableFrame>
                <OperationPagination page={enrollments} label="riwayat enrollment" />
            </div>
        </section>
    </ManagementLayout>;
}
