import { auth, cameras, classes, pagination, simulation, uuid } from './monitoringPreviewData.mjs';

const account = (key, name, role, is_active = true) => ({
    id: key === 1 ? auth.user.id : uuid(key), name, role, is_active, email: `${role}.${key}@demo.example.test`,
    can: { updateStatus: role !== 'admin', resetPassword: role !== 'admin' },
});
const families = [account(41, 'Keluarga Demo Mawar', 'keluarga'), account(42, 'Keluarga Demo Melati', 'keluarga'), account(43, 'Keluarga Demo Anggrek', 'keluarga')];
const accounts = [account(1, auth.user.name, 'admin'), account(40, 'Perawat Demo', 'perawat'), ...families, account(44, 'Keluarga Demo Cadangan', 'keluarga', false)];
export const serviceClasses = classes.map((item, index) => {
    const benefits = { room_type: index === 0 ? 'private' : 'shared', instant_verified_emergency: true,
        verified_incident_summary: true, monthly_gait_report: true, weekly_gait_report: index !== 2,
        daily_gait_report: index === 0, family_live_cctv: index === 0 };
    return { ...item, ...benefits, approved_benefits: benefits, staff_ai_monitoring: true, is_canonical: true,
        monthly_price: ['1500000.00', '950000.00', '650000.00'][index], is_active: true,
        rooms_count: [1, 2, 1][index], active_rooms_count: [1, 2, 1][index], cameras_count: 1,
        active_stays_count: [1, 3, 1][index], active_enrollments_count: [1, 3, 2][index] };
});
const rooms = [
    ...cameras.map(({ room }, index) => ({ ...room, capacity: [1, 4, 4][index], active_occupancy: [1, 3, 1][index],
        is_active: true, has_stay_history: true, has_camera: true, service_class: serviceClasses[index] })),
    { id: uuid(24), code: 'K2-02', name: 'Kamar Kenanga', capacity: 2, active_occupancy: 0, is_active: true,
        has_stay_history: false, has_camera: false, service_class: serviceClasses[1] },
];
export const roomSummary = { active: rooms.length, occupied: rooms.reduce((n, room) => n + room.active_occupancy, 0),
    capacity: rooms.reduce((n, room) => n + room.capacity, 0), vip: rooms.filter(({ service_class }) => service_class.code === 'vip').length };
const cameraRows = cameras.map((item, index) => ({
    id: item.id, name: item.name, room: rooms[index], is_active: item.active, is_archived: false,
    source_type: index === 2 ? 'webcam' : 'uploaded_video', has_source_reference: index !== 2,
    detections_count: [5, 3, 0][index], has_operating_history: index !== 2, version: 'a'.repeat(64),
    deletion_block_reason: index === 2 ? null : 'Riwayat kamera perlu dipertahankan.',
}));
const archivedCamera = {
    ...cameraRows[0], id: uuid(34), name: 'Kamera Mawar Lama', is_active: false, is_archived: true,
    archived_at: '2026-11-17T03:00:00Z', detections_count: 2,
};
const previewMedia = (id) => `/admin/cameras/${id}/simulation/preview`;
export const adminCameraMediaPaths = new Set(cameraRows.filter(({ is_active }) => is_active).map(({ id }) => previewMedia(id)));
export const residents = [
    { key: 51, name: 'Penghuni Demo A', birth_date: '1951-02-06', age: 75, family: families[0], room: rooms[0] },
    { key: 52, name: 'Penghuni Demo B', birth_date: '1947-11-18', age: 79, family: families[1], room: rooms[1] },
    { key: 53, name: 'Penghuni Demo C', birth_date: '1954-03-13', age: 72, family: families[1], room: rooms[1] },
    { key: 54, name: 'Penghuni Demo D', birth_date: '1955-04-20', age: 71, family: families[1], room: rooms[1] },
    { key: 55, name: 'Penghuni Demo E', birth_date: '1944-08-21', age: 82, family: families[2], room: rooms[2] },
    { key: 56, name: 'Penghuni Demo F', birth_date: '1950-06-15', age: 76, family: families[2], waiting: true },
    { key: 57, name: 'Penghuni Demo G', birth_date: '1958-09-09', age: 68, family: families[0], is_active: false },
    { key: 58, name: 'Penghuni Demo H', birth_date: '1953-01-27', age: 73, family: families[0], onboarding: true },
    { key: 59, name: 'Penghuni Demo I', birth_date: '1956-09-11', age: 70, family: families[2], onboarding: true },
].map((row) => ({ is_active: true, ...row, id: uuid(row.key), current_room_name: row.room?.name ?? null }));

