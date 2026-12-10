import { useForm } from '@inertiajs/react';
import ManagementActionFeedback from './Management/ManagementActionFeedback';
import Button from './ui/Button';

export default function CameraArchiveAction({ camera }) {
    const form = useForm({ confirm_archive: true });

    function archive() {
        if (form.processing || camera.archive_block_reason !== null) return;
        if (!window.confirm(`Arsipkan kamera ${camera.name} di kamar ${camera.room.code}? Histori dipertahankan dan kamar tersedia untuk kamera pengganti.`)) return;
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
