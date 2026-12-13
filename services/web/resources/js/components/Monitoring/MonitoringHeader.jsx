import { Link, router } from '@inertiajs/react';
import { useState } from 'react';
import Button from '../ui/Button';
import NavigationIcon from '../navigation/NavigationIcon';
import formatMonitoringTime from '../../utils/formatMonitoringTime';

const monitoringPages = [
    { key: 'records', href: '/monitoring/records', label: 'Semua rekaman', icon: 'records' },
    { key: 'open', href: '/monitoring/open-incidents', label: 'Insiden terbuka · seluruh waktu', icon: 'alert' },
    { key: 'incidents', href: '/monitoring/incidents', label: 'Seluruh insiden', icon: 'incidents' },
];

export default function MonitoringHeader({ title, description, asOf, children, compact = false, currentPage, toolbar }) {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const history = currentPage === 'incidents';
    function reload() {
        setError('');
        const fail = () => { setError('Pembaruan gagal. Data di bawah belum diperbarui. Periksa koneksi lalu coba kembali.'); return false; };
        router.reload({ preserveScroll: true, onStart: () => setLoading(true), onFinish: () => setLoading(false), onNetworkError: fail, onHttpException: fail });
    }
    const timestamp = <p className="ui-monitoring-header__timestamp" role="status">
        {currentPage && <NavigationIcon name="clock" />}
        {loading ? 'Memuat pembaruan… ' : 'Data dimuat: '}
        <time dateTime={asOf}>{formatMonitoringTime(asOf)}</time>
        {!history && <span>Pembaruan manual.</span>}
    </p>;
    const errorMessage = error && <p role="alert" className="ui-monitoring-error">{error}</p>;
    if (compact && toolbar) return <header className="ui-monitoring-header ui-safety-header ui-safety-header--with-toolbar">
        <div className="ui-monitoring-header__row">
            <div className="ui-monitoring-header__content">
                <h1>{title}</h1>
                <p className="ui-monitoring-header__description">{description}</p>
                {timestamp}
            </div>
            <div className="ui-safety-header__actions">
                {toolbar}
                <Button variant="secondary" onClick={reload} processing={loading}><NavigationIcon name="refresh" />{loading ? 'Memuat…' : 'Muat ulang data'}</Button>
            </div>
        </div>
        {errorMessage}
    </header>;
    if (compact) return <header className="ui-monitoring-header ui-safety-header">
        <h1>{title}</h1>
        <p className="ui-monitoring-header__description">{description}</p>
        <div className="ui-safety-header__actions">
            {children}
            <Button variant="secondary" onClick={reload} processing={loading}><NavigationIcon name="refresh" />{loading ? 'Memuat…' : 'Muat ulang data'}</Button>
            {timestamp}
        </div>
        {errorMessage}
    </header>;

    return (
        <header className={currentPage ? 'ui-monitoring-header ui-monitoring-list-header' : 'ui-monitoring-header'}>
            <div className="ui-monitoring-header__row">
                <div className="ui-monitoring-header__content">
                    <h1>{title}</h1>
                    <p className="ui-monitoring-header__description">{description}</p>
                    {!history && children && <div className="ui-monitoring-header__context">{children}</div>}
                </div>
                <Button variant="secondary" onClick={reload} processing={loading}>{currentPage && <NavigationIcon name="refresh" />}{loading ? 'Memuat…' : 'Muat ulang data'}</Button>
            </div>
            {history ? <div className="ui-incident-history-header__meta">{children}{timestamp}</div> : timestamp}
            {errorMessage}
            {!history && <nav aria-label="Halaman monitoring" className="ui-monitoring-links">
                {monitoringPages.map(({ key, href, label, icon }) => {
                    const active = currentPage === key;
                    const className = currentPage
                        ? `ui-button ui-button--${active ? 'primary' : 'secondary'}`
                        : 'ui-monitoring-link';
                    return <Link key={key} href={href} className={className} aria-current={active ? 'page' : undefined}>
                        {currentPage && <NavigationIcon name={icon} />}{label}
                    </Link>;
                })}
            </nav>}
        </header>
    );
}
