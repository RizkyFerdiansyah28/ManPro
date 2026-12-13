import { useForm } from '@inertiajs/react';
import ManagementActionFeedback from './Management/ManagementActionFeedback';
import Button from './ui/Button';
import { useConfirmation } from './ui/ConfirmationProvider';

export default function CameraArchiveAction({ camera }) {
    const form = useForm({ confirm_archive: true });
    const confirm = useConfirmation();

    async function archive({ currentTarget }) {
        if (form.processing || camera.archive_block_reason !== null) return;
        if (!await confirm({
            title: 'Arsipkan kamera?',
            description: `Kamera ${camera.name} akan diarsipkan. Riwayat tetap tersimpan dan kamar ${camera.room.code} dapat dipakai untuk kamera pengganti.`,
            confirmLabel: 'Arsipkan kamera', icon: 'camera',
        }) || !currentTarget.isConnected) return;
        form.transform((data) => ({ ...data, version: camera.version }));
        form.post(`/admin/cameras/${camera.id}/archive`, { preserveScroll: true, errorBag: `archiveCamera-${camera.id}` });
    }

    if (camera.archive_block_reason !== null) return null;

    return <div className="space-y-2">
        <Button type="button" variant="secondary" onClick={archive} processing={form.processing}
            aria-label={`Arsipkan kamera ${camera.name}`}>
            {form.processing ? 'Mengarsipkan…' : 'Arsipkan kamera'}
        </Button>
        <ManagementActionFeedback errors={form.errors} />
    </div>;
}
