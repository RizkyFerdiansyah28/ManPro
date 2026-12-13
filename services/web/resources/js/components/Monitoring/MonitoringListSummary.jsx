import NavigationIcon from '../navigation/NavigationIcon';

const count = new Intl.NumberFormat('id-ID');

export default function MonitoringListSummary({ items }) {
    return <dl className="ui-monitoring-list-summary" aria-label="Ringkasan hasil filter">
        {items.map(({ label, value, icon, tone }) => <div key={label}>
            <dt>{label}</dt>
            <dd>{count.format(value)}<span data-tone={tone}><NavigationIcon name={icon} /></span></dd>
        </div>)}
    </dl>;
}
