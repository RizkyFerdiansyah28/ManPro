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
    home: 'M3 10 12 3l9 7M5 9v12h14V9m-9 12v-6h4v6',
    collapse: 'm14 6-6 6 6 6',
    expand: 'm10 6 6 6-6 6',
};

export default function NavigationIcon({ name }) {
    return <svg className="ui-navigation__icon" aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
        <path d={paths[name]} />
    </svg>;
}