const started = '2026-11-18T02:00:00Z';
const contains = (query, ...values) => values.some((value) => value.toLowerCase().includes(query));
const statusMatches = (status, row) => !status || row.is_active === (status === 'active');

export function residentOperations(resident) {
    const serviceClass = resident.room?.service_class ?? (resident.waiting ? serviceClasses[2] : null);
    return { enrollment: serviceClass ? { id: uuid(500 + resident.key), started_at: started, ended_at: null,
        monthly_price: serviceClass.monthly_price, service_class: serviceClass } : null,
    stay: resident.room ? { id: uuid(600 + resident.key), room: resident.room, started_at: '2026-11-19T02:00:00Z', ended_at: null } : null };
}

export function managementPreview(path, params, packageFor) {
    const page = (name, props = {}) => ({ component: 'Admin/' + name, props });
    const filters = Object.fromEntries(params);
    const query = (filters.search ?? '').trim().toLowerCase();
    const paginate = (rows) => pagination(rows, path, params);
    const roleCounts = Object.fromEntries(['admin', 'perawat', 'keluarga'].map((role) => [role, accounts.filter((item) => item.role === role).length]));
    const residentCounts = { total: residents.length, active: residents.filter(({ is_active }) => is_active).length,
        inactive: residents.filter(({ is_active }) => !is_active).length };
    switch (path) {
    case '/admin/accounts':
        return page('Accounts/Index', { accounts: paginate(accounts.filter((item) => statusMatches(filters.status, item)
            && (!filters.role || filters.role === item.role) && contains(query, item.name, item.email))), filters, roleCounts });
    case '/admin/accounts/create': return page('Accounts/Create');
    case '/admin/family-options': return { json: paginate(families.filter((item) => contains(query, item.name, item.email))) };
    case '/admin/residents':
        return page('Residents/Index', { residents: paginate(residents.filter((item) => statusMatches(filters.status, item)
            && contains(query, item.name, item.family.name))), filters, residentCounts });
    case '/admin/residents/create':
        return page('Residents/Create', { initialFamily: families.find(({ id }) => filters.family_id === id) ?? null });
    case '/admin/service-classes': return page('ServiceClasses/Index', { classes: serviceClasses });
    case '/admin/rooms':
        return page('Rooms/Index', { rooms: paginate(rooms.filter((item) => contains(query, item.code, item.name) && statusMatches(filters.status, item)
            && (!filters.service_class_id || item.service_class.id === filters.service_class_id))), filters, classes: serviceClasses, roomSummary });
    case '/admin/rooms/create': return page('Rooms/Create', { classes: serviceClasses });
    case '/admin/cameras':
        return page('Cameras/Index', { cameras: paginate((filters.status === 'archived' ? [archivedCamera]
            : filters.status === 'all' ? [...cameraRows, archivedCamera] : cameraRows).filter((item) => contains(query, item.name, item.room.code, item.room.name)
            && (!filters.room_id || item.room.id === filters.room_id)
            && (!['active', 'inactive'].includes(filters.status) || statusMatches(filters.status, item)))),
        filters, cameraSummary: { total: cameraRows.length, active: cameraRows.filter(({ is_active }) => is_active).length, rooms: cameraRows.length } });
    case '/admin/cameras/create': return page('Cameras/Create');
    case '/admin/camera-room-options':
        return { json: paginate(rooms.filter((item) => !item.has_camera && item.is_active && contains(query, item.name, item.code))
            .map((item) => ({ ...item, class_name: item.service_class.name }))) };
    }

    const [, admin, directory, id, action = '', child = '', ...rest] = path.split('/');
    if (admin !== 'admin' || !id || rest.length || (child && !['enrollments', 'stays'].includes(action))) return null;
    if (directory === 'accounts' && action === 'password') {
        const selected = accounts.find((item) => item.id === id && item.can.resetPassword);
        return selected ? page('Accounts/ResetPassword', { account: selected }) : null;
    }
    if (directory === 'service-classes' && ['', 'edit'].includes(action)) {
        const serviceClass = serviceClasses.find((item) => item.id === id);
        return serviceClass ? page(action === 'edit' ? 'ServiceClasses/Edit' : 'ServiceClasses/Show', { serviceClass }) : null;
    }
    if (directory === 'rooms' && ['', 'edit'].includes(action)) {
        const room = rooms.find((item) => item.id === id);
        return room ? page(action === 'edit' ? 'Rooms/Edit' : 'Rooms/Show', { room, classes: serviceClasses }) : null;
    }
    if (directory === 'cameras' && ['', 'edit'].includes(action)) {
        const camera = [...cameraRows, archivedCamera].find((item) => item.id === id);
        const source = cameras.find((item) => item.id === id);
        if (!camera || (camera.is_archived && action === 'edit')) return null;
        const sourcePreview = source ? simulation(source).simulation : null;
        return page(action === 'edit' ? 'Cameras/Edit' : 'Cameras/Show', { camera,
            simulation: sourcePreview ? { ...sourcePreview, media_path: camera.is_active ? previewMedia(id) : null } : null });
    }
    if (directory !== 'residents') return null;
    const resident = residents.find((item) => item.id === id);
    if (!resident) return null;
    const operations = residentOperations(resident);
    const initialPackage = packageFor(resident);
    const initialPackageRequired = Boolean(resident.onboarding);
    const residentProps = { resident, operations, initialPackage, initialPackageRequired };
    switch (action) {
    case '': return page('Residents/Show', residentProps);
    case 'edit': return page('Residents/Edit', { resident, currentRoomName: resident.current_room_name });
    case 'operations':
        return page('Operations/Index', { ...residentProps, stays: paginate(operations.stay ? [operations.stay] : []),
            enrollments: paginate(operations.enrollment ? [operations.enrollment] : []) });
    case 'initial-package': {
        if (filters.view === 'saved') {
            if (!initialPackage) return null;
            const serviceState = !operations.enrollment ? 'none' : operations.stay ? 'staying' : 'enrollment_only';
            return page('Operations/InitialPackage', { resident, savedPackage: initialPackage, serviceState });
        }
        const selected = serviceClasses.find((item) => item.id === filters.service_class_id) ?? serviceClasses[0];
        const date = /^2026-12-(1[1-9]|2\d|3[01])$/.test(filters.planned_start_on ?? '') ? filters.planned_start_on : '2026-12-11';
        const ending = new Date(`${date}T00:00:00Z`);
        ending.setUTCMonth(ending.getUTCMonth() + 1);
        ending.setUTCDate(ending.getUTCDate() - 1);
        return page('Operations/InitialPackage', { resident, classes: serviceClasses, minimumStartDate: '2026-12-11',
            selection: { service_class_id: selected.id, planned_start_on: date },
            firstInvoicePreview: { amount: selected.monthly_price, period_ends_on: ending.toISOString().slice(0, 10),
                due_date: '2026-12-18', grace_period_ends_on: '2026-12-21', policy_version: 'wib-anniversary-full-v2' } });
    }
    case 'enrollments':
        return child === 'create' ? page('Operations/CreateEnrollment', { ...residentProps, classes: serviceClasses }) : null;
    case 'stays':
        return child === 'create' ? page('Operations/StartStay', { ...residentProps, filters: { search: query }, rooms: paginate(rooms
            .filter((item) => item.service_class.id === operations.enrollment?.service_class.id && contains(query, item.code, item.name))
            .map((item) => ({ ...item, occupancy: item.active_occupancy, available: item.capacity - item.active_occupancy, eligible_capacity: true }))) }) : null;
    default: return null;
    }
}
