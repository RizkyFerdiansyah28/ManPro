import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import FormField from '../../../components/FormField';
import ManagementForm from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import ServiceBenefits from '../../../components/ServiceBenefits';
import Button from '../../../components/ui/Button';

export default function Edit({ serviceClass: item }) {
    const form = useForm({ name: item.name, monthly_price: item.monthly_price ?? '' });
    function save(event) {
        event.preventDefault();
        form.patch(`/admin/service-classes/${item.id}`);
    }
    return (
        <ManagementLayout brandTheme className="ui-service-classes">
            <Head title="Edit kelas layanan · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div><h1 className="ui-management-title">Edit kelas layanan</h1></div>
                <Link href={`/admin/service-classes/${item.id}`} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Detail kelas</Link>
            </div></ManagementPageHeader>
            <div className="ui-service-classes__editor">
                <ManagementForm label="Informasi dan tarif kelas" kind="editor" form={form} onSubmit={save}>
                    <div className="ui-service-class-note">
                        <NavigationIcon name="lock" />
                        <p>Kode {item.code} dan jenis kamar {item.room_type === 'private' ? 'pribadi' : 'bersama'} tetap dipertahankan.</p>
                        <span className="ui-service-class-code" aria-hidden="true">{item.code}</span>
                    </div>
                    <div className="ui-service-classes__fields">
                        <FormField id="name" label="Nama kelas" required maxLength={255} value={form.data.name} onChange={(event) => form.setData('name', event.target.value)} error={form.errors.name} />
                        <FormField id="monthly_price" label="Tarif bulanan (Rp)" inputMode="decimal" maxLength={15} value={form.data.monthly_price} onChange={(event) => form.setData('monthly_price', event.target.value)} error={form.errors.monthly_price} aria-describedby="class-price-hint" />
                    </div>
                    <p id="class-price-hint" className="ui-field-hint">Boleh kosong jika belum diatur. Gunakan titik desimal tanpa pemisah ribuan, dengan maksimal 12 digit sebelum titik dan 2 digit desimal.</p>
                    {form.errors.service_class_id && <p role="alert" className="ui-management-note ui-management-note--danger">{form.errors.service_class_id}</p>}
                    {!item.is_canonical && <p role="alert" className="ui-management-note ui-management-note--danger">Konfigurasi manfaat perlu diperiksa operator sebelum menyimpan perubahan.</p>}
                    <div className="ui-management-actions ui-service-classes__edit-actions">
                        <Link href={`/admin/service-classes/${item.id}`} className="ui-button ui-button--secondary">Batal</Link>
                        <Button processing={form.processing} variant="primary" type="submit" disabled={form.processing || !item.is_canonical}>{!form.processing && <NavigationIcon name="save" />}{form.processing ? 'Menyimpan…' : 'Simpan perubahan'}</Button>
                    </div>
                </ManagementForm>
                <ServiceBenefits serviceClass={item} />
            </div>
        </ManagementLayout>
    );
}
