import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import FamilySelector from '../../../components/FamilySelector';
import FormField from '../../../components/FormField';
import ManagementForm, { ManagementControl } from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import Button from '../../../components/ui/Button';
import StatusBadge from '../../../components/ui/StatusBadge';
import nameInitials from '../../../utils/nameInitials';

export default function Edit({ resident, currentRoomName = null }) {
    const info = useForm({ name: resident.name, birth_date: resident.birth_date });
    const family = useForm({ family_id: '', current_family_id: resident.family.id, confirm_reassignment: false });
    const save = (event) => { event.preventDefault(); info.patch(`/admin/residents/${resident.id}`); };
    function reassign(event) {
        event.preventDefault();
        family.post(`/admin/residents/${resident.id}/family`);
    }

    return (
        <ManagementLayout brandTheme className="ui-resident-edit">
            <Head title="Edit lansia · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div><h1 className="ui-management-title">Edit data lansia</h1><p>Perbarui biodata penghuni atau pindahkan akses ke akun keluarga lain.</p></div>
                <Link href={`/admin/residents/${resident.id}`} className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Kembali ke detail</Link>
            </div></ManagementPageHeader>
            <div className="ui-resident-edit__grid">
                <div className="ui-resident-edit__biodata">
                    <section className="ui-resident-card ui-resident-edit__identity" aria-labelledby="resident-edit-name">
                        <div className="ui-directory-identity">
                            <span className="ui-directory-avatar" aria-hidden="true">{nameInitials(resident.name)}</span>
                            <div>
                                <h2 id="resident-edit-name">{resident.name}</h2>
                                <p>{resident.age} tahun <span aria-hidden="true">·</span> {currentRoomName ?? 'Belum ditempatkan'}</p>
                            </div>
                        </div>
                        <StatusBadge tone={resident.is_active ? 'positive' : 'neutral'}>{resident.is_active ? 'Aktif' : 'Nonaktif'}</StatusBadge>
                    </section>
                    <ManagementForm label="Biodata lansia" kind="editor" form={info} onSubmit={save}>
                        <h2 className="ui-resident-card__title">Biodata</h2>
                        <FormField id="name" label="Nama lengkap lansia" required maxLength={255} value={info.data.name} onChange={(event) => info.setData('name', event.target.value)} error={info.errors.name} />
                        <FormField id="birth_date" label="Tanggal lahir" type="date" required value={info.data.birth_date} onChange={(event) => info.setData('birth_date', event.target.value)} error={info.errors.birth_date} hint="Perubahan biodata hanya memperbarui nama dan tanggal lahir." />
                        <div className="ui-resident-edit__save">
                            <Button processing={info.processing} variant="primary" type="submit" disabled={info.processing || family.processing}>{!info.processing && <NavigationIcon name="save" />}{info.processing ? 'Menyimpan…' : 'Simpan biodata'}</Button>
                        </div>
                    </ManagementForm>
                </div>
                <ManagementForm label="Ubah keluarga penanggung jawab" kind="editor" form={family} onSubmit={reassign}
                    confirmation={{
                        title: 'Ubah keluarga penanggung jawab?',
                        description: `Keluarga sebelumnya akan kehilangan akses ke biodata ${resident.name}.`,
                        confirmLabel: 'Ubah keluarga', icon: 'people',
                    }}>
                    <div className="ui-resident-edit__family-heading">
                        <h2 className="ui-resident-card__title">Ubah keluarga penanggung jawab</h2>
                        <span className="ui-directory-pill">Saat ini: {resident.family.name}</span>
                    </div>
                    <div className="ui-resident-edit__current-family">
                        <div>
                            <p>Penanggung jawab saat ini</p>
                            <p><strong>{resident.family.name}</strong> <span aria-hidden="true">·</span> {resident.family.email}</p>
                        </div>
                        <NavigationIcon name="people" />
                    </div>
                    {!resident.family.is_active && <p className="ui-resident-profile__family-warning">Akun nonaktif. Hubungan tetap dipertahankan sampai diubah secara eksplisit.</p>}
                    <FamilySelector value={family.data.family_id} onChange={(id) => family.setData({ ...family.data, family_id: id, confirm_reassignment: false })} error={family.errors.family_id} disabled={family.processing || info.processing}
                        actions={<Button processing={family.processing} variant="secondary" type="submit" disabled={family.processing || info.processing || !family.data.family_id || !family.data.confirm_reassignment}>{family.processing ? 'Memperbarui…' : 'Ubah keluarga'}</Button>}>
                        <label className="ui-management-choice ui-resident-edit__confirmation"><ManagementControl field="confirm_reassignment" type="checkbox" checked={family.data.confirm_reassignment} onChange={(event) => family.setData('confirm_reassignment', event.target.checked)} /><span>Saya mengonfirmasi perubahan penanggung jawab dan perpindahan akses biodata lansia ke keluarga yang dipilih.</span></label>
                        {(family.errors.confirm_reassignment || family.errors.current_family_id) && <p role="alert" className="ui-management-note ui-management-note--danger">{family.errors.confirm_reassignment || family.errors.current_family_id}</p>}
                    </FamilySelector>
                </ManagementForm>
            </div>
        </ManagementLayout>
    );
}
