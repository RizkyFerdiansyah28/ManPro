import React from 'react';
import { createInertiaApp, router } from '@inertiajs/react';
import { createRoot } from 'react-dom/client';
import ConfirmationProvider from './components/ui/ConfirmationProvider';
import { installInvoiceSessionBoundary } from './utils/billing/sessionBoundary';
import { installPaymentSessionBoundary } from './utils/payments/sessionBoundary';

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const pageTransitionType = 'silansia-page';
const activePageTransition = `:active-view-transition-type(${pageTransitionType})`;
const supportsPageTransition = typeof document.startViewTransition === 'function'
    && 'types' in (window.ViewTransition?.prototype ?? {})
    && CSS.supports(`selector(${activePageTransition})`);

createInertiaApp({
    defaults: {
        visitOptions(href, { method = 'get', async, prefetch, viewTransition }) {
            if (!supportsPageTransition || reducedMotion.matches || method !== 'get' || async || prefetch || viewTransition) return {};

            const destination = new URL(href, window.location.href);
            if (destination.origin !== window.location.origin || destination.pathname === window.location.pathname
                || !document.querySelector('.ui-shell--sidebar .ui-shell__main') || document.querySelector('dialog[open]')) return {};

            return { viewTransition: transition => transition.types.add(pageTransitionType) };
        },
    },
    resolve: (name) => {
        const familyPages = import.meta.glob('./pages/Family/**/*.jsx');
        const familyPage = familyPages[`./pages/${name}.jsx`];
        if (familyPage) {
            return familyPage().then((page) => page.default);
        }

        const pages = import.meta.glob(['./pages/**/*.jsx', '!./pages/Family/**/*.jsx'], {
            eager: true,
        });

        const page = pages[`./pages/${name}.jsx`];

        if (!page) {
            throw new Error(`Inertia page not found: ${name}`);
        }

        return page.default;
    },

    setup({ el, App, props }) {
        installInvoiceSessionBoundary({ router, target: window, initialAuth: props.initialPage?.props.auth });
        installPaymentSessionBoundary({ router, target: window, initialAuth: props.initialPage?.props.auth });

        let previousPath = window.location.pathname;
        let pageAnimation;
        router.on('navigate', ({ detail: { page } }) => {
            const nextPath = new URL(page.url, window.location.origin).pathname;
            if (nextPath === previousPath) return;
            previousPath = nextPath;
            pageAnimation?.cancel();
            if (reducedMotion.matches || (supportsPageTransition && document.documentElement.matches(activePageTransition))) return;

            pageAnimation = el.querySelector('.ui-shell--sidebar .ui-shell__main')?.animate?.(
                [{ opacity: 0, translate: '0 10px' }, { opacity: 1, translate: '0 0' }],
                { duration: 280, easing: 'cubic-bezier(.2, .7, .2, 1)' },
            );
        });

        createRoot(el).render(<ConfirmationProvider><App {...props} /></ConfirmationProvider>);
    },
});
