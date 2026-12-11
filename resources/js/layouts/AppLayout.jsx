import { useForm, usePage } from '@inertiajs/react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Brand from '../components/Brand';
import NotificationBell from '../components/Notifications/NotificationBell';
import StaffPageBanner from '../components/navigation/StaffPageBanner';
import Breadcrumbs from '../components/navigation/Breadcrumbs';
import NavigationDrawer from '../components/navigation/NavigationDrawer';
import NavigationIcon from '../components/navigation/NavigationIcon';
import SidebarNavigation from '../components/navigation/SidebarNavigation';
import Topbar from '../components/navigation/Topbar';
import useNotificationSummary from '../hooks/useNotificationSummary';
import { navigationContext, roleLabels } from '../utils/navigation';

export default function AppLayout({ children, dashboardTheme = false, brandTheme = dashboardTheme, pageHeader, pageHeaderMeta, contentClassName, sidebarStats }) {
    const { props: { auth, flash }, url } = usePage();
    const user = auth.user;
    const logout = useForm({});
    const admin = user.role === 'admin';
    const caregiver = user.role === 'perawat';
    const staff = admin || caregiver;
    const hasNavigation = ['admin', 'perawat', 'keluarga'].includes(user.role);
    const context = navigationContext(user.role, url);
    const notificationSummary = useNotificationSummary(staff ? user.id : null);
    const sidebarPreferenceKey = `silansia:${user.role}-sidebar`;
    const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
        if (!staff || typeof window === 'undefined') return false;
        try {
            return window.localStorage.getItem(sidebarPreferenceKey) === 'collapsed';
        } catch {
            return false;
        }
    });
    const [menuOpen, setMenuOpen] = useState(false);
    const closeMenu = useCallback(() => setMenuOpen(false), []);
    const triggerRef = useRef(null);
    const mainRef = useRef(null);
    const drawerId = useId();
    const sidebarId = useId();

    useEffect(() => { closeMenu(); }, [url, user.id, user.role, closeMenu]);

    function toggleSidebar() {
        const collapsed = !sidebarCollapsed;
        setSidebarCollapsed(collapsed);
        try {
            window.localStorage.setItem(sidebarPreferenceKey, collapsed ? 'collapsed' : 'expanded');
        } catch {
            // The current view still works when the browser blocks storage.
        }
    }

    const counts = staff ? {
        pendingIncidents: notificationSummary.stale ? undefined : notificationSummary.data?.pending_count,
        activeResidents: admin ? sidebarStats?.activeResidents : undefined,
        pendingPayments: admin ? sidebarStats?.pendingPayments : undefined,
    } : undefined;
    const capacity = admin ? sidebarStats?.capacity : undefined;
    const toggleLabel = sidebarCollapsed ? 'Lebarkan sidebar' : 'Ringkaskan sidebar';
    const notifications = staff ? <div className="ui-shell__notifications"><NotificationBell summary={notificationSummary} compact /></div> : null;
    const showBanner = staff && Boolean(pageHeader);
    const pageBody = <>{!showBanner && pageHeader}{typeof children === 'function' ? children(notificationSummary) : children}</>;
    const content = <>
        {flash?.status && <div role="status" className="ui-shell__flash">{flash.status}</div>}
        {contentClassName ? <div className={contentClassName}>{pageBody}</div> : pageBody}
    </>;

    return (
        <div className={'ui-shell' + (staff ? ' ui-shell--staff' : user.role === 'keluarga' ? ' ui-shell--family' : '') + (hasNavigation ? ' ui-shell--sidebar' : '') + (brandTheme || caregiver ? ' ui-theme-silansia' : '') + (dashboardTheme ? ' ui-shell--admin-dashboard' : '') + (staff && sidebarCollapsed ? ' ui-shell--sidebar-collapsed' : '')}>
            <a href="#main-content" className="ui-skip-link">Langsung ke konten</a>
            {hasNavigation && <aside id={staff ? sidebarId : undefined} className={staff ? 'ui-sidebar ui-sidebar--staff ui-theme-silansia' : 'ui-sidebar'} aria-label={staff ? 'Panel navigasi staf' : 'Panel navigasi keluarga'}>
                {staff ? <div className="ui-sidebar__header">
                    <div className="ui-shell__brand ui-sidebar__branding">
                        <Brand href={user.home_url} subtitle={`${roleLabels[user.role]} Panti`} />
                    </div>
                    <button type="button" className="ui-sidebar__toggle" aria-label={toggleLabel} title={toggleLabel} aria-controls={sidebarId} aria-expanded={!sidebarCollapsed} onClick={toggleSidebar}>
                        <NavigationIcon name={sidebarCollapsed ? 'expand' : 'collapse'} />
                    </button>
                </div> : <>
                    <div className="ui-shell__brand"><Brand href={user.home_url} /></div>
                    <p className="ui-sidebar__caption">Ruang kerja {roleLabels[user.role]}</p>
                </>}
                <SidebarNavigation role={user.role} activeHref={context.activeHref} collapsed={staff && sidebarCollapsed} counts={counts} />
                {staff ? <div className="ui-sidebar__facility" title={sidebarCollapsed ? 'Silansia · Layanan panti lansia' : undefined}>
                    <span className="ui-sidebar__facility-icon"><NavigationIcon name="home" /></span>
                    <div className="ui-sidebar__facility-text"><strong>Silansia</strong><p>{Number.isSafeInteger(capacity) && capacity >= 0 ? `${capacity.toLocaleString('id-ID')} tempat tidur` : 'Layanan panti lansia'}</p></div>
                </div> : <p className="ui-sidebar__footer">Silansia · Layanan panti lansia</p>}
            </aside>}
            <div className="ui-shell__body">
                <header className={staff ? 'ui-shell__header ui-shell__header--staff ui-theme-silansia' : 'ui-shell__header'}>
                    <Topbar user={user} context={context} notifications={notifications} menuOpen={menuOpen} drawerId={drawerId} triggerRef={triggerRef} onMenu={() => setMenuOpen(true)} onLogout={() => logout.post('/logout')} logoutProcessing={logout.processing} />
                </header>
                <main ref={mainRef} id="main-content" tabIndex={-1} className={`ui-shell__main${showBanner ? ' ui-shell__main--staff-banner' : ''}`}>
                    {showBanner ? <>
                        <StaffPageBanner role={user.role} context={context} meta={pageHeaderMeta}>{pageHeader}</StaffPageBanner>
                        <div className="ui-admin-page-content">{content}</div>
                    </> : <><Breadcrumbs items={context.breadcrumbs} />{content}</>}
                </main>
                <footer className="ui-shell__footer">Silansia · Akses layanan panti lansia</footer>
            </div>
            {hasNavigation && <NavigationDrawer id={drawerId} open={menuOpen} onClose={closeMenu} user={user} activeHref={context.activeHref} triggerRef={triggerRef} mainRef={mainRef} counts={counts} />}
        </div>
    );
}
