export const roleLabels = { admin: 'Admin', perawat: 'Perawat', keluarga: 'Keluarga' };

const monitoring = [
    { href: '/monitoring/records', label: 'Rekaman', icon: 'records' },
    { href: '/monitoring/open-incidents', label: 'Insiden terbuka', icon: 'alert', count: 'pendingIncidents', countLabel: 'insiden belum diakui' },
    { href: '/monitoring/incidents', label: 'Seluruh insiden', icon: 'incidents' },
];
const management = [
    { href: '/admin/accounts', label: 'Akun', icon: 'people' },
    { href: '/admin/residents', label: 'Lansia', icon: 'resident', count: 'activeResidents', countLabel: 'lansia aktif' },
    { href: '/admin/service-classes', label: 'Kelas layanan', icon: 'class' },
    { href: '/admin/rooms', label: 'Kamar', icon: 'bed' },
    { href: '/admin/cameras', label: 'Kamera', icon: 'camera' },
];

export function navigationForRole(role) {
    if (role === 'keluarga') return [
        { label: 'Utama', items: [
            { href: '/keluarga', label: 'Beranda', icon: 'dashboard' },
            { href: '/keluarga/residents', label: 'Lansia keluarga', icon: 'resident' },
        ] },
        { label: 'Pemantauan', items: [
            { href: '/keluarga/monitoring/cctv', label: 'Monitoring CCTV', icon: 'video' },
            { href: '/keluarga/insiden', label: 'Riwayat insiden', icon: 'records' },
            { href: '/keluarga/laporan-gait', label: 'Laporan Gait', icon: 'resident' },
        ] },
        { label: 'Notifikasi', items: [{ href: '/keluarga/notifikasi', label: 'Notifikasi darurat', icon: 'bell' }] },
        { label: 'Billing', items: [{ href: '/keluarga/tagihan', label: 'Tagihan', icon: 'invoice' }] },
    ];
    if (!['admin', 'perawat'].includes(role)) return [];
    return [
        { label: 'Utama', items: [{ href: '/' + role, label: 'Beranda', icon: 'dashboard' }] },
        { label: 'Pemantauan', items: [
            ...(role === 'admin' ? [{ href: '/admin/monitoring', label: 'Monitoring Keselamatan', icon: 'shield' }] : []),
            { href: '/' + role + '/monitoring/cctv', label: 'Monitoring CCTV', icon: 'video' }, ...monitoring,
        ] },
        ...(role === 'admin' ? [{ label: 'Manajemen', items: management }] : []),
        ...(role === 'admin' ? [{ label: 'Billing', items: [
            { href: '/admin/billing/invoices', label: 'Invoice', icon: 'invoice' },
            { href: '/admin/pembayaran', label: 'Pembayaran', icon: 'payment', count: 'pendingPayments', countLabel: 'pembayaran menunggu verifikasi' },
        ] }] : []),
        { label: 'Notifikasi', items: [{ href: '/notifications', label: 'Notifikasi saya', icon: 'bell' }] },
    ];
}

const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const children = {
    '/admin/monitoring/cctv': [[uuid, 'Detail kamera']],
    '/perawat/monitoring/cctv': [[uuid, 'Detail kamera']],
    '/keluarga/tagihan': [[uuid, 'Detail tagihan']],
    '/admin/pembayaran': [[uuid + '/' + uuid, 'Detail pembayaran']],
    '/admin/billing/invoices': [['create', 'Terbitkan invoice'], [uuid, 'Detail invoice']],
    '/admin/accounts': [['create', 'Buat akun'], [uuid + '/password', 'Atur ulang kata sandi']],
    '/admin/residents': [['create', 'Tambah lansia'], [uuid, 'Detail lansia'], [uuid + '/edit', 'Edit lansia'], [uuid + '/operations', 'Operasional lansia'], [uuid + '/initial-package', 'Pratinjau paket awal'], [uuid + '/enrollments/create', 'Buat enrollment'], [uuid + '/stays/create', 'Buat masa tinggal']],
    '/admin/service-classes': [[uuid, 'Detail kelas layanan'], [uuid + '/edit', 'Edit kelas layanan']],
    '/admin/rooms': [['create', 'Tambah kamar'], [uuid, 'Detail kamar'], [uuid + '/edit', 'Edit kamar']],
    '/admin/cameras': [['create', 'Tambah kamera'], [uuid, 'Detail kamera'], [uuid + '/edit', 'Edit kamera']],
    '/monitoring/incidents': [[uuid, 'Detail insiden']],
    '/keluarga/residents': [[uuid, 'Detail lansia']],
};

export function navigationContext(role, url) {
    const items = navigationForRole(role).flatMap((group) => group.items);
    const home = items[0];
    const path = typeof url === 'string' ? url.split(/[?#]/, 1)[0].replace(/\/$/, '') : '';
    const fallback = { title: 'Halaman', activeHref: null, breadcrumbs: home ? [{ label: 'Beranda', href: home.href }, { label: 'Halaman' }] : [{ label: 'Halaman' }] };
    for (const item of items) {
        const crumbs = item === home ? [] : [{ label: 'Beranda', href: home.href }];
        if (path === item.href) return { title: item.label, activeHref: item.href, breadcrumbs: [...crumbs, { label: item.label }] };
        const child = children[item.href]?.find(([pattern]) => new RegExp('^' + item.href + '/' + pattern + '$').test(path));
        if (child) {
            const ancestors = [...crumbs, { label: item.label, href: item.href }];
            const resident = path.match(new RegExp('^/admin/residents/(' + uuid + ')/(?:operations|initial-package|enrollments/create|stays/create|edit)$'));
            if (resident) {
                ancestors.push({ label: 'Detail lansia', href: '/admin/residents/' + resident[1] });
                if (/\/(enrollments|stays)\/create$/.test(path)) ancestors.push({ label: 'Operasional lansia', href: '/admin/residents/' + resident[1] + '/operations' });
            }
            return { title: child[1], activeHref: item.href, breadcrumbs: [...ancestors, { label: child[1] }] };
        }
    }
    return fallback;
}
