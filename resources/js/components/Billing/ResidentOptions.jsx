import { useEffect, useId, useRef, useState } from 'react';
import Button from '../ui/Button';

export default function ResidentOptions({ api, value, onChange, disabled }) {
    const id = useId();
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState({ search: '', page: 1, per_page: 15 });
    const [result, setResult] = useState(null);
    const [error, setError] = useState(null);
    const [loading, setLoading] = useState(false);
    const seq = useRef(0);
    useEffect(() => {
        if (disabled) return;
        const controller = new AbortController(); const current = ++seq.current;
        setLoading(true); setError(null);
        api.options(filter, controller.signal).then((data) => { if (current === seq.current && !controller.signal.aborted) setResult(data); })
            .catch(() => { if (!controller.signal.aborted && current === seq.current) setError('Daftar lansia belum dapat dimuat. Verifikasi konteks lalu coba pencarian lagi.'); })
            .finally(() => { if (current === seq.current && !controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [api, filter, disabled]);
    function searchResidents() {
        setFilter((previous) => ({ ...previous, search, page: 1 }));
    }

    return <fieldset disabled={disabled} className="ui-management-selector ui-billing-resident-selector" aria-busy={loading}>
        <legend className="ui-management-legend">Pilih lansia</legend>
        <div className="ui-billing-resident-search">
            <label htmlFor={id} className="ui-field-label">Cari nama lansia (termasuk nonaktif)</label>
            <input id={id} type="search" maxLength={100} className="ui-field-control" placeholder="Ketik nama lansia…" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                searchResidents();
            }} />
            <Button variant="secondary" onClick={searchResidents}>Cari lansia</Button>
        </div>
        {loading && <p className="ui-field-hint" role="status">Memuat pilihan lansia…</p>}
        {error && <p className="ui-field-error" role="alert">{error}</p>}
        {!loading && !error && result?.data.length === 0 && <p className="ui-field-hint">Tidak ada lansia yang sesuai.</p>}
        {result?.data.length > 0 && <div className="ui-billing-resident-options">{result.data.map((resident) => <label key={resident.id} className="ui-management-choice">
            <input type="radio" name="invoice-resident" className="ui-management-choice-control" checked={value === resident.id} onChange={() => onChange(resident)} />
            <span>{resident.name_current}{!resident.is_active && ' (nonaktif)'}<small>{resident.id}</small></span>
        </label>)}</div>}
        {result && <div className="ui-billing-resident-page">
            <span>Halaman {result.current_page} dari {result.last_page}</span>
            <nav aria-label="Halaman pilihan lansia">
                <Button variant="secondary" disabled={filter.page <= 1 || loading} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>Sebelumnya</Button>
                <Button variant="secondary" disabled={!result.next_page_url || loading} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>Berikutnya</Button>
            </nav>
        </div>}
    </fieldset>;
}
