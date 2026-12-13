import { Head } from '@inertiajs/react';
import AppLayout from '../../layouts/AppLayout';
import MonitoringPagination from '../../components/Monitoring/MonitoringPagination';
import MonitoringHeader from '../../components/Monitoring/MonitoringHeader';
import MonitoringFilters from '../../components/Monitoring/MonitoringFilters';
import MonitoringActivityTable from '../../components/Monitoring/MonitoringActivityTable';
import MonitoringListSummary from '../../components/Monitoring/MonitoringListSummary';
import MonitoringSection from '../../components/Monitoring/MonitoringSection';
import MonitoringContextNote from '../../components/Monitoring/MonitoringContextNote';
import StatusBadge from '../../components/ui/StatusBadge';
import NavigationIcon from '../../components/navigation/NavigationIcon';

const count = new Intl.NumberFormat('id-ID');

export default function OpenIncidents({ records, summary, filters, as_of, classes }) {
    const items = [
        { label: 'Total insiden terbuka', value: records.total, icon: 'alert' },
        { label: 'Pending (belum diakui)', value: summary.pending, icon: 'clock', tone: 'warning' },
        { label: 'Acknowledged (dalam penanganan)', value: summary.acknowledged, icon: 'incidents', tone: 'info' },
    ];
    const header = <MonitoringHeader title="Insiden terbuka" description="Insiden pending dan acknowledged yang belum selesai, dari seluruh waktu. Buka detail insiden untuk verifikasi dan penyelesaian manual oleh Perawat."
        asOf={as_of} currentPage="open">
        <StatusBadge tone="warning">Seluruh waktu · kejadian tertua lebih dahulu</StatusBadge>
    </MonitoringHeader>;
    return (
        <AppLayout brandTheme pageHeader={header} contentClassName="ui-monitoring-page ui-monitoring-list-page">
            <Head title="Insiden terbuka · Silansia" />
            <MonitoringListSummary items={items} />
            <MonitoringFilters filters={filters} classes={classes} url="/monitoring/open-incidents" mode="open" />
            <MonitoringSection title="Antrean insiden" description="Urutan kejadian tertua · seluruh waktu" className="ui-monitoring-data"
                actions={<StatusBadge className="ui-monitoring-result-count">{count.format(records.total)} insiden terbuka</StatusBadge>}>
                <MonitoringActivityTable records={records.data} emptyMessage="Tidak ada insiden terbuka yang sesuai filter." emptyIcon={<NavigationIcon name="shield" />} />
                <MonitoringPagination page={records} label="insiden terbuka" url="/monitoring/open-incidents" filters={filters} />
                {!records.data.length && records.total > 0 && <p className="ui-monitoring-copy ui-monitoring-result-note">Halaman ini di luar hasil yang tersedia. Terapkan kembali filter untuk kembali ke halaman pertama.</p>}
                <MonitoringContextNote />
            </MonitoringSection>
        </AppLayout>
    );
}
