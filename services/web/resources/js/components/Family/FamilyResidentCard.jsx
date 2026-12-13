import { Link } from '@inertiajs/react';
import StatusBadge from '../ui/StatusBadge';
import NavigationIcon from '../navigation/NavigationIcon';
import { FamilyServiceStatus } from './FamilyServiceSummary';

export default function FamilyResidentCard({ resident, headingLevel = 'h2', showAge = false, compact = false }) {
    const Heading = headingLevel;
    const age = resident.age === null || resident.age === undefined ? 'Usia belum tersedia' : `${resident.age} tahun`;
    return <li className="ui-family-resident" data-active={resident.is_active === true} data-service={resident.service?.state}>
        <span className="ui-family-resident__icon"><NavigationIcon name="resident" /></span>
        <div className="ui-family-resident__content">
            <div className="ui-family-resident__heading">
                <Heading className="ui-family-resident__name">{resident.name || 'Nama belum tersedia'}</Heading>
                {showAge && <span className="ui-family-muted">{age}</span>}
            </div>
            <div className="ui-family-resident__status">
                <StatusBadge tone={resident.is_active === true ? 'positive' : 'neutral'}>{resident.is_active === true ? 'Lansia aktif administratif' : resident.is_active === false ? 'Lansia nonaktif administratif' : 'Status administratif belum tersedia'}</StatusBadge>
                <FamilyServiceStatus service={resident.service} />
            </div>
        </div>
        {resident.id && <Link href={'/keluarga/residents/' + resident.id} aria-label={'Lihat ' + (resident.name || 'detail lansia')} className={compact ? 'ui-button ui-button--primary' : 'ui-button ui-button--secondary'}>
            Lihat detail <span aria-hidden="true">→</span>
        </Link>}
    </li>;
}
