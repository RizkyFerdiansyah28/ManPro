import { Head, Link, usePage } from '@inertiajs/react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import AppLayout from '../../layouts/AppLayout';
import ManagementPageHeader from '../Management/ManagementPageHeader';
import FamilyPageHeader from '../Family/FamilyPageHeader';
import Button from '../ui/Button';
import EmptyState from '../ui/EmptyState';
import StatusBadge from '../ui/StatusBadge';
import TableFrame from '../ui/TableFrame';
import FormField from '../FormField';
import NavigationIcon from '../navigation/NavigationIcon';
import { BillingNote, BillingRecordHeader, BillingStats, BillingTabs } from '../Billing/AdminBillingParts';
import { Fact, InvoiceStatus, dateLabel, servicePeriodLabel, useInvoiceDay } from '../Billing/InvoiceParts';
import formatPrice from '../../utils/formatPrice';
import { invoiceDisplayStatus } from '../../utils/billing/invoiceStatus';
import { createPaymentApi, validateProofFile } from '../../utils/payments/api';
import { createPaymentWorkflow, uiContext, sameUiContext } from '../../utils/payments/workflow';
import { watchPaymentHold } from '../../utils/payments/sessionBoundary';
import SimulatedPaymentMethods from './SimulatedPaymentMethods';
import FamilyPaymentList from './FamilyPaymentList';

const pageBase = role => role === 'admin' ? '/admin/pembayaran' : '/keluarga/tagihan';
const name = label => label?.name_current || 'Nama tidak tersedia';
const busyNames = ['checking','preparing','submitting','reconciling','inspecting_hold'];
const adminSimulationDescription = 'Pemeriksaan ini menggunakan bukti pembayaran sintetis untuk pengujian sistem. Tidak ada transaksi bank nyata yang dilakukan.';
const paymentStatuses = {
    pending: ['warning', 'Menunggu keputusan Admin'],
    verified: ['positive', 'Terverifikasi'],
    rejected: ['danger', 'Ditolak'],
};
const pendingProofNotice = 'Bukti perlu diperiksa sebelum Admin dapat memverifikasi pembayaran.';
const errorText = e => ({ invalid_proof: 'Periksa bukti: JPEG/PNG, maksimal 2 MiB dan batas dimensi yang tercantum.', invalid_input: 'Periksa kembali isian Anda.',
    academic_fixture_required: 'Pengajuan belum tercatat. Unggah PNG sampel asli dari halaman tagihan ini untuk simulasi akademik.',
    confirmation_required: 'Konfirmasi tindakan wajib diisi.', invalid_rejection: 'Periksa kode dan alasan penolakan.', bank_confirmation_required: 'Pemeriksaan penerimaan bank wajib dikonfirmasi.',
    authentication_required: 'Silakan masuk kembali.', session_expired: 'Sesi berakhir. Masuk kembali dan minta pemeriksaan bila ada tindakan yang belum pasti.',
    rate_limited: 'Terlalu banyak permintaan. Tunggu sebelum memeriksa kembali.', storage_unavailable: 'Penyimpanan penanda keamanan browser tidak tersedia. Tindakan ditahan.',
    coordination_unavailable: 'Koordinasi antar-tab tidak tersedia di browser ini. Tindakan pembayaran ditahan.',
    coordination_busy: 'Pengajuan ini sedang diproses di tab lain. Periksa kembali sebelum melakukan tindakan.',
    context_expired: 'Konteks tindakan telah kedaluwarsa.',
    forbidden: 'Akses pembayaran dibatasi.', not_found: 'Tagihan atau pembayaran tidak tersedia untuk akun ini.',
    method_not_allowed: 'Tindakan ini tidak tersedia.', gate_closed: 'Layanan pembayaran belum tersedia saat ini.',
    proof_boundary_unavailable: 'Layanan pembayaran belum tersedia saat ini.', network_error: 'Koneksi ke layanan pembayaran terganggu.',
    proof_scan_unavailable: 'Pemeriksaan bukti pembayaran sementara tidak tersedia.',
    malformed_response: 'Respons dari layanan pembayaran tidak dapat dibaca.' })[e?.code] || 'Informasi pembayaran belum dapat diproses.';

function useApi() {
    const page = usePage();
    const ref = useRef(null);
    if (!ref.current) ref.current = createPaymentApi({ version: () => page.version ?? '' });
    return ref.current;
}
function Frame({ role, title, headingRef, headerActions, familyDetail = false, children }) {
    const family = role === 'keluarga';
    const familyHeader = <FamilyPageHeader title={title} description="Tagihan dan bukti pembayaran di halaman ini menggunakan data sintetis untuk simulasi akademik." actions={headerActions} />;
    const header = family ? (familyDetail ? <div className="ui-family-billing-detail-header">{familyHeader}</div> : familyHeader)
        : <ManagementPageHeader>
            <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="ui-management-title">{title}</h1>
            <p>{adminSimulationDescription}</p>
            {headerActions && <div className="ui-management-actions ui-billing-header-actions">{headerActions}</div>}
        </ManagementPageHeader>;
    return <AppLayout brandTheme={!family} pageHeader={header} contentClassName={family ? 'ui-family-page' : 'ui-management-page ui-admin-billing'}>
        <Head title={title + ' · Silansia'} />{children}
    </AppLayout>;
}
export function PaymentStatus({ status }) {
    const [tone, label] = paymentStatuses[status] ?? ['neutral', 'Tidak tersedia'];
    return <StatusBadge tone={tone}>{label}</StatusBadge>;
}
export function ErrorBox({ error, proofPreview = false }) {
    const ref = useRef(null);
    useEffect(() => { if (error) ref.current?.focus(); }, [error]);
    if (!error) return null;
    const message = proofPreview && error.status === 503 && error.code === 'proof_use_unavailable'
        ? 'Bukti pembayaran belum dapat dibuka saat ini. Pemeriksaan bukti mungkin belum selesai. Buka kembali pratinjau nanti.'
        : errorText(error);
    return <div role="alert" tabIndex={-1} ref={ref} className="ui-management-error-summary"><p>{message}</p>{error.correlation && <p>ID bantuan: {error.correlation}</p>}</div>;
}
export function PaymentListContent(props) {
    if (props.role === 'keluarga') {
        return <FamilyPaymentList {...props}><ErrorBox error={props.error} /></FamilyPaymentList>;
    }
    return <AdminPaymentList {...props} />;
}

