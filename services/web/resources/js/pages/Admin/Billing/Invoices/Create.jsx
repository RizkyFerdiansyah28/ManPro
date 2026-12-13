import { Head, Link, router, usePage } from '@inertiajs/react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import ManagementLayout from '../../../../components/Management/ManagementLayout';
import ManagementPageHeader from '../../../../components/Management/ManagementPageHeader';
import Button from '../../../../components/ui/Button';
import FormField from '../../../../components/FormField';
import NavigationIcon from '../../../../components/navigation/NavigationIcon';
import ResidentOptions from '../../../../components/Billing/ResidentOptions';
import { dateLabel, InvoiceConfirmation, InvoiceError, PreviewSummary, RecoveryNotice, useInvoiceDay } from '../../../../components/Billing/InvoiceParts';
import { createInvoiceApi } from '../../../../utils/billing/api';
import { invoiceBase, uuid } from '../../../../utils/billing/contracts';
import { createIntentStorage } from '../../../../utils/billing/intentStorage';
import { isInvoiceDate, wibDate } from '../../../../utils/billing/invoiceStatus';
import { InvoiceWorkflow, observeInvoicePage } from '../../../../utils/billing/workflow';

const selectionStatus = {
    idle: 'Belum ada invoice diterbitkan dari pilihan ini.',
    previewing: 'Memeriksa kelayakan layanan…',
    eligible: 'Preview memenuhi syarat. Konfirmasi belum dikirim.',
    confirming: 'Menunggu konfirmasi penerbitan.',
    submitting: 'Menunggu hasil penerbitan dari server.',
    issued: 'Penerbitan dikonfirmasi server.',
    replayed: 'Hasil penerbitan yang sama ditemukan kembali.',
    outcome_unknown: 'Hasil penerbitan belum diketahui.',
    unresolved: 'Hasil penerbitan masih perlu diperiksa.',
    reconciling: 'Memeriksa hasil request yang sama.',
    readiness_unavailable: 'Konteks sesi belum dapat diverifikasi.',
    authorization_lost: 'Akses sesi berubah.',
    manual_recovery: 'Perlu pemeriksaan manual.',
};
const previewStatus = {
    REJECT: 'Preview ditolak. Lihat alasannya di bawah.',
    HOLD: 'Preview perlu ditinjau.',
    SKIP: 'Tidak ada tagihan untuk pilihan ini.',
};

