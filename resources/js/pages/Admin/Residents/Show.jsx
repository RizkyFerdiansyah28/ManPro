import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementActionFeedback from '../../../components/Management/ManagementActionFeedback';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import OperationSummary from '../../../components/OperationSummary';
import ResidentDetails from '../../../components/ResidentDetails';
import InitialPackageSummary from '../../../components/InitialPackageSummary';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import { useConfirmation } from '../../../components/ui/ConfirmationProvider';
import nameInitials from '../../../utils/nameInitials';

const birthDateFormat = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export default function Show({ resident, operations, initialPackage = null, initialPackageRequired = false, canReplacePackage = false }) {
    const status = useForm({ confirm_status_change: true });
    const confirm = useConfirmation();
    async function changeStatus({ currentTarget }) {
        if (status.processing) return;
        const label = resident.is_active ? 'Nonaktifkan lansia' : 'Aktifkan lansia';
        if (!await confirm({
            title: label + '?',
            description: `Status administrasi ${resident.name} akan berubah. Biodata dan riwayat tetap tersimpan.`,
            confirmLabel: label, tone: resident.is_active ? 'danger' : 'positive', icon: 'resident',
        }) || !currentTarget.isConnected) return;
        status.post(`/admin/residents/${resident.id}/${resident.is_active ? 'deactivate' : 'activate'}`);
    }
    const birthDate = birthDateFormat.format(new Date(`${resident.birth_date}T00:00:00Z`));
    const packagePath = `/admin/residents/${resident.id}/initial-package`;
    const canPreviewPackage = resident.is_active && !operations.enrollment && !operations.stay && (!initialPackage || canReplacePackage);
    return (
        <ManagementLayout brandTheme className="ui-resident-profile" headerMeta={(
            <span className="ui-resident-profile__status" data-active={resident.is_active}>{resident.is_active ? 'Aktif' : 'Nonaktif'}</span>
        )}>
            <Head title="Detail lansia · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div>
                    <h1 className="ui-management-title">Detail lansia</h1>
                    <p>Ringkasan biodata, keluarga penanggung jawab, kamar, dan layanan aktif.</p>
                </div>
                <div className="ui-management-actions ui-resident-profile__header-actions">
                    <Link href="/admin/residents" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Daftar lansia</Link>
                    {initialPackage && <Link href={packagePath + '?view=saved'}
                        className={`ui-button ui-button--${canPreviewPackage ? 'secondary' : 'primary'}`}>Lihat paket awal</Link>}
                    {canPreviewPackage && <Link href={packagePath} className="ui-button ui-button--primary">{initialPackage
                        ? 'Pratinjau tagihan pengganti' : 'Pratinjau paket awal'}</Link>}
                </div>
            </div></ManagementPageHeader>

            <section className="ui-resident-card ui-resident-profile__identity" aria-labelledby="resident-profile-name">
                <div className="ui-directory-identity">
                    <span className="ui-directory-avatar" aria-hidden="true">{nameInitials(resident.name)}</span>
                    <div>
                        <h2 id="resident-profile-name">{resident.name}</h2>
                        <p>{resident.age} tahun <span aria-hidden="true">·</span> Lahir {birthDate}</p>
                    </div>
                </div>
                <div className="ui-management-actions">
                    <Link href={`/admin/residents/${resident.id}/edit`} className="ui-button ui-button--primary"><NavigationIcon name="edit" />Edit biodata / keluarga</Link>
                    <Button processing={status.processing} variant="secondary" type="button" disabled={status.processing} onClick={changeStatus}>{status.processing ? 'Memperbarui…' : resident.is_active ? 'Nonaktifkan lansia' : 'Aktifkan lansia'}</Button>
                </div>
            </section>
            <ManagementActionFeedback errors={status.errors} />
            <div className="ui-resident-profile__grid">
                <ResidentDetails resident={resident} birthDate={birthDate} />
                <div className="ui-resident-profile__operations">
                    <OperationSummary resident={resident} operations={operations} initialPackage={initialPackage} initialPackageRequired={initialPackageRequired} stacked />
                    <Link href={`/admin/residents/${resident.id}/operations`} className="ui-button ui-button--secondary ui-resident-profile__history">Lihat riwayat masa tinggal dan enrollment <span aria-hidden="true">→</span></Link>
                </div>
            </div>
            {initialPackage && <InitialPackageSummary record={initialPackage} admin
                serviceState={operations.enrollment ? (operations.stay ? 'staying' : 'enrollment_only') : 'none'} />}
            {resident.is_active && <p className="ui-resident-notice ui-resident-notice--warning"><NavigationIcon name="info" /><span>Penonaktifan ditolak bila masih ada masa tinggal atau enrollment aktif. Halaman ini tidak menutup relasi atau mengubah riwayat secara otomatis.</span></p>}
        </ManagementLayout>
    );
}
