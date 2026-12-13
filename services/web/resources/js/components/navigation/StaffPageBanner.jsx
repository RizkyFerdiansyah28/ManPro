import Breadcrumbs from './Breadcrumbs';
import { navigationForRole, roleLabels } from '../../utils/navigation';

export default function StaffPageBanner({ role, context, meta, children }) {
    const group = navigationForRole(role).find(({ items }) => items.some(({ href }) => href === context.activeHref));
    const [home, ...trail] = context.breadcrumbs;
    const family = role === 'keluarga';
    const breadcrumbs = !family && home && trail.length && group
        ? [home, { label: group.label }, ...trail]
        : context.breadcrumbs;

    return <div className="ui-admin-page-banner ui-theme-silansia">
        <div className="ui-admin-page-banner__inner">
            <div className="ui-admin-page-banner__meta">
                {context.activeHref === '/' + role ? <span>{family ? 'Portal Keluarga / Beranda' : `Ruang kerja ${roleLabels[role]} / Beranda`}</span> : <Breadcrumbs items={breadcrumbs} />}
                {meta && <div className="ui-admin-page-banner__badge">{meta}</div>}
            </div>
            {children}
        </div>
    </div>;
}
