import { useState } from 'react';
import { Head, Link, router, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import AccountIdentity from '../../../components/Management/AccountIdentity';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import { useConfirmation } from '../../../components/ui/ConfirmationProvider';
import EmptyState from '../../../components/ui/EmptyState';
import TableFrame from '../../../components/ui/TableFrame';

const roles = {
    keluarga: { label: 'Keluarga', title: 'Akun Keluarga', icon: 'people' },
    perawat: { label: 'Perawat', title: 'Akun Perawat', icon: 'class' },
    admin: { label: 'Admin', title: 'Admin Panti', icon: 'shield' },
};
const number = new Intl.NumberFormat('id-ID');
const countLabel = (value) => value == null ? '—' : number.format(value);

export default function Index({ accounts, filters, roleCounts }) {
    const [pending, setPending] = useState(null);
    const confirm = useConfirmation();
    const form = useForm({ search: filters.search ?? '', role: filters.role ?? '', status: filters.status ?? '' });
    function filter(event) {
        event.preventDefault();
        form.get('/admin/accounts', { preserveState: true, replace: true });
    }
    async function changeStatus(account, { currentTarget }) {
        if (pending !== null) return;
        const action = account.is_active ? 'deactivate' : 'activate';
        const label = account.is_active ? 'Nonaktifkan akun' : 'Aktifkan akun';
        if (!await confirm({
            title: label + '?',
            description: account.is_active ? `Akses sesi akun ${account.name} akan dicabut.` : `Akun ${account.name} dapat digunakan untuk masuk kembali.`,
            confirmLabel: label, tone: account.is_active ? 'danger' : 'positive', icon: 'people',
        }) || !currentTarget.isConnected) return;
        router.post(`/admin/accounts/${account.id}/${action}`, {}, { preserveScroll: true, onStart: () => setPending(account.id), onFinish: () => setPending(null) });
    }
    const total = roleCounts ? Object.values(roleCounts).reduce((sum, count) => sum + count, 0) : null;
    function roleHref(role) {
        const query = new URLSearchParams();
        if (form.data.search.trim()) query.set('search', form.data.search.trim());
        if (form.data.status) query.set('status', form.data.status);
        if (role) query.set('role', role);
        return `/admin/accounts${query.size ? `?${query}` : ''}`;
    }

    return (
        <ManagementLayout brandTheme headerMeta={total == null ? undefined : `${number.format(total)} akun terdaftar`} className="ui-accounts-page">
            <Head title="Kelola akun · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions"><div><h1 className="ui-management-title">Kelola akun</h1><p>Atur akses perawat, admin, dan keluarga di satu tempat.</p></div><Link href="/admin/accounts/create" className="ui-button ui-button--primary"><NavigationIcon name="people" /> Buat akun</Link></div></ManagementPageHeader>
            <dl className="ui-directory-summary" aria-label="Jumlah akun menurut peran">
                {Object.entries(roles).map(([role, { title, icon }]) => <div key={role} data-role={role}>
                    <span className="ui-directory-summary__icon" aria-hidden="true"><NavigationIcon name={icon} /></span>
                    <div><dt>{title}</dt><dd>{countLabel(roleCounts?.[role])}</dd></div>
                </div>)}
            </dl>
            <div className="ui-directory-filters">
                <nav aria-label="Filter peran akun" className="ui-directory-tabs">
                    {[['', 'Semua', total], ...Object.entries(roles).map(([role, { label }]) => [role, label, roleCounts?.[role]])].map(([value, label, count]) =>
                        <Link key={value} href={roleHref(value)} preserveScroll aria-current={(filters.role ?? '') === value ? 'true' : undefined}>{label} <span>{countLabel(count)}</span></Link>)}
                </nav>
                <ManagementForm label="Cari dan filter akun" kind="filters" form={form} onSubmit={filter}>
                    <div><label htmlFor="search" className="sr-only">Cari akun</label><ManagementControl field="search" id="search" type="search" placeholder="Cari nama atau email…" maxLength={100} value={form.data.search} onChange={(e) => form.setData('search', e.target.value)} /></div>
                    <div><label htmlFor="status-filter" className="sr-only">Status akun</label><ManagementControl field="status" as="select" id="status-filter" value={form.data.status} onChange={(e) => form.setData('status', e.target.value)}><option value="">Semua status</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option></ManagementControl></div>
                    <Button processing={form.processing} variant="secondary" type="submit">{form.processing ? 'Mencari…' : 'Terapkan'}</Button>
                </ManagementForm>
            </div>
            <section className="ui-management-list ui-directory-list">
                <TableFrame label="Daftar akun pengguna dan pengaturan akses" emptyState={!accounts.data.length && <EmptyState
                    icon={<NavigationIcon name="people" />} title="Belum ada akun yang sesuai"
                    description="Ubah pencarian atau filter, atau buat akun baru."
                    action={<Link href="/admin/accounts/create" className="ui-button ui-button--primary">Buat akun</Link>}
                />}>
                    <table className="ui-management-table ui-directory-table ui-accounts-table">
                        <caption className="sr-only">Daftar akun pengguna dan pengaturan akses</caption>
                        <thead><tr><th scope="col">Pengguna</th><th scope="col">Peran</th><th scope="col">Status</th><th scope="col">Tindakan</th></tr></thead>
                        <tbody>{accounts.data.map((account) => <AccountRow key={account.id} account={account} pending={pending} changeStatus={changeStatus} />)}</tbody>
                    </table>
                </TableFrame>
                <div className="ui-management-pagination ui-directory-pagination"><p>{number.format(accounts.total)} akun · Halaman {accounts.current_page} dari {accounts.last_page}</p><nav aria-label="Halaman daftar akun">
                    {accounts.prev_page_url ? <Link href={accounts.prev_page_url} preserveState className="ui-button ui-button--secondary">← Sebelumnya</Link> : <span aria-disabled="true">← Sebelumnya</span>}
                    {accounts.next_page_url ? <Link href={accounts.next_page_url} preserveState className="ui-button ui-button--secondary">Berikutnya →</Link> : <span aria-disabled="true">Berikutnya →</span>}
                </nav></div>
            </section>
        </ManagementLayout>
    );
}

function AccountRow({ account, pending, changeStatus }) {
    const { label, icon } = roles[account.role];
    const statusAction = account.is_active ? 'Nonaktifkan' : 'Aktifkan';
    return <tr data-role={account.role}>
        <td><AccountIdentity name={account.name} email={account.email} /></td>
        <td><span className="ui-directory-pill ui-accounts-role"><NavigationIcon name={icon} /> {label}</span></td>
        <td><span className="ui-directory-pill ui-directory-status" data-active={account.is_active}>{account.is_active ? 'Aktif' : 'Nonaktif'}</span></td>
        <td><div className="ui-accounts-actions">
            {account.role === 'keluarga' && account.is_active && <Link href={`/admin/residents/create?family_id=${encodeURIComponent(account.id)}`} aria-label={`Daftarkan lansia untuk ${account.name}`} className="ui-button ui-button--secondary ui-accounts-register"><NavigationIcon name="people" /> Daftarkan lansia</Link>}
            {account.can.resetPassword && <Link href={`/admin/accounts/${account.id}/password`} aria-label={`Reset kata sandi ${account.name}`} className="ui-button ui-button--secondary">Reset sandi</Link>}
            {account.can.updateStatus && <Button processing={pending === account.id} variant="secondary" type="button" disabled={pending !== null} onClick={event => changeStatus(account, event)} aria-label={`${statusAction} ${account.name}`}>{pending === account.id ? 'Memproses…' : statusAction}</Button>}
            {!account.can.updateStatus && <span className="ui-directory-pill ui-accounts-protected"><NavigationIcon name="shield" /> Akun dilindungi</span>}
        </div></td>
    </tr>;
}
