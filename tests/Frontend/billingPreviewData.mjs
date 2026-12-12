import { readFile } from 'node:fs/promises';
import { auth, pagination, uuid } from './monitoringPreviewData.mjs';
import { residents, residentOperations, serviceClasses } from './managementPreviewData.mjs';

const invoicePath = '/admin/billing/invoices';
const paymentsPath = '/admin/pembayaran';
const actor = auth.user.id;
const policy = 'wib-anniversary-full-v2';
const recovery = { version: 1, actor_id: actor, session_context: 'a'.repeat(64), audience_context: 'b'.repeat(64) };
const paymentContext = { ...recovery, role: 'admin', hold_key: 'c'.repeat(64) };
const label = ({ id, name }) => ({ id, name_current: name });
const receiptPng = await readFile(new URL('../Fixtures/billing-preview-proof.png', import.meta.url));
const midnight = (date) => new Date(date + 'T00:00:00+07:00').toISOString().replace('.000Z', '.000000Z');

const invoices = [
    { key: 0, residentIndex: 0, classIndex: 0, status: 'paid', from: '2026-11-18', until: '2026-12-18', due: '2026-11-25', grace: '2026-11-28', initial: true },
    { key: 1, residentIndex: 1, classIndex: 1, status: 'unpaid', from: '2026-12-01', until: '2027-01-01', due: '2026-12-08', grace: '2026-12-11' },
    { key: 2, residentIndex: 7, classIndex: 2, status: 'unpaid', from: '2026-12-11', until: '2027-01-11', due: '2026-12-16', grace: '2026-12-19', initial: true },
    { key: 3, residentIndex: 2, classIndex: 1, status: 'cancelled', from: '2026-10-01', until: '2026-11-01', due: '2026-11-08', grace: '2026-11-11' },
].map(({ key, residentIndex, classIndex, status, from, until, due, grace, initial }) => {
    const resident = residents[residentIndex];
    const serviceClass = serviceClasses[classIndex];
    const id = uuid(700 + key);
    const issued = midnight(['2026-11-18', '2026-12-01', '2026-12-09', '2026-11-01'][key]);
    const base = { id, number: `DEMO-${from.slice(0, 7).replace('-', '')}-00${key + 1}`, resident: label(resident),
        billing_month: from.slice(0, 7) + '-01', status, amount: serviceClass.monthly_price, currency: 'IDR',
        due_date: due, grace_period_ends_on: grace, detail_url: invoicePath + '/' + id, record_kind: initial ? 'onboarding_v2' : 'managed_v1' };
    const days = Math.round((Date.parse(until) - Date.parse(from)) / 86400000);
    const detail = { ...base, financial_owner: label(resident.family), ownership_period_id: uuid(740 + key),
        service_enrollment_id: initial ? null : residentOperations(resident).enrollment.id,
        ...(initial ? { initial_service_package_id: uuid(780 + key) } : {}),
        current_revision: { id: uuid(720 + key), revision_no: 1, monthly_price: base.amount, amount: base.amount, currency: 'IDR',
            effective_started_at: midnight(from), effective_ended_at: midnight(until), chargeable_days: days, days_in_month: days,
            issued_at: issued, policy_version: policy },
        initial_issued_at: issued, initial_issued_by: actor, legacy_warning: null,
        actions: [{ action: 'invoice_issued', sequence: 1, occurred_at: issued },
            ...(status === 'cancelled' ? [{ action: 'invoice_cancelled', sequence: 2, occurred_at: midnight('2026-11-02') }] : [])],
    };
    return { base, detail, resident, serviceClass, from, until, initial };
});