function AdminPaymentList({ page, loading, error, onPage, status, onStatus, onReload }) {
    const statusId = useId();
    const filters = Object.entries(paymentStatuses).map(([value, [, label]]) => [value, label]);
    const previous = page && <Button variant="secondary" disabled={loading || page.page <= 1} onClick={() => onPage(page.page - 1)}>Sebelumnya</Button>;
    const next = page && <Button variant="secondary" disabled={loading || !page.has_more} onClick={() => onPage(page.page + 1)}>Berikutnya</Button>;
    const pager = page && <div className="ui-management-pagination ui-directory-pagination"><p>Halaman {page.page}</p><nav aria-label="Halaman daftar pembayaran">{previous}{next}</nav></div>;
    const toolbar = <div className="ui-management-actions ui-billing-list__toolbar">
        <div className="ui-field-group">
            <label htmlFor={statusId} className="ui-field-label">Status pembayaran</label>
            <select id={statusId} className="ui-field-control" value={status} onChange={e => onStatus(e.target.value)} disabled={loading}>
                <option value="">Semua status</option>
                {filters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
        </div>
        <Button variant="secondary" onClick={onReload} disabled={loading}><span aria-hidden="true">↻</span> Muat ulang daftar</Button>
    </div>;
    const results = loading ? <p role="status" className="ui-management-panel">Memuat daftar pembayaran…</p> : !error && page && <div>
            <TableFrame label="Antrean pembayaran" emptyState={!page.data.length && <EmptyState icon={<NavigationIcon name="payment" />}
                title={page.page > 1 ? 'Halaman ini tidak memuat data' : status ? 'Belum ada pengajuan pembayaran pada status ini' : 'Belum ada pengajuan pembayaran'}
                description={page.page > 1 ? 'Kembali ke halaman sebelumnya untuk melihat data lain.' : status ? 'Ubah filter status untuk melihat data lain.' : 'Pengajuan yang berhasil disimpan akan muncul di sini, termasuk bukti yang masih diperiksa.'}
            />}><table className="ui-management-table ui-directory-table ui-billing-payment-table"><thead><tr><th scope="col">Invoice dan lansia</th><th scope="col">Penanggung finansial snapshot</th><th scope="col">Nominal</th><th scope="col">Diajukan</th><th scope="col">Status pembayaran</th><th scope="col">Aksi</th></tr></thead>
                <tbody>{page.data.map(row => <tr key={row.id}><td><p className="font-semibold">{row.invoice_number || row.invoice_id}</p><p>{name(row.resident)}</p><small>{row.billing_month?.slice(0,7)}</small></td>
                    <td>{name(row.financial_owner)}<small className="block">Nama direktori saat ini; penanggung mengikuti snapshot tagihan.</small></td>
                    <td>{formatPrice(row.amount)}</td><td>{dateLabel(row.submitted_at, true)}</td>
                    <td><PaymentStatus status={row.status} /></td>
                    <td><Link className="ui-button ui-button--secondary" href={`${pageBase('admin')}/${row.invoice_id}/${row.id}`}>Lihat detail</Link></td></tr>)}</tbody></table></TableFrame>
            {pager}
        </div>;
    const summary = !loading && !error ? page?.summary : null;
    return <>
        {summary && <BillingStats label="Ringkasan seluruh antrean pembayaran" items={[
            { title: 'Total pengajuan', value: summary.total, note: 'Bukti pembayaran sintetis', icon: 'invoice' },
            { title: 'Terverifikasi', value: formatPrice(summary.verified_amount), note: `${summary.verified} pembayaran disetujui`, icon: 'checkCircle' },
            { title: 'Menunggu pemeriksaan', value: summary.pending, note: 'Antrean pemeriksaan Admin', icon: 'records' },
        ]} />}
        <section className="ui-management-list ui-directory-list ui-billing-list ui-billing-payment-list">
            {toolbar}<ErrorBox error={error} />{results}
        </section>
        <BillingNote>Status pembayaran menunjukkan keputusan Admin. Buka detail untuk memeriksa apakah bukti dapat dibuka.</BillingNote>
    </>;
}
function paymentPageScope({ role, invoice_id, payment_id, payment_ui_context }) {
    const context = payment_ui_context;
    return JSON.stringify([role, invoice_id, payment_id, context?.version, context?.role, context?.actor_id,
        context?.session_context, context?.audience_context, context?.hold_key]);
}

export function PaymentListPage(props) {
    return <PaymentListScreen key={paymentPageScope(props)} {...props} />;
}

function PaymentListScreen({ role, payment_ui_context }) {
    const api = useApi();
    const [status,setStatus] = useState('');
    const [number,setNumber] = useState(1), [version,setVersion] = useState(0);
    const [data,setData] = useState(null), [loading,setLoading] = useState(true), [error,setError] = useState(null);
    const lostAccess = useRef(false);
    useEffect(() => {
        const reads = new AbortController(); let current = true;
        setLoading(true); setData(null); setError(null);
        if (lostAccess.current) { setLoading(false); setError({ code: 'session_expired' }); return; }
        try { if (uiContext(payment_ui_context).role !== role) throw new Error('role'); }
        catch { setLoading(false); setError({ code: 'forbidden' }); return; }
        const check = async () => { const fresh = uiContext(await api.uiContext(pageBase(role), reads.signal)); if (!sameUiContext(payment_ui_context, fresh)) { const e = new Error('session'); e.code = 'session_expired'; throw e; } };
        (async () => { await check(); const value = await api.list(role, { page: number, ...(status ? { status } : {}) }, reads.signal); await check(); if (current && !lostAccess.current) setData(value); })().catch(e => { if (current && e.code !== 'read_aborted') setError(e); }).finally(() => { if (current) setLoading(false); });
        const hide = () => { current = false; lostAccess.current = true; reads.abort(); setData(null); setError({ code: 'session_expired' }); setLoading(false); };
        window.addEventListener('silansia:payment-access-lost', hide); window.addEventListener('pagehide', hide);
        return () => { current = false; reads.abort(); window.removeEventListener('silansia:payment-access-lost', hide); window.removeEventListener('pagehide', hide); };
    }, [api, role, number, status, version, payment_ui_context]);
    const reload = () => setVersion(v => v + 1);
    const headerActions = role === 'keluarga' && <Button variant="secondary" onClick={reload} disabled={loading}><NavigationIcon name="refresh" /> Muat ulang daftar</Button>;
    return <Frame role={role} title={role === 'admin' ? 'Pemeriksaan Pembayaran Simulasi' : 'Simulasi Pembayaran'} headerActions={headerActions}>
        <PaymentListContent role={role} page={data} loading={loading} error={error} status={status} onStatus={v => { setStatus(v); setNumber(1); }} onPage={setNumber} onReload={reload} />
    </Frame>;
}
export function PaymentFlowNotice({ state, onReconcile, onCheck, onInspectHold, simulation = false }) {
    const ref = useRef(null);
    const titles = { checking: 'Memeriksa akses pembayaran', preparing: 'Menyiapkan permintaan', submitting: 'Menunggu hasil tindakan', committed: 'Tindakan tercatat', resolved: 'Hasil tindakan ditemukan', rejected: 'Pengajuan belum dicatat', conflict: 'Data berubah atau hasil perlu diperiksa', unknown: 'Hasil tindakan belum diketahui', unresolved: 'Hasil belum dapat dipastikan', manual_hold: 'Perlu pemeriksaan manual', inspecting_hold: 'Memeriksa pengajuan sebelumnya', session_lost: 'Akses sesi berubah', unavailable: 'Pembayaran belum tersedia' };
    useEffect(() => { if (!['idle','checking','preparing'].includes(state.name)) ref.current?.focus(); }, [state.name]);
    if (!titles[state.name] && !state.holdReleased) return null;
    const canReconcile = ['unknown','unresolved','conflict'].includes(state.name);
    const uncertain = canReconcile || ['manual_hold','session_lost'].includes(state.name);
    const factLabel = { submission_recorded: simulation ? 'Pengajuan bukti simulasi tercatat.' : 'Pengajuan bukti tercatat. Ini tidak menyatakan dana sudah diterima.', verification_recorded: 'Verifikasi pembayaran tercatat.', rejection_recorded: 'Penolakan bukti tercatat.' }[state.fact?.command_fact];
    const holdReason = {
        invoice_not_eligible: 'Status atau revisi tagihan berubah. Muat ulang tagihan dan hubungi Admin jika pengajuan masih tertahan.',
        payment_review_required: 'Ada pembayaran yang perlu ditinjau. Lihat riwayat pembayaran dan hubungi Admin.',
        proof_review_required: 'Status bukti belum dapat dipastikan. Hubungi Admin untuk memeriksa penyimpanan bukti sebelum melanjutkan.',
        submission_in_progress: 'Pengajuan sedang diproses. Tunggu sebentar lalu periksa lagi.',
    }[state.holdReason];
    return <section ref={ref} tabIndex={-1} aria-live="polite" aria-busy={busyNames.includes(state.name)} className="ui-management-panel"><h2 className="ui-management-section-title">{titles[state.name] || 'Form pengajuan tersedia kembali'}</h2>
        {canReconcile && <p>Hasil tindakan belum dapat dipastikan. Periksa hasil tindakan yang sama sebelum melakukan tindakan lain.</p>}
        {uncertain && <p>Jangan mengirim ulang tindakan atau membuat pengajuan pengganti.</p>}
        {state.name === 'manual_hold' && <p>Context asli sudah tidak tersedia di halaman ini. {onInspectHold ? 'Periksa status pengajuan sebelum melanjutkan.' : 'Hasil tindakan sebelumnya belum dapat dipastikan. Hubungi pengelola untuk pemeriksaan manual.'}</p>}
        {state.name === 'manual_hold' && onInspectHold && <Button variant="secondary" onClick={onInspectHold}>Periksa status pengajuan</Button>}
        {state.retryAfter && <p>Agar context lama kedaluwarsa, tunggu {state.retryAfter} detik lalu tekan tombol lagi. Biarkan halaman ini tetap terbuka.</p>}
        {holdReason && <p>{holdReason}</p>}
        {state.holdReleased && <p>Pemeriksaan server selesai. Anda dapat memilih bukti dan mengajukan pembayaran secara manual.</p>}
        {state.name === 'session_lost' && <p>Masuk kembali untuk membaca data terbaru. Context tindakan lama tidak digunakan lintas sesi.</p>}
        {state.error && <p>{errorText(state.error)}{state.error.correlation && <span className="block">ID bantuan: {state.error.correlation}</span>}</p>}
        {factLabel && <p>{factLabel} {state.fact.replayed && 'Hasil ini sudah tercatat sebelumnya. '}Status terkini ditampilkan dari pembacaan tagihan terbaru.</p>}
        {canReconcile && <Button onClick={onReconcile}>Periksa hasil tindakan yang sama</Button>}
        {state.name === 'unavailable' && <Button variant="secondary" onClick={onCheck}>Periksa akses kembali</Button>}
    </section>;
}
function FamilyInvoiceSummary({ invoice, period }) {
    const today = useInvoiceDay();
    return <dl className="ui-family-payment__summary" aria-label="Ringkasan tagihan">
        <div data-invoice-status={invoiceDisplayStatus(invoice, today)}>
            <dt>Nomor invoice <InvoiceStatus invoice={invoice} today={today} /></dt>
            <dd>{invoice.number}</dd>
            {invoice.charge_kind === 'initial_package' && <dd className="ui-family-payment__note">Paket awal prabayar</dd>}
        </div>
        <div>
            <dt>Nominal final</dt><dd>{formatPrice(invoice.amount)}</dd>
            {invoice.service_package_name && <dd className="ui-family-payment__note">{invoice.service_package_name}</dd>}
        </div>
        <div>
            <dt>Jatuh tempo</dt><dd>{dateLabel(invoice.due_date)}</dd>
            <dd className="ui-family-payment__note">Akhir masa tenggang {dateLabel(invoice.grace_period_ends_on)}</dd>
        </div>
        <div>
            <dt>Lansia</dt><dd>{name(invoice.resident)}</dd>
            <dd className="ui-family-payment__note">{period ?? invoice.billing_month.slice(0, 7)}</dd>
        </div>
    </dl>;
}
export function loadProofPreview(api, invoiceId, paymentId, { onLoad, onError, onAccessLost }, events = window) {
    const request = new AbortController();
    let objectUrl;
    function stop() {
        if (request.signal.aborted) return;
        request.abort();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        events.removeEventListener('silansia:payment-access-lost', accessLost);
        events.removeEventListener('pagehide', accessLost);
    }
    function accessLost() {
        stop();
        onAccessLost();
    }
    events.addEventListener('silansia:payment-access-lost', accessLost);
    events.addEventListener('pagehide', accessLost);
    api.proof(invoiceId, paymentId, request.signal).then(blob => {
        if (request.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        onLoad(objectUrl);
    }).catch(error => {
        if (!request.signal.aborted && error.code !== 'read_aborted') onError(error);
    });
    return stop;
}
export function ProofViewer({ api, invoiceId, paymentId, dialogId, onDismiss, simulation = false, pending = false, enabled = true }) {
    const [open,setOpen] = useState(false), [url,setUrl] = useState(null), [error,setError] = useState(null);
    const titleId = useId();
    const closeButton = useRef(null);
    const stopRequest = useRef(null);
    const family = Boolean(onDismiss);
    const visible = enabled && (family || open);
    const Heading = family ? 'h3' : 'h2';
    useEffect(() => {
        if (!enabled) { setOpen(false); setError(null); }
    }, [enabled]);
    useEffect(() => {
        if (!visible) return;
        const stop = loadProofPreview(api, invoiceId, paymentId, {
            onLoad: setUrl,
            onError: setError,
            onAccessLost: () => {
                setUrl(null);
                if (onDismiss) onDismiss(false);
                else setOpen(false);
            },
        });
        stopRequest.current = stop;
        return () => {
            stop();
            stopRequest.current = null;
            setUrl(null);
        };
    }, [visible, api, invoiceId, paymentId, onDismiss]);
    useEffect(() => { if (family) closeButton.current?.focus(); }, [family]);

    function dismissFamily() {
        stopRequest.current?.();
        onDismiss(true);
    }

    return <section className="ui-management-panel" id={dialogId} role={family ? 'dialog' : undefined} aria-labelledby={family ? titleId : undefined}
        onKeyDown={family ? event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            dismissFamily();
        } : undefined}>
        <Heading id={family ? titleId : undefined} className="ui-management-section-title">{family || simulation ? 'Bukti pembayaran simulasi' : 'Bukti transfer privat'}</Heading>
        {pending && <p className="ui-field-hint">{pendingProofNotice} Pratinjau hanya tampil jika server mengizinkan akses bukti.</p>}
        {family
            ? <Button ref={closeButton} variant="secondary" onClick={dismissFamily}>Tutup bukti pembayaran simulasi</Button>
            : <Button variant="secondary" onClick={() => { setError(null); setOpen(v => !v); }}>{open ? 'Tutup bukti transfer' : 'Buka bukti transfer'}</Button>}
        <ErrorBox error={error} proofPreview />
        {visible && !url && !error && <p role="status">Memeriksa akses dan memuat pratinjau bukti…</p>}
        {visible && url && <div className="mt-4"><img data-payment-proof src={url} alt={family ? 'Bukti pembayaran simulasi yang diajukan' : 'Bukti transfer yang diajukan'} className="max-h-96 max-w-full rounded-lg border border-slate-200 object-contain" /><a href={url} download={family ? 'bukti-pembayaran-simulasi' : 'bukti-transfer'} className="ui-management-link">Unduh salinan bukti</a></div>}
    </section>;
}
export function ProofSubmissionForm({ disabled, onSubmit, developmentFixture = false }) {
    const [file,setFile] = useState(null), [confirm,setConfirm] = useState(false), [error,setError] = useState(null);
    function submit(event) {
        event.preventDefault();
        const invalid = validateProofFile(file);
        setError(invalid);
        if (invalid || !confirm || disabled) return;
        onSubmit({ file, confirm: true });
        event.currentTarget.reset();
        setFile(null);
        setConfirm(false);
    }
    return <section className="ui-management-panel ui-family-payment__submission">
        <div className="ui-family-payment__panel-heading"><h2 className="ui-management-section-title">Pengajuan pembayaran simulasi</h2><p>Gunakan bukti sintetis untuk pengujian sistem. Setelah bukti diajukan, status tagihan mengikuti hasil pemeriksaan Admin.</p></div>
        <form onSubmit={submit}>
            <FormField id="payment-proof" label="Bukti pembayaran simulasi" type="file" accept={developmentFixture ? '.png,image/png' : '.jpg,.jpeg,.png,image/jpeg,image/png'} required disabled={disabled} onChange={e => { const selected = e.target.files?.[0]; setFile(selected ?? null); setError(validateProofFile(selected)); }} error={error} hint={developmentFixture ? 'Unggah PNG sampel yang diunduh dari tagihan ini agar bukti dikenali scanner akademik.' : 'JPEG/PNG maksimal 2 MiB dengan lebar dan tinggi maksimal 2.048 px dan total maksimal 4 juta piksel. Isi berkas tetap divalidasi server.'} />
            <label className="ui-management-choice"><input type="checkbox" className="ui-management-choice-control" checked={confirm} disabled={disabled} onChange={e => setConfirm(e.target.checked)} /><span>Saya mengonfirmasi bukti transfer simulasi ini untuk tagihan yang ditampilkan.</span></label>
            <Button type="submit" disabled={disabled || !confirm || !file || Boolean(error)}>Kirim bukti pembayaran</Button>
        </form>
    </section>;
}
export function FamilyPaymentDetails({ invoice, payments, api, stateName, locked, generation, onNewAttempt, onSubmit }) {
    const [selectedAttempt, setSelectedAttempt] = useState(null);
    const trigger = useRef(null);
    const dialogId = useId();
    const historyTitleId = useId();
    const invoiceDetailsTitleId = useId();
    const closePreview = useCallback(returnFocus => {
        setSelectedAttempt(null);
        if (returnFocus && trigger.current?.isConnected) trigger.current.focus();
        trigger.current = null;
    }, []);
    const pending = payments.some(attempt => attempt.status === 'pending');
    const canSubmit = invoice.status === 'unpaid' && invoice.amount !== '0.00'
        && !pending && !payments.some(attempt => attempt.status === 'verified');
    const developmentFixture = invoice.proof_profile === 'development_fixture_png';
    const period = invoice.service_period && servicePeriodLabel(invoice.service_period.started_at, invoice.service_period.ended_at);

    return <div className="ui-family-payment">
        <FamilyInvoiceSummary invoice={invoice} period={period} />
        {invoice.status === 'paid' && <section className="ui-management-panel ui-family-payment__details" aria-labelledby={invoiceDetailsTitleId}>
            <div className="ui-family-payment__panel-heading"><h2 id={invoiceDetailsTitleId} className="ui-management-section-title">Rincian tagihan</h2></div>
            <dl className="ui-family-payment__facts">
                <div>
                    <dt>Lansia · nama saat ini</dt>
                    <dd><strong>{name(invoice.resident)}</strong></dd>
                    <dd className="ui-family-payment__note">{invoice.elderly_id}</dd>
                </div>
                <div><dt>Periode layanan (WIB)</dt><dd>{period ?? 'Belum tersedia'}</dd></div>
                <div><dt>Paket layanan</dt><dd>{invoice.service_package_name || 'Belum tersedia'}</dd></div>
            </dl>
        </section>}
        {canSubmit && ['committed','resolved'].includes(stateName) && <Button className="ui-family-payment__new-attempt" variant="secondary" onClick={onNewAttempt}>Siapkan pengajuan bukti baru</Button>}
        {canSubmit && <div className="ui-family-payment__panels">
            {!locked && invoice.charge_kind === 'initial_package' && <SimulatedPaymentMethods key={invoice.id} invoice={invoice} />}
            {!locked && developmentFixture && invoice.charge_kind !== 'initial_package' && <section className="ui-management-panel ui-family-payment__methods">
                <h2 className="ui-management-section-title">Bukti pembayaran simulasi</h2>
                <a href={`data:image/png;base64,${invoice.simulation_proof_png}`} download="silansia-bukti-simulasi.png" className="ui-button ui-button--secondary">Unduh bukti simulasi (PNG)</a>
            </section>}
            <ProofSubmissionForm key={generation} disabled={locked} onSubmit={onSubmit} developmentFixture={developmentFixture} />
        </div>}
        <section className="ui-management-panel ui-family-payment__history" aria-labelledby={historyTitleId}>
            <div className="ui-family-payment__panel-heading"><h2 id={historyTitleId} className="ui-management-section-title">Riwayat pengajuan simulasi</h2></div>
            {payments.length === 0
                ? <EmptyState icon={<NavigationIcon name="payment" />} title={invoice.amount === '0.00' ? 'Tagihan tanpa biaya' : 'Belum ada pengajuan bukti simulasi.'}
                    description={invoice.amount === '0.00' ? 'Bukti pembayaran tidak diperlukan.' : undefined} />
                : <ol className="ui-family-payment__attempts">{payments.map((attempt, index) => {
                    const open = selectedAttempt === attempt.id;
                    return <li key={attempt.id}>
                        <div className="ui-family-payment__attempt-main">
                            <div className="ui-family-payment__attempt-meta">
                                <span aria-hidden="true">{index + 1}.</span><PaymentStatus status={attempt.status} />
                                <time dateTime={attempt.submitted_at}>{dateLabel(attempt.submitted_at, true)}</time>
                            </div>
                            {attempt.public_rejection_reason && <p>Alasan untuk keluarga: {attempt.public_rejection_reason}</p>}
                            <small className="block break-all">ID pengajuan {attempt.id}</small>
                        </div>
                        <Button variant="secondary" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? dialogId : undefined}
                            aria-label={(open ? 'Tutup' : 'Buka') + ' bukti pembayaran simulasi pengajuan ' + (index + 1)}
                            onClick={event => {
                                if (open) {
                                    closePreview(true);
                                    return;
                                }
                                trigger.current = event.currentTarget;
                                setSelectedAttempt(attempt.id);
                            }}>{open ? 'Tutup bukti' : 'Buka bukti'}</Button>
                        {open && <ProofViewer key={invoice.id + ':' + attempt.id} api={api} invoiceId={invoice.id} paymentId={attempt.id} dialogId={dialogId} onDismiss={closePreview} />}
                    </li>;
                })}</ol>}
            {pending && <div>
                <p role="status">Menunggu verifikasi Admin. Tagihan belum dinyatakan lunas.</p>
                <p className="ui-field-hint">{pendingProofNotice} Jika pratinjau belum tersedia, periksa kembali nanti.</p>
            </div>}
        </section>
    </div>;
}
export function ReviewDialog({ mode, invoice, payment, onClose, onSubmit }) {
    const dialog = useRef(null);
    const initialField = useRef(null);
    const id = useId();
    const [confirm, setConfirm] = useState(false);
    const [receiptChecked, setReceiptChecked] = useState(false);
    const [reason, setReason] = useState('');
    const [publicReason, setPublicReason] = useState('');
    const [note, setNote] = useState('');
    const verify = mode === 'verify';
    useEffect(() => {
        const element = dialog.current;
        element.showModal();
        initialField.current?.focus();
        return () => { if (element.open) element.close(); };
    }, []);

    const validReason = /^[a-z][a-z0-9_]{0,39}$/.test(reason) && publicReason.trim().length > 0 && publicReason.length <= 2000 && note.length <= 2000;
    const canSubmit = confirm && (verify ? receiptChecked : validReason);
    function submit(event) {
        event.preventDefault();
        if (!canSubmit) return;
        onSubmit(verify
            ? { operation: 'verify', confirm: true, bank_receipt_checked: true }
            : { operation: 'reject', confirm: true, reason_code: reason, public_reason: publicReason, private_note: note || null });
    }
    function keepFocus(event) {
        if (event.key !== 'Tab') return;
        const controls = dialog.current.querySelectorAll('input:not(:disabled), textarea:not(:disabled), button:not(:disabled)');
        const first = controls[0], last = controls[controls.length - 1];
        const active = dialog.current.ownerDocument.activeElement;
        if (event.shiftKey ? active !== first : active !== last) return;
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
    }
    return <dialog ref={dialog} className="ui-confirmation-dialog ui-confirmation-dialog--details ui-payment-review-dialog" data-mode={mode} data-tone={verify ? 'positive' : 'danger'} aria-labelledby={id + '-title'} aria-describedby={id + '-description'}
        onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={keepFocus}>
        <form className="ui-payment-review-dialog__form" onSubmit={submit}>
            <header className="ui-confirmation-heading ui-payment-review-dialog__heading">
                <span className="ui-confirmation-icon" aria-hidden="true"><NavigationIcon name={verify ? 'checkCircle' : 'alert'} /></span>
                <h2 id={id + '-title'} className="ui-management-section-title">{verify ? 'Verifikasi Pembayaran Simulasi' : 'Tolak Pengajuan Simulasi'}</h2>
                <p id={id + '-description'}>{verify
                    ? invoice.charge_kind === 'initial_package'
                        ? 'Cocokkan referensi dan nominal pengajuan dengan tagihan ini. PNG demo adalah sampel umum. Server memeriksa ulang kelayakan bukti saat verifikasi dikirim.'
                        : 'Periksa receipt dummy terhadap tagihan ini. Server memeriksa ulang syarat verifikasi saat tindakan dikirim.'
                    : 'Alasan publik akan terlihat oleh keluarga. Penolakan pengajuan simulasi dapat dilakukan berdasarkan metadata pembayaran.'}</p>
            </header>
            <dl className="ui-management-facts ui-payment-review-dialog__facts">
                <Fact label="Nomor invoice">{invoice.number}</Fact>
                <Fact label="Nominal pengajuan">{formatPrice(payment.amount)}</Fact>
                <Fact label="ID pengajuan">{payment.id}</Fact>
            </dl>
            {verify
                ? <label className="ui-management-choice">
                    <input ref={initialField} type="checkbox" className="ui-management-choice-control" required checked={receiptChecked} onChange={event => setReceiptChecked(event.target.checked)} />
                    <span>{invoice.charge_kind === 'initial_package'
                        ? 'Saya telah memeriksa bukti simulasi, referensi, dan nominal pengajuan.'
                        : 'Saya telah memeriksa receipt dummy dan mencocokkannya dengan tagihan.'}</span>
                </label>
                : <>
                    <FormField ref={initialField} id={id + '-reason'} label="Kode alasan" required maxLength={40} pattern="[a-z][a-z0-9_]{0,39}" value={reason}
                        onChange={event => setReason(event.target.value)} hint="Awali dengan huruf kecil. Gunakan huruf kecil, angka, atau garis bawah. Contoh receipt_not_confirmed." />
                    <div className="ui-field-group">
                        <label className="ui-field-label" htmlFor={id + '-public'}>Alasan untuk keluarga <span aria-hidden="true" className="ui-field-required">Wajib</span></label>
                        <textarea id={id + '-public'} className="ui-field-control" required rows={2} maxLength={2000} value={publicReason} aria-describedby={id + '-public-hint'}
                            onChange={event => setPublicReason(event.target.value)} />
                        <p id={id + '-public-hint'} className="ui-field-hint">Keluarga dapat membaca alasan ini di riwayat pengajuan.</p>
                    </div>
                    <div className="ui-field-group">
                        <label className="ui-field-label" htmlFor={id + '-private'}>Catatan privat Admin (opsional)</label>
                        <textarea id={id + '-private'} className="ui-field-control" rows={2} maxLength={2000} value={note} aria-describedby={id + '-private-hint'}
                            onChange={event => setNote(event.target.value)} />
                        <p id={id + '-private-hint'} className="ui-field-hint">Untuk catatan internal Admin. Keluarga hanya melihat alasan publik.</p>
                    </div>
                </>}
            <label className="ui-management-choice">
                <input type="checkbox" className="ui-management-choice-control" required checked={confirm} onChange={event => setConfirm(event.target.checked)} />
                <span>Saya mengonfirmasi tindakan ini pada pengajuan simulasi yang ditampilkan.</span>
            </label>
            <footer className="ui-confirmation-actions ui-payment-review-dialog__footer">
                <Button variant="secondary" onClick={onClose}>Kembali</Button>
                <Button type="submit" variant={verify ? 'primary' : 'secondary'} className={verify ? '' : 'ui-confirmation-action'} disabled={!canSubmit}>{verify ? 'Konfirmasi dan verifikasi' : 'Konfirmasi dan tolak'}</Button>
            </footer>
        </form>
    </dialog>;
}

