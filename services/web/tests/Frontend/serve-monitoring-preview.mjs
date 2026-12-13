import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { asOf, auth, notificationSummary, previewIncidentCandidates, previewMediaPaths, previewPage } from './monitoringPreviewData.mjs';
import { adminCameraMediaPaths, managementPreview, residentOperations, residents, roomSummary } from './managementPreviewData.mjs';
import { billingPreview, packageFor, previewFinance } from './billingPreviewData.mjs';
import { familyAuth, familyMediaPaths, familyPreview } from './familyPreviewData.mjs';

const origin = 'http://127.0.0.1:4177';
const previewRoleCookie = 'silansia_preview_role_4177';
const build = new URL('../../public/build/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', build), 'utf8'));
const files = Object.values(manifest).map(({ file }) => file).filter((file) => /^assets\/[\w.-]+$/.test(file));
const assets = new Set(files.map((file) => '/build/' + file));
const cssFiles = [files.find((file) => /^assets\/fonts-.*\.css$/.test(file)), manifest['resources/css/app.css'].file].filter(Boolean);
const version = manifest['resources/js/app.jsx'].file;
const media = await readFile(new URL('../Fixtures/cctv-simulation.mp4', import.meta.url));
const mediaTypes = {
    '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

function send(req, res, status, type, content, headers = {}) {
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(content), ...headers });
    res.end(req.method === 'HEAD' ? undefined : content);
}

function serveMedia(req, res) {
    const headers = { 'Accept-Ranges': 'bytes' };
    const { range } = req.headers;
    if (!range) return send(req, res, 200, 'video/mp4', media, headers);

    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = match?.[1] ? Number(match[1]) : Math.max(0, media.length - Number(match?.[2]));
    const end = match?.[1] && match[2] ? Math.min(Number(match[2]), media.length - 1) : media.length - 1;
    if (!match || (!match[1] && !match[2]) || start > end || start >= media.length) {
        return send(req, res, 416, 'text/plain', '', { ...headers, 'Content-Range': `bytes */${media.length}` });
    }
    send(req, res, 206, 'video/mp4', media.subarray(start, end + 1), { ...headers, 'Content-Range': `bytes ${start}-${end}/${media.length}` });
}

function html(page) {
    const data = JSON.stringify(page).replaceAll('<', '\\u003c');
    const previews = [['admin', 'Admin'], ['perawat', 'Perawat'], ['keluarga', 'Keluarga']];
    const switchPreview = previews.filter(([role]) => role !== page.props.auth.user.role)
        .map(([role, label]) => `<a href="/${role}">${label}</a>`).join(' · ');
    return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        ${cssFiles.map((file) => `<link rel="stylesheet" href="/build/${file}">`).join('')}
        </head><body><div style="padding:.35rem 1rem;background:#405b53;color:white;font:600 .75rem system-ui;text-align:center">Pratinjau SILANSIA · Data sintetis · ${switchPreview}</div>
        <script data-page="app" type="application/json">${data}</script><div id="app"></div>
        <script type="module" src="/build/${version}"></script></body></html>`;
}

const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'");
    if (req.headers.host !== new URL(origin).host) return send(req, res, 403, 'text/plain', 'Pratinjau hanya tersedia melalui alamat loopback yang ditampilkan.');
    if (!['GET', 'HEAD'].includes(req.method)) return send(req, res, 405, 'text/plain', 'Pratinjau hanya baca.', { Allow: 'GET, HEAD' });

    try {
        const { pathname, searchParams } = new URL(req.url, origin);
        if (pathname === '/') return send(req, res, 302, 'text/plain', '', { Location: '/admin' });
        const entryRole = /^\/(admin|perawat|keluarga)(?:\/|$)/u.exec(pathname)?.[1];
        const savedRole = (req.headers.cookie ?? '').split(';').map((cookie) => cookie.trim())
            .find((cookie) => cookie.startsWith(`${previewRoleCookie}=`))?.slice(previewRoleCookie.length + 1);
        const role = entryRole ?? (['admin', 'perawat', 'keluarga'].includes(savedRole) ? savedRole : 'admin');
        if (role !== 'keluarga' && pathname === '/notifications/summary') return send(req, res, 200, 'application/json', JSON.stringify(notificationSummary));
        if (role === 'perawat') {
            const candidates = previewIncidentCandidates(pathname, searchParams);
            if (candidates) return send(req, res, 200, 'application/json', JSON.stringify(candidates));
        }
        const mediaAllowed = role === 'keluarga' ? familyMediaPaths.has(pathname)
            : previewMediaPaths.has(pathname) || adminCameraMediaPaths.has(pathname);
        if (mediaAllowed) return serveMedia(req, res);
        if (assets.has(pathname)) {
            const type = mediaTypes[extname(pathname)];
            if (type) return send(req, res, 200, type, await readFile(new URL(pathname.slice('/build/'.length), build)));
        }

        const preview = role === 'keluarga' ? familyPreview(pathname, searchParams)
            : role === 'admin' ? managementPreview(pathname, searchParams, packageFor) ?? billingPreview(pathname, searchParams) : null;
        if (preview?.json) return send(req, res, 200, 'application/json', JSON.stringify(preview.json));
        if (preview?.png) return send(req, res, 200, 'image/png', preview.png);
        const page = preview ? {
            component: preview.component, props: { auth: role === 'keluarga' ? familyAuth : auth, flash: {}, errors: {}, as_of: asOf, ...preview.props },
            version, url: pathname + (searchParams.size ? '?' + searchParams : ''),
        } : role === 'keluarga' ? null : previewPage(pathname, searchParams, version, role);
        if (!page) return send(req, res, 404, 'text/plain; charset=utf-8', 'Halaman ini di luar cakupan pratinjau SILANSIA.');
        if (entryRole) res.setHeader('Set-Cookie', `${previewRoleCookie}=${role}; Path=/; HttpOnly; SameSite=Strict`);
        if (pathname === '/admin') {
            const active = residents.filter(({ is_active }) => is_active);
            const noEnrollment = active.filter((resident) => !residentOperations(resident).enrollment).length;
            page.props.operations.residents = { ...page.props.operations.residents, active: active.length, no_enrollment: noEnrollment };
            page.props.operations.rooms = { ...roomSummary, remaining: roomSummary.capacity - roomSummary.occupied };
            page.props.finance = previewFinance;
        }
        const inertia = req.headers['x-inertia'] === 'true';
        const json = req.headers.accept?.startsWith('application/json');
        if (inertia || json) {
            const data = inertia ? page : page.props.snapshot ?? page.props;
            return send(req, res, 200, 'application/json', JSON.stringify(data), inertia ? { 'X-Inertia': 'true', Vary: 'X-Inertia' } : {});
        }
        return send(req, res, 200, 'text/html; charset=utf-8', html(page));
    } catch {
        if (!res.headersSent) return send(req, res, 500, 'text/plain; charset=utf-8', 'Pratinjau belum dapat dimuat. Periksa hasil build Vite.');
        res.end();
    }
});

server.listen(4177, '127.0.0.1', () => console.log(`Pratinjau sintetis · ${origin}/admin · ${origin}/perawat · ${origin}/keluarga`));
