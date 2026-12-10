import { Link } from '@inertiajs/react';
import logo from '../../images/silansia-brand-mark.png';

export default function Brand({ href = '/', subtitle }) {
    return (
        <Link href={href} className="ui-brand" aria-label="Silansia, beranda">
            <img className="ui-brand-mark" src={logo} width="40" height="40" alt="" />
            <span className="ui-brand-copy">
                <span className="ui-brand-wordmark">Silansia<span className="ui-brand-punctuation">.</span></span>
                {subtitle && <span className="ui-brand-subtitle">{subtitle}</span>}
            </span>
        </Link>
    );
}
