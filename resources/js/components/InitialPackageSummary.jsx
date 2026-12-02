import { Link } from '@inertiajs/react';
import { dateLabel, InvoiceStatus, useInvoiceDay } from './Billing/InvoiceParts';
import StatusBadge from './ui/StatusBadge';
import formatPrice from '../utils/formatPrice';
import { initialPackageProgress } from '../utils/payments/initialPackageProgress';

export default function InitialPackageSummary({ record, serviceState, admin = false }) {
    const today = useInvoiceDay();
    const invoice = record.invoice;
    const detailUrl = `${admin ? '/admin/billing/invoices' : '/keluarga/tagihan'}/${invoice.id}`;
    const [tone, progress] = initialPackageProgress(record, serviceState);
    return <section className={admin ? 'ui-management-panel' : 'ui-family-section'} aria-labelledby="initial-package-summary">
        <h2 id="initial-package-summary" className={admin ? 'ui-management-section-title' : undefined}>Paket awal dan tagihan pertama</h2>
        <dl className="ui-management-facts">
            <div><dt>Paket layanan</dt><dd>{record.service_class}</dd></div>
            <div><dt>Tarif bulanan yang disepakati</dt><dd>{formatPrice(record.monthly_price)}</dd></div>
            <div><dt>Periode rencana layanan (WIB)</dt><dd>{dateLabel(record.planned_start_on)} – {dateLabel(record.period_ends_on)}</dd></div>
            <div><dt>Nominal tagihan pertama</dt><dd>{formatPrice(invoice.amount)}</dd></div>
            <div><dt>Status tagihan</dt><dd><InvoiceStatus invoice={invoice} today={today} /></dd></div>
            <div><dt>Jatuh tempo</dt><dd>{dateLabel(invoice.due_date)}</dd></div>
            <div><dt>Akhir masa tenggang</dt><dd>{dateLabel(invoice.grace_period_ends_on)}</dd></div>
            <div><dt>Progres layanan</dt><dd><StatusBadge tone={tone}>{progress}</StatusBadge></dd></div>
        </dl>
        {record.activation_status === 'needs_review' && <p>Hubungi Admin untuk meninjau perubahan rencana atau penanggung layanan.</p>}
        {record.activation_status === 'awaiting_payment' && record.latest_payment_status === 'rejected' && <p>Buka detail tagihan untuk melihat alasan penolakan dan menyiapkan pengajuan baru.</p>}
        <Link href={detailUrl} className={admin ? 'ui-management-link' : 'ui-family-link'}>Buka detail tagihan pertama</Link>
    </section>;
}
