import { Link } from '@inertiajs/react';
import { useId } from 'react';
import { navigationForRole } from '../../utils/navigation';
import NavigationIcon from './NavigationIcon';

const number = new Intl.NumberFormat('id-ID');

export default function SidebarNavigation({ role, activeHref, onNavigate, collapsed = false, counts }) {
    const id = useId();
    return (
        <nav aria-label="Navigasi utama" className="ui-navigation">
            {navigationForRole(role).map((group, index) => (
                <div key={group.label} className="ui-navigation__group" role="group" aria-labelledby={id + '-' + index}>
                    <p id={id + '-' + index} className="ui-navigation__heading">{group.label}</p>
                    <ul>{group.items.map((item) => {
                        const count = counts?.[item.count];
                        const hasCount = Number.isSafeInteger(count) && count >= 0;
                        const countText = hasCount ? `${number.format(count)} ${item.countLabel}` : undefined;
                        return <li key={item.href}><Link href={item.href} onClick={onNavigate} aria-current={activeHref === item.href ? 'page' : undefined}
                            title={collapsed ? (countText ? `${item.label} · ${countText}` : item.label) : undefined} className="ui-navigation__link">
                            {role === 'admin' && item.icon && <NavigationIcon name={item.icon} />}
                            <span className="ui-navigation__label">{item.label}</span>
                            {hasCount && <><span className="ui-navigation__count" aria-hidden="true">{collapsed && count > 99 ? '99+' : number.format(count)}</span><span className="sr-only">, {countText}</span></>}
                        </Link></li>;
                    })}</ul>
                </div>
            ))}
        </nav>
    );
}
