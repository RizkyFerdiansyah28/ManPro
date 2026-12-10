import { Head, Link, router } from '@inertiajs/react';
import { useState } from 'react';
import AppLayout from '../../layouts/AppLayout';
import CameraSimulationPlayer from '../../components/Monitoring/CameraSimulationPlayer';
import FamilyPageHeader from '../../components/Family/FamilyPageHeader';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import useCctvSnapshot from '../../utils/useCctvSnapshot';

const path = '/keluarga/monitoring/cctv';

export default function Cctv({ residents, snapshot }) {
    return <AppLayout>
        <Head title="Monitoring CCTV · Silansia" />
        <ResidentCctv key={snapshot?.resident.id ?? 'empty'} residents={residents} initial={snapshot} />
    </AppLayout>;
}

function ResidentCctv({ residents, initial }) {
    const [pending, setPending] = useState('');
    const id = initial?.resident.id;
    const { snapshot, failure, retry } = useCctvSnapshot(id ? path + '?' + new URLSearchParams({ resident_id: id }) : null, initial);

    function selectResident(event) {
        const selected = event.target.value;
        setPending(selected);
        router.get(path, { resident_id: selected }, { preserveScroll: true, onFinish: () => setPending('') });
    }

    const resident = snapshot?.resident;
    const access = snapshot?.access;
    const camera = snapshot?.camera;
    const prefix = resident ? `/keluarga/residents/${resident.id}/camera/` : '';
    const mediaPath = camera?.media_path;
    const allowed = access?.status === 'allowed' && camera?.kind === 'simulation_mp4'
        && typeof mediaPath === 'string' && mediaPath.startsWith(prefix)
        && /^[0-9a-f-]{36}\/media$/i.test(mediaPath.slice(prefix.length));

    return <div className="ui-family-page">
        <FamilyPageHeader title="Monitoring CCTV" />
        {residents.length > 1 && <label className="ui-field-group max-w-sm">
            <span className="ui-field-label">Pilih lansia</span>
            <select className="ui-field-control" value={pending || id} onChange={selectResident} disabled={Boolean(pending)}>
                {residents.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
        </label>}
        {residents.length === 0 ? <EmptyState title="Belum ada lansia yang terhubung dengan akun ini." />
            : pending ? <EmptyState title="Memuat akses CCTV…" />
            : failure === 'denied' ? <EmptyState title="Akses CCTV ditolak." />
            : failure ? <div className="space-y-3">
                <EmptyState title="Akses CCTV belum dapat diperbarui." description="Pemutaran dijeda sampai akses dapat diperiksa kembali." />
                <Button type="button" variant="secondary" onClick={retry}>Coba lagi</Button>
            </div>
            : !snapshot ? <EmptyState title="Memeriksa akses CCTV…" />
            : <section className="ui-family-section" aria-labelledby="family-cctv-resident">
                <h2 id="family-cctv-resident">{resident.name}</h2>
                <p className="ui-family-section-description">{resident.class_name ?? 'Belum ada kelas layanan'}</p>
                {allowed
                    ? <div className="max-w-4xl"><CameraSimulationPlayer simulation={camera} mediaPath={mediaPath} /></div>
                    : <EmptyState title={['not_in_class', 'payment_restricted'].includes(access.status) ? 'Akses CCTV ditolak.' : 'CCTV belum tersedia'}
                        description={access.status === 'allowed' ? 'Sumber CCTV belum tersedia.' : access.reason} />}
                {access.status === 'payment_restricted' && <Link className="ui-family-link" href="/keluarga/tagihan">Lihat tagihan</Link>}
            </section>}
    </div>;
}
