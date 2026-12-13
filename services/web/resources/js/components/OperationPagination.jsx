import { Link } from '@inertiajs/react';

export default function OperationPagination({ page, label, sizes, size, onSizeChange, onPageChange, busy = false, afterSummary }) {
    function pageLink(text, url, target) {
        if (onPageChange) {
            return <button type="button" disabled={target < 1 || target > page.last_page} onClick={() => onPageChange(target)}>{text}</button>;
        }
        return url && !busy ? <Link href={url} preserveScroll className="font-semibold text-emerald-800">{text}</Link> : <span aria-disabled="true">{text}</span>;
    }

    const summary = <span>{page.total} data · Halaman {page.current_page} dari {page.last_page}</span>;
    return <nav aria-label={`Halaman ${label}`} className="mt-5 flex flex-wrap justify-between gap-4 text-xs text-slate-500">
        {afterSummary ? <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1">{summary}{afterSummary}</span> : summary}
        <div className="flex gap-5">
            {sizes && <label className="ui-monitoring-page-size">
                <span>Data per halaman</span>
                <select className="ui-field-control" disabled={busy} value={size} onChange={(event) => onSizeChange(Number(event.target.value))}>
                    {sizes.map((option) => <option key={option} value={option}>{option}</option>)}
                </select>
            </label>}
            {pageLink('Sebelumnya', page.prev_page_url, page.current_page - 1)}
            {pageLink('Berikutnya', page.next_page_url, page.current_page + 1)}
        </div>
    </nav>;
}
