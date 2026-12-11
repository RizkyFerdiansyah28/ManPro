import { Children } from 'react';
import AppLayout from '../../layouts/AppLayout';
import ManagementPageHeader from './ManagementPageHeader';

export default function ManagementLayout({ children, headerMeta, brandTheme, className = '' }) {
    const parts = Children.toArray(children);
    const header = parts.find((part) => part.type === ManagementPageHeader);

    return <AppLayout brandTheme={brandTheme} pageHeader={header} pageHeaderMeta={headerMeta} contentClassName={['ui-management-page', className].filter(Boolean).join(' ')}>
        {parts.filter((part) => part !== header)}
    </AppLayout>;
}
