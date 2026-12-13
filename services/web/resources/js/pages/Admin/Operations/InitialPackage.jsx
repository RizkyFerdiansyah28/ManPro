import { Head, Link, useForm } from '@inertiajs/react';
import { useRef, useState } from 'react';
import FormField from '../../../components/FormField';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementActionFeedback from '../../../components/Management/ManagementActionFeedback';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import ServiceBenefits, { serviceBenefitCount } from '../../../components/ServiceBenefits';
import Button from '../../../components/ui/Button';
import EmptyState from '../../../components/ui/EmptyState';
import InitialPackageSummary from '../../../components/InitialPackageSummary';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import { BillingNote, BillingStats, BillingTabs } from '../../../components/Billing/AdminBillingParts';
import { dateLabel } from '../../../components/Billing/InvoiceParts';
import { fullCyclePolicy } from '../../../utils/billing/contracts';
import formatPrice from '../../../utils/formatPrice';

export default function InitialPackage({ resident, savedPackage = null, serviceState, replacement = false, ...formProps }) {
    const path = `/admin/residents/${resident.id}`;
    const title = savedPackage ? 'Paket awal tersimpan' : replacement ? 'Pratinjau tagihan pengganti' : 'Pratinjau paket awal';

    return <ManagementLayout brandTheme className="ui-admin-billing ui-package-preview">
        <Head title={title + ' · Silansia'} />
        <ManagementPageHeader><div className="ui-management-actions">
            <div>
                <h1 className="ui-management-title">{title}</h1>
                <p className="ui-package-preview__resident"><NavigationIcon name="people" />{resident.name}</p>
                {replacement && <p className="ui-field-hint">Pilih tanggal mulai yang disepakati. Tagihan lama tetap tersimpan dalam riwayat.</p>}
            </div>
            <Link href={path} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Detail lansia</Link>
        </div></ManagementPageHeader>
        {savedPackage ? <InitialPackageSummary record={savedPackage} serviceState={serviceState} admin />
            : <InitialPackageForm {...formProps} path={path} title={title} replacement={replacement} />}
    </ManagementLayout>;
}

