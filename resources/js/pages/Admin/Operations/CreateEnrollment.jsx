import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import { dateLabel } from '../../../components/Billing/InvoiceParts';
import formatPrice from '../../../utils/formatPrice';

function EnrollmentFact({ label, value, icon, tone, live }) {
    return <div className="ui-resident-card ui-resident-enrollment__fact">
        <dt>{label}<span className={`ui-resident-enrollment__icon ui-resident-enrollment__icon--${tone}`}><NavigationIcon name={icon} /></span></dt>
        <dd aria-live={live ? 'polite' : undefined}>{value}</dd>
    </div>;
}

export default function CreateEnrollment({ resident, operations, classes, initialPackage = null }) {
    const onboarding = initialPackage && initialPackage.activation_status !== 'activated';
    const form = useForm({ service_class_id: onboarding ? initialPackage.service_class_id : '', confirm_start: false });
    const selected = classes.find((item) => item.id === form.data.service_class_id);
    const blocked = !resident.is_active || Boolean(operations.enrollment);
    const canActivate = onboarding && !blocked && !operations.stay
        && initialPackage.activation_status === 'awaiting_activation' && initialPackage.activation_today === true
        && initialPackage.invoice.status === 'paid' && selected?.is_active && selected.is_canonical;
    const canSubmit = onboarding ? canActivate : !blocked && Boolean(selected);
    const title = onboarding ? 'Aktifkan layanan' : 'Buat enrollment';
    const detailPath = `/admin/residents/${resident.id}`;

    function save(event) {
        event.preventDefault();
        if (form.processing || (onboarding && (!canActivate || !form.data.confirm_start))) return;
        form.post(`/admin/residents/${resident.id}/enrollments`);
    }

    return <ManagementLayout brandTheme className="ui-resident-enrollment">
        <Head title={`${title} · Silansia`} />
        <ManagementPageHeader>
            <div className="ui-management-actions">
                <div><h1 className="ui-management-title">{title}</h1><p>{resident.name}</p></div>
                <Link href={onboarding ? detailPath : detailPath + '/operations'} className="ui-button ui-button--secondary">
                    <span aria-hidden="true">←</span> {onboarding ? 'Detail lansia' : 'Masa tinggal dan layanan'}
                </Link>
            </div>
        </ManagementPageHeader>

        <ManagementForm label={onboarding ? 'Aktivasi paket awal' : title} form={form} onSubmit={save}
            renderActions={unsaved => (!onboarding || canActivate) && <div className="ui-resident-card ui-resident-enrollment__actions">
                <label className="ui-management-choice ui-resident-enrollment__confirmation">
                    <ManagementControl field="confirm_start" type="checkbox" required disabled={blocked} checked={form.data.confirm_start}
                        onChange={event => form.setData('confirm_start', event.target.checked)} />
                    <span>{onboarding ? 'Saya mengonfirmasi aktivasi sesuai paket dan tanggal yang disepakati.'
                        : 'Saya mengonfirmasi pembuatan enrollment dengan tarif kelas saat disimpan.'}</span>
                </label>
                <div className="ui-resident-enrollment__action-row">
                    {unsaved}
                    <Button type="submit" processing={form.processing} disabled={!canSubmit || !form.data.confirm_start || form.processing}>
                        <NavigationIcon name="checkCircle" />{form.processing ? 'Menyimpan…' : title}
                    </Button>
                </div>
            </div>}>
            {onboarding ? <dl className="ui-resident-enrollment__summary ui-resident-enrollment__summary--package" aria-label="Ringkasan paket yang dibayar">
                <EnrollmentFact label="Paket yang dibayar" value={initialPackage.service_class} icon="class" tone="sage" />
                <EnrollmentFact label="Tarif snapshot" value={`${formatPrice(initialPackage.monthly_price)} / bulan`} icon="payment" tone="cream" />
                <EnrollmentFact label="Rencana mulai (WIB)" value={dateLabel(initialPackage.planned_start_on)} icon="incidents" tone="blue" />
            </dl> : <div className="ui-resident-enrollment__summary">
                <div className="ui-resident-card ui-resident-enrollment__class">
                    <label htmlFor="service_class_id" className="ui-field-label">
                        Kelas layanan <span className="ui-field-required" aria-hidden="true">Wajib</span>
                    </label>
                    <ManagementControl field="service_class_id" as="select" id="service_class_id" required disabled={blocked || form.processing}
                        value={form.data.service_class_id} onChange={event => form.setData('service_class_id', event.target.value)}>
                        <option value="">Pilih kelas layanan</option>
                        {classes.map(item => <option key={item.id} value={item.id} disabled={!item.is_active || !item.is_canonical || item.monthly_price === null}>
                            {item.name} · {formatPrice(item.monthly_price)}{!item.is_active ? ' (nonaktif)' : !item.is_canonical ? ' (konfigurasi perlu diperiksa)' : ''}
                        </option>)}
                    </ManagementControl>
                </div>
                <dl><EnrollmentFact label="Snapshot tarif" value={selected ? formatPrice(selected.monthly_price) : 'Pilih kelas terlebih dahulu'} icon="payment" tone="cream" live /></dl>
            </div>}

            <div className="ui-resident-card ui-resident-enrollment__note">
                <span className="ui-resident-enrollment__icon ui-resident-enrollment__icon--blue"><NavigationIcon name={onboarding ? 'bed' : 'invoice'} /></span>
                <div>
                    <h2 className="ui-resident-card__title">{onboarding ? 'Penempatan kamar' : 'Ketentuan snapshot tarif'}</h2>
                    <p>{onboarding ? 'Kamar dipilih setelah enrollment aktif.'
                        : 'Nilai disalin dari tarif kelas terkini saat disimpan. Tarif kosong ditolak; tidak ada invoice atau pembayaran yang dibuat.'}</p>
                </div>
            </div>

            {onboarding && !canActivate && <p role="status" className="ui-resident-notice ui-resident-notice--warning">
                Aktivasi memerlukan tagihan Lunas, kelas yang tersedia, dan tanggal mulai yang disepakati (WIB). Periksa detail lansia bila paket perlu ditinjau.
            </p>}
            {!onboarding && blocked && <p role="alert" className="ui-resident-notice ui-resident-notice--warning">
                Lansia nonaktif atau sudah mempunyai enrollment aktif. Tindakan baru tidak tersedia.
            </p>}
            {!onboarding && operations.stay && <p className="ui-resident-notice ui-resident-notice--warning">
                Kelas harus sesuai dengan kamar aktif: {operations.stay.room.service_class.name}.
            </p>}
        </ManagementForm>
    </ManagementLayout>;
}
