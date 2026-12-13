import NavigationIcon from './navigation/NavigationIcon';

export default function RoomRules({ title, icon, items }) {
    return <section className="ui-room-card ui-room-rules">
        <h2><span className="ui-room-heading-icon"><NavigationIcon name={icon} /></span>{title}</h2>
        <ul>
            {items.map(({ icon: itemIcon, title: itemTitle, text }) => <li key={itemTitle ?? text}>
                <NavigationIcon name={itemIcon} />
                <div>{itemTitle && <h3>{itemTitle}</h3>}<p>{text}</p></div>
            </li>)}
        </ul>
    </section>;
}
