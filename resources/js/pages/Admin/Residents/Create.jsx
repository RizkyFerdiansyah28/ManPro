import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import FamilySelector from '../../../components/FamilySelector';
import FormField from '../../../components/FormField';
import ManagementForm from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import Button from '../../../components/ui/Button';

export default function Create({ initialFamily = null, familyUnavailable = false }) {
    const form = useForm({ name: '', birth_date: '', family_id: initialFamily?.id ?? '' });
    const submit = (event) => { event.preventDefault(); form.post('/admin/residents'); };

    return (
        <ManagementLayout>
            <Head title="Tambah lansia · Silansia" />
            <ManagementPageHeader><Link href="/admin/residents" className="ui-management-link">← Kembali ke daftar lansia</Link>
            <h1 className="ui-management-title">Tambah lansia</h1>
            <p className="mt-3 text-sm text-ui-text-secondary">Isi biodata dan pilih satu akun keluarga penanggung jawab. Akun yang sama dapat digunakan untuk mendaftarkan lansia lainnya.</p>
            <Link href="/admin/accounts?role=keluarga" className="ui-management-link">Buat atau aktifkan akun Keluarga</Link></ManagementPageHeader>
            <ManagementForm label="Tambah lansia" kind="editor" form={form} onSubmit={submit}>
                {familyUnavailable && !form.data.family_id && <p role="status" className="ui-management-note ui-management-note--warning">Akun keluarga dari tautan tidak tersedia. Pilih akun keluarga yang aktif.</p>}
                <FormField id="name" label="Nama lengkap lansia" required maxLength={255} autoComplete="off" value={form.data.name} onChange={(event) => form.setData('name', event.target.value)} error={form.errors.name} />
                <FormField id="birth_date" label="Tanggal lahir" type="date" required value={form.data.birth_date} onChange={(event) => form.setData('birth_date', event.target.value)} error={form.errors.birth_date} hint="Usia dihitung otomatis dari tanggal lahir." />
                <FamilySelector value={form.data.family_id} onChange={(id) => form.setData('family_id', id)} error={form.errors.family_id} disabled={form.processing} initialFamily={initialFamily} />
                <p className="text-sm text-ui-text-secondary">Setelah menyimpan biodata, buka pratinjau paket awal dari detail lansia.</p>
                <div className="ui-management-actions"><Button processing={form.processing} variant="primary" type="submit" disabled={form.processing || !form.data.family_id}>{form.processing ? 'Menyimpan…' : 'Simpan lansia'}</Button><Link href="/admin/residents" className="ui-management-link">Batal</Link></div>
            </ManagementForm>
        </ManagementLayout>
    );
}
