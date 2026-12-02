import { Head, Link, useForm } from '@inertiajs/react';
import { useRef } from 'react';
import FormField from '../../../components/FormField';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementActionFeedback from '../../../components/Management/ManagementActionFeedback';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import ServiceBenefits from '../../../components/ServiceBenefits';
import Button from '../../../components/ui/Button';
import EmptyState from '../../../components/ui/EmptyState';
import { dateLabel } from '../../../components/Billing/InvoiceParts';
import { fullCyclePolicy } from '../../../utils/billing/contracts';
import formatPrice from '../../../utils/formatPrice';

export default function InitialPackage({ resident, classes, selection, minimumStartDate, firstInvoicePreview = null, confirmation = null, replacement = false }) {
    const path = `/admin/residents/${resident.id}`;
    const form = useForm({ service_class_id: selection.service_class_id ?? '', planned_start_on: selection.planned_start_on ?? minimumStartDate });
    const confirm = useForm({});
    const prior = useRef(null);
    const preview = form.data.planned_start_on === selection.planned_start_on
        ? classes.find((item) => item.id === selection.service_class_id && item.id === form.data.service_class_id)
        : null;

    function showPreview(event) {
        event.preventDefault();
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

    return <ManagementLayout>
        <Head title="Pratinjau paket awal · Silansia" />
        <ManagementPageHeader>
            <Link href={path} className="ui-management-link">← Detail lansia</Link>
            <h1 className="ui-management-title">{replacement ? 'Pratinjau tagihan pengganti' : 'Pratinjau paket awal'}</h1>
            <p>{resident.name}</p>
            {replacement && <p className="ui-field-hint">Pilih tanggal mulai yang disepakati. Tagihan lama tetap tersimpan dalam riwayat.</p>}
        </ManagementPageHeader>
        {classes.length > 0 ? <ManagementForm label="Pratinjau paket awal" kind="filters" form={form} onSubmit={showPreview}>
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
            <Button type="submit" processing={form.processing} disabled={form.processing || !form.data.service_class_id || !form.data.planned_start_on}>Tampilkan pratinjau</Button>
        </ManagementForm> : <EmptyState title="Belum ada paket yang dapat dipilih" description="Pastikan kelas aktif, tarif bulanan sudah diatur, dan manfaat kelas sesuai ketentuan." />}
        {preview && <section className="ui-management-panel" aria-labelledby="initial-package-result">
            <h2 id="initial-package-result" className="ui-management-section-title">{preview.name}</h2>
            <dl className="ui-management-facts">
                <div><dt>Tarif bulanan</dt><dd>{formatPrice(preview.monthly_price)}</dd></div>
                <div><dt>Tipe kamar</dt><dd>{preview.room_type === 'private' ? 'Kamar privat' : 'Kamar bersama'}</dd></div>
                <div><dt>Rencana tanggal mulai (WIB)</dt><dd>{dateLabel(selection.planned_start_on)}</dd></div>
            </dl>
        </section>}
        {preview && firstInvoicePreview && <section className="ui-management-panel" aria-labelledby="first-invoice-estimate">
            <h2 id="first-invoice-estimate" className="ui-management-section-title">Estimasi tagihan pertama</h2>
            <dl className="ui-management-facts">
                <div><dt>Periode rencana layanan (WIB)</dt><dd>{dateLabel(selection.planned_start_on)} – {dateLabel(firstInvoicePreview.period_ends_on)}</dd></div>
                {firstInvoicePreview.policy_version === fullCyclePolicy
                    ? <div><dt>Penagihan</dt><dd>Tarif bulanan penuh</dd></div>
                    : <div><dt>Hari yang ditagih</dt><dd>{firstInvoicePreview.chargeable_days} dari {firstInvoicePreview.days_in_month} hari</dd></div>}
                <div><dt>Nominal prabayar</dt><dd>{formatPrice(firstInvoicePreview.amount)}</dd></div>
                <div><dt>Perkiraan jatuh tempo</dt><dd>{dateLabel(firstInvoicePreview.due_date)}</dd></div>
                <div><dt>Perkiraan akhir masa tenggang</dt><dd>{dateLabel(firstInvoicePreview.grace_period_ends_on)}</dd></div>
            </dl>
            {firstInvoicePreview.amount === '0.00' && <p>Estimasi tanpa biaya.</p>}
            <p className="ui-field-hint">Jadwal di atas memakai hari ini sebagai perkiraan tanggal terbit.</p>
        </section>}
        {preview && <ServiceBenefits serviceClass={preview} />}
        {preview && <p className="ui-management-note">Paket belum disimpan untuk Keluarga.</p>}
        {preview && firstInvoicePreview && (confirmation ? <form className="ui-management-panel" onSubmit={confirmPackage}>
            <p className="ui-management-note">Konfirmasi akan menyimpan paket dan menerbitkan tagihan pertama. Perubahan setelah terbit perlu ditinjau Admin.</p>
            <ManagementActionFeedback errors={confirm.errors} />
            <Button type="submit" processing={confirm.processing} disabled={form.processing || confirm.processing}>Konfirmasi Paket</Button>
        </form> : <p className="ui-management-note">Pratinjau tersedia. Penerbitan tagihan pertama belum tersedia saat ini.</p>)}
    </ManagementLayout>;
}
