const paths = {
    dashboard: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    shield: 'M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10Zm-3-10 2 2 4-4',
    video: 'M15 10l6-3v10l-6-3M4 6h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z',
    records: 'M8 4h8l4 4v12H8zM8 7H4v13m7-9 5 3-5 3z',
    alert: 'M12 9v4m0 4h.01M10.3 3.8 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z',
    incidents: 'M8 6H4v15h16V6h-4M8 3h8v5H8zM8 13h8m-8 4h6',
    people: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m7-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm13 10v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
    resident: 'M14 5a2 2 0 1 0-4 0 2 2 0 0 0 4 0ZM7 14l3-5 3 1 2 4h3m-8-3v6l-3 4m3-4 4 1 1 3m4-8v8',
    class: 'M3 7h18v14H3zM8 7V3h8v4M3 12h18m-11 0v2h4v-2',
    bed: 'M3 5v15m18 0v-6a2 2 0 0 0-2-2H3m0 5h18M7 12V9h5v3m2 0V8h4a2 2 0 0 1 2 2v2',
    camera: 'M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 0-8 0 4 4 0 0 0 8 0Z',
    invoice: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6',
    payment: 'M3 6h18v12H3zM3 10h18m-14 4h3',
    bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0',
    bellOff: 'm3 3 18 18M6 6a6 6 0 0 0-1 3c0 6-2 6-2 8h14m2-4c-.6-1.3-1-2.6-1-4a6 6 0 0 0-8-5.6M10 20a2 2 0 0 0 4 0',
    home: 'M3 10 12 3l9 7M5 9v12h14V9m-9 12v-6h4v6',
    collapse: 'm14 6-6 6 6 6',
    expand: 'm10 6 6 6-6 6',
    eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
    eyeOff: 'm3 3 18 18M10.6 6.1c.5-.1.9-.1 1.4-.1 6.5 0 10 6 10 6a16 16 0 0 1-2.1 2.7M6.2 7.5A17.6 17.6 0 0 0 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.1-.9',
    key: 'M14 9a5 5 0 1 1-5-5 5 5 0 0 1 5 5Zm-2 4 8 8m-4-4 2-2m0 4 2-2',
    checkCircle: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-14 0 3 3 5-6',
    pauseCircle: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM10 8v8m4-8v8',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
    edit: 'm4 16 12-12 4 4L8 20H4v-4Zm10-10 4 4',
    info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v5m0-8h.01',
    refresh: 'M20 8a8 8 0 0 0-14-2L3 9m0-5v5h5m-4 7a8 8 0 0 0 14 2l3-3m0 5v-5h-5',
    filter: 'M4 7h16M4 12h16M4 17h16M9 5v4m6 1v4m-5 1v4',
    clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-10-5v5l3 2',
    save: 'M4 4h13l3 3v13H4V4Zm4 0v5h8V4M8 20v-7h8v7',
    download: 'M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4',
    lock: 'M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5zM12 14v3',
};

export default function NavigationIcon({ name }) {
    return <svg className="ui-navigation__icon" aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
        <path d={paths[name]} />
    </svg>;
}