function InitialPackageForm({ path, title, classes, selection, minimumStartDate, firstInvoicePreview = null, confirmation = null, replacement }) {
    const form = useForm({ service_class_id: selection.service_class_id ?? '', planned_start_on: selection.planned_start_on ?? minimumStartDate });
    const confirm = useForm({});
    const [activeTab, setActiveTab] = useState('estimate');
    const prior = useRef(null);
    const preview = form.data.planned_start_on === selection.planned_start_on
        ? classes.find((item) => item.id === selection.service_class_id && item.id === form.data.service_class_id)
        : null;
    const estimate = preview ? firstInvoicePreview : null;
    const billingLabel = estimate?.policy_version === fullCyclePolicy ? 'Tarif bulanan penuh' : 'Prorata';

    function showPreview(event) {
        event.preventDefault();
        setActiveTab('estimate');
        form.get(path + '/initial-package', { preserveScroll: true });
    }

    function confirmPackage(event) {
        event.preventDefault();
        if (!preview || !confirmation || confirm.processing) return;
        if (prior.current?.quote !== confirmation.quote) prior.current = confirmation;
        confirm.transform(() => ({
            ...prior.current,
            service_class_id: selection.service_class_id,
            planned_start_on: selection.planned_start_on,
            confirmed: true,
        }));
        confirm.post(path + '/initial-package', { preserveScroll: true });
    }

    return <>
        {classes.length > 0 ? <ManagementForm label={title} kind="filters" form={form} onSubmit={showPreview}>
            <div className="ui-field-group">
                <label htmlFor="initial-service-class" className="ui-field-label">Paket layanan</label>
                <ManagementControl as="select" id="initial-service-class" field="service_class_id" required value={form.data.service_class_id}
                    onChange={(event) => form.setData('service_class_id', event.target.value)}>
                    <option value="">Pilih paket layanan</option>
                    {classes.map((item) => <option key={item.id} value={item.id}>{item.name} · {formatPrice(item.monthly_price)} / bulan</option>)}
                </ManagementControl>
            </div>
            <FormField id="planned_start_on" label="Rencana tanggal mulai (WIB)" type="date" min={minimumStartDate} required
                value={form.data.planned_start_on} onChange={(event) => form.setData('planned_start_on', event.target.value)} error={form.errors.planned_start_on} />
            <Button type="submit" processing={form.processing} disabled={form.processing || !form.data.service_class_id || !form.data.planned_start_on}>
                <NavigationIcon name="eye" />Tampilkan pratinjau
            </Button>
        </ManagementForm> : <EmptyState icon={<NavigationIcon name="class" />} title="Belum ada paket yang dapat dipilih" description="Pastikan kelas aktif, tarif bulanan sudah diatur, dan manfaat kelas sesuai ketentuan." />}
        {preview && <>
            <BillingStats label="Ringkasan paket awal" items={[
                { title: `${preview.name} · Tarif bulanan`, value: formatPrice(preview.monthly_price), icon: 'class',
                    note: preview.room_type === 'private' ? 'Tipe kamar: Kamar privat' : 'Tipe kamar: Kamar bersama' },
                ...(estimate ? [
                    { title: 'Nominal prabayar', value: formatPrice(estimate.amount), icon: 'payment', note: 'Penagihan: ' + billingLabel },
                    { title: 'Perkiraan jatuh tempo', value: dateLabel(estimate.due_date), icon: 'clock', note: 'Mulai: ' + dateLabel(selection.planned_start_on) },
                ] : [{ title: 'Rencana tanggal mulai (WIB)', value: dateLabel(selection.planned_start_on), icon: 'clock' }]),
            ]} />
            <BillingTabs label="Informasi paket awal" active={estimate ? activeTab : 'benefits'} onChange={setActiveTab} tabs={[
                ...(estimate ? [{ id: 'estimate', label: replacement ? 'Estimasi tagihan pengganti' : 'Estimasi tagihan pertama',
                    content: <InitialPackageEstimate estimate={estimate} startDate={selection.planned_start_on} billingLabel={billingLabel} /> }] : []),
                { id: 'benefits', label: `Manfaat kelas (${serviceBenefitCount})`, content: <ServiceBenefits serviceClass={preview} /> },
            ]} />
            <div className="ui-package-preview__notices">
                <p className="ui-resident-notice ui-resident-notice--warning"><NavigationIcon name="invoice" /><span>{replacement
                    ? 'Tagihan pengganti belum diterbitkan.' : 'Paket belum disimpan untuk Keluarga.'}</span></p>
                {estimate && !confirmation && <BillingNote>Pratinjau tersedia. Penerbitan {replacement ? 'tagihan pengganti' : 'tagihan pertama'} belum tersedia saat ini.</BillingNote>}
            </div>
        </>}
        {estimate && confirmation && <form className="ui-management-panel" onSubmit={confirmPackage}>
            <p>{replacement ? 'Konfirmasi akan menerbitkan tagihan pengganti. Tagihan sebelumnya tetap tercatat.' :
                'Konfirmasi akan menyimpan paket dan menerbitkan tagihan pertama. Perubahan setelah terbit perlu ditinjau Admin.'}</p>
            <ManagementActionFeedback errors={confirm.errors} />
            <Button type="submit" processing={confirm.processing} disabled={form.processing || confirm.processing}>Konfirmasi Paket</Button>
        </form>}
    </>;
}

function InitialPackageEstimate({ estimate, startDate, billingLabel }) {
    return <>
        <dl className="ui-package-preview__facts">
            <div><dt>Periode rencana layanan (WIB)</dt><dd>{dateLabel(startDate)} – {dateLabel(estimate.period_ends_on)}</dd></div>
            <div>{estimate.policy_version === fullCyclePolicy
                ? <><dt>Penagihan</dt><dd>{billingLabel}</dd></>
                : <><dt>Hari yang ditagih</dt><dd>{estimate.chargeable_days} dari {estimate.days_in_month} hari</dd></>}</div>
            <div className="ui-package-preview__amount"><dt>Nominal prabayar</dt><dd>{formatPrice(estimate.amount)}</dd></div>
            <div><dt>Perkiraan jatuh tempo</dt><dd>{dateLabel(estimate.due_date)}</dd></div>
            <div><dt>Perkiraan akhir masa tenggang</dt><dd>{dateLabel(estimate.grace_period_ends_on)}</dd></div>
        </dl>
        {estimate.amount === '0.00' && <p className="ui-field-hint">Estimasi tanpa biaya.</p>}
        <p className="ui-package-preview__hint"><NavigationIcon name="info" />Jadwal di atas memakai hari ini sebagai perkiraan tanggal terbit.</p>
    </>;
}
