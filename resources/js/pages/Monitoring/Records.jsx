import { Head } from '@inertiajs/react';
import AppLayout from '../../layouts/AppLayout';
import MonitoringPagination from '../../components/Monitoring/MonitoringPagination';
import MonitoringHeader from '../../components/Monitoring/MonitoringHeader';
import MonitoringFilters from '../../components/Monitoring/MonitoringFilters';
import MonitoringActivityTable from '../../components/Monitoring/MonitoringActivityTable';
import MonitoringListSummary from '../../components/Monitoring/MonitoringListSummary';
import MonitoringSection from '../../components/Monitoring/MonitoringSection';
import MonitoringContextNote from '../../components/Monitoring/MonitoringContextNote';
import NavigationIcon from '../../components/navigation/NavigationIcon';
import StatusBadge from '../../components/ui/StatusBadge';
import { monitoringRangeLabel } from '../../utils/monitoringFilters';

const count = new Intl.NumberFormat('id-ID');
const shortPeriods = { '24h': '24 jam', '7d': '7 hari', '30d': '30 hari' };

export default function Records({ records, summary, filters, as_of, classes }) {
    const period = shortPeriods[filters.range ?? '24h'];
    const items = [
        { label: period ? `Total rekaman (${period})` : 'Total rekaman', value: records.total, icon: 'records' },
        { label: 'Deteksi Fall', value: summary.fall, icon: 'alert', tone: 'danger' },
        { label: 'Observasi Gait', value: summary.gait, icon: 'resident', tone: 'info' },
    ];
    return (
        <AppLayout brandTheme contentClassName="ui-monitoring-page ui-monitoring-list-page" pageHeader={<MonitoringHeader
            title="Rekaman monitoring" description="Deteksi Fall dan observasi Gait berdasarkan waktu kejadian. Waktu diterima ditampilkan terpisah. Identitas hanya ditampilkan jika atribusinya sah."
            asOf={as_of} currentPage="records" />}>
            <Head title="Rekaman monitoring · Silansia" />
            <MonitoringListSummary items={items} />
            <MonitoringFilters filters={filters} classes={classes} url="/monitoring/records" />
            <MonitoringSection title="Hasil rekaman" description={`Periode terpilih: ${monitoringRangeLabel(filters)}`} className="ui-monitoring-data"
                actions={<StatusBadge className="ui-monitoring-result-count">{count.format(records.total)} data tersimpan</StatusBadge>}>
                <MonitoringActivityTable records={records.data} emptyIcon={<NavigationIcon name="records" />} />
                <MonitoringPagination page={records} label="rekaman monitoring" url="/monitoring/records" filters={filters} />
                {!records.data.length && records.total > 0 && <p className="ui-monitoring-copy ui-monitoring-result-note">Halaman ini di luar hasil yang tersedia. Gunakan tombol halaman atau terapkan kembali filter.</p>}
                <MonitoringContextNote />
            </MonitoringSection>
        </AppLayout>
    );
}
