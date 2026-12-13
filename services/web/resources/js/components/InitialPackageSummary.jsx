import { Link } from '@inertiajs/react';
import { dateLabel, InvoiceStatus, useInvoiceDay } from './Billing/InvoiceParts';
import NavigationIcon from './navigation/NavigationIcon';
import StatusBadge from './ui/StatusBadge';
import formatPrice from '../utils/formatPrice';
import { initialPackageProgress } from '../utils/payments/initialPackageProgress';

export default function InitialPackageSummary({ record, serviceState, admin = false }) {
    const today = useInvoiceDay();
    const invoice = record.invoice;
    const [tone, progress] = initialPackageProgress(record, serviceState);
    const serviceClass = <div><dt>Paket layanan</dt><dd>{record.service_class}</dd></div>;
    const monthlyPrice = <div><dt>Tarif bulanan yang disepakati</dt><dd>{formatPrice(record.monthly_price)}</dd></div>;
    const amount = <div><dt>Nominal tagihan pertama</dt><dd>{formatPrice(invoice.amount)}</dd></div>;
    const invoiceStatus = <div><dt>Status tagihan</dt><dd><InvoiceStatus invoice={invoice} today={today} /></dd></div>;
    const progressStatus = <div><dt>Progres layanan</dt><dd><StatusBadge tone={tone}>{progress}</StatusBadge></dd></div>;
    const period = <div><dt>Periode rencana layanan (WIB)</dt><dd>{dateLabel(record.planned_start_on)} – {dateLabel(record.period_ends_on)}</dd></div>;
    const due = <div><dt>Jatuh tempo</dt><dd>{dateLabel(invoice.due_date)}</dd></div>;
    const grace = <div><dt>Akhir masa tenggang</dt><dd>{dateLabel(invoice.grace_period_ends_on)}</dd></div>;
    const feedback = <>
        {record.activation_status === 'needs_review' && <p>Hubungi Admin untuk meninjau perubahan rencana atau penanggung layanan.</p>}
        {record.activation_status === 'awaiting_payment' && record.latest_payment_status === 'rejected' && <p>Buka detail tagihan untuk melihat alasan penolakan dan menyiapkan pengajuan baru.</p>}
    </>;

    if (admin) {
        return <section className="ui-resident-card ui-initial-package" aria-labelledby="initial-package-summary">
            <div className="ui-initial-package__heading">
                <h2 id="initial-package-summary"><NavigationIcon name="invoice" />Paket awal dan tagihan pertama</h2>
                <Link href={`/admin/billing/invoices/${invoice.id}`} className="ui-button ui-button--secondary">
                    Buka detail tagihan pertama <span aria-hidden="true">→</span>
                </Link>
            </div>
            <div className="ui-initial-package__summary">
                <dl className="ui-initial-package__pricing">{serviceClass}{monthlyPrice}{amount}</dl>
                <dl className="ui-initial-package__status">{invoiceStatus}{progressStatus}</dl>
            </div>
            <dl className="ui-initial-package__dates">{period}{due}{grace}</dl>
            {feedback}
        </section>;
    }

    return <section className="ui-family-section ui-family-detail__package" aria-labelledby="initial-package-summary">
        <div className="ui-family-section__header">
            <h2 id="initial-package-summary">Paket awal dan tagihan pertama</h2>
            <StatusBadge tone={tone}><span className="sr-only">Progres layanan </span>{progress}</StatusBadge>
        </div>
        <dl className="ui-family-facts">
            {serviceClass}{monthlyPrice}{period}{amount}{due}{grace}
        </dl>
        {feedback}
        <div className="ui-family-detail__package-actions">
            <Link href={`/keluarga/tagihan/${invoice.id}`} className="ui-family-link">Buka detail tagihan pertama <span aria-hidden="true">→</span></Link>
            <Link href="/keluarga/tagihan" className="ui-button ui-button--secondary">Lihat tagihan</Link>
        </div>
    </section>;
}
