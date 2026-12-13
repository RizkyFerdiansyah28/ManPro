import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import EmptyState from '../../../components/ui/EmptyState';
import TableFrame from '../../../components/ui/TableFrame';
import nameInitials from '../../../utils/nameInitials';

const number = new Intl.NumberFormat('id-ID');
const countLabel = (value) => value == null ? '—' : number.format(value);
const statuses = [
    { filter: '', key: 'total', title: 'Total lansia', label: 'Semua', icon: 'resident' },
    { filter: 'active', key: 'active', title: 'Lansia aktif', label: 'Aktif', icon: 'checkCircle' },
    { filter: 'inactive', key: 'inactive', title: 'Status nonaktif', label: 'Nonaktif', icon: 'pauseCircle' },
];

export default function Index({ residents, filters, residentCounts }) {
    const base = '/admin/residents';
    const form = useForm({ search: filters.search ?? '', status: filters.status ?? '' });
    const submit = (event) => { event.preventDefault(); form.get(base, { preserveState: true, replace: true }); };

    function statusHref(status) {
        const query = new URLSearchParams();
        if (form.data.search.trim()) query.set('search', form.data.search.trim());
        if (status) query.set('status', status);
        return query.size ? `${base}?${query}` : base;
    }

    return (
        <ManagementLayout brandTheme className="ui-residents-page" headerMeta={residentCounts ? `${countLabel(residentCounts.total)} lansia terdaftar` : undefined}>
            <Head title="Kelola lansia · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div>
                    <h1 className="ui-management-title">Kelola lansia</h1>
                    <p>Kelola biodata dan penanggung jawab keluarga.</p>
                </div>
                <Link href={`${base}/create`} className="ui-button ui-button--primary">+ Tambah lansia</Link>
            </div></ManagementPageHeader>
            <dl className="ui-directory-summary" aria-label="Jumlah lansia menurut status">
                {statuses.map(({ key, title, icon }) => <div key={key} data-status={key}>
                    <span className="ui-directory-summary__icon"><NavigationIcon name={icon} /></span>
                    <div><dt>{title}</dt><dd>{countLabel(residentCounts?.[key])}</dd></div>
                </div>)}
            </dl>
            <div className="ui-directory-filters">
                <nav aria-label="Filter status lansia" className="ui-directory-tabs">
                    {statuses.map(({ filter, key, label }) => <Link key={key} href={statusHref(filter)} preserveScroll aria-current={(filters.status ?? '') === filter ? 'true' : undefined}>
                        {label} <span>{countLabel(residentCounts?.[key])}</span>
                    </Link>)}
                </nav>
                <ManagementForm label="Cari lansia" kind="filters" form={form} onSubmit={submit}>
                    <div className="ui-residents-search">
                        <label htmlFor="resident-search" className="sr-only">Cari nama lansia atau keluarga</label>
                        <ManagementControl field="search" id="resident-search" type="search" maxLength={100} placeholder="Cari nama lansia atau keluarga…" value={form.data.search} onChange={(event) => form.setData('search', event.target.value)} />
                        <Button processing={form.processing} variant="secondary" type="submit" aria-label="Cari lansia">{!form.processing && <NavigationIcon name="search" />}</Button>
                    </div>
                </ManagementForm>
            </div>
            <section className="ui-management-list ui-directory-list">
                <TableFrame label="Daftar lansia" emptyState={!residents.data.length && <EmptyState
                    icon={<NavigationIcon name="resident" />} title="Belum ada lansia yang sesuai"
                    description="Ubah pencarian atau filter, atau tambahkan data lansia baru."
                    action={<Link href={base + '/create'} className="ui-button ui-button--primary">Tambah lansia</Link>}
                />}>
                    <table className="ui-management-table ui-directory-table ui-residents-table"><caption className="sr-only">Daftar lansia</caption>
                        <thead><tr><th scope="col">Nama</th><th scope="col">Usia</th><th scope="col">Keluarga</th><th scope="col">Status</th><th scope="col">Tindakan</th></tr></thead>
                        <tbody>{residents.data.map((resident) => <tr key={resident.id}>
                            <td><div className="ui-directory-identity"><span className="ui-directory-avatar" data-active={resident.is_active} aria-hidden="true">{nameInitials(resident.name)}</span><div>
                                <p>{resident.name}</p><small>{resident.current_room_name === undefined ? 'Info kamar belum tersedia' : resident.current_room_name ?? 'Belum ditempatkan'}</small>
                            </div></div></td>
                            <td>{resident.age == null ? 'Belum tersedia' : `${resident.age} tahun`}</td>
                            <td><span className="ui-directory-pill ui-residents-family"><NavigationIcon name="people" />{resident.family.name}</span>{!resident.family.is_active && <small className="ui-residents-family-status">Akun nonaktif</small>}</td>
                            <td><span className="ui-directory-pill ui-directory-status" data-active={resident.is_active}>{resident.is_active ? 'Aktif' : 'Nonaktif'}</span></td>
                            <td><Link href={`${base}/${resident.id}`} aria-label={`Lihat ${resident.name}`} className="ui-button ui-button--secondary ui-residents-detail">Detail <span aria-hidden="true">→</span></Link></td>
                        </tr>)}</tbody>
                    </table>
                </TableFrame>
                <div className="ui-management-pagination ui-directory-pagination">
                    <p>{countLabel(residents.total)} lansia · Halaman {residents.current_page} dari {residents.last_page}</p>
                    <nav aria-label="Halaman daftar lansia">
                        {residents.prev_page_url ? <Link href={residents.prev_page_url} preserveState className="ui-button ui-button--secondary">← Sebelumnya</Link> : <span aria-disabled="true">← Sebelumnya</span>}
                        {residents.next_page_url ? <Link href={residents.next_page_url} preserveState className="ui-button ui-button--secondary">Berikutnya →</Link> : <span aria-disabled="true">Berikutnya →</span>}
                    </nav>
                </div>
            </section>
        </ManagementLayout>
    );
}
