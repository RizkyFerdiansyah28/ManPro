import { Link } from '@inertiajs/react';
import { useId } from 'react';
import { dateLabel, InvoiceStatus, useInvoiceDay } from '../Billing/InvoiceParts';
import NavigationIcon from '../navigation/NavigationIcon';
import Button from '../ui/Button';
import EmptyState from '../ui/EmptyState';
import StatusBadge from '../ui/StatusBadge';
import TableFrame from '../ui/TableFrame';
import { invoiceDisplayStatus } from '../../utils/billing/invoiceStatus';
import formatPrice from '../../utils/formatPrice';

function invoiceTotal(invoices) {
    const cents = invoices.reduce((sum, { amount }) => sum + BigInt(amount.replace('.', '')), 0n);
    const digits = String(cents).padStart(3, '0');
    return formatPrice(`${digits.slice(0, -2)}.${digits.slice(-2)}`);
}

function InvoiceSummary({ invoices, today }) {
    const months = invoices.map(({ billing_month }) => billing_month.slice(0, 7)).sort();
    const upcoming = invoices.filter((invoice) => invoiceDisplayStatus(invoice, today) === 'not_due');
    const paid = invoices.filter(({ status }) => status === 'paid');
    const nextDate = upcoming.map(({ due_date }) => due_date).sort()[0];
    const firstMonth = months[0];
    const lastMonth = months.at(-1);
    const period = firstMonth === lastMonth ? firstMonth : `${firstMonth} – ${lastMonth}`;

    return <dl className="ui-family-billing__summary" aria-label="Ringkasan tagihan pada halaman ini">
        <div>
            <dt>Total tagihan di halaman ini</dt><dd>{invoices.length} invoice</dd>
            {firstMonth && <dd className="ui-family-billing__note">Periode {period}</dd>}
        </div>
        <div>
            <dt>Belum jatuh tempo <StatusBadge tone="warning">{upcoming.length} invoice</StatusBadge></dt>
            <dd>{invoiceTotal(upcoming)}</dd>
            {nextDate && <dd className="ui-family-billing__note">Jatuh tempo {dateLabel(nextDate)}</dd>}
        </div>
        <div>
            <dt>Sudah lunas <StatusBadge tone="positive">{paid.length} invoice</StatusBadge></dt>
            <dd>{invoiceTotal(paid)}</dd>
            {paid.length === 1 && paid[0].resident?.name_current && <dd className="ui-family-billing__note">{paid[0].resident.name_current}</dd>}
        </div>
    </dl>;
}

export default function FamilyPaymentList({ page, loading, error, onPage, status, onStatus, children }) {
    const today = useInvoiceDay();
    const statusId = useId();
    const current = !loading && !error && page;
    const filter = <div className="ui-field-group">
        <label htmlFor={statusId} className="ui-field-label">Status tagihan</label>
        <select id={statusId} className="ui-field-control" value={status} onChange={(event) => onStatus(event.target.value)} disabled={loading}>
            <option value="">Semua status</option>
            <option value="unpaid">Belum lunas</option>
            <option value="paid">Lunas</option>
            <option value="cancelled">Dibatalkan</option>
        </select>
    </div>;

    return <div className="ui-family-billing">
        {current && <InvoiceSummary invoices={page.data} today={today} />}
        <section className="ui-family-billing__list" aria-label="Daftar tagihan">
            {current ? <TableFrame label="Tagihan keluarga" toolbar={filter} emptyState={!page.data.length && <EmptyState
                icon={<NavigationIcon name="invoice" />}
                title={page.page > 1 ? 'Halaman ini tidak memuat data' : status ? 'Belum ada tagihan dengan status ini' : 'Belum ada tagihan untuk ditampilkan'}
                description={page.page > 1 ? 'Kembali ke halaman sebelumnya untuk melihat data lain.' : status ? 'Ubah filter status untuk melihat data lain.' : 'Tagihan yang dapat diakses oleh akun Anda akan tampil di sini setelah diterbitkan.'}
            />}>
                <table className="ui-management-table ui-family-billing__table">
                    <thead><tr><th scope="col">Invoice dan lansia</th><th scope="col">Nominal</th><th scope="col">Jatuh tempo</th><th scope="col">Status tagihan</th><th scope="col">Aksi</th></tr></thead>
                    <tbody>{page.data.map((invoice) => <tr key={invoice.id}>
                        <td><strong>{invoice.number}</strong><p>{invoice.resident?.name_current || 'Nama tidak tersedia'}</p><small>{invoice.billing_month.slice(0, 7)}</small></td>
                        <td><strong>{formatPrice(invoice.amount)}</strong></td>
                        <td><strong>{dateLabel(invoice.due_date)}</strong>{invoice.grace_period_ends_on && <small>Masa tenggang sampai {dateLabel(invoice.grace_period_ends_on)}</small>}</td>
                        <td data-invoice-status={invoiceDisplayStatus(invoice, today)}><InvoiceStatus invoice={invoice} today={today} /></td>
                        <td><Link className="ui-button ui-button--secondary" href={`/keluarga/tagihan/${invoice.id}`}>Lihat detail <span aria-hidden="true">›</span></Link></td>
                    </tr>)}</tbody>
                </table>
            </TableFrame> : <>
                <div className="ui-table-toolbar">{filter}</div>
                <div className="ui-family-billing__message">
                    {children}
                    {loading && <p role="status">Memuat daftar tagihan…</p>}
                </div>
            </>}
            {current && <nav aria-label="Halaman daftar tagihan" className="ui-family-billing__pager">
                <span>Halaman {page.page}</span>
                <div>
                    <Button variant="secondary" disabled={page.page <= 1} onClick={() => onPage(page.page - 1)}>Sebelumnya</Button>
                    <Button variant="secondary" disabled={!page.has_more} onClick={() => onPage(page.page + 1)}>Berikutnya</Button>
                </div>
            </nav>}
        </section>
    </div>;
}
