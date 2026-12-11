import { useEffect, useRef } from 'react';
import Brand from '../Brand';
import Button from '../ui/Button';
import SidebarNavigation from './SidebarNavigation';
import { roleLabels } from '../../utils/navigation';
import { desktopNavigationQuery, openNavigationDialog } from '../../utils/navigationDialog';

export default function NavigationDrawer({ id, open, onClose, user, activeHref, triggerRef, mainRef, counts }) {
    const dialogRef = useRef(null);
    const staff = user.role === 'admin' || user.role === 'perawat';
    useEffect(() => {
        if (!open) return;
        return openNavigationDialog({ dialog: dialogRef.current, trigger: triggerRef.current, fallback: mainRef.current, media: window.matchMedia(desktopNavigationQuery), onClose });
    }, [open, onClose, triggerRef, mainRef]);
    return (
        <dialog ref={dialogRef} id={id} aria-labelledby={id + '-title'} className={staff ? 'ui-drawer ui-drawer--staff ui-theme-silansia' : 'ui-drawer'}>
            <div className="ui-drawer__panel">
                <div className="ui-drawer__header"><h2 id={id + '-title'}>Menu navigasi</h2><Button variant="secondary" data-drawer-close onClick={onClose}>Tutup</Button></div>
                {open && <>
                    <div className="ui-shell__brand"><Brand href={user.home_url} /></div>
                    <div className="ui-drawer__identity"><p>{user.name}</p><p className="ui-topbar__role">{Object.hasOwn(roleLabels, user.role) ? roleLabels[user.role] : 'Akun'}</p></div>
                    <SidebarNavigation role={user.role} activeHref={activeHref} onNavigate={onClose} counts={counts} />
                </>}
            </div>
        </dialog>
    );
}
