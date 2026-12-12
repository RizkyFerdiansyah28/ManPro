export default function EmptyState({ title, description, icon, action }) {
    return <div className="ui-empty-state">
        <div role="status" className="ui-empty-state__message">
            {icon && <span aria-hidden="true" className="ui-empty-state__icon">{icon}</span>}
            <p className="ui-empty-state-title">{title}</p>
            {description && <p className="ui-empty-state-description">{description}</p>}
        </div>
        {action}
    </div>;
}
