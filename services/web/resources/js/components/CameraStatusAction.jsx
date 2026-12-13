import { useForm } from '@inertiajs/react';
import ManagementActionFeedback from './Management/ManagementActionFeedback';
import Button from './ui/Button';
import { useConfirmation } from './ui/ConfirmationProvider';

export default function CameraStatusAction({ camera }) {
    const form = useForm({ confirm_status_change: true });
    const confirm = useConfirmation();
    async function update({ currentTarget }) {
        if (form.processing) return;
        const action = camera.is_active ? 'Nonaktifkan kamera' : 'Aktifkan kamera';
        if (!await confirm({
            title: action + '?',
            description: `Status administrasi ${camera.name} akan berubah. Kamar dan riwayat tetap tersimpan. Pemeriksaan koneksi dilakukan terpisah.`,
            confirmLabel: action, tone: camera.is_active ? 'danger' : 'positive', icon: 'camera',
        }) || !currentTarget.isConnected) return;
        form.transform((data) => ({ ...data, version: camera.version }));
        form.post(`/admin/cameras/${camera.id}/${camera.is_active ? 'deactivate' : 'activate'}`);
    }
    return <div className="space-y-3"><Button type="button" variant="secondary" onClick={update} processing={form.processing}>{form.processing ? 'Memperbarui…' : camera.is_active ? 'Nonaktifkan kamera' : 'Aktifkan kamera'}</Button><ManagementActionFeedback errors={form.errors} /></div>;
}
