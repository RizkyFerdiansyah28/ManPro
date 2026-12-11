export default function EmptyState({ title, description, icon }) {
    return <div role="status" className="ui-empty-state">
        {icon}
        <p className="ui-empty-state-title">{title}</p>
        {description && <p className="ui-empty-state-description">{description}</p>}
    </div>;
}