export function InvoiceCreateContent({ actor, api, filters = {}, storage, environment = typeof window === 'undefined' ? null : window }) {
    const today = useInvoiceDay();
    const [resident, setResident] = useState(() => ({ id: filters.elderly_id ?? '', name_current: null }));
    const [initial, setInitial] = useState(filters.mode === 'initial');
    const [startDate, setStartDate] = useState(today);
    const [billingMonth, setMonth] = useState((filters.billing_month ?? '').slice(0, 7));
    const [reviewed, setReviewed] = useState(false);
    const [previewVisible, setPreviewVisible] = useState(false);
    const trigger = useRef(null);
    const workflow = useMemo(() => new InvoiceWorkflow({ api, store: createIntentStorage(storage), actor,
        supported: Boolean(environment && typeof environment.BroadcastChannel === 'function' && typeof environment.HTMLDialogElement?.prototype.showModal === 'function') }), [api, storage, actor, environment]);
    const state = useSyncExternalStore(workflow.subscribe, workflow.getSnapshot, workflow.getSnapshot);
    useEffect(() => {
        if (!environment) return;
        return observeInvoicePage({ workflow, target: environment, doc: environment.document });
    }, [workflow, environment]);
    useEffect(() => { if (state.result) router.visit(state.result.detail_url); }, [state.result]);
    const idle = state.name === 'idle' && !state.checking;
    const validStart = isInvoiceDate(startDate) && startDate >= today;
    const canSubmit = idle && reviewed && uuid(resident.id)
        && (initial ? validStart && resident.is_active !== false : Boolean(billingMonth));
    const preview = previewVisible ? state.preview : null;
    const status = state.checking ? 'Memverifikasi konteks sesi dari server…'
        : (idle && previewStatus[preview?.decision]) || selectionStatus[state.name];

    function previewInvoice(event) {
        event.preventDefault();
        if (!canSubmit) return;

        if (initial) {
            if (startDate >= wibDate()) {
                router.get('/admin/residents/' + resident.id + '/initial-package', { planned_start_on: startDate });
            }
        } else {
            setPreviewVisible(true);
            void workflow.preview({ elderly_id: resident.id, billing_month: billingMonth + '-01' });
        }
    }

    function changeKind(isInitial) {
        setInitial(isInitial);
        setPreviewVisible(false);
    }

    return <>
        <InvoiceError error={state.error} />
        <div className="ui-billing-issue-note">
            <NavigationIcon name="alert" />
            <p>{initial ? 'Gunakan tagihan pertama untuk lansia yang belum punya enrollment atau masa tinggal aktif.' : 'Penerbitan bulanan memakai enrollment dan tarif snapshot server.'} Jika hasil penerbitan sebelumnya belum jelas, periksa daftar invoice sebelum melanjutkan.</p>
        </div>
        <div className="ui-billing-issue-grid">
            <form className="ui-management-form ui-billing-issue-form" aria-label="Pilihan penerbitan invoice" aria-busy={state.checking || state.name === 'previewing'} onSubmit={previewInvoice}>
                <fieldset className="ui-management-form__fields" disabled={!idle}>
                    <legend className="sr-only">Pilihan layanan dan konfirmasi pemeriksaan</legend>
                    <fieldset className="ui-billing-issue-mode">
                        <legend className="ui-field-label">Jenis tagihan</legend>
                        <label className="ui-management-choice">
                            <input type="radio" name="invoice-kind" className="ui-management-choice-control" checked={initial} onChange={() => changeKind(true)} />
                            <span>Tagihan pertama</span>
                        </label>
                        <label className="ui-management-choice">
                            <input type="radio" name="invoice-kind" className="ui-management-choice-control" checked={!initial} onChange={() => changeKind(false)} />
                            <span>Bulanan lanjutan</span>
                        </label>
                    </fieldset>
                    <ResidentOptions api={api} value={resident.id} onChange={(option) => { setResident(option); setPreviewVisible(false); }} disabled={!idle} />
                    {initial
                        ? <FormField id="invoice-start" label="Tanggal mulai layanan (WIB)" type="date" min={today} required value={startDate}
                            onChange={(e) => setStartDate(e.target.value)} hint="Pilih hari ini atau tanggal setelahnya."
                            error={startDate && !validStart ? 'Tanggal mulai tidak boleh sebelum hari ini (WIB).' : undefined} />
                        : <FormField id="invoice-month" label="Bulan layanan" type="month" required value={billingMonth}
                            onChange={(e) => { setMonth(e.target.value); setPreviewVisible(false); }} hint="Pilih bulan untuk siklus layanan yang sudah selesai." />}
                    {initial && resident.is_active === false && <p className="ui-field-error" role="status">Tagihan pertama memerlukan lansia aktif.</p>}
                    <label className="ui-management-choice ui-billing-issue-check">
                        <input type="checkbox" className="ui-management-choice-control" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
                        <span>Saya sudah memastikan tidak ada proses penerbitan sebelumnya yang hasilnya belum jelas.</span>
                    </label>
                    <Button type="submit" disabled={!canSubmit} processing={state.name === 'previewing'}>
                        <NavigationIcon name="invoice" /> {initial ? 'Lanjut pilih paket' : 'Preview invoice'}
                    </Button>
                </fieldset>
            </form>
            <div className="ui-billing-issue-side">
                <aside className="ui-management-panel ui-billing-issue-summary" aria-labelledby="invoice-selection-title">
                    <h2 id="invoice-selection-title" className="ui-management-section-title"><NavigationIcon name="invoice" /> Pratinjau pilihan</h2>
                    <dl>
                        <div>
                            <dt>Lansia terpilih</dt>
                            <dd>{resident.name_current && <strong>{resident.name_current}{!resident.is_active && ' (nonaktif)'}</strong>}
                                {resident.id ? <small>{resident.id}</small> : 'Belum dipilih'}</dd>
                        </div>
                        <div><dt>{initial ? 'Tanggal mulai layanan' : 'Bulan layanan'}</dt><dd>{(initial ? (startDate && dateLabel(startDate)) : billingMonth) || 'Belum dipilih'}</dd></div>
                        <div><dt>Konfirmasi penerbitan</dt><dd>{reviewed ? 'Pemeriksaan awal dicentang' : 'Belum dicentang'}</dd></div>
                        <div><dt>Status</dt><dd role="status">{status}</dd></div>
                    </dl>
                </aside>
                <PreviewSummary preview={preview}>
                    {['eligible', 'confirming'].includes(state.name) && <div className="ui-billing-preview__actions">
                        <Button ref={trigger} onClick={() => workflow.confirm()} disabled={state.checking || state.name === 'confirming'}>Tinjau konfirmasi penerbitan</Button>
                        <Button variant="secondary" onClick={() => workflow.discardUnsent()} disabled={state.checking || state.name === 'confirming'}>Ubah pilihan sebelum dikirim</Button>
                    </div>}
                </PreviewSummary>
            </div>
        </div>
        <InvoiceConfirmation trigger={trigger} open={state.name === 'confirming'} state={state} onCancel={() => workflow.cancelConfirmation()} onIssue={() => void workflow.issue()} />
        <RecoveryNotice state={state} onReconcile={() => void workflow.reconcile()} onCheck={() => void workflow.checkContext()} />
        {state.result && <Link href={state.result.detail_url} className="ui-button ui-button--primary">Buka invoice committed</Link>}
    </>;
}

export default function Create({ filters = {} }) {
    const page = usePage();
    const actor = page.props.auth?.user;
    const api = useMemo(() => createInvoiceApi({ version: () => page.version }), [page.version]);
    let storage = null;
    try { if (typeof window !== 'undefined') storage = window.sessionStorage; } catch { /* UI fails closed. */ }
    return <ManagementLayout brandTheme className="ui-admin-billing">
        <Head title="Terbitkan invoice · Silansia" />
        <ManagementPageHeader><div className="ui-management-actions">
            <div><h1 className="ui-management-title">Terbitkan invoice</h1><p>Preview layanan, konfirmasi penerbitan, dan periksa hasil request yang sama bila koneksi terputus.</p></div>
            <Link href={invoiceBase} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Daftar invoice</Link>
        </div></ManagementPageHeader>
        {actor?.role === 'admin' ? <InvoiceCreateContent key={actor.id} actor={actor.id} api={api} storage={storage} filters={filters} /> : <p role="alert">Hanya Admin aktif yang dapat mengakses penerbitan invoice.</p>}
    </ManagementLayout>;
}
