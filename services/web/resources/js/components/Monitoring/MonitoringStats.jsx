import { Link } from '@inertiajs/react';
import StatusBadge from '../ui/StatusBadge';
import MonitoringSection from './MonitoringSection';

const numbers = new Intl.NumberFormat('id-ID');
export function formatMonitoringCount(value) {
    return typeof value === 'number' && Number.isFinite(value) ? numbers.format(value) : 'Tidak tersedia';
}

export default function MonitoringStats({ stats, compact = false }) {
    return (
        <div className="ui-monitoring-stats">
            {!compact && <dl className="ui-monitoring-metrics">
                <div><dt>Deteksi fall</dt><dd>{formatMonitoringCount(stats.fall_detections)}</dd></div>
                <div><dt>Observasi gait</dt><dd>{formatMonitoringCount(stats.gait_observations)}</dd></div>
            </dl>}
            <div className="ui-monitoring-status-summary">
                <h3 className={compact ? 'sr-only' : undefined}>Status insiden pada periode terpilih</h3>
                <dl>{[
                    [compact ? 'Menunggu' : 'Menunggu tindak lanjut', stats.pending], [compact ? 'Diakui' : 'Diakui · belum selesai', stats.acknowledged],
                    ['Selesai', stats.resolved], ['Alarm palsu', stats.false_alarm],
                ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{formatMonitoringCount(value)}</dd></div>)}</dl>
            </div>
            <p className="ui-monitoring-copy ui-monitoring-verification"><StatusBadge tone="info">Tercatat terverifikasi: {formatMonitoringCount(stats.verified)}</StatusBadge><span>{!compact && 'Verifikasi adalah atribut terpisah dari status. '}Pending bukan fall terkonfirmasi.</span></p>
        </div>
    );
}

export function CameraAdministration({ cameras }) {
    return (
        <MonitoringSection title="Kamera" description="Kondisi administrasi saat ini" actions={<Link href="/admin/cameras" className="ui-monitoring-link">Kelola kamera</Link>} className="ui-safety-cameras">
            <dl className="ui-monitoring-camera-counts">{[
                ['Terdaftar', cameras.registered], ['Aktif', cameras.active], ['Nonaktif', cameras.inactive],
            ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{formatMonitoringCount(value)}</dd></div>)}</dl>
            <p className="ui-monitoring-copy">Keaktifan administrasi tidak menunjukkan konektivitas kamera. Ringkasan ini tidak mengikuti filter waktu kejadian.</p>
        </MonitoringSection>
    );
}
