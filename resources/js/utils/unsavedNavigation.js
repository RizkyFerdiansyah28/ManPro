const guards = new WeakMap();

const discardConfirmation = {
    title: 'Tinggalkan halaman tanpa menyimpan?',
    description: 'Ada perubahan yang belum disimpan. Jika Anda keluar sekarang, perubahan tersebut akan dibuang.',
    cancelLabel: 'Tetap di halaman',
    confirmLabel: 'Buang perubahan',
    icon: 'edit',
    tone: 'danger',
};

export function protectUnsavedNavigation({ router, windowTarget, dirty, blocks, confirm }) {
    let guard = guards.get(windowTarget);
    if (!guard) {
        const inputs = new Set();
        let waiting = false;
        let replaying = false;
        const before = async event => {
            const { visit } = event.detail;
            if (replaying || visit.prefetch || event.defaultPrevented) return;
            const affected = [...inputs].filter(input => input.blocks(visit));
            if (!affected.length) return;

            event.preventDefault();
            event.stopImmediatePropagation();
            if (waiting) return;
            waiting = true;
            const currentUrl = windowTarget.location.href;
            const { url, id, cancelled, completed, interrupted, ...options } = visit;
            try {
                if (!await affected[0].confirm(discardConfirmation) || currentUrl !== windowTarget.location.href
                    || !affected.every(input => inputs.has(input))) return;

                // The cancelled visit never reached Inertia's request stream.
                replaying = true;
                router.visit(url, options);
            } finally {
                replaying = false;
                waiting = false;
            }
        };
        const unload = event => {
            if (![...inputs].some(input => input.dirty())) return;
            event.preventDefault();
            event.returnValue = '';
        };
        // Capture before normal Inertia listeners so a cancelled logout cannot clear session state.
        windowTarget.document.addEventListener('inertia:before', before, true);
        windowTarget.addEventListener('beforeunload', unload);
        guard = { inputs, remove() {
            windowTarget.document.removeEventListener('inertia:before', before, true);
            windowTarget.removeEventListener('beforeunload', unload);
            guards.delete(windowTarget);
        } };
        guards.set(windowTarget, guard);
    }
    const input = { dirty, blocks, confirm };
    guard.inputs.add(input);
    return () => {
        if (guard.inputs.delete(input) && !guard.inputs.size) guard.remove();
    };
}
