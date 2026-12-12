import { Head, Link } from '@inertiajs/react';
import AppLayout from '../../../layouts/AppLayout';
import FamilyPageHeader from '../../../components/Family/FamilyPageHeader';
import FamilyResidentDetails from '../../../components/Family/FamilyResidentDetails';
import FamilyServiceSummary from '../../../components/Family/FamilyServiceSummary';
import FamilyBenefitAvailability from '../../../components/Family/FamilyBenefitAvailability';
import FamilyCameraPreview from '../../../components/Family/FamilyCameraPreview';
import FamilyRefresh from '../../../components/Family/FamilyRefresh';
import InitialPackageSummary from '../../../components/InitialPackageSummary';
import familyCctvCamera from '../../../utils/familyCctvCamera';
import useCctvSnapshot from '../../../utils/useCctvSnapshot';

export default function Show(props) {
    return <ResidentDetailsPage key={`${props.resident.id}:${props.as_of}`} {...props} />;
}

function ResidentDetailsPage({ resident, as_of }) {
    const currentService = ['staying', 'enrollment_only'].includes(resident.service?.state) && Boolean(resident.service.enrollment);
    const access = resident.entitlement?.benefits?.family_live_cctv;
    const initialCamera = familyCctvCamera(resident.camera, resident.id, access);
    const { snapshot } = useCctvSnapshot(initialCamera ? `/keluarga/residents/${resident.id}/camera` : null,
        { camera: initialCamera, access }, { checkOnMount: true });
    const camera = familyCctvCamera(snapshot?.camera, resident.id, snapshot?.access);
    const entitlement = initialCamera ? { ...resident.entitlement, benefits: {
        ...resident.entitlement.benefits,
        family_live_cctv: snapshot?.access ?? { status: 'unavailable', reason: 'Status kamera belum dapat diperbarui.' },
    } } : resident.entitlement;
    const header = <div className="ui-family-detail-header">
        <FamilyRefresh asOf={as_of} renderControls={({ timestamp, button, notice }) => <>
            <FamilyPageHeader title={resident.name || 'Detail lansia keluarga'} description="Informasi lansia yang terhubung dengan akun Anda. Jika biodata atau hubungan keluarga perlu diperbarui, hubungi Admin panti."
                details={timestamp} actions={<>
                    <Link href="/keluarga/residents" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Daftar lansia</Link>
                    {button}
                </>} />
            {notice}
        </>} />
    </div>;
    return <AppLayout pageHeader={header}>
        <Head title="Detail lansia keluarga · Silansia" />
        <div className="ui-family-page ui-family-detail">
            <FamilyResidentDetails resident={resident} camera={camera} cameraDecision={entitlement?.benefits?.family_live_cctv} />
            <div className="ui-family-detail__row">
                <FamilyServiceSummary service={resident.service} />
                {resident.initial_package?.invoice
                    ? <InitialPackageSummary record={resident.initial_package} serviceState={resident.service?.state} />
                    : <section className="ui-family-section" aria-labelledby="family-resident-billing">
                        <h2 id="family-resident-billing">Tagihan dan pembayaran</h2>
                        <p className="ui-family-section-description">Buka daftar tagihan untuk memeriksa status pembayaran saat layanan tagihan tersedia.</p>
                        <div className="ui-family-detail__package-actions"><Link href="/keluarga/tagihan" className="ui-button ui-button--secondary">Lihat tagihan</Link></div>
                    </section>}
            </div>
            <div className="ui-family-detail__row" data-camera={Boolean(camera)}>
                {camera && <FamilyCameraPreview camera={camera} />}
                <FamilyBenefitAvailability catalog={currentService ? resident.service.catalog_benefits : null} entitlement={entitlement} camera={camera} residentId={resident.id} />
            </div>
            <p className="ui-family-detail__note">Status administratif terpisah dari masa tinggal, layanan, dan kondisi kesehatan. Hubungi Admin panti bila biodata perlu diperbarui.</p>
        </div>
    </AppLayout>;
}
