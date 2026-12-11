import NavigationIcon from '../navigation/NavigationIcon';
import nameInitials from '../../utils/nameInitials';

export default function AccountIdentity({ name, email }) {
    const initials = nameInitials(name);

    return <div className="ui-directory-identity">
        <span className="ui-directory-avatar" aria-hidden="true">{initials || <NavigationIcon name="people" />}</span>
        <div><p>{name || 'Nama pengguna baru'}</p><small>{email || 'email@domain.com'}</small></div>
    </div>;
}
