import { Head, Link, router, usePage } from '@inertiajs/react';
import { useState } from 'react';
import AppLayout from '../../../layouts/AppLayout';
import IncidentActions from '../../../components/Incidents/IncidentActions';
import IncidentStatus from '../../../components/Incidents/IncidentStatus';
import IncidentContext from '../../../components/Incidents/IncidentContext';
import IncidentTimeline from '../../../components/Incidents/IncidentTimeline';
import MonitoringSection from '../../../components/Monitoring/MonitoringSection';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import StatusBadge from '../../../components/ui/StatusBadge';
import formatMonitoringTime from '../../../utils/formatMonitoringTime';

export default function Show({ incident, actions: journal }) {
    const admin = usePage().props.auth.user.role === 'admin';
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    function reload() {
        setError('');
        const fail = () => { setError('Pembaruan gagal. Data belum diperbarui; periksa koneksi lalu coba kembali.'); return false; };
        router.reload({ preserveState: false, onStart: () => setLoading(true), onFinish: () => setLoading(false), onNetworkError: fail, onHttpException: fail });
    }
    const header = <header className="ui-incident-page-header ui-incident-detail-header">
        <div className="ui-incident-page-header__row">
            <div>
                <h1>Detail insiden</h1>
                <p>Rekaman deteksi AI, verifikasi manual, dan penanganan ditampilkan terpisah.</p>
                <div className="ui-incident-status-line"><IncidentStatus status={incident.status} /><StatusBadge tone={incident.is_verified ? 'info' : 'neutral'}>{incident.is_verified ? 'Jatuh benar terverifikasi manusia' : 'Belum/tidak terverifikasi'}</StatusBadge></div>
            </div>
            <div className="ui-incident-detail-header__actions">
                <Link href="/monitoring/incidents" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Kembali ke seluruh insiden</Link>
                <Button variant="secondary" onClick={reload} processing={loading}><NavigationIcon name="refresh" />{loading ? 'Memuat…' : 'Muat ulang detail'}</Button>
            </div>
        </div>
    </header>;
    return <AppLayout brandTheme={admin} contentClassName="ui-incident-page ui-incident-detail" pageHeader={header}>
        <Head title="Detail insiden · Silansia" />
        {error && <p role="alert" className="ui-incident-error">{error}</p>}
        <div className="ui-incident-detail-grid">
            <MonitoringSection title="Informasi kejadian" icon="records" className="ui-incident-detail__event"
                description="Waktu kejadian AI dan waktu diterima gateway bukan waktu yang sama.">
                <dl className="ui-incident-facts">
                    <div><dt>Kejadian AI</dt><dd><time dateTime={incident.occurred_at}>{formatMonitoringTime(incident.occurred_at)}</time></dd></div>
                    <div><dt>Diterima gateway</dt><dd><time dateTime={incident.received_at}>{formatMonitoringTime(incident.received_at)}</time></dd></div>
                    <div><dt>Kamera</dt><dd>{incident.camera_name}</dd></div>
                    <div><dt>Kamar / kelas historis</dt><dd><IncidentContext context={incident.context} /></dd></div>
                </dl>
                <p className="ui-incident-context-note">Lokasi memakai periode operasi saat kejadian. Label nama/kode berasal dari master saat ini. Lokasi legacy tidak ditebak dari posisi kamera sekarang.</p>
            </MonitoringSection>
            <MonitoringSection title={admin ? 'Akses penanganan' : 'Tindakan Perawat'} icon="lock" className="ui-incident-detail__access">
                <IncidentActions key={incident.id + ':' + (incident.version || incident.status)} incident={incident} />
            </MonitoringSection>
            <MonitoringSection title="Verifikasi" icon="shield" className="ui-incident-detail__verification"
                description="Verifikasi manual merupakan atribut terpisah dari status penanganan.">
                <dl className="ui-incident-facts">
                    <div><dt>Hasil verifikasi</dt><dd>{incident.is_verified ? 'Jatuh benar terverifikasi manusia' : 'Belum/tidak terverifikasi'}</dd></div>
                    <div><dt>Identitas terverifikasi</dt><dd>{incident.identity_name || 'Identitas belum diketahui'}</dd></div>
                    <div><dt>Petugas verifikasi</dt><dd>{incident.verifier_name || 'Belum ada'}</dd></div>
                    <div><dt>Waktu verifikasi</dt><dd><time dateTime={incident.verified_at ?? undefined}>{formatMonitoringTime(incident.verified_at)}</time></dd></div>
                </dl>
                <p className="ui-incident-context-note">Identitas belum diketahui tetap sah. Tidak ada identifikasi visual atau kesimpulan klinis pada halaman ini.</p>
            </MonitoringSection>
            <MonitoringSection title="Penanganan" icon="incidents" className="ui-incident-detail__handling">
                <dl className="ui-incident-facts">
                    <div><dt>Status saat ini</dt><dd><IncidentStatus status={incident.status} /></dd></div>
                    <div><dt>Petugas yang pertama mengakui</dt><dd>{incident.responder_name || 'Belum ada'}</dd></div>
                    <div><dt>Waktu pengakuan insiden</dt><dd><time dateTime={incident.acknowledged_at ?? undefined}>{formatMonitoringTime(incident.acknowledged_at)}</time></dd></div>
                    <div><dt>Waktu penutupan</dt><dd><time dateTime={incident.resolved_at ?? undefined}>{formatMonitoringTime(incident.resolved_at)}</time></dd></div>
                </dl>
                {incident.legacy_notes && <div className="ui-incident-legacy-notes"><h3>Catatan legacy tersimpan</h3><p className="ui-incident-notes">{incident.legacy_notes}</p></div>}
            </MonitoringSection>
        </div>
        <MonitoringSection title="Jurnal tindakan" className="ui-incident-detail__journal"
            description="Urutan tindakan tersimpan. Histori sebelum jurnal tersedia tidak dibuat ulang."
            actions={<StatusBadge tone="positive">{journal.total} tindakan</StatusBadge>}>
            <IncidentTimeline journal={journal} />
        </MonitoringSection>
    </AppLayout>;
}
