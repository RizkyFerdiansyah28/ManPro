import { useId } from 'react';

export default function TableFrame({ label, toolbar, emptyState, children }) {
    const hintId = useId();
    const hint = <p id={hintId} className="ui-table-hint">Tabel dapat digeser secara horizontal bila diperlukan.</p>;
    return <div className="ui-table-frame">
        {toolbar ? <div className="ui-table-toolbar">{toolbar}{hint}</div> : hint}
        <div role="region" aria-label={label} aria-describedby={hintId} tabIndex={0} className="ui-table-scroll">{children}</div>
        {emptyState}
    </div>;
}
