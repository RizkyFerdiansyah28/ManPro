import { useForm } from '@inertiajs/react';
import ManagementActionFeedback from './Management/ManagementActionFeedback';
import Button from './ui/Button';
import { useConfirmation } from './ui/ConfirmationProvider';

export default function FacilityStatusAction({ target, kind }) {
    const form = useForm({ confirm_status_change: true });
    const confirm = useConfirmation();
    async function changeStatus({ currentTarget }) {
        if (form.processing) return;
        const label = target.is_active ? 'Nonaktifkan' : 'Aktifkan';
        if (!await confirm({
            title: `${label} ${target.name}?`,
            description: 'Riwayat dan data yang terkait tetap tersimpan.',
            confirmLabel: label, tone: target.is_active ? 'danger' : 'positive', icon: kind === 'rooms' ? 'bed' : 'class',
        }) || !currentTarget.isConnected) return;
        form.post(`/admin/${kind}/${target.id}/${target.is_active ? 'deactivate' : 'activate'}`);
    }
    return (
        <div className="space-y-4">
            <Button type="button" variant="secondary" processing={form.processing} onClick={changeStatus}>{form.processing ? 'Memperbarui…' : target.is_active ? 'Nonaktifkan' : 'Aktifkan'}</Button>
            <ManagementActionFeedback errors={form.errors} />
        </div>
    );
}
