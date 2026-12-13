import { useForm } from '@inertiajs/react';
import { useEffect, useId, useRef, useState } from 'react';
import Button from '../ui/Button';
import NavigationIcon from '../navigation/NavigationIcon';
import formatMonitoringTime from '../../utils/formatMonitoringTime';
import { submitNotificationRead } from '../../utils/notificationRead';

export function notificationReadChanged() { window.dispatchEvent(new Event('silansia:notifications-changed')); }

export default function NotificationReadAction({ record, context, children }) {
    const form = useForm(context);
    const [error, setError] = useState('');
    const errorRef = useRef(null);
    const lock = useRef(false);
    const errorId = useId();
    const validation = Object.values(form.errors);
    const signature = JSON.stringify(validation);
    const showError = !record.read_at && Boolean(error || validation.length);
    useEffect(() => { if (error || validation.length) errorRef.current?.focus(); }, [error, signature]);
    function submit() {
        if (form.processing || lock.current) return;
        setError('');
        submitNotificationRead({
            form, recordId: record.id, lock, onSuccess: notificationReadChanged,
            onFailure: () => setError('Status baca belum dapat dipastikan. Muat ulang daftar atau coba kembali.'),
        });
    }
    return <>
        <div className="ui-notification-item__actions">
            {record.read_at ? <p className="ui-notification-read-time">Dibaca <time dateTime={record.read_at}>{formatMonitoringTime(record.read_at)}</time></p>
                : <Button variant="secondary" onClick={submit} processing={form.processing} aria-describedby={showError ? errorId : undefined}>
                    {form.processing ? 'Menyimpan…' : 'Tandai dibaca'}
                </Button>}
            {children}
        </div>
        {showError && <div id={errorId} ref={errorRef} role="alert" tabIndex={-1} className="ui-incident-error ui-notification-item__error">
            <NavigationIcon name="alert" />
            <div>{error && <p>{error}</p>}{validation.map((message, index) => <p key={index}>{message}</p>)}</div>
        </div>}
    </>;
}
