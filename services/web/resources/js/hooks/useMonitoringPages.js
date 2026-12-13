import { useEffect, useState } from 'react';

export default function useMonitoringPages(rows, initialSize = 5) {
    const [size, setSize] = useState(initialSize);
    const [requested, changePage] = useState(1);
    const last = Math.max(1, Math.ceil(rows.length / size));
    const current = Math.min(requested, last);
    useEffect(() => { changePage((page) => Math.min(page, last)); }, [last]);

    function changeSize(value) {
        setSize(value);
        changePage(1);
    }

    return {
        rows: rows.slice((current - 1) * size, current * size),
        page: { total: rows.length, current_page: current, last_page: last },
        size, changeSize, changePage,
    };
}
