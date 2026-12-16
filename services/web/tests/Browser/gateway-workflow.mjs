import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { resolve, basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [mode, runtime] = process.argv.slice(2);
const root = realpathSync(runtime);
const web = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = name => JSON.parse(readFileSync(join(root, name), 'utf8'));
const checks = {};
let step = 'admission';
const check = (condition) => assert.ok(condition);
const record = async (name, fn) => {
    step = name;
    try {
        checks[name] = await fn() ?? true;
    } catch (error) {
        checks[name] = { failed: true, type: error.name,
            ...(typeof error.actual === 'number' ? { actual: error.actual } : {}),
            ...(typeof error.expected === 'number' ? { expected: error.expected } : {}) };
    }
};
const passed = () => Object.values(checks).every(result => !result?.failed);

async function build() {
    const out = join(root, 'public/build');
    check(!existsSync(out));
    const [{ build: vite }, { default: react }, { default: tailwind }] = await Promise.all([
        import('vite'), import('@vitejs/plugin-react'), import('@tailwindcss/vite'),
    ]);
    await vite({
        root: web, configFile: false, envFile: false, publicDir: false, cacheDir: join(root, 'vite-cache'),
        logLevel: 'silent', base: '/build/', plugins: [react(), tailwind()],
        build: { outDir: out, manifest: 'manifest.json', sourcemap: false, emptyOutDir: false,
            rollupOptions: { input: ['resources/css/app.css', 'resources/js/app.jsx'].map(file => join(web, file)) } },
    });
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
    check(manifest['resources/js/app.jsx'] && manifest['resources/css/app.css']);
    return { passed: true, assets: readdirSync(join(out, 'assets')).length };
}

async function run() {
    const { chromium } = await import('playwright');
    const { expect } = await import('@playwright/test');
    const fixture = read(mode.startsWith('ai8e-') ? mode + '.json' : mode === 'ready' ? 'gateway-browser-ready.json' : 'gateway-browser.json');
    const login = read('gateway-login.json');
    check(/^http:\/\/127\.0\.0\.1:[0-9]{4,5}$/.test(fixture.origin));
    step = 'chrome_launch';
    const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
    const view = { width: 1440, height: 992 };
    const screenshots = join(root, 'browser-evidence');
    mkdirSync(screenshots, { recursive: true });
    const snap = (page, label) => page.screenshot({ path: join(screenshots, label + '.png'), animations: 'disabled' });
    const end = new Map();
    const incident = id => '/monitoring/incidents/' + id;
    const monitor = (mode, id = fixture.residents.primary) => '/keluarga/' + mode + '?resident_id=' + id;
    const familyMedia = '/keluarga/residents/' + fixture.residents.primary + '/camera/' + fixture.camera + '/media';
    const staffMedia = '/monitoring/cameras/' + fixture.camera + '/simulation/media';
    const readPage = async (page, url, expected = 200) => {
        const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
        assert.equal(response.status(), expected);
    };
    const params = async page => page.evaluate((markup) => {
        const element = new DOMParser().parseFromString(markup, 'text/html').querySelector('script[data-page], [data-page]');
        if (!element) return null;
        return JSON.parse(element.matches('script') ? element.textContent : element.getAttribute('data-page')).props;
    }, await (await page.request.get(page.url())).text());
    const status = async (page, path, expected) => {
        const response = await page.request.get(path, { maxRedirects: 0 });
        assert.equal(response.status(), expected);
        return expected;
    };
    const open = async (role, viewport = view) => {
        const loginStep = 'login_' + role;
        step = loginStep + '_context';
        const context = await browser.newContext({ baseURL: fixture.origin, viewport, serviceWorkers: 'block',
            reducedMotion: 'reduce' });
        await context.route('**/*', request => new URL(request.request().url()).origin === fixture.origin ? request.continue() : request.abort());
        const page = await context.newPage();
        page.setDefaultTimeout(7000);
        const facts = { assets: {}, post: null, pageErrors: [] };
        checks[loginStep] = facts;
        page.on('response', response => {
            const path = new URL(response.url()).pathname;
            if (path.startsWith('/build/assets/')) facts.assets[basename(path)] = response.status();
            if (path === '/login' && response.request().method() === 'POST') facts.post = response.status();
        });
        page.on('pageerror', error => facts.pageErrors.push(error.name));
        step = loginStep + '_navigate';
        await readPage(page, '/login');
        step = loginStep + '_form';
        await page.locator('form input#email').fill(login[role].email);
        await page.locator('#password').fill(login[role].password);
        step = loginStep + '_submit';
        await page.getByRole('button', { name: 'Masuk', exact: true }).click();
        step = loginStep + '_redirect';
        await page.waitForURL(url => url.pathname.replace(/\/$/, '') === '/' + (role === 'other' ? 'keluarga' : role), { timeout: 8000 });
        return page;
    };
    const post = async (page, path, body, csrf = true) => {
        const cookies = await page.context().cookies();
        const token = cookies.find(cookie => cookie.name === 'XSRF-TOKEN')?.value;
        return page.request.post(path, { maxRedirects: 0, data: body,
            headers: { Accept: 'application/json', ...(csrf && token ? { 'X-XSRF-TOKEN': decodeURIComponent(token) } : {}) } });
    };
    const action = async (page, id, name, onSubmit) => {
        const choice = page.locator('select[name="action-choice"]');
        await choice.selectOption(name);
        if (onSubmit) await onSubmit();
        if (name !== 'acknowledge') await page.locator('textarea[name="notes"]').fill('Catatan sintetis pengujian AI.');
        await page.locator('input[name="confirm"]').check();
        const target = incident(id) + '/' + name.replace('_', '-');
        const response = page.waitForResponse(result => new URL(result.url()).pathname === target && result.request().method() === 'POST');
        await choice.locator('xpath=ancestor::form').getByRole('button', { name: {
            acknowledge: 'Akui dan mulai penanganan', verify: 'Verifikasi jatuh benar',
            resolve: 'Selesaikan penanganan', false_alarm: 'Tandai alarm palsu',
        }[name], exact: true }).click();
        const received = await response;
        assert.equal(received.status(), 303);
        await expect(page.locator('.ui-incident-timeline [data-action="' + name + '"]')).toBeVisible();
        end.set(name, received.request().postDataJSON());
    };
    const playback = async (page, url, label) => {
        await readPage(page, url);
        const video = page.locator('video').first();
        await expect(video).toBeVisible();
        await snap(page, label);
        const media = () => video.evaluate(el => ({ readyState: el.readyState, error: el.error?.code ?? null,
            time: el.currentTime, decodedFrames: el.getVideoPlaybackQuality().totalVideoFrames,
            mpeg4Visual: el.canPlayType('video/mp4; codecs="mp4v.20.9"'),
            h264: el.canPlayType('video/mp4; codecs="avc1.42E01E"') }));
        try {
            await expect.poll(async () => {
                const state = await media();
                return state.error !== null || (state.decodedFrames > 0 && state.readyState >= 2 && state.time > 0);
            }).toBe(true);
        } catch {
            checks[label + '_media'] = await media();
            throw new Error('Video playback did not start.');
        }
        const state = await media();
        checks[label + '_media'] = state;
        check(state.error === null);
        await page.getByRole('button', { name: 'Layar penuh', exact: true }).first().click();
        await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
        await snap(page, label + '-fullscreen');
        await page.evaluate(() => document.exitFullscreen());
        return { playback: true, fullscreen: true };
    };
    try {
        const admin = await open('admin');
        if (mode === 'ai8e-upload') {
            for (const [index, id] of [fixture.camera, fixture.second_camera].entries()) {
                await record(`upload_${index}`, async () => {
                    await readPage(admin, '/admin/cameras/' + id);
                    const path = join(root, 'ai', fixture.demo_clips[index]);
                    await admin.locator('input[name="video"]').setInputFiles(path);
                    await admin.getByRole('button', { name: 'Simpan klip', exact: true }).click();
                    await expect(admin.getByText('Dalam antrean', { exact: true })).toBeVisible();
                });
            }
            return { passed: passed(), checks };
        }
        if (mode === 'ai8e-control') {
            for (const [index, id] of [fixture.camera, fixture.second_camera].entries()) {
                await record(`activate_${index}`, async () => {
                    await readPage(admin, '/admin/cameras/' + id);
                    await expect(admin.getByText('Siap untuk CCTV dan AI', { exact: true })).toBeVisible();
                    await admin.getByRole('button', { name: 'Aktifkan kamera', exact: true }).click();
                    await admin.getByRole('dialog').getByRole('button', { name: 'Aktifkan kamera', exact: true }).click();
                    await expect(admin.getByRole('button', { name: 'Nonaktifkan kamera', exact: true })).toBeVisible();
                });
            }
            if (!passed()) return { passed: false, checks };
            await record('start_monitoring', async () => {
                await readPage(admin, '/admin/cameras');
                const panel = admin.getByRole('region', { name: 'Monitoring AI · Simulasi' });
                const choices = panel.getByRole('checkbox');
                await expect(choices).toHaveCount(2);
                await choices.nth(0).check();
                await choices.nth(1).check();
                const request = admin.waitForResponse(result => new URL(result.url()).pathname === '/admin/ai-monitoring/start');
                await panel.getByRole('button', { name: 'Mulai monitoring', exact: true }).click();
                const started = await request;
                assert.equal(started.status(), 200);
                assert.equal((await started.json()).runtime.state, 'starting');
                await expect(panel.getByText('Berjalan', { exact: true })).toBeVisible({ timeout: 55000 });
                await snap(admin, 'ai8e-monitoring-running');
                await expect(panel.getByRole('button', { name: 'Mulai ulang simulasi', exact: true })).toBeVisible({ timeout: 17000 });
                await snap(admin, 'ai8e-monitoring-completed');
                const stopped = await post(admin, '/admin/ai-monitoring/stop', {});
                assert.equal(stopped.status(), 200);
                const result = (await stopped.json()).runtime;
                check(result.state === 'completed' && !result.busy);
                return result;
            });
            return { passed: passed(), checks };
        }
        const nurse = await open('perawat');
        const family = await open('keluarga');
        const other = await open('other');
        const cameraChecks = async () => {
            await record('admin_cctv', () => playback(admin, '/admin/monitoring/cctv/' + fixture.camera, mode + '-admin-cctv'));
            await record('nurse_cctv', () => playback(nurse, '/perawat/monitoring/cctv/' + fixture.camera, mode + '-perawat-cctv'));
            await record('family_cctv', () => playback(family, '/keluarga/monitoring/cctv?resident_id=' + fixture.residents.primary, mode + '-family-cctv'));
            if (fixture.second_camera) {
                await record('second_camera_media', async () => {
                    const media = '/monitoring/cameras/' + fixture.second_camera + '/simulation/media';
                    const response = await admin.request.get(media, { headers: { Range: 'bytes=0-' } });
                    assert.equal(response.status(), 206);
                    assert.equal(createHash('sha256').update(await response.body()).digest('hex'), fixture.second_sha256);
                    await status(family, '/keluarga/residents/' + fixture.residents.other + '/camera/' + fixture.second_camera + '/media', 404);
                    const denied = await other.request.get('/keluarga/residents/' + fixture.residents.other + '/camera/' + fixture.second_camera + '/media');
                    check([403, 404].includes(denied.status()));
                    return { staff: 206, cross_family: 404, shared_room_denied: denied.status() };
                });
                await record('second_camera_admin', () => playback(admin, '/admin/monitoring/cctv/' + fixture.second_camera, mode + '-second-admin-cctv'));
                await record('second_camera_nurse', () => playback(nurse, '/perawat/monitoring/cctv/' + fixture.second_camera, mode + '-second-perawat-cctv'));
            }
        };
        if (mode === 'ready') {
            await record('isolated_browser_assets_and_logins', async () => {
                await expect(admin.getByRole('heading', { name: 'Dashboard Admin', exact: true })).toBeVisible();
                await expect(nurse.getByRole('heading', { name: 'Beranda Perawat', exact: true })).toBeVisible();
                await readPage(family, monitor('insiden'));
                assert.equal((await params(family)).access.status, 'allowed');
                await status(other, monitor('insiden'), 404);
            });
            await record('same_source_http', async () => {
                const roles = { admin: [admin, staffMedia], perawat: [nurse, staffMedia], keluarga: [family, familyMedia] };
                for (const [page, path] of Object.values(roles)) {
                    const range = await page.request.get(path, { headers: { Range: 'bytes=0-' } });
                    assert.equal(range.status(), 206);
                    assert.match(range.headers()['content-type'], /^video\/mp4/);
                    assert.equal(createHash('sha256').update(await range.body()).digest('hex'), fixture.sha256);
                }
                await status(other, familyMedia, 404);
                return { admin: 206, perawat: 206, keluarga: 206, other: 404, sha256: fixture.sha256 };
            });
            await cameraChecks();
            return { passed: passed(), checks };
        }
        if (mode !== 'workflow') {
            await record('camera_lifecycle_http', async () => {
                const response = await admin.request.get(staffMedia);
                check([403, 404, 409].includes(response.status()));
                const familyResponse = await family.request.get(familyMedia);
                check([403, 404].includes(familyResponse.status()));
                const statusResponse = await family.request.get('/keluarga/residents/' + fixture.residents.primary + '/camera',
                    { headers: { Accept: 'application/json' } });
                assert.equal(statusResponse.status(), 200);
                const state = await statusResponse.json();
                if (mode === 'inactive') assert.equal(state.camera?.status, 'inactive');
                else assert.equal(state.camera, null);
                return { staff_media: response.status(), family_media: familyResponse.status(), state: state.camera?.status ?? 'unavailable' };
            });
            return { passed: passed(), checks };
        }
        const id = fixture.primary;
        const observed = {};
        await record('admin_dashboard', async () => {
            await expect(admin.getByRole('heading', { name: 'Dashboard Admin', exact: true })).toBeVisible();
            await snap(admin, 'admin-dashboard');
            await readPage(admin, '/monitoring/open-incidents');
            await expect(admin.locator('a[href="' + incident(id ?? fixture.false_alarm) + '"]').first()).toBeVisible();
            observed.admin_queue_ms = Date.now();
            await snap(admin, 'admin-pending-queue');
        });
        await record('perawat_dashboard', async () => {
            await expect(nurse.getByRole('heading', { name: 'Beranda Perawat', exact: true })).toBeVisible();
            await expect(nurse.locator('a[href="' + incident(id ?? fixture.false_alarm) + '"]').first()).toBeVisible();
            observed.queue_ms = Date.now();
            await snap(nurse, 'perawat-dashboard');
        });
        await record('staff_notifications', async () => {
            const unread = {};
            for (const [role, page] of Object.entries({ admin, nurse })) {
                const summary = await page.request.get('/notifications/summary');
                assert.equal(summary.status(), 200);
                unread[role] = (await summary.json()).unread_count;
                assert.equal(unread[role], fixture.expected_staff_count ?? (id && fixture.false_alarm ? 2 : 1));
                await readPage(page, '/notifications');
                await expect(page.locator('a[href="' + incident(id ?? fixture.false_alarm) + '"]').first()).toBeVisible();
                observed[role + '_notification_ms'] = Date.now();
                await snap(page, role + '-notification');
            }
            return unread;
        });
        await cameraChecks();
        await record('family_before_verification', async () => {
            await readPage(family, monitor('notifikasi'));
            await expect(family.getByText('Belum ada kejadian terverifikasi yang dapat ditampilkan')).toBeVisible();
            await expect(family.getByLabel('Pilih lansia').locator('option')).toHaveCount(3);
            await readPage(family, monitor('insiden'));
            assert.equal((await params(family)).records.total, 0);
        });
        if (id) {
            await record('pending_incident', async () => {
                await readPage(nurse, '/notifications');
                await nurse.locator('a[href="' + incident(id) + '"]').first().click();
                await nurse.waitForURL('**' + incident(id));
                await expect(nurse.getByText('Kamera Uji Gateway', { exact: true }).first()).toBeVisible();
                await expect(nurse.getByText('Identitas belum diketahui', { exact: true }).first()).toBeVisible();
                const occurrence = nurse.locator('.ui-incident-facts time[datetime]').first();
                await expect(occurrence).toBeVisible();
                assert.equal(Date.parse(await occurrence.getAttribute('datetime')), Date.parse(fixture.occurred));
                const pending = (await params(nurse)).incident;
                assert.equal(pending.id, id);
                assert.equal(pending.status, 'pending');
                assert.equal(pending.is_verified, false);
                await snap(nurse, 'pending-incident');
            });
            await record('roles_and_csrf', async () => {
                await readPage(nurse, incident(id));
                const version = (await params(nurse)).incident.version;
                const body = { request_id: randomUUID(), expected_version: version, confirm: true, notes: 'Catatan sintetis.' };
                assert.equal((await post(admin, incident(id) + '/verify', body)).status(), 403);
                assert.equal((await post(family, incident(id) + '/acknowledge', body)).status(), 403);
                assert.equal((await post(nurse, incident(id) + '/acknowledge', body, false)).status(), 419);
                assert.equal((await post(nurse, incident(id) + '/resolve', body)).status(), 409);
                return { admin_denied: 403, family_denied: 403, csrf_denied: 419, transition_denied: 409 };
            });
            await record('acknowledge_and_duplicate', async () => {
                await readPage(nurse, incident(id));
                await action(nurse, id, 'acknowledge');
                await snap(nurse, 'acknowledged-incident');
                const duplicate = await post(nurse, incident(id) + '/acknowledge', end.get('acknowledge'));
                assert.equal(duplicate.status(), 200);
                assert.equal((await duplicate.json()).duplicate, true);
                return { ui: 303, duplicate: 200 };
            });
            await record('confirmed_fall', async () => {
                const version = (await params(nurse)).incident.version;
                const base = { expected_version: version, confirm: true, notes: 'Identitas uji.', identity_mode: 'known' };
                for (const elderly_id of [fixture.residents.other, randomUUID()]) {
                    assert.equal((await post(nurse, incident(id) + '/verify', { ...base, request_id: randomUUID(), elderly_id })).status(), 422);
                }
                await action(nurse, id, 'verify', async () => {
                    await nurse.locator('select[name="identity_mode"]').selectOption('known');
                    await expect(nurse.getByRole('radio', { name: 'Penghuni Uji Gateway' })).toBeVisible();
                    await expect(nurse.getByRole('radio', { name: 'Penghuni Kamar Bersama' })).toHaveCount(0);
                    await nurse.getByRole('radio', { name: 'Penghuni Uji Gateway' }).check();
                });
                await snap(nurse, 'verified-incident');
                const duplicate = await post(nurse, incident(id) + '/verify', end.get('verify'));
                assert.equal(duplicate.status(), 200);
                assert.equal((await duplicate.json()).duplicate, true);
                return { ui: 303, duplicate: 200, wrong_resident: 422 };
            });
            await record('confirmed_family', async () => {
                await readPage(family, monitor('notifikasi'));
                await expect(family.getByRole('heading', { name: 'Jatuh terverifikasi oleh Perawat' })).toHaveCount(1);
                assert.equal((await params(family)).records.data[0].id, id);
                await snap(family, 'family-notification');
                await family.getByRole('link', { name: /Lihat riwayat insiden/ }).click();
                await family.waitForURL(url => url.pathname === '/keluarga/insiden');
                await expect(family.getByRole('heading', { name: 'Riwayat insiden terverifikasi', exact: true })).toBeVisible();
                await expect(family.getByRole('heading', { name: 'Jatuh terverifikasi oleh Perawat' })).toHaveCount(1);
                assert.equal((await params(family)).records.data[0].id, id);
                await snap(family, 'family-incident-history');
                return { incident: id, notification_total: 1, history_total: 1 };
            });
            await record('resolution', async () => {
                await action(nurse, id, 'resolve');
                await snap(nurse, 'resolved-incident');
                const duplicate = await post(nurse, incident(id) + '/resolve', end.get('resolve'));
                assert.equal((await duplicate.json()).duplicate, true);
                await readPage(family, monitor('insiden'));
                await expect(family.getByText('Selesai ditangani', { exact: true })).toBeVisible();
                const history = (await params(family)).records;
                assert.equal(history.total, 1);
                assert.equal(history.data[0].id, id);
                assert.equal(history.data[0].status, 'resolved');
                await readPage(nurse, '/perawat');
                await expect(nurse.locator('.ui-caregiver-priority__panel a[href="' + incident(id) + '"]')).toHaveCount(0);
            });
        }
        if (fixture.false_alarm) await record('false_alarm', async () => {
            await readPage(nurse, incident(fixture.false_alarm));
            await action(nurse, fixture.false_alarm, 'acknowledge');
            await action(nurse, fixture.false_alarm, 'false_alarm');
            await snap(nurse, 'false-alarm');
            await readPage(family, monitor('insiden'));
            await expect(family.getByRole('heading', { name: 'Jatuh terverifikasi oleh Perawat' })).toHaveCount(id ? 1 : 0);
        });
        await record('unauthorized_family_access', async () => {
            await status(other, monitor('insiden'), 404);
            await status(other, monitor('notifikasi'), 404);
            await status(other, monitor('laporan-gait'), 404);
            await status(other, familyMedia, 404);
            await status(other, staffMedia, 403);
            await status(other, incident(id ?? fixture.false_alarm), 403);
            await readPage(other, monitor('insiden'), 404);
            await snap(other, 'unauthorized-family');
            return { history: 404, notification: 404, gait: 404, media: 404, staff_media: 403, staff_detail: 403 };
        });
        if (fixture.false_alarm) await record('gait_and_entitlement', async () => {
            for (const period of ['daily', 'weekly', 'monthly']) {
                await readPage(family, monitor('laporan-gait') + '&period=' + period);
                await expect(family.getByText('Berjalan normal', { exact: true })).toBeVisible();
                const props = await params(family);
                assert.equal(props.access.status, 'allowed');
                assert.equal(props.counts.find(item => item.category === 'walking_normal')?.total, 1);
                assert.equal(props.counts.length, 1);
            }
            await snap(family, 'family-gait');
            const day = await family.getByLabel('Tanggal acuan (WIB)').inputValue();
            const prior = new Date(day + 'T00:00:00Z');
            prior.setUTCDate(prior.getUTCDate() - 1);
            await family.getByLabel('Periode laporan').selectOption('daily');
            await family.getByLabel('Tanggal acuan (WIB)').fill(prior.toISOString().slice(0, 10));
            await family.getByRole('button', { name: 'Terapkan', exact: true }).click();
            await family.waitForURL('**date=' + prior.toISOString().slice(0, 10) + '**');
            assert.equal((await params(family)).counts.length, 0);
            const cases = [
                [other, fixture.residents.other, 'not_in_class'],
                [family, fixture.residents.legacy, 'needs_review', 'weekly'],
                [family, fixture.residents.second, 'unavailable'],
            ];
            for (const [page, resident, expected, period = 'daily'] of cases) {
                await readPage(page, monitor('laporan-gait', resident) + '&period=' + period);
                assert.equal((await params(page)).access.status, expected);
            }
        });
        await record('mobile_incident', async () => {
            const mobile = await open('perawat', { width: 390, height: 844 });
            await readPage(mobile, incident(id ?? fixture.false_alarm));
            await expect(mobile.getByRole('heading', { name: 'Detail insiden', exact: true })).toBeVisible();
            await snap(mobile, 'incident-mobile');
        });
        return { passed: Boolean(id) && passed(), checks, browser_observed_epoch_ms: observed, observed_ms: fixture.ack_epoch_ms ? Object.fromEntries(
            Object.entries(observed).map(([key, time]) => [key, time - fixture.ack_epoch_ms])) : {} };
    } finally {
        await browser.close();
        checks.browser_closed = !browser.isConnected();
    }
}

try {
    check(/^silansia-p94e1-[0-9a-f]{16}$/.test(basename(root)) && read('owner.json').root.toLowerCase() === root.toLowerCase());
    check(['build', 'ready', 'workflow', 'inactive', 'archived', 'ai8e-upload', 'ai8e-control'].includes(mode));
    const result = mode === 'build' ? await build() : await run();
    process.stdout.write(JSON.stringify(result));
    if (!result.passed) process.exitCode = 1;
} catch (error) {
    const results = { passed: false, stage: step, checks, error_type: error.name };
    if (step === 'chrome_launch' && error.message.includes('non-default data directory')) results.reason = 'chrome_profile_refused';
    if (typeof error.actual === 'number') results.actual = error.actual;
    if (typeof error.expected === 'number') results.expected = error.expected;
    process.stdout.write(JSON.stringify(results));
    process.exitCode = 1;
}