const payments = ['verified', 'pending', 'rejected'].map((status, index) => {
    const invoice = invoices[index];
    const payment = { id: uuid(760 + index), invoice_id: invoice.base.id, invoice_revision_id: invoice.detail.current_revision.id,
        amount: invoice.base.amount, status, submitted_at: ['2026-11-19T04:20:00Z', '2026-12-10T06:40:00Z', '2026-12-10T08:05:00Z'][index],
        verified_at: status === 'verified' ? '2026-11-19T05:10:00Z' : null,
        public_rejection_reason: status === 'rejected' ? 'Nominal pada bukti simulasi tidak sesuai dengan tagihan.' : null };
    return { invoice, payment };
});

export function packageFor(resident) {
    const row = invoices.find((item) => item.resident.id === resident.id && item.initial);
    if (!row) return null;
    const end = new Date(new Date(row.until).getTime() - 86400000);
    return { service_class: row.serviceClass.name, service_class_id: row.serviceClass.id, monthly_price: row.base.amount,
        planned_start_on: row.from, period_ends_on: end.toISOString().slice(0, 10),
        invoice: row.base, latest_payment_status: row.base.status === 'paid' ? 'verified' : 'rejected',
        activation_today: false, activation_status: row.base.status === 'paid' ? 'activated' : 'awaiting_payment' };
}

export function familyBillingPreview(path, params, familyResidents, context) {
    const [paid, unpaid] = [invoices[0], invoices[2]];
    const cleanPng = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108000000003a7e9b550000000d494441547801010200fdff00400042004120b099cb0000000049454e44ae426082', 'hex').toString('base64');
    const rows = [
        { source: unpaid, resident: familyResidents[1], serviceClass: serviceClasses[1], attempt: payments[2].payment },
        { source: paid, resident: familyResidents[0], serviceClass: serviceClasses[0], attempt: payments[0].payment },
    ].map(({ source, resident, serviceClass, attempt }) => ({
        invoice: {
            id: source.base.id, elderly_id: resident.id, resident: label(resident),
            number: source === unpaid ? 'DEMO-202612-002' : source.base.number, amount: serviceClass.monthly_price,
            billing_month: source.base.billing_month, status: source.base.status,
            due_date: source.base.due_date, grace_period_ends_on: source.base.grace_period_ends_on,
        },
        details: { charge_kind: 'initial_package', service_package_name: serviceClass.name,
            service_period: { started_at: midnight(source.from), ended_at: midnight(source.until) },
            ...(source === unpaid ? { simulation_proof_png: cleanPng } : {}),
        },
        payment: { id: attempt.id, status: attempt.status, submitted_at: attempt.submitted_at, public_rejection_reason: attempt.public_rejection_reason },
    }));
    const pages = '/keluarga/tagihan';
    const api = '/keluarga/billing/invoices';
    if (path === pages) return { component: 'Family/Payments/Index', props: { payment_ui_context: context } };
    if (path === api) {
        const selected = rows.filter(({ invoice }) => !params.get('status') || invoice.status === params.get('status'));
        const result = pagination(selected, path, params, 20);
        return { json: { data: result.data.map(({ invoice }) => invoice), page: result.current_page, has_more: Boolean(result.next_page_url) } };
    }
    for (const { invoice, details, payment } of rows) {
        if (path === `${pages}/${invoice.id}`) return { component: 'Family/Payments/Show', props: { invoice_id: invoice.id, payment_ui_context: context } };
        if (path === `${api}/${invoice.id}`) return { json: { invoice: { ...invoice, ...details }, payments: [payment] } };
        if (path === `/billing/invoices/${invoice.id}/payments/${payment.id}/proof`) return { png: receiptPng };
    }
    return null;
}

const sum = (rows) => rows.reduce((amount, row) => amount + Number(row.amount), 0).toFixed(2);
const list = (items, path, params, perPage = 15) => ({ ...pagination(items, path, params, perPage), per_page: perPage });
const financeCollections = payments.filter(({ payment }) => payment.status === 'verified');
const unpaid = invoices.map(({ base }) => base).filter(({ status }) => status === 'unpaid');
export const previewFinance = {
    pending_count: payments.filter(({ payment }) => payment.status === 'pending').length,
    unpaid_amount: sum(unpaid), unpaid_count: unpaid.length, overdue_amount: '0.00', overdue_count: 0,
    monthly_receipts: ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({
        month, amount: sum(financeCollections.map(({ payment }) => payment).filter(({ verified_at }) => verified_at.startsWith(month))),
        current: month === '2026-12',
    })),
};