export function AdminPaymentDetails({ invoice, payment, api, locked, onSubmit }) {
    const today = useInvoiceDay();
    const [activeTab, setActiveTab] = useState('summary');
    const [mode, setMode] = useState(null);
    const trigger = useRef(null);
    const reviewHeading = useRef(null);
    const canReview = invoice.status === 'unpaid' && payment.status === 'pending' && invoice.amount === payment.amount
        && invoice.current_revision_id === payment.invoice_revision_id;
    const activeMode = canReview && !locked ? mode : null;

    useEffect(() => {
        if (activeMode || !trigger.current) return;
        const button = trigger.current;
        trigger.current = null;
        (button.isConnected && !button.disabled ? button : reviewHeading.current)?.focus();
        if (mode) setMode(null);
    }, [activeMode, mode]);

    function openReview(event, operation) {
        trigger.current = event.currentTarget;
        setMode(operation);
    }

    const summary = <dl className="ui-management-facts">
        <Fact label="Lansia · nama saat ini">{name(invoice.resident)}<small className="block">{invoice.elderly_id}</small></Fact>
        <Fact label="Penanggung finansial snapshot">{name(invoice.financial_owner)}
            {invoice.financial_owner && <><small className="block">{invoice.financial_owner.id}</small>
                <small className="block">Nama direktori saat ini. UUID penanggung berasal dari snapshot.</small></>}
        </Fact>
        <Fact label="Akhir masa tenggang">{dateLabel(invoice.grace_period_ends_on)}</Fact>
        <Fact label="Jenis tagihan">{invoice.charge_kind === 'initial_package' ? 'Paket awal prabayar' : 'Tagihan layanan bulanan'}</Fact>
    </dl>;
    const proof = <div className="ui-billing-tab-stack">
        <section>
            <h2 className="ui-management-section-title">Pengajuan pembayaran simulasi</h2>
            <dl className="ui-management-facts">
                <Fact label="Nominal pengajuan">{formatPrice(payment.amount)}</Fact>
                <Fact label="Diajukan">{dateLabel(payment.submitted_at, true)}</Fact>
                <Fact label="Waktu review">{dateLabel(payment.verified_at, true)}</Fact>
                <Fact label="UUID revisi pengajuan"><span className="break-all">{payment.invoice_revision_id}</span></Fact>
            </dl>
            {payment.public_rejection_reason && <p>Alasan untuk keluarga: {payment.public_rejection_reason}</p>}
        </section>
        <ProofViewer api={api} invoiceId={invoice.id} paymentId={payment.id} simulation pending={payment.status === 'pending'} enabled={activeTab === 'proof'} />
    </div>;
    const decision = <section className="ui-billing-tab-stack">
            <h2 ref={reviewHeading} tabIndex={-1} className="ui-management-section-title">Keputusan pemeriksaan simulasi</h2>
            {canReview ? <>
                <p>Verifikasi dapat dilanjutkan jika pemeriksaan server menyatakan bukti memenuhi syarat. Penolakan berdasarkan metadata tetap dapat diajukan saat bukti belum dapat dibuka.</p>
                <div className="ui-management-actions">
                    <Button disabled={locked} onClick={event => openReview(event, 'verify')}>Tinjau verifikasi</Button>
                    <Button variant="secondary" disabled={locked} onClick={event => openReview(event, 'reject')}>Tolak pengajuan simulasi</Button>
                </div>
            </> : <p>Pengajuan ini tidak tersedia untuk ditinjau saat ini.</p>}
    </section>;
    return <>
        <BillingRecordHeader number={invoice.number} badges={<><InvoiceStatus invoice={invoice} today={today} /><PaymentStatus status={payment.status} /></>}>
            <Fact label="Nominal final"><strong className="ui-invoice-amount">{formatPrice(invoice.amount)}</strong></Fact>
            <Fact label="Periode layanan (WIB)">{invoice.service_period ? servicePeriodLabel(invoice.service_period.started_at, invoice.service_period.ended_at) : invoice.billing_month.slice(0, 7)}</Fact>
            <Fact label="Jatuh tempo">{dateLabel(invoice.due_date)}</Fact>
            {invoice.service_package_name != null && <Fact label="Paket layanan">{invoice.service_package_name}</Fact>}
        </BillingRecordHeader>
        <BillingTabs label="Informasi pemeriksaan pembayaran" active={activeTab} onChange={setActiveTab} tabs={[
            { id: 'summary', label: 'Ringkasan tagihan', icon: 'invoice', content: summary },
            { id: 'proof', label: 'Pengajuan & bukti simulasi', icon: 'records', content: proof },
            { id: 'decision', label: 'Keputusan pemeriksaan', icon: 'incidents', content: decision },
        ]} />
        {activeMode && <ReviewDialog key={activeMode} mode={activeMode} invoice={invoice} payment={payment}
            onClose={() => setMode(null)} onSubmit={values => { setMode(null); onSubmit(values); }} />}
    </>;
}
export function PaymentDetailPage(props) {
    return <PaymentDetailScreen key={paymentPageScope(props)} {...props} />;
}

