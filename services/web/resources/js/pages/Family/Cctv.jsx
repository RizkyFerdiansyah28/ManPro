import { Head, Link, router } from '@inertiajs/react';
import { useState } from 'react';
import AppLayout from '../../layouts/AppLayout';
import CameraSimulationPlayer from '../../components/Monitoring/CameraSimulationPlayer';
import FamilyPageHeader from '../../components/Family/FamilyPageHeader';
import NavigationIcon from '../../components/navigation/NavigationIcon';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import StatusBadge from '../../components/ui/StatusBadge';
import useCctvSnapshot from '../../utils/useCctvSnapshot';
import familyCctvCamera from '../../utils/familyCctvCamera';

const path = '/keluarga/monitoring/cctv';
const cameraTime = new Intl.DateTimeFormat('id-ID', { timeStyle: 'medium', timeZone: 'Asia/Jakarta' });

export default function Cctv({ residents, snapshot }) {
    return <ResidentCctv key={snapshot?.resident?.id ?? 'empty'} residents={residents} initial={snapshot} />;
}

function ResidentCctv({ residents, initial }) {
    const [pending, setPending] = useState('');
    const [refreshing, setRefreshing] = useState(false);
    const id = residents.find((item) => item.id === initial?.resident?.id)?.id;
    const { snapshot, failure, retry } = useCctvSnapshot(id ? path + '?' + new URLSearchParams({ resident_id: id }) : null, initial);

    async function refresh() {
        setRefreshing(true);
        try { await retry(); } finally { setRefreshing(false); }
    }

    function selectResident(event) {
        const selected = event.target.value;
        setPending(selected);
        router.get(path, { resident_id: selected }, { preserveScroll: true, onFinish: () => setPending('') });
    }

    const resident = snapshot?.resident;
    const access = snapshot?.access;
    const hasSnapshot = id && resident?.id === id && access;
    const camera = hasSnapshot ? familyCctvCamera(snapshot.camera, id, access) : null;
    const header = <FamilyPageHeader title="Monitoring CCTV" description="Pantau simulasi video kamar lansia yang terhubung dengan akun keluarga Anda."
        actions={id && <Button type="button" variant="secondary" onClick={refresh} processing={refreshing} disabled={Boolean(pending) || refreshing}>
            {!refreshing && <NavigationIcon name="refresh" />} {refreshing ? 'Memuat…' : 'Muat ulang data'}
        </Button>} />;
    const cameraDate = camera?.as_of ? new Date(camera.as_of) : null;
    const snapshotTime = cameraDate && Number.isFinite(cameraDate.getTime()) ? `${cameraTime.format(cameraDate)} WIB` : null;

    return <AppLayout pageHeader={header}>
        <Head title="Monitoring CCTV · Silansia" />
        <div className="ui-family-page ui-family-cctv">
            {residents.length > 0 && <div className="ui-family-section ui-family-cctv__selector">
                <label className="ui-field-group">
                    <span className="ui-field-label">Pilih lansia</span>
                    <select className="ui-field-control" value={pending || id || ''} onChange={selectResident} disabled={Boolean(pending) || refreshing}>
                        {!id && <option value="" disabled>Pilih lansia</option>}
                        {residents.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                </label>
                {hasSnapshot && !pending && <Link className="ui-button ui-button--secondary" href={`/keluarga/residents/${id}`}>
                    Lihat detail lansia <span aria-hidden="true">→</span>
                </Link>}
            </div>}
            {residents.length === 0 ? <EmptyState icon={<NavigationIcon name="resident" />} title="Belum ada lansia yang terhubung dengan akun ini." />
                : pending ? <EmptyState title="Memuat akses CCTV…" />
                : failure === 'denied' ? <EmptyState title="Akses CCTV ditolak." />
                : failure ? <div className="space-y-3">
                    <EmptyState title="Akses CCTV belum dapat diperbarui." description="Pemutaran dijeda sampai akses dapat diperiksa kembali." />
                    <Button type="button" variant="secondary" onClick={retry}>Coba lagi</Button>
                </div>
                : !hasSnapshot ? <EmptyState title="Memeriksa akses CCTV…" />
                : <section className="ui-family-section ui-family-camera-player" aria-labelledby="family-cctv-resident">
                    {camera
                        ? <CameraSimulationPlayer simulation={camera} mediaPath={camera.media_path} placeholder
                            heading={<div className="ui-family-cctv__identity">
                                <h2 id="family-cctv-resident">{resident.name}</h2>
                                {resident.class_name && <StatusBadge>{resident.class_name}</StatusBadge>}
                            </div>}
                            overlay={<div className="ui-family-cctv__overlay">
                                {camera.name && <span>{camera.name}</span>}
                                {snapshotTime && <time dateTime={camera.as_of} aria-label={`Waktu data kamera ${snapshotTime}`}>{snapshotTime}</time>}
                            </div>} />
                        : <>
                            <h2 id="family-cctv-resident">{resident.name}</h2>
                            <p className="ui-family-section-description">{resident.class_name ?? 'Belum ada kelas layanan'}</p>
                            <EmptyState title={['not_in_class', 'payment_restricted'].includes(access.status) ? 'Akses CCTV ditolak.' : 'CCTV belum tersedia'}
                                description={access.status === 'allowed' ? 'Sumber CCTV belum tersedia.' : access.reason} />
                        </>}
                    {access.status === 'payment_restricted' && <Link className="ui-family-link" href="/keluarga/tagihan">Lihat tagihan</Link>}
                </section>}
        </div>
    </AppLayout>;
}
