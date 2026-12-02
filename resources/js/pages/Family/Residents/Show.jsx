import { Head, Link } from '@inertiajs/react';
import AppLayout from '../../../layouts/AppLayout';
import FamilyPageHeader from '../../../components/Family/FamilyPageHeader';
import FamilyResidentDetails from '../../../components/Family/FamilyResidentDetails';
import FamilyServiceSummary from '../../../components/Family/FamilyServiceSummary';
import FamilyBenefitAvailability from '../../../components/Family/FamilyBenefitAvailability';
import FamilyCameraPreview from '../../../components/Family/FamilyCameraPreview';
import FamilyRefresh from '../../../components/Family/FamilyRefresh';
import InitialPackageSummary from '../../../components/InitialPackageSummary';

export default function Show({ resident, as_of }) {
    const currentService = ['staying', 'enrollment_only'].includes(resident.service?.state) && Boolean(resident.service.enrollment);
    const mediaPath = resident.camera?.media_path;
    const showCamera = resident.entitlement?.benefits?.family_live_cctv?.status === 'allowed'
        && resident.camera?.kind === 'simulation_mp4'
        && typeof mediaPath === 'string'
        && mediaPath.startsWith(`/keluarga/residents/${resident.id}/camera/`)
        && /^\/keluarga\/residents\/[\da-f-]{36}\/camera\/[\da-f-]{36}\/media$/i.test(mediaPath);
    return <AppLayout>
        <Head title="Detail lansia keluarga · Silansia" />
        <div className="ui-family-page">
            <FamilyPageHeader title={resident.name || 'Detail lansia keluarga'} description="Informasi lansia yang terhubung dengan akun Anda. Jika biodata atau hubungan keluarga perlu diperbarui, hubungi Admin panti.">
                <Link href="/keluarga/residents" className="ui-family-link">← Lansia keluarga Anda</Link>
            </FamilyPageHeader>
            <FamilyRefresh asOf={as_of} />
            <FamilyResidentDetails resident={resident} />
            <FamilyServiceSummary service={resident.service} />
            {resident.initial_package && <InitialPackageSummary record={resident.initial_package} serviceState={resident.service?.state} />}
            <section className="ui-family-section" aria-labelledby="family-resident-billing">
                <h2 id="family-resident-billing">Tagihan dan pembayaran</h2>
                <p className="ui-family-section-description">Buka daftar tagihan untuk memeriksa status pembayaran saat layanan tagihan tersedia.</p>
                <Link href="/keluarga/tagihan" className="ui-family-link">Lihat tagihan</Link>
            </section>
            <FamilyBenefitAvailability catalog={currentService ? resident.service.catalog_benefits : null} entitlement={resident.entitlement} simulatedCctv={showCamera} />
            {showCamera && <FamilyCameraPreview key={mediaPath} camera={resident.camera} residentId={resident.id} />}
        </div>
    </AppLayout>;
}
