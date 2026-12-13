import { router } from '@inertiajs/react';
import { useState } from 'react';
import OperationPagination from '../OperationPagination';
import { monitoringPageSizes } from '../../utils/monitoringFilters';

export default function MonitoringPagination({ page, label, url, filters }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    function resize(perPage) {
        const { page: _page, ...applied } = filters;
        setError('');
        const fail = () => { setError('Jumlah data per halaman belum dapat diubah. Coba kembali.'); return false; };
        router.get(url, { ...applied, per_page: perPage }, {
            preserveState: true, preserveScroll: true, onStart: () => setBusy(true), onFinish: () => setBusy(false),
            onNetworkError: fail, onHttpException: fail,
        });
    }

    return <div className="ui-monitoring-pagination ui-monitoring-data-pagination">
        <OperationPagination page={page} label={label} sizes={monitoringPageSizes}
            size={page.per_page ?? filters.per_page ?? 15} onSizeChange={resize} busy={busy} />
        {error && <p className="ui-monitoring-error" role="alert">{error}</p>}
    </div>;
}

export function MonitoringSnapshotPagination({ page, label, size, changeSize, changePage }) {
    return <div className="ui-monitoring-pagination ui-monitoring-data-pagination">
        <OperationPagination page={page} label={label} sizes={monitoringPageSizes}
            size={size} onSizeChange={changeSize} onPageChange={changePage} />
    </div>;
}
