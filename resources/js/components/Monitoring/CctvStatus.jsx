import NavigationIcon from '../navigation/NavigationIcon';
import StatusBadge from '../ui/StatusBadge';

const badges = {
    active: ['positive', 'Aktif'],
    inactive: ['neutral', 'Nonaktif'],
    unavailable: ['warning', 'Sumber belum tersedia'],
};

export function CctvStatus({ status, prefix }) {
    const [tone, label] = badges[status] ?? ['neutral', 'Memeriksa sumber'];
    return <StatusBadge tone={tone}>{prefix && prefix + ' · '}{label}</StatusBadge>;
}

export function CctvPlaceholder({ status, room }) {
    return <div className="ui-cctv-placeholder">
        <NavigationIcon name={status === 'active' ? 'video' : 'pauseCircle'} />
        <p>{status === 'active' ? 'Simulasi CCTV tersedia' : status === 'inactive' ? 'Kamera nonaktif' : 'Sumber belum tersedia'}</p>
        {status === 'active' && room?.name && <small>{room.name}</small>}
    </div>;
}
