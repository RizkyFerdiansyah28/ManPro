import { useForm } from '@inertiajs/react';
import ManagementActionFeedback from './Management/ManagementActionFeedback';
import Button from './ui/Button';
import { useConfirmation } from './ui/ConfirmationProvider';
import NavigationIcon from './navigation/NavigationIcon';

export default function CloseOperationAction({ residentId, record, kind, disabled = false }) {
    const form = useForm({ confirm_end: true });
    const confirm = useConfirmation();
    const isStay = kind === 'stays';
    async function close({ currentTarget }) {
        if (disabled || form.processing) return;
        const label = isStay ? 'Tutup masa tinggal' : 'Tutup enrollment';
        if (!await confirm({
            title: label + '?',
            description: isStay ? 'Enrollment tetap aktif dan riwayat masa tinggal tetap tersimpan.' : 'Snapshot tarif dan riwayat enrollment tetap tersimpan.',
            confirmLabel: label, tone: 'danger', icon: isStay ? 'bed' : 'class',
        }) || !currentTarget.isConnected) return;
        form.post(`/admin/residents/${residentId}/${kind}/${record.id}/close`);
    }
    return <div className="ui-resident-operation-close">
        <div className="ui-resident-operation-close__row">
            <Button type="button" variant="secondary" disabled={disabled} processing={form.processing} onClick={close}>{!form.processing && <NavigationIcon name={isStay ? 'bed' : 'class'} />}{form.processing ? 'Menutup…' : isStay ? 'Tutup masa tinggal' : 'Tutup enrollment'}</Button>
            {disabled && <p className="text-xs text-ui-text-secondary">Tutup masa tinggal terlebih dahulu.</p>}
        </div>
        <ManagementActionFeedback errors={form.errors} />
    </div>;
}
