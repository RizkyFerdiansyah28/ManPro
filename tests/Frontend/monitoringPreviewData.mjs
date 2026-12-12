import { monitoringPageSizes } from '../../resources/js/utils/monitoringFilters.js';

export const uuid = (value) => `ada00000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const reference = Date.parse('2026-12-11T03:30:00Z');
export const at = (minutes) => new Date(reference + minutes * 60_000).toISOString();
export const asOf = at(0);
const caregiver = 'Perawat Demo';
const identity = 'Penghuni Demo A';
export const auth = { user: { id: uuid(1), role: 'admin', name: 'Admin Demo', home_url: '/admin' } };
const caregiverAuth = { user: { id: uuid(40), role: 'perawat', name: caregiver, home_url: '/perawat' } };

export const classes = [
    { id: uuid(11), code: 'vip', name: 'VIP / Kelas 1' },
    { id: uuid(12), code: 'class_2', name: 'Kelas 2' },
    { id: uuid(13), code: 'class_3', name: 'Kelas 3' },
];
export const cameras = [
    { id: uuid(31), name: 'Kamera Mawar', room: { id: uuid(21), code: 'VIP-01', name: 'Kamar Mawar' }, serviceClass: classes[0], active: true },
    { id: uuid(32), name: 'Kamera Melati', room: { id: uuid(22), code: 'K2-01', name: 'Kamar Melati' }, serviceClass: classes[1], active: true },
    { id: uuid(33), name: 'Kamera Anggrek', room: { id: uuid(23), code: 'K3-01', name: 'Kamar Anggrek' }, serviceClass: classes[2], active: false },
];

// Urutan terbaru dahulu. Insiden selesai berasal dari dua hari sebelum waktu simulasi.
const events = [
    { key: 1, camera: cameras[0], minute: -20, status: 'pending' },
    { key: 2, camera: cameras[1], minute: -38, category: 'walking_abnormal' },
    { key: 3, camera: cameras[0], minute: -55, category: 'walking_normal' },
    { key: 4, camera: cameras[1], minute: -76, status: 'pending' },
    { key: 5, camera: cameras[0], minute: -104, status: 'acknowledged' },
    { key: 6, camera: cameras[1], minute: -152, status: 'false_alarm' },
    { key: 7, camera: cameras[0], minute: -200, category: 'no_walking_detected' },
    { key: 8, camera: cameras[0], minute: -2880, status: 'resolved' },
];
const isOpen = ({ status }) => status === 'pending' || status === 'acknowledged';
const withIdentity = (event) => event.status === 'resolved' || event.category === 'walking_normal';
const statuses = (rows) => Object.fromEntries(['pending', 'acknowledged', 'resolved', 'false_alarm']
    .map((status) => [status, rows.filter((row) => row.status === status).length]));
const incidentId = ({ key }) => uuid(200 + key);
const incidentUrl = (event) => '/monitoring/incidents/' + incidentId(event);
const mediaUrl = ({ id }) => `/monitoring/cameras/${id}/simulation/media`;
const countByType = (rows) => ({ fall: rows.filter((row) => row.status).length, gait: rows.filter((row) => row.category).length });
const dayWib = (minutes) => at(minutes + 420).slice(0, 10);

export function pagination(rows, path, params, size = 15) {
    const page = Math.min(10000, Math.max(1, Math.trunc(Number(params.get('page'))) || 1));
    const last = Math.max(1, Math.ceil(rows.length / size));
    const url = (target) => {
        const query = new URLSearchParams(params);
        query.set('page', target);
        return path + '?' + query;
    };
    return { data: rows.slice((page - 1) * size, page * size), total: rows.length, current_page: page, last_page: last,
        prev_page_url: page > 1 ? url(page - 1) : null, next_page_url: page < last ? url(page + 1) : null };
}

function monitoringRow(event) {
    const { camera, status, category, minute } = event;
    return {
        id: uuid(100 + event.key), event_type: status ? 'fall' : 'gait', occurred_at: at(minute), received_at: at(minute + 1),
        camera: { id: camera.id, name: camera.name },
        context: { state: 'tracked', room: camera.room, service_class: camera.serviceClass },
        identity: withIdentity(event) ? { state: 'known', name: identity,
            basis: status ? 'verified_incident' : 'vip_room_single_resident' } : { state: 'unknown' },
        fall: status ? { status, is_verified: status === 'resolved', verified_at: status === 'resolved' ? at(minute + 7) : null,
            detail_url: incidentUrl(event) } : null,
        gait: category ? { category } : null,
    };
}

function incident(event, showCaregiverActions = false) {
    const { camera, status, minute } = event;
    const verified = status === 'resolved';
    const actions = { pending: ['acknowledge'], acknowledged: ['verify', 'false_alarm'] };
    return { id: incidentId(event), detail_url: incidentUrl(event), camera_name: camera.name, status,
        occurred_at: at(minute), received_at: at(minute + 1), is_verified: verified, identity_name: verified ? identity : null,
        acknowledged_at: status === 'pending' ? null : at(minute + 4), responder_name: status === 'pending' ? null : caregiver,
        verified_at: verified ? at(minute + 7) : null, verifier_name: verified ? caregiver : null,
        resolved_at: verified || status === 'false_alarm' ? at(minute + 12) : null,
        allowed_actions: showCaregiverActions ? actions[status] ?? [] : [],
        ...(showCaregiverActions ? { version: event.key.toString(16).padStart(64, '0') } : {}),
        context: { state: 'tracked', room_code: camera.room.code, room_name: camera.room.name, class_name: camera.serviceClass.name },
    };
}

const notices = [0, 3, 4, 7].map((index, position) => {
    const event = events[index];
    return { id: uuid(300 + position), message: `Dugaan jatuh memerlukan tindak lanjut di ${event.camera.room.name}.`,
        created_at: at(event.minute + 1), read_at: position < 2 ? null : at(event.minute + 3), incident: incident(event) };
});
export const notificationSummary = { unread_count: notices.filter((notice) => !notice.read_at).length,
    pending_count: statuses(events).pending, as_of: asOf };

export function simulation(camera) {
    return { id: camera.id, class_name: camera.serviceClass.name, simulation: {
        kind: 'simulation_mp4', name: camera.name, room: camera.room, status: camera.active ? 'active' : 'inactive',
        as_of: asOf, started_at: camera.active ? at(-4320) : null, media_path: camera.active ? mediaUrl(camera) : null,
    } };
}
export const previewMediaPaths = new Set(cameras.filter((camera) => camera.active).map(mediaUrl));

function matchesSearch(camera, search = '') {
    const term = search.trim().toLowerCase();
    return [camera.name, camera.room.code, camera.room.name].some((label) => label.toLowerCase().includes(term));
}

function filteredEvents(filters) {
    const minutes = { '24h': 1440, '7d': 10080, '30d': 43200 };
    return events.filter((event) => {
        const { camera, status, category, minute } = event;
        const day = dayWib(minute);
        return matchesSearch(camera, filters.search)
            && (!filters.camera_id || camera.id === filters.camera_id)
            && (!filters.room_id || camera.room.id === filters.room_id)
            && (!filters.class_code || camera.serviceClass.code === filters.class_code)
            && (!filters.range || (filters.range === 'custom'
                ? filters.date_from <= day && day <= filters.date_to : -minute <= minutes[filters.range]))
            && (!filters.status || filters.status === status)
            && (!filters.event_type || filters.event_type === (status ? 'fall' : 'gait'))
            && (!filters.fall_status || filters.fall_status === status)
            && (!filters.gait_category || filters.gait_category === category)
            && (!filters.verification || (filters.verification === 'verified') === (status === 'resolved'))
            && (!filters.identity || (filters.identity === 'known') === withIdentity(event))
            && (!filters.location || filters.location === 'tracked');
    });
}

const countCameras = { registered: cameras.length, active: cameras.filter(({ active }) => active).length,
    inactive: cameras.filter(({ active }) => !active).length };

export function previewIncidentCandidates(path, params) {
    const event = events.find((row) => row.status === 'acknowledged' && path === incidentUrl(row) + '/resident-options');
    if (!event) return null;
    const term = (params.get('search') ?? '').trim().toLowerCase();
    const data = event.camera.id === cameras[0].id && identity.toLowerCase().includes(term) ? [{ id: uuid(51), name: identity }] : [];
    return { data: pagination(data, path, params).data, has_more: false };
}

export function previewPage(path, params, version, role = 'admin') {
    const caregiverMode = role === 'perawat';
    const cctv = '/' + role + '/monitoring/cctv';
    const requestedSize = Number(params.get('per_page'));
    const perPage = monitoringPageSizes.includes(requestedSize) ? requestedSize : 15;
    const filters = Object.fromEntries([...params].filter(([key, value]) => key !== 'page' && key !== 'tampilan' && value));
    const page = (component, props) => ({ component, props: { auth: caregiverMode ? caregiverAuth : auth, flash: {}, errors: {}, as_of: asOf, ...props },
        url: path + (params.size ? '?' + params : ''), version });
    switch (path) {
    case '/admin':
        return page('Admin/Dashboard', { finance: null, operations: {
            residents: { active: 6, vip: 1, class_2: 3, class_3: 2, no_enrollment: 0, needs_review: 0, awaiting_room: 1 },
            rooms: { active: 3, capacity: 9, occupied: 5, remaining: 4 },
            cameras: { active: countCameras.active, inactive: countCameras.inactive, awaiting_review: 1 },
        } });
    case '/admin/monitoring':
    case '/perawat': {
        filters.range ??= '24h';
        const recent = filteredEvents(filters);
        const counts = countByType(recent);
        const { pending, acknowledged } = statuses(events);
        return page(caregiverMode ? 'Caregiver/Monitoring/Dashboard' : 'Admin/Monitoring/Dashboard', { filters, cameras: countCameras, open_incidents: { pending, acknowledged },
            stats: { ...statuses(recent), fall_detections: counts.fall, gait_observations: counts.gait, verified: statuses(recent).resolved },
            preview_limit: 30, recent: recent.map(monitoringRow), pending_preview: events.filter(({ status }) => status === 'pending').reverse().map(monitoringRow) });
    }
    case cctv: {
        const visible = cameras.filter((camera) => matchesSearch(camera, filters.search)
            && (!filters.class_id || filters.class_id === camera.serviceClass.id)
            && (!filters.room_id || filters.room_id === camera.room.id)
            && (!filters.status || filters.status === (camera.active ? 'active' : 'inactive')));
        return page('Monitoring/Cctv', { path, filters, classes, rooms: cameras.map(({ room }) => room),
            cameras: pagination(visible.map(simulation), path, params, 6),
            summary: { total: countCameras.registered, active: countCameras.active, inactive: countCameras.inactive } });
    }
    case '/monitoring/records': {
        filters.range ??= '24h';
        const rows = filteredEvents(filters);
        return page('Monitoring/Records', { filters, classes, summary: countByType(rows),
            records: { ...pagination(rows.map(monitoringRow), path, params, perPage), per_page: perPage } });
    }
    case '/monitoring/open-incidents': {
        const rows = filteredEvents(filters).filter(isOpen).reverse();
        const { pending, acknowledged } = statuses(rows);
        return page('Monitoring/OpenIncidents', { filters, classes, summary: { pending, acknowledged },
            records: { ...pagination(rows.map(monitoringRow), path, params, perPage), per_page: perPage } });
    }
    case '/monitoring/incidents': {
        const rows = filteredEvents(filters).filter(({ status }) => status);
        const { resolved, false_alarm } = statuses(rows);
        return page('Monitoring/Incidents/Index', { filters: { status: filters.status ?? '', per_page: perPage },
            summary: { open: rows.filter(isOpen).length, resolved, false_alarm },
            records: { ...pagination(rows.map(incident), path, params, perPage), per_page: perPage } });
    }
    case '/notifications': {
        const state = filters.state ?? 'all';
        const notificationSize = [15, 30, 50].includes(requestedSize) ? requestedSize : 15;
        const rows = notices.filter(({ read_at }) => state === 'all' || (state === 'read') === Boolean(read_at));
        return page('Notifications/Index', { filters: { state, per_page: notificationSize },
            records: pagination(rows, path, params, notificationSize) });
    }
    default: {
        const camera = cameras.find(({ id }) => path === cctv + '/' + id);
        if (camera) {
            const cameraEvents = events.filter((event) => event.camera.id === camera.id).map((event) => {
                const day = dayWib(event.minute);
                return { id: uuid(100 + event.key), type: event.status ? 'fall' : 'gait', occurred_at: at(event.minute),
                    incident_status: event.status ?? null, gait_category: event.category ?? null, has_incident: Boolean(event.status),
                    detail_url: event.status ? incidentUrl(event) : '/monitoring/records?' + new URLSearchParams({
                        camera_id: camera.id, range: 'custom', date_from: day, date_to: day, event_type: 'gait',
                    }) };
            });
            return page('Monitoring/CctvShow', { path, listPath: cctv, snapshot: { camera: simulation(camera), events: cameraEvents } });
        }
        const event = events.find((row) => row.status && incidentUrl(row) === path);
        if (!event) return null;
        const journal = event.status === 'resolved' ? [
            { action: 'acknowledge', from_status: 'pending', to_status: 'acknowledged', minute: 4, notes: 'Petugas demo menerima laporan.' },
            { action: 'verify', from_status: 'acknowledged', to_status: 'acknowledged', minute: 7, notes: 'Identitas diperiksa dalam simulasi.' },
            { action: 'resolve', from_status: 'acknowledged', to_status: 'resolved', minute: 12, notes: 'Skenario penanganan demo selesai.' },
        ].map(({ minute, ...entry }, index) => ({ ...entry, id: uuid(400 + index), sequence: index + 1,
            actor_name: caregiver, acted_at: at(event.minute + minute), identity_name: identity })) : [];
        return page('Monitoring/Incidents/Show', { incident: incident(event, caregiverMode), actions: pagination(journal, path, params) });
    }
    }
}
