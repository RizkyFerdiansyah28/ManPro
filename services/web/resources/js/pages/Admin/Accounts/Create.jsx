import { useState } from 'react';
import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import AccountIdentity from '../../../components/Management/AccountIdentity';
import FormField from '../../../components/FormField';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';

const types = {
    perawat: { label: 'Perawat', icon: 'class' },
    keluarga: { label: 'Keluarga', icon: 'people' },
};
const steps = [
    ['Peran dan identitas', 'Pilih akses dan isi data diri.'],
    ['Kata sandi awal', 'Siapkan kata sandi untuk masuk pertama kali.'],
    ['Aktivasi di daftar akun', 'Aktifkan setelah kredensial disampaikan.'],
];

export default function Create() {
    const [type, setType] = useState('perawat');
    const form = useForm({ name: '', email: '', password: '', password_confirmation: '' });
    function submit(event) {
        event.preventDefault();
        form.post(type === 'perawat' ? '/admin/accounts/perawat' : '/admin/accounts/keluarga', { onFinish: () => form.reset('password', 'password_confirmation') });
    }
    const role = types[type];
    return (
        <ManagementLayout brandTheme className="ui-accounts-page ui-account-create">
            <Head title="Buat akun · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div><h1 className="ui-management-title">Buat akun baru</h1><p>Berikan akses kepada perawat atau keluarga penghuni.</p></div>
                <Link href="/admin/accounts" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Kembali ke daftar akun</Link>
            </div></ManagementPageHeader>
            <ol className="ui-account-create__steps" aria-label="Alur pembuatan dan aktivasi akun">
                {steps.map(([title, description], index) => <li key={title}>
                    <span className="ui-account-create__step-number" aria-hidden="true">{index + 1}</span>
                    <div><strong>{title}</strong><p>{description}</p></div>
                </li>)}
            </ol>
            <div className="ui-account-create__grid">
                <ManagementForm label="Buat akun baru" kind="editor" form={form} onSubmit={submit}>
                    <fieldset className="ui-account-create__types">
                        <legend className="ui-field-label">Jenis akun</legend>
                        <div>{Object.entries(types).map(([value, { label, icon }]) => <label key={value} className="ui-management-choice">
                            <ManagementControl field="account-type" type="radio" name="account-type" value={value} checked={type === value} onChange={() => setType(value)} />
                            <NavigationIcon name={icon} /><span>{label}</span>
                        </label>)}</div>
                    </fieldset>
                    <FormField id="name" label="Nama lengkap" required autoComplete="name" maxLength={120} placeholder="Masukkan nama lengkap" value={form.data.name} onChange={(e) => form.setData('name', e.target.value)} error={form.errors.name} />
                    <FormField id="email" label="Email" type="email" required autoComplete="off" maxLength={254} placeholder="email@domain.com" value={form.data.email} onChange={(e) => form.setData('email', e.target.value)} error={form.errors.email} />
                    <FormField id="password" label="Kata sandi awal" type="password" required autoComplete="new-password" maxLength={72} placeholder="Masukkan kata sandi" value={form.data.password} onChange={(e) => form.setData('password', e.target.value)} error={form.errors.password} hint="Minimal 8 karakter, dengan huruf besar, huruf kecil, dan angka. Maksimal 72 byte." />
                    <FormField id="password_confirmation" label="Konfirmasi kata sandi" type="password" required autoComplete="new-password" maxLength={72} placeholder="Ulangi kata sandi" value={form.data.password_confirmation} onChange={(e) => form.setData('password_confirmation', e.target.value)} error={form.errors.password_confirmation} />
                    <div className="ui-management-actions ui-account-create__actions">
                        <Link href="/admin/accounts" className="ui-button ui-button--secondary">Batal</Link>
                        <Button processing={form.processing} type="submit">{!form.processing && <NavigationIcon name="people" />}{form.processing ? 'Menyimpan…' : 'Buat akun'}</Button>
                    </div>
                </ManagementForm>

                <aside className="ui-account-create__aside" aria-labelledby="account-preview-title">
                    <section className="ui-account-create__preview" data-role={type}>
                        <div className="ui-account-create__preview-header">
                            <h2 id="account-preview-title">Pratinjau di daftar akun</h2>
                            <span className="ui-directory-pill ui-directory-status">Nonaktif</span>
                        </div>
                        <AccountIdentity name={form.data.name.trim()} email={form.data.email.trim()} />
                        <div className="ui-account-create__preview-role">
                            <span>Peran akses</span><span className="ui-directory-pill ui-accounts-role"><NavigationIcon name={role.icon} />{role.label}</span>
                        </div>
                    </section>
                    <p className="ui-account-create__notice"><NavigationIcon name="alert" /><span>Akun dibuat nonaktif. Setelah kredensial disampaikan secara aman, aktifkan akun melalui daftar akun.</span></p>
                </aside>
            </div>
        </ManagementLayout>
    );
}