export function billingPreview(path, params) {
    const page = (name, props) => ({ component: 'Admin/' + name, props });
    const filters = Object.fromEntries(params);
    const perPage = [15, 30, 50].includes(Number(filters.per_page)) ? Number(filters.per_page) : 15;
    if (path === invoicePath) {
        const mode = filters.sort;
        const rows = invoices.map(({ base }) => base).filter((item) => (!filters.status || item.status === filters.status)
            && (!filters.elderly_id || item.resident.id === filters.elderly_id) && (!filters.billing_month || item.billing_month === filters.billing_month))
            .sort((a, b) => mode === 'due_date_asc' ? a.due_date.localeCompare(b.due_date) : mode === 'billing_month_asc'
                ? a.billing_month.localeCompare(b.billing_month) : b.billing_month.localeCompare(a.billing_month));
        return page('Billing/Invoices/Index', { invoices: list(rows, path, params, perPage), filters, invoiceSummary: {
            paid_amount: sum(rows.filter(({ status }) => status === 'paid')), cancelled_amount: sum(rows.filter(({ status }) => status === 'cancelled')),
        } });
    }
    if (path === invoicePath + '/create') return page('Billing/Invoices/Create', { filters, recovery_context: recovery });
    if (path === invoicePath + '/resident-options') {
        const query = (filters.search ?? '').trim().toLowerCase();
        return { json: list(residents.filter(({ name }) => name.toLowerCase().includes(query))
            .map((row) => ({ ...label(row), is_active: row.is_active })), path, params, perPage) };
    }
    const selected = invoices.find(({ base }) => base.detail_url === path);
    if (selected) return page('Billing/Invoices/Show', { invoice: selected.detail });

    if (path === paymentsPath) return page('Payments/Index', { payment_ui_context: paymentContext });
    if (path === '/admin/billing/payments') {
        const rows = payments.filter(({ payment }) => !filters.status || payment.status === filters.status)
            .map(({ invoice, payment }) => ({ ...payment, invoice_number: invoice.base.number, billing_month: invoice.base.billing_month,
                resident: invoice.base.resident, financial_owner: invoice.detail.financial_owner }));
        const result = pagination(rows, path, params, 20);
        return { json: { data: result.data, page: result.current_page, has_more: Boolean(result.next_page_url), summary: {
            total: payments.length, pending: previewFinance.pending_count, verified: financeCollections.length,
            verified_amount: sum(financeCollections.map(({ payment }) => payment)),
        } } };
    }
    for (const { invoice, payment } of payments) {
        const suffix = `/${invoice.base.id}/${payment.id}`;
        if (path === paymentsPath + suffix) return page('Payments/Show', { invoice_id: invoice.base.id, payment_id: payment.id, payment_ui_context: paymentContext });
        const target = `/invoices/${invoice.base.id}/payments/${payment.id}`;
        if (path === '/admin/billing' + target) return { json: {
            invoice: { ...invoice.base, elderly_id: invoice.resident.id, financial_owner: invoice.detail.financial_owner,
                current_revision_id: invoice.detail.current_revision.id,
                service_period: { started_at: invoice.detail.current_revision.effective_started_at, ended_at: invoice.detail.current_revision.effective_ended_at },
                ...(invoice.initial ? { charge_kind: 'initial_package', service_package_name: invoice.serviceClass.name } : {}),
            }, payment,
        } };
        if (path === '/billing' + target + '/proof') return { png: receiptPng };
    }
    return null;
}
