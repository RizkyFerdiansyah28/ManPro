export default function FamilyPageHeader({ title, description, details, actions }) {
    return <header className="ui-family-header">
        <div className="ui-admin-page-banner__row">
            <div>
                <h1>{title}</h1>
                {description && <p>{description}</p>}
                {details && <div className="ui-family-header__details">{details}</div>}
            </div>
            {actions && <div className="ui-family-header__actions">{actions}</div>}
        </div>
    </header>;
}
