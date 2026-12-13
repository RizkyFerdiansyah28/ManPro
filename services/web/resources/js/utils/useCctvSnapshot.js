import { useEffect, useRef, useState } from 'react';

export default function useCctvSnapshot(url, initial, { checkOnMount = false } = {}) {
    const [state, setState] = useState({ snapshot: initial, failure: null });
    const refreshSnapshot = useRef(null);

    useEffect(() => {
        if (!url) return;
        let request = null;
        let timeoutId;
        function cancel() {
            request?.abort();
            request = null;
            window.clearTimeout(timeoutId);
        }
        async function refresh() {
            if (document.hidden || request) return;
            const current = new AbortController();
            request = current;
            timeoutId = window.setTimeout(() => current.abort(), 7000);
            try {
                const response = await fetch(url, {
                    signal: current.signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                    headers: { Accept: 'application/json' },
                });
                if (response.status === 401 || response.status === 403) {
                    if (request === current) setState({ snapshot: null, failure: 'denied' });
                    return;
                }
                if (!response.ok) throw new Error('CCTV snapshot unavailable');
                const snapshot = await response.json();
                if (request === current) setState({ snapshot, failure: null });
            } catch {
                if (request === current) setState({ snapshot: null, failure: 'unavailable' });
            } finally {
                if (request === current) cancel();
            }
        }
        function onVisibilityChange() {
            if (document.hidden) {
                cancel();
                setState({ snapshot: null, failure: null });
            } else {
                refresh();
            }
        }
        refreshSnapshot.current = refresh;
        const timer = window.setInterval(refresh, 15000);
        document.addEventListener('visibilitychange', onVisibilityChange);
        if (document.hidden) onVisibilityChange();
        else if (checkOnMount) refresh();
        return () => {
            refreshSnapshot.current = null;
            cancel();
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisibilityChange);
        };
    }, [url, checkOnMount]);

    return { ...state, retry: () => refreshSnapshot.current?.() };
}
