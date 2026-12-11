import { useState } from 'react';
import { Head, Link, useForm } from '@inertiajs/react';
import AccountIdentity from '../../../components/Management/AccountIdentity';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import FormField from '../../../components/FormField';
import ManagementForm from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import { roleLabels } from '../../../utils/navigation';

export default function ResetPassword({ account }) {
    const form = useForm({ current_password: '', password: '', password_confirmation: '' });
    const [visible, setVisible] = useState({});

    function submit(event) {
        event.preventDefault();
        setVisible({});
        form.post(`/admin/accounts/${account.id}/password`, { onFinish: () => form.reset() });
    }

    function passwordField(id, label, placeholder, options) {
        const shown = Boolean(visible[id]);
        return <FormField id={id} label={label} type={shown ? 'text' : 'password'} required placeholder={placeholder}
            value={form.data[id]} onChange={(event) => form.setData(id, event.target.value)} error={form.errors[id]} {...options}
            inputAction={<button type="button" className="ui-account-reset__visibility" aria-controls={id}
                aria-label={`${shown ? 'Sembunyikan' : 'Tampilkan'} ${label.toLocaleLowerCase('id-ID')}`}
                onClick={() => setVisible((current) => ({ ...current, [id]: !current[id] }))}>
                <NavigationIcon name={shown ? 'eyeOff' : 'eye'} />
            </button>} />;
    }

    return (
        <ManagementLayout brandTheme className="ui-accounts-page ui-account-reset">
            <Head title="Reset kata sandi · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div><h1 className="ui-management-title">Reset kata sandi</h1><p>Perbarui akses akun pengguna secara aman.</p></div>
                <Link href="/admin/accounts" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Kembali ke daftar akun</Link>
            </div></ManagementPageHeader>
            <div className="ui-account-reset__grid">
                <aside className="ui-account-reset__aside" aria-labelledby="account-reset-target">
                    <section className="ui-account-reset__target" data-role={account.role}>
                        <div className="ui-account-reset__target-header">
                            <h2 id="account-reset-target">Akun yang diperbarui</h2>
                            {typeof account.is_active === 'boolean' && <span className="ui-directory-pill ui-directory-status" data-active={account.is_active}>{account.is_active ? 'Aktif' : 'Nonaktif'}</span>}
                        </div>
                        <AccountIdentity name={account.name} email={account.email} />
                        <div className="ui-account-reset__role"><span>Peran</span><span className="ui-directory-pill ui-accounts-role"><NavigationIcon name={account.role === 'perawat' ? 'class' : 'people'} />{roleLabels[account.role]}</span></div>
                    </section>
                    <div className="ui-account-reset__notice">
                        <NavigationIcon name="shield" />
                        <div><h3>Sesi akun dicabut</h3><p>Pengguna perlu masuk kembali dengan kata sandi baru. Status aktif akun tidak berubah.</p></div>
                    </div>
                </aside>

                <ManagementForm label="Reset kata sandi" kind="editor" form={form} onSubmit={submit}>
                    <fieldset className="ui-account-reset__step">
                        <legend><span aria-hidden="true">1</span>Konfirmasi identitas Admin</legend>
                        {passwordField('current_password', 'Kata sandi Admin Anda', 'Masukkan kata sandi Admin Anda', {
                            autoComplete: 'current-password', hint: 'Konfirmasi identitas Anda sebelum mengubah akses pengguna.',
                        })}
                    </fieldset>
                    <div className="ui-account-reset__new-password">
                        <fieldset className="ui-account-reset__step">
                            <legend><span aria-hidden="true">2</span>Tetapkan kata sandi baru</legend>
                            <div className="ui-account-reset__fields">
                                {passwordField('password', 'Kata sandi baru pengguna', 'Masukkan kata sandi baru', {
                                    autoComplete: 'new-password', maxLength: 72, 'aria-describedby': 'reset-password-rules',
                                })}
                                {passwordField('password_confirmation', 'Konfirmasi kata sandi baru', 'Ulangi kata sandi baru', {
                                    autoComplete: 'new-password', maxLength: 72, 'aria-describedby': 'reset-password-rules',
                                })}
                            </div>
                            <p id="reset-password-rules" className="ui-field-hint">Minimal 8 karakter, dengan huruf besar, huruf kecil, dan angka. Maksimal 72 byte.</p>
                        </fieldset>
                    </div>
                    <div className="ui-management-actions ui-account-reset__actions">
                        <Link href="/admin/accounts" className="ui-button ui-button--secondary">Batal</Link>
                        <Button processing={form.processing} type="submit">{!form.processing && <NavigationIcon name="key" />}{form.processing ? 'Memperbarui…' : 'Perbarui kata sandi'}</Button>
                    </div>
                </ManagementForm>
            </div>
        </ManagementLayout>
    );
}
