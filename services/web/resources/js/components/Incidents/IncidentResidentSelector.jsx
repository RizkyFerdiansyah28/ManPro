import { useEffect, useId, useState } from 'react';
import Button from '../ui/Button';

export default function IncidentResidentSelector({ incidentId, selectedId, onSelect, disabled, error: fieldError }) {
    const id = useId();
    const [page, setPage] = useState(1);
    const [retry, setRetry] = useState(0);
    const [result, setResult] = useState(null);
    const [failed, setFailed] = useState(false);
    const describedBy = id + '-hint' + (fieldError ? ' ' + id + '-error' : '');

    useEffect(() => {
        const request = new AbortController();
        async function load() {
            try {
                const response = await fetch(`/monitoring/incidents/${incidentId}/resident-options?page=${page}`, {
                    credentials: 'same-origin', headers: { Accept: 'application/json' }, signal: request.signal,
                });
                if (!response.ok) throw new Error('unavailable');
                const data = await response.json();
                if (!Array.isArray(data.data)) throw new Error('unavailable');
                if (!request.signal.aborted) setResult(data);
            } catch {
                if (!request.signal.aborted) setFailed(true);
            }
        }
        load();
        return () => request.abort();
    }, [incidentId, page, retry]);

    function changePage(nextPage) {
        if (selectedId) onSelect('');
        setResult(null);
        setPage(nextPage);
    }

    return <fieldset disabled={disabled} className="ui-incident-resident-selector">
        <legend>Penghuni kamar saat kejadian</legend>
        <p id={id + '-hint'} className="ui-monitoring-copy">Pilih penghuni yang sudah Anda identifikasi. Jika belum yakin, gunakan Identitas belum diketahui.</p>
        {failed && <div>
            <p role="alert" className="ui-incident-error">Daftar penghuni tidak dapat dimuat. Coba lagi atau muat ulang detail jika status insiden berubah.</p>
            <Button variant="secondary" className="ui-incident-resident-retry" onClick={() => { setFailed(false); setRetry((attempt) => attempt + 1); }}>Coba lagi</Button>
        </div>}
        {!failed && !result && <p role="status" className="ui-monitoring-copy">Memuat penghuni kamar…</p>}
        {result?.data.length === 0 && <p role="status" className="ui-monitoring-copy">Tidak ada penghuni yang dapat ditampilkan dari histori kamar saat kejadian.</p>}
        {Boolean(result?.data.length) && <ul className="ui-incident-resident-list">{result.data.map((resident) => <li key={resident.id}>
            <label className="ui-management-choice">
                <input type="radio" className="ui-management-choice-control" name="elderly_id" value={resident.id}
                    checked={selectedId === resident.id} onChange={(event) => onSelect(event.target.value)} required
                    aria-invalid={Boolean(fieldError)} aria-describedby={describedBy} />
                <span>{resident.name}</span>
            </label>
        </li>)}</ul>}
        {result && (page > 1 || result.has_more) && (
            <div className="ui-incident-resident-pages">
                <Button variant="secondary" disabled={page <= 1} onClick={() => changePage(page - 1)}>Sebelumnya</Button><span>Halaman {page}</span>
                <Button variant="secondary" disabled={!result.has_more} onClick={() => changePage(page + 1)}>Berikutnya</Button>
            </div>
        )}
        {fieldError && <p id={id + '-error'} className="ui-field-error">{fieldError}</p>}
    </fieldset>;
}
