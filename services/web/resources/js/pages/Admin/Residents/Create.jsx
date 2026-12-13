import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import FamilySelector from '../../../components/FamilySelector';
import FormField from '../../../components/FormField';
import ManagementForm from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';

export default function Create({ initialFamily = null, familyUnavailable = false }) {
    const form = useForm({ name: '', birth_date: '', family_id: initialFamily?.id ?? '' });
    const submit = (event) => { event.preventDefault(); form.post('/admin/residents'); };

    return (
        <ManagementLayout brandTheme className="ui-resident-create">
            <Head title="Tambah lansia · Silansia" />
            <ManagementPageHeader>
                <h1 className="ui-management-title">Tambah lansia</h1>
                <p>Isi biodata dan pilih satu akun keluarga penanggung jawab. Akun yang sama dapat digunakan untuk mendaftarkan lansia lainnya.</p>
                <div className="ui-management-actions ui-resident-create__header-actions">
                    <Link href="/admin/accounts?role=keluarga" className="ui-button ui-button--secondary"><NavigationIcon name="people" />Buat atau aktifkan akun Keluarga</Link>
                    <Link href="/admin/residents" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Kembali ke daftar lansia</Link>
                </div>
            </ManagementPageHeader>
            <ManagementForm label="Tambah lansia" kind="editor" form={form} onSubmit={submit}>
                <div className="ui-resident-create__grid">
                    <div className="ui-resident-create__biodata">
                        <section className="ui-resident-card" aria-labelledby="resident-create-biodata">
                            <h2 id="resident-create-biodata" className="ui-resident-card__title"><span className="ui-resident-create__step" aria-hidden="true">1</span>Biodata lansia</h2>
                            <FormField id="name" label="Nama lengkap lansia" placeholder="Contoh: Budi Santoso" required maxLength={255} autoComplete="off" value={form.data.name} onChange={(event) => form.setData('name', event.target.value)} error={form.errors.name} />
                            <FormField id="birth_date" label="Tanggal lahir" type="date" required value={form.data.birth_date} onChange={(event) => form.setData('birth_date', event.target.value)} error={form.errors.birth_date} hint="Usia dihitung otomatis dari tanggal lahir." />
                        </section>
                        <p className="ui-resident-notice ui-resident-notice--info"><NavigationIcon name="info" /><span>Setelah menyimpan biodata, buka pratinjau paket awal dari detail lansia.</span></p>
                    </div>
                    <section className="ui-resident-card ui-resident-create__family" aria-labelledby="resident-create-family">
                        <h2 id="resident-create-family" className="ui-resident-card__title">
                            <span className="ui-resident-create__step" aria-hidden="true">2</span>
                            <span>Akun keluarga penanggung jawab</span>
                            <span className="ui-field-required" aria-hidden="true">Wajib</span>
                        </h2>
                        {familyUnavailable && !form.data.family_id && <p role="status" className="ui-management-note ui-management-note--warning">Akun keluarga dari tautan tidak tersedia. Pilih akun keluarga yang aktif.</p>}
                        <FamilySelector value={form.data.family_id} onChange={(id) => form.setData('family_id', id)} error={form.errors.family_id} disabled={form.processing} initialFamily={initialFamily} showLegend={false} />
                        <div className="ui-management-actions ui-resident-create__actions">
                            <Link href="/admin/residents" className="ui-button ui-button--secondary">Batal</Link>
                            <Button processing={form.processing} variant="primary" type="submit" disabled={form.processing || !form.data.family_id}>{!form.processing && <NavigationIcon name="save" />}{form.processing ? 'Menyimpan…' : 'Simpan lansia'}</Button>
                        </div>
                    </section>
                </div>
            </ManagementForm>
        </ManagementLayout>
    );
}
