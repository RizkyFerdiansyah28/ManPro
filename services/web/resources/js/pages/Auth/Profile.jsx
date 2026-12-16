import { Head, useForm } from '@inertiajs/react';
import FormField from '../../components/FormField';
import ManagementLayout from '../../components/Management/ManagementLayout';
import ManagementForm from '../../components/Management/ManagementForm';
import ManagementPageHeader from '../../components/Management/ManagementPageHeader';
import Button from '../../components/ui/Button';
import { roleLabels } from '../../utils/navigation';

export default function Profile({ profile }) {
    const form = useForm({ name: profile.name });

    function submit(event) {
        event.preventDefault();
        form.patch('/profil', { onSuccess: (page) => form.defaults({ name: page.props.profile.name }) });
    }

    return (
        <ManagementLayout brandTheme>
            <Head title="Profil saya · Silansia" />
            <ManagementPageHeader><h1 className="ui-management-title">Profil saya</h1></ManagementPageHeader>
            <ManagementForm label="Profil saya" kind="editor" form={form} onSubmit={submit}>
                <FormField id="profile-name" label="Nama lengkap" required autoComplete="name" maxLength={120}
                    value={form.data.name} onChange={(event) => form.setData('name', event.target.value)} error={form.errors.name} />
                <dl className="ui-camera-facts">
                    <div><dt>Email</dt><dd>{profile.email}</dd></div>
                    <div><dt>Peran</dt><dd>{roleLabels[profile.role]}</dd></div>
                </dl>
                <Button type="submit" disabled={!form.isDirty} processing={form.processing}>Simpan profil</Button>
            </ManagementForm>
        </ManagementLayout>
    );
}
