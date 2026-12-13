import { useId, useRef } from 'react';
import NavigationIcon from '../navigation/NavigationIcon';

export function BillingStats({ label, items }) {
    return <dl className="ui-directory-summary ui-billing-stats" aria-label={label}>
        {items.map(({ title, value, icon, note }) => <div key={title}>
            <span className="ui-directory-summary__icon"><NavigationIcon name={icon} /></span>
            <div><dt>{title}</dt><dd>{value}{note && <small>{note}</small>}</dd></div>
        </div>)}
    </dl>;
}

export function BillingRecordHeader({ number, badges, children }) {
    return <section className="ui-billing-card ui-billing-record">
        <div className="ui-billing-record__heading">
            <div><p>Nomor invoice</p><h2>{number}</h2></div>
            <div className="ui-billing-record__badges">{badges}</div>
        </div>
        <dl className="ui-billing-record__facts">{children}</dl>
    </section>;
}

export function BillingNote({ children }) {
    return <p className="ui-billing-note"><NavigationIcon name="info" /><span>{children}</span></p>;
}

export function BillingTabs({ label, tabs, active, onChange }) {
    const prefix = useId();
    const buttons = useRef([]);
    function navigate(event, index) {
        const last = tabs.length - 1;
        const targets = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last };
        const next = targets[event.key];
        if (!Number.isInteger(next)) return;
        event.preventDefault();
        onChange(tabs[next].id);
        buttons.current[next]?.focus();
    }
    return <section className="ui-billing-card ui-billing-tabs">
        <div className="ui-billing-tabs__list" role="tablist" aria-label={label}>
            {tabs.map(({ id, label: tabLabel, icon }, index) => <button key={id} id={prefix + '-tab-' + id} type="button" role="tab"
                ref={element => { buttons.current[index] = element; }} aria-selected={active === id} aria-controls={prefix + '-panel-' + id}
                tabIndex={active === id ? 0 : -1} onClick={() => onChange(id)} onKeyDown={event => navigate(event, index)}>
                {icon && <NavigationIcon name={icon} />}{tabLabel}
            </button>)}
        </div>
        {tabs.map(({ id, content }) => <div key={id} id={prefix + '-panel-' + id} role="tabpanel" aria-labelledby={prefix + '-tab-' + id}
            tabIndex={active === id ? 0 : -1} hidden={active !== id} className="ui-billing-tabs__panel">{content}</div>)}
    </section>;
}
