import { Head, router } from '@inertiajs/react';
import { useEffect, useRef, useState } from 'react';
import AppLayout from '../../../layouts/AppLayout';
import FormField from '../../../components/FormField';
import OperationPagination from '../../../components/OperationPagination';
import Button from '../../../components/ui/Button';
import EmptyState from '../../../components/ui/EmptyState';
import FamilyPageHeader from '../../../components/Family/FamilyPageHeader';
import FamilyResidentCard from '../../../components/Family/FamilyResidentCard';
import FamilyRefresh from '../../../components/Family/FamilyRefresh';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import focusFormErrors from '../../../utils/focusFormErrors';

const metrics = [
    ['residents', 'Lansia terhubung', 'resident'],
    ['active_residents', 'Aktif administratif', 'checkCircle'],
    ['staying', 'Layanan & masa tinggal tercatat', 'home'],
];
const pageSizes = [5, 10, 15, 20, 25];

export default function Index({ residents, summary, filters, as_of, errors }) {
    const [search, setSearch] = useState(filters.search);
    const [status, setStatus] = useState(filters.status);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const formRef = useRef(null);
    const errorRef = useRef(null);
    const errorsKey = JSON.stringify(errors || {});
    const hasErrors = Boolean(error) || Object.values(errors || {}).length > 0;
    const filtered = Boolean(filters.search || filters.status);
    useEffect(() => {
        if (loading || !hasErrors) return;
        if (error || !focusFormErrors(formRef.current, errorRef.current, errors || {})) errorRef.current?.focus();
    }, [error, errorsKey, loading]);

    function loadResidents(query, { preserveScroll = false } = {}) {
        setError('');
        const fail = () => { setError('Daftar belum dapat dimuat. Coba kembali.'); return false; };
        router.get('/keluarga/residents', query, { preserveState: true, preserveScroll, replace: true,
            onStart: () => setLoading(true), onFinish: () => setLoading(false), onNetworkError: fail, onHttpException: fail });
    }

    function submit(event) {
        event.preventDefault();
        loadResidents({ search, status, per_page: filters.per_page });
    }

    function resize(perPage) {
        loadResidents({ search: filters.search, status: filters.status, per_page: perPage }, { preserveScroll: true });
    }
    const header = <FamilyRefresh asOf={as_of} renderControls={({ timestamp, button, notice }) => <>
        <FamilyPageHeader title="Lansia keluarga Anda" description="Biodata dan informasi layanan lansia yang saat ini terhubung dengan akun Anda. Informasi tersedia untuk dibaca."
            details={timestamp} actions={button} />
        {notice}
    </>} />;
    return <AppLayout pageHeader={header}><Head title="Lansia keluarga · Silansia" />
        <div className="ui-family-page ui-family-directory">
            <dl className="ui-directory-summary ui-family-directory__summary" aria-label={filtered ? 'Ringkasan lansia sesuai filter' : 'Ringkasan lansia keluarga'}>
                {metrics.map(([key, label, icon]) => <div key={key}>
                    <div><dt>{label}</dt><dd>{summary[key]}</dd></div>
                    <span className="ui-directory-summary__icon" data-metric={key}><NavigationIcon name={icon} /></span>
                </div>)}
            </dl>
            <section className="ui-family-section ui-family-section--list" aria-label="Daftar lansia keluarga">
                {hasErrors && <div ref={errorRef} tabIndex={-1} role="alert" className="ui-family-notice ui-family-notice--error">
                    <p className="ui-family-notice__title">Daftar belum dapat diperbarui</p>
                    {error && <p>{error}</p>}
                    {Object.values(errors || {}).length > 0 && <ul>{Object.values(errors || {}).map((message, index) => <li key={index}>{message}</li>)}</ul>}
                </div>}
                <form ref={formRef} onSubmit={submit} aria-label="Filter lansia keluarga" aria-busy={loading || undefined} className="ui-family-filters">
                    <fieldset disabled={loading}>
                        <legend className="sr-only">Filter lansia keluarga</legend>
                        <FormField id="family-resident-search" name="search" label="Cari nama lansia" type="search" placeholder="Ketik nama penghuni..." autoComplete="off" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} error={errors?.search} />
                        <div className="ui-field-group">
                            <label htmlFor="family-resident-status" className="ui-field-label">Status administratif</label>
                            <select id="family-resident-status" name="status" value={status} onChange={(e) => setStatus(e.target.value)} aria-invalid={Boolean(errors?.status)} aria-describedby={errors?.status ? 'family-resident-status-error' : undefined} className="ui-field-control">
                                <option value="">Semua</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option>
                            </select>
                            {errors?.status && <p id="family-resident-status-error" className="ui-field-error">{errors.status}</p>}
                        </div>
                        <Button type="submit" processing={loading} disabled={loading}>{loading ? 'Memuat…' : 'Terapkan'}</Button>
                    </fieldset>
                </form>
                {residents.data.length ? <ul className="ui-family-residents">{residents.data.map((resident) => <FamilyResidentCard key={resident.id} resident={resident} showAge />)}</ul>
                    : <EmptyState icon={<NavigationIcon name="resident" />} title={filtered || residents.total > 0 ? 'Belum ada lansia yang sesuai di halaman ini' : 'Belum ada lansia yang terhubung'}
                        description={filtered || residents.total > 0 ? 'Ubah filter atau gunakan navigasi halaman untuk melihat data lain yang terhubung dengan akun Anda.' : 'Hubungi Admin panti bila hubungan keluarga perlu diperbarui. Data hanya ditampilkan untuk lansia yang terhubung dengan akun Anda.'} />}
                <div className="ui-family-pagination ui-monitoring-data-pagination">
                    <OperationPagination page={residents} label="lansia keluarga" sizes={pageSizes} size={filters.per_page} onSizeChange={resize} busy={loading} />
                </div>
            </section>
            <p className="ui-family-directory__note">Status administratif lansia terpisah dari kondisi kesehatan, masa tinggal, dan layanan. Data pada halaman ini tidak menunjukkan pemantauan secara langsung.</p>
        </div>
    </AppLayout>;
}
