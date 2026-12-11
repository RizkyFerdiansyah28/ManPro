import Breadcrumbs from './Breadcrumbs';
import { navigationForRole } from '../../utils/navigation';

export default function AdminPageBanner({ context, meta, children }) {
    const group = navigationForRole('admin').find(({ items }) => items.some(({ href }) => href === context.activeHref));
    const [home, ...trail] = context.breadcrumbs;
    const breadcrumbs = home && trail.length && group
        ? [home, { label: group.label }, ...trail]
        : context.breadcrumbs;

    return <div className="ui-admin-page-banner ui-theme-silansia">
        <div className="ui-admin-page-banner__inner">
            <div className="ui-admin-page-banner__meta">
                {context.activeHref === '/admin' ? <span>Ruang kerja Admin / Beranda</span> : <Breadcrumbs items={breadcrumbs} />}
                {meta && <div className="ui-admin-page-banner__badge">{meta}</div>}
            </div>
            {children}
        </div>
    </div>;
}
