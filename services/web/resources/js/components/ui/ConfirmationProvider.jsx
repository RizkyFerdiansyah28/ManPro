import { router } from '@inertiajs/react';
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import NavigationIcon from '../navigation/NavigationIcon';
import Button from './Button';

const ConfirmationContext = createContext(() => Promise.resolve(false));

export function useConfirmation() {
    return useContext(ConfirmationContext);
}

export default function ConfirmationProvider({ children }) {
    const [request, setRequest] = useState(null);
    const pending = useRef(null);
    const requestId = useRef(0);
    const ask = useCallback(options => {
        if (pending.current) return Promise.resolve(false);
        return new Promise(resolve => {
            pending.current = { id: ++requestId.current, options, resolve };
            setRequest(pending.current);
        });
    }, []);

    const finish = useCallback((active, accepted) => {
        if (!active || pending.current !== active) return;
        pending.current = null;
        setRequest(null);
        active.resolve(accepted);
    }, []);

    useEffect(() => router.on('navigate', () => finish(pending.current, false)), [finish]);

    return <ConfirmationContext.Provider value={ask}>
        {children}
        {request && <ConfirmationDialog key={request.id} {...request.options} onResult={accepted => finish(request, accepted)} />}
    </ConfirmationContext.Provider>;
}

function ConfirmationDialog({ title, description, confirmLabel, cancelLabel = 'Batal', tone = 'warning', icon = 'alert', onResult }) {
    const id = useId();
    const dialog = useRef(null);
    const cancel = useRef(null);

    useLayoutEffect(() => {
        const element = dialog.current;
        try {
            element.showModal();
            cancel.current?.focus();
        } catch {
            onResult(false);
        }
        return () => { if (element.open) element.close(); };
    }, []);

    function close(accepted) {
        if (!dialog.current.open) return;
        dialog.current.close();
        onResult(accepted);
    }

    return <dialog ref={dialog} className="ui-confirmation-dialog ui-theme-silansia" data-tone={tone}
        aria-labelledby={id + '-title'} aria-describedby={id + '-description'}
        onCancel={event => { event.preventDefault(); close(false); }} onClose={() => onResult(false)}>
        <header className="ui-confirmation-heading">
            <span className="ui-confirmation-icon" aria-hidden="true"><NavigationIcon name={icon} /></span>
            <h2 id={id + '-title'}>{title}</h2>
            <p id={id + '-description'}>{description}</p>
        </header>
        <footer className="ui-confirmation-actions">
            <Button ref={cancel} onClick={() => close(false)}>{cancelLabel}</Button>
            <Button variant="secondary" className="ui-confirmation-action" onClick={() => close(true)}>{confirmLabel}</Button>
        </footer>
    </dialog>;
}
