import AccountIdentity from './Management/AccountIdentity';
import NavigationIcon from './navigation/NavigationIcon';
import StatusBadge from './ui/StatusBadge';

export default function ResidentDetails({ resident, birthDate }) {
    return (
        <section className="ui-resident-card" aria-labelledby="resident-biodata">
            <h2 id="resident-biodata" className="ui-resident-card__title"><NavigationIcon name="class" />Biodata lansia</h2>
            <dl className="ui-resident-profile__facts">
                <div><dt>Nama lengkap</dt><dd>{resident.name}</dd></div>
                <div><dt>Status</dt><dd><StatusBadge tone={resident.is_active ? 'positive' : 'neutral'}>{resident.is_active ? 'Aktif' : 'Nonaktif'}</StatusBadge></dd></div>
                <div><dt>Tanggal lahir</dt><dd>{birthDate}</dd></div>
                <div><dt>Usia saat ini</dt><dd>{resident.age} tahun</dd></div>
            </dl>
            {resident.family && <div className="ui-resident-profile__family">
                <h3>Keluarga penanggung jawab</h3>
                <div className="ui-resident-profile__contact">
                    <AccountIdentity name={resident.family.name} email={resident.family.email} />
                    <span className="ui-directory-pill"><NavigationIcon name="people" />Keluarga</span>
                </div>
                {!resident.family.is_active && <p className="ui-resident-profile__family-warning">Akun keluarga nonaktif. Hubungan keluarga tetap tersimpan.</p>}
            </div>}
        </section>
    );
}
