import { asOf, cameras, pagination, simulation, uuid } from './monitoringPreviewData.mjs';
import { residents, residentOperations, serviceClasses } from './managementPreviewData.mjs';
import { familyBillingPreview, packageFor } from './billingPreviewData.mjs';

export const familyAuth = { user: { id: uuid(45), name: 'Keluarga Demo', role: 'keluarga', home_url: '/keluarga' } };
const paymentContext = { version: 1, actor_id: familyAuth.user.id, role: 'keluarga',
    session_context: 'd'.repeat(64), audience_context: 'e'.repeat(64), hold_key: 'f'.repeat(64) };
const residentsPath = '/keluarga/residents';
const cctvPath = '/keluarga/monitoring/cctv';
const vip = residents[0];
const camera = cameras[0];
const cameraMediaPath = `${residentsPath}/${vip.id}/camera/${camera.id}/media`;
export const familyMediaPaths = new Set([cameraMediaPath]);
const access = { status: 'allowed', reason: 'Simulasi CCTV tersedia.' };
const vipCamera = { ...simulation(camera).simulation, media_path: cameraMediaPath };

const familyResidents = residents.slice(0, 4).map((resident, index) => {
    const { id, name, birth_date, age } = resident;
    const serviceClass = serviceClasses[index];
    const operations = residentOperations(resident);
    const enrollment = serviceClass ? { started_at: operations.enrollment.started_at, monthly_price: serviceClass.monthly_price, service_class: serviceClass } : null;
    const state = ['staying', 'enrollment_only', 'enrollment_only', 'none'][index];
    const stay = index === 0 ? { room_code: camera.room.code, room_name: camera.room.name, started_at: operations.stay.started_at } : null;
    const catalog = serviceClass?.approved_benefits ?? null;
    const benefits = Object.fromEntries(['instant_verified_emergency', 'verified_incident_summary', 'monthly_gait_report', 'weekly_gait_report', 'daily_gait_report', 'family_live_cctv']
        .map((key) => [key, catalog?.[key] === true ? access
            : catalog?.[key] === false ? { status: 'not_in_class', reason: 'Manfaat ini tidak termasuk paket layanan.' }
                : { status: 'unavailable', reason: 'Belum ada enrollment yang berlaku.' }]));
    return { id, name, birth_date, age, is_active: index !== 3,
        service: { state, enrollment, stay, catalog_benefits: catalog },
        entitlement: { as_of: asOf, benefits }, initial_package: index === 0 ? packageFor(resident) : null,
        camera: index === 0 ? vipCamera : null };
});

function summary(rows) {
    return { residents: rows.length, active_residents: rows.filter((item) => item.is_active).length,
        staying: rows.filter(({ service }) => service.state === 'staying').length,
        enrolled: rows.filter(({ service }) => Boolean(service.enrollment)).length, needs_review: 0 };
}

export function familyPreview(path, params) {
    const page = (name, props) => ({ component: `Family/${name}`, props: { as_of: asOf, ...props } });
    if (path === '/keluarga') {
        return page('Dashboard', { summary: summary(familyResidents), residents: pagination(familyResidents, path, params, 3) });
    }
    if (path === residentsPath) {
        const search = (params.get('search') ?? '').trim();
        const status = ['active', 'inactive'].includes(params.get('status')) ? params.get('status') : '';
        const requestedSize = Number(params.get('per_page'));
        const per_page = [5, 10, 15, 20, 25].includes(requestedSize) ? requestedSize : 15;
        const rows = familyResidents.filter((resident) => resident.name.toLowerCase().includes(search.toLowerCase())
            && (!status || resident.is_active === (status === 'active')));
        return page('Residents/Index', { residents: pagination(rows, path, params, per_page), summary: summary(rows), filters: { search, status, per_page } });
    }
    if (path === cctvPath) {
        const residents = familyResidents.map(({ id, name }) => ({ id, name }));
        const selected = familyResidents.find(({ id }) => id === (params.get('resident_id') ?? vip.id));
        if (!selected) return null;
        return page('Cctv', { residents, snapshot: {
            resident: { id: selected.id, name: selected.name, class_name: selected.service.enrollment?.service_class.name ?? null },
            access: selected.entitlement.benefits.family_live_cctv, camera: selected.camera,
        } });
    }
    if (path === `${residentsPath}/${vip.id}/camera`) return { json: { as_of: asOf, access, camera: vipCamera } };
    const mode = { '/keluarga/notifikasi': 'notifications', '/keluarga/insiden': 'incidents', '/keluarga/laporan-gait': 'gait' }[path];
    if (mode) {
        const selected = familyResidents.find(({ id }) => id === (params.get('resident_id') ?? vip.id));
        if (!selected) return null;
        const base = { mode, residents: familyResidents.map(({ id, name }) => ({ id, name })),
            selected: { id: selected.id, name: selected.name, class_name: selected.service.enrollment?.service_class.name } };
        if (mode === 'gait') {
            const requested = params.get('period');
            const period = ['daily', 'weekly', 'monthly'].includes(requested) ? requested : selected.id === vip.id ? 'daily' : 'monthly';
            const access = selected.entitlement.benefits[`${period}_gait_report`];
            const today = '2026-12-11';
            const requestedDate = params.get('date');
            const date = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate ?? '') && requestedDate <= today && Number.isFinite(Date.parse(requestedDate)) ? requestedDate : today;
            const start = new Date(date + 'T00:00:00Z');
            if (period === 'weekly') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
            if (period === 'monthly') start.setUTCDate(1);
            const end = new Date(start);
            if (period === 'weekly') end.setUTCDate(end.getUTCDate() + 6);
            if (period === 'monthly') end.setUTCMonth(end.getUTCMonth() + 1, 0);
            return page('Monitoring', { ...base, access, period, date, today, from: start.toISOString().slice(0, 10), until: end.toISOString().slice(0, 10),
                counts: selected.id === vip.id && date === today ? [{ category: 'walking_normal', total: 3 }, { category: 'walking_abnormal', total: 1 }] : [] });
        }
        const access = selected.entitlement.benefits[mode === 'notifications' ? 'instant_verified_emergency' : 'verified_incident_summary'];
        const rows = selected.id === vip.id ? [{ id: uuid(208), status: 'resolved', occurred_at: '2026-12-09T03:30:00Z', verified_at: '2026-12-09T03:37:00Z' }] : [];
        return page('Monitoring', { ...base, access, records: access.status === 'allowed' ? pagination(rows, path, params, 10) : null });
    }
    const resident = familyResidents.find(({ id }) => path === `${residentsPath}/${id}`);
    if (resident) return page('Residents/Show', { resident });
    return familyBillingPreview(path, params, familyResidents, paymentContext);
}
