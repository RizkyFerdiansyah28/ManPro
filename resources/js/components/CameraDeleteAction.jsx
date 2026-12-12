import { useForm } from '@inertiajs/react';
import ManagementActionFeedback from './Management/ManagementActionFeedback';
import Button from './ui/Button';
import { useConfirmation } from './ui/ConfirmationProvider';

export default function CameraDeleteAction({ camera }) {
    const form = useForm({ confirm_delete: true });
    const confirm = useConfirmation();

    async function remove({ currentTarget }) {
        if (form.processing || camera.deletion_block_reason !== null) return;
        if (!await confirm({
            title: 'Hapus kamera?',
            description: `Kamera ${camera.name} akan dihapus dari kamar ${camera.room.code}. Tindakan ini permanen.`,
            confirmLabel: 'Hapus kamera', tone: 'danger', icon: 'camera',
        }) || !currentTarget.isConnected) return;
        form.transform((data) => ({ ...data, version: camera.version }));
        form.delete(`/admin/cameras/${camera.id}`, { preserveScroll: true, errorBag: `deleteCamera-${camera.id}` });
    }

    return <div className="space-y-2">
        {camera.deletion_block_reason === null
            ? <Button type="button" variant="secondary" onClick={remove} processing={form.processing}
                aria-label={`Hapus kamera ${camera.name}`}>
                {form.processing ? 'Menghapus…' : 'Hapus kamera'}
            </Button>
            : <p className="max-w-56 text-xs text-ui-text-secondary">{camera.deletion_block_reason}</p>}
        <ManagementActionFeedback errors={form.errors} />
    </div>;
}
