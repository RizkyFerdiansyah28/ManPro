import { useForm } from '@inertiajs/react';
import ManagementActionFeedback from './Management/ManagementActionFeedback';
import Button from './ui/Button';

export default function CameraDeleteAction({ camera }) {
    const form = useForm({ confirm_delete: true });

    function remove() {
        if (form.processing || camera.deletion_block_reason !== null) return;
        if (!window.confirm(`Hapus kamera ${camera.name} dari kamar ${camera.room.code}? Tindakan ini permanen.`)) return;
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
