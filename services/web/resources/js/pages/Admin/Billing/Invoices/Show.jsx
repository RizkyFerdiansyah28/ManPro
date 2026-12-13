import { Head, Link } from '@inertiajs/react';
import { useState } from 'react';
import ManagementLayout from '../../../../components/Management/ManagementLayout';
import ManagementPageHeader from '../../../../components/Management/ManagementPageHeader';
import { BillingNote, BillingRecordHeader, BillingTabs } from '../../../../components/Billing/AdminBillingParts';
import { Fact, InvoiceStatus, dateLabel, servicePeriodLabel, useInvoiceDay } from '../../../../components/Billing/InvoiceParts';
import NavigationIcon from '../../../../components/navigation/NavigationIcon';
import EmptyState from '../../../../components/ui/EmptyState';
import { fullCyclePolicy, invoice as validateInvoice, invoiceBase } from '../../../../utils/billing/contracts';
import formatPrice from '../../../../utils/formatPrice';

const actionLabels = { invoice_issued: 'Invoice diterbitkan', zero_charge: 'Invoice tanpa biaya dicatat', invoice_cancelled: 'Invoice dibatalkan' };

export function InvoiceDetailContent({ invoice: item }) {
    const today = useInvoiceDay();
    const [active, setActive] = useState('identity');
    try { validateInvoice(item, true); } catch { return <div role="alert" className="ui-management-error-summary">Data detail invoice tidak dapat diverifikasi. Minta Admin memeriksa integritasnya.</div>; }
    const revision = item.current_revision;
    const identity = <dl className="ui-management-facts">
        <Fact label="UUID invoice">{item.id}</Fact>
        {item.record_kind === 'onboarding_v2'
            ? <Fact label="Paket awal · prabayar">{item.initial_service_package_id}</Fact>
            : <Fact label="UUID enrollment sumber">{item.service_enrollment_id}</Fact>}
        <Fact label="Lansia · nama saat ini">{item.resident.name_current ?? 'Tidak tersedia'}<small className="block">{item.resident.id}</small></Fact>
        <Fact label="Penanggung finansial snapshot">{item.financial_owner ? <>
            {item.financial_owner.name_current ?? 'Nama kini tidak tersedia'}<small className="block">{item.financial_owner.id}</small>
            <small className="block">Nama di atas adalah nama direktori saat ini. UUID penanggung berasal dari snapshot invoice.</small>
        </> : 'Owner historis tidak tersedia untuk legacy.'}</Fact>
    </dl>;
    const snapshot = revision ? <dl className="ui-management-facts">
        <Fact label="Revisi">{revision.revision_no}</Fact><Fact label="UUID revisi">{revision.id}</Fact>
        <Fact label="Tarif snapshot">{formatPrice(revision.monthly_price)}</Fact>
        {revision.policy_version === fullCyclePolicy ? <Fact label="Penagihan">Tarif bulanan penuh</Fact>
            : <Fact label="Hari ditagih / hari bulan">{revision.chargeable_days} / {revision.days_in_month}</Fact>}
        <Fact label="Awal interval">{dateLabel(revision.effective_started_at, true)}</Fact>
        <Fact label="Akhir interval (eksklusif)">{dateLabel(revision.effective_ended_at, true)}</Fact>
        <Fact label="Penerbitan awal">{dateLabel(item.initial_issued_at, true)}</Fact>
        <Fact label="Waktu revisi">{dateLabel(revision.issued_at, true)}</Fact>
    </dl> : <p className="ui-management-note ui-management-note--warning">Invoice legacy belum memiliki snapshot revisi terkelola.</p>;
    const history = item.actions.length ? <ol className="ui-invoice-history">
        {item.actions.map(action => <li key={action.sequence}><p>{actionLabels[action.action]}</p><p className="ui-field-hint">{dateLabel(action.occurred_at, true)}</p></li>)}
    </ol> : <EmptyState icon={<NavigationIcon name="records" />} title="Belum ada riwayat penerbitan terkelola untuk invoice ini." />;

    return <>
        <BillingRecordHeader number={item.number} badges={<InvoiceStatus invoice={item} today={today} legacy={item.record_kind === 'legacy'} />}>
            <Fact label="Nominal invoice"><strong className="ui-invoice-amount">{formatPrice(item.amount)}</strong></Fact>
            <Fact label="Periode layanan (WIB)">{revision ? servicePeriodLabel(revision.effective_started_at, revision.effective_ended_at) : item.billing_month.slice(0, 7)}</Fact>
            <Fact label="Jatuh tempo">{dateLabel(item.due_date)}</Fact>
            <Fact label="Akhir tenggang">{dateLabel(item.grace_period_ends_on)}</Fact>
        </BillingRecordHeader>
        <BillingTabs label="Informasi invoice" active={active} onChange={setActive} tabs={[
            { id: 'identity', label: 'Ringkasan identitas', icon: 'class', content: identity },
            { id: 'snapshot', label: 'Snapshot revisi saat ini', icon: 'records', content: snapshot },
            { id: 'history', label: 'Riwayat invoice', icon: 'incidents', content: history },
        ]} />
        <BillingNote>Halaman ini hanya baca. Monitoring keselamatan dan tindakan Perawat tetap berjalan terlepas dari status tagihan.</BillingNote>
    </>;
}

export default function Show(props) {
    return <ManagementLayout brandTheme className="ui-admin-billing">
        <Head title="Detail invoice · Silansia" />
        <ManagementPageHeader><div className="ui-management-actions">
            <div><h1 className="ui-management-title">Detail invoice</h1><p>Fakta finansial dari server, tanpa perubahan histori.</p></div>
            <Link href={invoiceBase} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Daftar invoice</Link>
        </div></ManagementPageHeader>
        <InvoiceDetailContent {...props} />
    </ManagementLayout>;
}
