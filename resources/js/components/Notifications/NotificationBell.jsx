import { Link } from '@inertiajs/react';
import formatMonitoringTime from '../../utils/formatMonitoringTime';

export default function NotificationBell({ summary, compact = false }) {
    const refreshLabel = summary.loading ? 'Memperbarui…' : 'Muat ulang ringkasan';
    return <section aria-label="Ringkasan notifikasi staf" className={compact ? 'ui-notification-compact' : 'mx-auto max-w-6xl px-5 pb-4 text-sm sm:px-8'}>
        <div className="ui-notification-items flex flex-wrap items-center gap-4">
            <Link href="/notifications" className="ui-notification-link inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 font-semibold text-emerald-800 focus-visible:ring-2 focus-visible:ring-emerald-500">
                {compact ? <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" /></svg> : <span aria-hidden="true">🔔</span>} Notifikasi saya <span className="ui-notification-count rounded-full bg-emerald-50 px-2 py-0.5">{summary.data?.unread_count ?? '…'}<span className="sr-only"> belum dibaca</span></span>
            </Link>
            <p role="status" className="ui-notification-pending text-xs text-slate-600">{summary.data ? `${summary.data.pending_count} insiden pending belum diakui${summary.stale ? ' · data sebelumnya' : ''}` : 'Jumlah pending belum tersedia.'}</p>
            <Link href="/monitoring/open-incidents?status=pending" className="ui-notification-queue text-xs font-semibold text-amber-900 hover:underline">Buka antrean pending →</Link>
            <button type="button" onClick={summary.refresh} disabled={summary.loading || summary.expired} className="ui-notification-refresh rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 underline disabled:opacity-50" aria-label={compact ? refreshLabel : undefined} title={compact ? refreshLabel : undefined}>
                {compact ? <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M20 5v5h-5M4 19v-5h5m10.5-4A8 8 0 0 0 6 7l-2 3m.5 4A8 8 0 0 0 18 17l2-3" /></svg> : refreshLabel}
            </button>
        </div>
        <p className={compact ? 'sr-only' : 'mt-2 text-xs text-slate-500'}>{summary.data ? `Diperbarui ${formatMonitoringTime(summary.data.as_of)}. ` : ''}Pembaruan 15 detik saat tab aktif dan online; tidak mengubah form penanganan.</p>
        {summary.error && <p role="status" className="mt-2 text-xs text-red-800">{summary.error} {summary.expired && <Link href="/login" className="font-semibold underline">Masuk kembali</Link>}</p>}
    </section>;
}
