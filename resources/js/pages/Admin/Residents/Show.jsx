import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementActionFeedback from '../../../components/Management/ManagementActionFeedback';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import OperationSummary from '../../../components/OperationSummary';
import ResidentDetails from '../../../components/ResidentDetails';
import InitialPackageSummary from '../../../components/InitialPackageSummary';
import Button from '../../../components/ui/Button';

export default function Show({ resident, operations, initialPackage = null, initialPackageRequired = false, canReplacePackage = false }) {
    const status = useForm({ confirm_status_change: true });
    function changeStatus() {
        if (status.processing) return;
        if (!window.confirm(`${resident.is_active ? 'Nonaktifkan' : 'Aktifkan'} lansia ${resident.name}? Data dan riwayat tetap disimpan.`)) return;
        status.post(`/admin/residents/${resident.id}/${resident.is_active ? 'deactivate' : 'activate'}`);
    }
    return (
        <ManagementLayout>
            <Head title="Detail lansia · Silansia" />
            <ManagementPageHeader><Link href="/admin/residents" className="ui-management-link">← Daftar lansia</Link>
            <h1 className="ui-management-title">Detail lansia</h1></ManagementPageHeader>
            <ResidentDetails resident={resident} />
            {initialPackage && <InitialPackageSummary record={initialPackage} admin
                serviceState={operations.enrollment ? (operations.stay ? 'staying' : 'enrollment_only') : 'none'} />}
            {canReplacePackage && resident.is_active && !operations.enrollment && !operations.stay &&
                <Link href={`/admin/residents/${resident.id}/initial-package`} className="ui-management-link">Pratinjau tagihan pengganti</Link>}
            {!initialPackage && !initialPackageRequired && resident.is_active && !operations.enrollment && !operations.stay && <section className="ui-management-panel">
                <h2 className="ui-management-section-title">Pendaftaran layanan</h2>
                <p className="ui-field-hint">Tinjau paket dan rencana tanggal mulai yang disepakati bersama Keluarga.</p>
                <Link href={`/admin/residents/${resident.id}/initial-package`} className="ui-management-link">Pratinjau paket awal</Link>
            </section>}
            <OperationSummary resident={resident} operations={operations} initialPackage={initialPackage} initialPackageRequired={initialPackageRequired} />
            <Link href={`/admin/residents/${resident.id}/operations`} className="ui-management-link">Lihat riwayat masa tinggal dan enrollment →</Link>
            <div className="ui-management-actions">
                <Link href={`/admin/residents/${resident.id}/edit`} className="ui-button ui-button--primary">Edit biodata / keluarga</Link>
                <Button processing={status.processing} variant="secondary" type="button" disabled={status.processing} onClick={changeStatus}>{status.processing ? 'Memperbarui…' : resident.is_active ? 'Nonaktifkan lansia' : 'Aktifkan lansia'}</Button>
            </div>
            <p className="mt-5 text-sm leading-6 text-ui-text-secondary">Penonaktifan ditolak bila masih ada masa tinggal atau enrollment aktif. Halaman ini tidak menutup relasi atau mengubah riwayat secara otomatis.</p>
            <ManagementActionFeedback errors={status.errors} />
        </ManagementLayout>
    );
}
