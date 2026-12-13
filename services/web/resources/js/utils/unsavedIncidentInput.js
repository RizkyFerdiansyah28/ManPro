import { protectUnsavedNavigation } from './unsavedNavigation.js';

function ownIncidentSubmit(visit, current, origin) {
    if (visit.method !== 'post' || visit.data?.request_id !== current.data.request_id || visit.data?.expected_version !== current.data.expected_version) return false;
    const target = new URL(visit.url, origin);
    const expected = new URL(current.url, origin);
    return target.href === expected.href;
}

// Scoped to the mounted action form. No history rewriting or note persistence.
export function protectUnsavedIncidentInput({ router, windowTarget, current, confirm }) {
    return protectUnsavedNavigation({
        router, windowTarget, confirm, dirty: () => current().dirty,
        blocks: visit => {
            const state = current();
            return state.dirty && !ownIncidentSubmit(visit, state, windowTarget.location.origin);
        },
    });
}