function PaymentDetailScreen({ role, invoice_id, payment_id, payment_ui_context, hold_inspection_available = false }) {
    const api = useApi(); const flow = useRef(null);
    const heading = useRef(null);
    const lostAccess = useRef(false);
    const [generation,setGeneration] = useState(0);
    const [state,setState] = useState({ name: 'checking' }), [loadedDetail,setData] = useState(null), [error,setError] = useState(null), [loading,setLoading] = useState(true), [version,setVersion] = useState(0);
    const family = role === 'keluarga';
    const familyScope = family ? [invoice_id, payment_ui_context?.session_context, payment_ui_context?.audience_context, payment_ui_context?.actor_id].join(':') : null;
    const uiPath = role === 'admin' ? pageBase(role) + '/' + invoice_id + '/' + payment_id : pageBase(role) + '/' + invoice_id;
    useEffect(() => {
        let instance, unwatch;
        try {
            const context = uiContext(payment_ui_context);
            if (context.role !== role) throw new Error('role');
            const storage = window.localStorage;
            instance = createPaymentWorkflow({
                api, target: { operation: family ? 'submit' : null, invoiceId: invoice_id, paymentId: payment_id, uiPath },
                context, storage, legacyStorage: window.sessionStorage, locks: window.navigator.locks,
                onChange: value => {
                    if (value.name === 'session_lost') { lostAccess.current = true; setData(null); }
                    setState(value);
                },
            });
            unwatch = watchPaymentHold(window, storage, context.hold_key, instance.observeHold);
        } catch {
            setState({ name: 'unavailable', error: { code: 'storage_unavailable' } });
            return;
        }
        flow.current = instance; instance.initialize();
        const lost = () => { lostAccess.current = true; instance.loseAccess(); setData(null); };
        const hide = () => { lostAccess.current = true; instance.suspend(); setData(null); };
        window.addEventListener('silansia:payment-access-lost', lost); window.addEventListener('pagehide', hide);
        return () => {
            instance.dispose(); unwatch(); flow.current = null;
            window.removeEventListener('silansia:payment-access-lost', lost);
            window.removeEventListener('pagehide', hide);
        };
    // PaymentDetailPage remounts this screen when any context field changes.
    }, [api, family, role, invoice_id, payment_id, uiPath, generation]);
    useEffect(() => { if (role === 'admin') heading.current?.focus(); }, [role]);
    useEffect(() => { if (['committed','resolved'].includes(state.name) || state.holdReleased) setVersion(v => v + 1); }, [state.name, state.holdReleased]);
    useEffect(() => {
        const read = new AbortController(); let live = true; setLoading(true); setData(null); setError(null);
        if (lostAccess.current) { setLoading(false); return; }
        api.detail(role, invoice_id, payment_id, read.signal).then(v => {
            if (!live || lostAccess.current) return;
            const wrongPayment = role === 'admin' && (v.payment?.id !== payment_id || v.payment?.invoice_id !== invoice_id);
            if (v.invoice?.id !== invoice_id || wrongPayment) {
                setError({ code: 'not_found' });
                return;
            }
            setData({ scope: familyScope, value: v });
        }).catch(e => { if (live && !lostAccess.current && e.code !== 'read_aborted') { setError(e); if ([401,403,404,419].includes(e.status)) flow.current?.loseAccess(); } }).finally(() => { if (live) setLoading(false); });
        return () => { live = false; read.abort(); };
    }, [api, role, invoice_id, payment_id, version, familyScope]);
    const locked = !['idle','rejected'].includes(state.name) || loading || Boolean(error);
    const data = loadedDetail?.scope === familyScope ? loadedDetail.value : null;
    const i = data?.invoice;
    const reloadDisabled = loading || busyNames.includes(state.name);
    const reload = () => setVersion(v => v + 1);
    const headerActions = <>
        <Link className="ui-button ui-button--secondary" href={pageBase(role)}><span aria-hidden="true">←</span> {family ? 'Daftar tagihan' : 'Daftar pembayaran'}</Link>
        <Button variant="secondary" disabled={reloadDisabled} onClick={reload}>{family ? <NavigationIcon name="refresh" /> : <span aria-hidden="true">↻</span>} Muat ulang informasi</Button>
    </>;
    return <Frame role={role} headingRef={family ? undefined : heading} headerActions={headerActions} familyDetail={family} title={role === 'admin' ? 'Detail Pemeriksaan Pembayaran Simulasi' : 'Detail Tagihan Simulasi'}>
        <PaymentFlowNotice state={state} simulation={family} onReconcile={() => flow.current?.reconcile()} onCheck={() => flow.current?.initialize()}
            onInspectHold={family && hold_inspection_available ? () => flow.current?.inspectManualHold() : undefined} /><ErrorBox error={error} />
        {loading && <p role="status">Memuat informasi pembayaran…</p>}
        {i && <>{family
            ? <FamilyPaymentDetails key={familyScope} invoice={i} payments={data.payments} api={api} stateName={state.name} locked={locked} generation={generation}
                onNewAttempt={() => { setGeneration(v => v + 1); setVersion(v => v + 1); }} onSubmit={values => flow.current?.execute(values)} />
            : <AdminPaymentDetails invoice={i} payment={data.payment} api={api} locked={locked} onSubmit={values => flow.current?.execute(values)} />}
        {family ? <p className="ui-field-hint">Pemantauan keselamatan dan penanganan Perawat tetap berjalan terlepas dari status tagihan.</p>
            : <BillingNote>Pemantauan keselamatan dan penanganan Perawat tetap berjalan terlepas dari status tagihan.</BillingNote>}</>}
    </Frame>;
}
