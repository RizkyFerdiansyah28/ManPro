import { Head, useForm } from '@inertiajs/react';
import { useEffect, useRef, useState } from 'react';
import garden from '../../../images/login-care-garden.jpg';
import Brand from '../../components/Brand';
import FormField from '../../components/FormField';
import Button from '../../components/ui/Button';
import focusFormErrors from '../../utils/focusFormErrors';

const icons = {
    heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0l-1 1-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z',
    camera: 'M16 10l5-3v10l-5-3M3 6h13v12H3z',
    bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0',
    family: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m7-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm13 10v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
    eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
    eyeOff: 'm3 3 18 18M10.6 6.1c.5-.1.9-.1 1.4-.1 6.5 0 10 6 10 6a16 16 0 0 1-2.1 2.7M6.2 7.5A17.6 17.6 0 0 0 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.1-.9',
};

function LoginIcon({ name }) {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={icons[name]} />
    </svg>;
}

export default function Login() {
    const form = useForm({ email: '', password: '' });
    const helpDialog = useRef(null);

    function submit(event) {
        event.preventDefault();
        form.post('/login', { onFinish: () => form.reset('password') });
    }
    const openHelp = () => helpDialog.current.showModal();

    return <main className="ui-theme-silansia ui-login">
        <Head title="Masuk · Silansia" />
        <div className="ui-login__entry">
            <div className="ui-login__top"><Brand /><span className="ui-login__account">Akun dari Admin</span></div>
            <section className="ui-login__panel" aria-labelledby="login-title">
                <header className="ui-auth-header">
                    <h1 id="login-title">Masuk ke Panti Anda</h1>
                    <p>Masuk dengan akun SILANSIA Anda. Portal akan terbuka otomatis sesuai peran akun Anda.</p>
                </header>
                <LoginForm form={form} onSubmit={submit} onHelp={openHelp} />
            </section>
            <footer className="ui-login__footer">
                <span>© {new Date().getFullYear()} SILANSIA</span>
                <button type="button" onClick={openHelp} className="ui-login__help">Bantuan akun panti</button>
            </footer>
        </div>
        <aside className="ui-login__aside" aria-labelledby="login-aside-title">
            <div>
                <p className="ui-login__values"><LoginIcon name="heart" /> Hangat · Aman · Peduli</p>
                <h2 id="login-aside-title">Pemantauan yang tenang untuk setiap lansia</h2>
            </div>
            <img src={garden} alt="" className="ui-login__art" />
            <ul className="ui-login__features">
                <li><LoginIcon name="camera" /> Pemantauan CCTV sesuai hak akses</li>
                <li><LoginIcon name="bell" /> Peringatan insiden untuk petugas</li>
                <li><LoginIcon name="family" /> Informasi layanan untuk keluarga</li>
            </ul>
        </aside>
        <dialog ref={helpDialog} className="ui-login__dialog" aria-labelledby="login-help-title">
            <h2 id="login-help-title">Bantuan akun panti</h2>
            <p>Jika Anda lupa kata sandi atau akun belum aktif, hubungi Admin panti untuk bantuan.</p>
            <Button type="button" onClick={() => helpDialog.current.close()}>Tutup</Button>
        </dialog>
    </main>;
}

export function LoginForm({ form, onSubmit, onHelp }) {
    const element = useRef(null);
    const summary = useRef(null);
    const [showPassword, setShowPassword] = useState(false);
    const errorsKey = JSON.stringify(form.errors);
    useEffect(() => {
        if (!form.processing) focusFormErrors(element.current, summary.current, form.errors);
    }, [errorsKey, form.processing]);
    return <form ref={element} onSubmit={onSubmit} className="ui-auth-form" aria-label="Form masuk" aria-busy={form.processing || undefined}>
        {Object.keys(form.errors).length > 0 && <div ref={summary} tabIndex={-1} role="alert" className="ui-auth-error">
            <p className="ui-auth-error__title">Periksa informasi masuk</p>
            <ul>{Object.entries(form.errors).map(([field, message]) => <li key={field}>{message}</li>)}</ul>
        </div>}
        <fieldset disabled={form.processing}>
            <legend className="sr-only">Email dan kata sandi</legend>
            <FormField id="email" label="Email" type="email" autoComplete="username" required maxLength={254} placeholder="nama@contoh.id" value={form.data.email} onChange={(event) => form.setData('email', event.target.value)} error={form.errors.email} />
            <FormField id="password" label="Kata sandi" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required placeholder="Masukkan kata sandi" value={form.data.password} onChange={(event) => form.setData('password', event.target.value)} error={form.errors.password}
                labelAction={<button type="button" className="ui-login__help" onClick={onHelp}>Lupa kata sandi?</button>}
                inputAction={<button type="button" className="ui-login__password-toggle" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}>
                    <LoginIcon name={showPassword ? 'eyeOff' : 'eye'} />
                </button>} />
            <Button type="submit" processing={form.processing} className="ui-auth-submit">{form.processing ? 'Memeriksa akun…' : 'Masuk'}</Button>
        </fieldset>
    </form>;
}
