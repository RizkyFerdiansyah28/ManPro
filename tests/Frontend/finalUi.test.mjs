import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { createInertiaApp } from '@inertiajs/react';
import { createServer } from './isolatedVite.mjs';
import react from '@vitejs/plugin-react';
import { parseAst } from 'rolldown/parseAst';
import { navigationContext } from '../../resources/js/utils/navigation.js';
import { desktopNavigationQuery, openNavigationDialog } from '../../resources/js/utils/navigationDialog.js';
import focusFormErrors from '../../resources/js/utils/focusFormErrors.js';

const id = '12345678-1234-4234-8234-123456789abc';
const menus = {
    admin: ['/admin', '/admin/monitoring', '/admin/monitoring/cctv', '/monitoring/records', '/monitoring/open-incidents', '/monitoring/incidents', '/admin/accounts', '/admin/residents', '/admin/service-classes', '/admin/rooms', '/admin/cameras', '/admin/billing/invoices', '/admin/pembayaran', '/notifications'],
    perawat: ['/perawat', '/perawat/monitoring/cctv', '/monitoring/records', '/monitoring/open-incidents', '/monitoring/incidents', '/notifications'],
    keluarga: ['/keluarga', '/keluarga/residents', '/keluarga/monitoring/cctv', '/keluarga/insiden', '/keluarga/laporan-gait', '/keluarga/notifikasi', '/keluarga/tagihan'],
};
const sidebarSubtitles = { admin: 'Admin Panti', perawat: 'Perawat Panti', keluarga: 'Portal Keluarga' };
const userFor = (role) => ({ id, role, name: 'Nama akun panjang '.repeat(16), home_url: menus[role]?.[0] ?? '/' });
const sources = {};
for (const path of ['layouts/AppLayout', 'components/navigation/NavigationDrawer', 'pages/Auth/Login', 'pages/Error']) {
    const code = fs.readFileSync(new URL('../../resources/js/' + path + '.jsx', import.meta.url), 'utf8');
    sources[path] = { code, ast: parseAst(code, { lang: 'jsx' }) };
}
function walk(node, visit) {
    if (!node || typeof node !== 'object') return;
    if (node.type) visit(node);
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
        else if (value && typeof value === 'object') walk(value, visit);
    }
}
// Execute real callbacks extracted from source; no browser, request, or database involved.
function callback(path, select, bindings) {
    const { code, ast } = sources[path];
    const found = [];
    walk(ast, (node) => { if (select(node)) found.push(node); });
    assert.equal(found.length, 1, 'Expected exactly one actual callback: ' + path);
    return Function(...Object.keys(bindings), 'return (' + code.slice(found[0].start, found[0].end) + ')')(...Object.values(bindings));
}
const links = (html) => [...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)].map((match) => match[1]);
function referencesExist(html) {
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, 'No duplicate IDs');
    for (const [, value] of html.matchAll(/aria-(?:labelledby|describedby|controls)="([^"]+)"/g)) {
        for (const target of value.split(/\s+/)) assert.ok(ids.includes(target), 'Missing reference: ' + target);
    }
}

let vite;
const components = {};
before(async () => {
    vite = await createServer({
        root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false, envDir: false,
        plugins: [react()], server: { middlewareMode: true, watch: null, hmr: false, ws: false },
        optimizeDeps: { noDiscovery: true, include: [] },
    });
    for (const [name, path] of Object.entries({
        AppLayout: 'layouts/AppLayout', Drawer: 'components/navigation/NavigationDrawer',
        Login: 'pages/Auth/Login', Landing: 'pages/Landing', Error: 'pages/Error', Accounts: 'pages/Admin/Accounts/Index',
    })) components[name] = (await vite.ssrLoadModule('/resources/js/' + path + '.jsx')).default;
    components.LoginForm = (await vite.ssrLoadModule('/resources/js/pages/Auth/Login.jsx')).LoginForm;
});
after(async () => { await vite?.close(); });
const render = (name, props) => renderToStaticMarkup(React.createElement(components[name], props));
async function page(name, props, role = null, url = '/') {
    const Page = name === 'AppLayout'
        ? () => React.createElement(components.AppLayout, null, React.createElement('h1', null, 'Konten existing'))
        : components[name];
    // Inspect the rendered UI separately from Inertia's serialized fixture inputs.
    // Backend response sanitization is covered by the PostgreSQL privacy regressions.
    return (await createInertiaApp({
        page: { component: 'Fixture', props: { auth: { user: role ? userFor(role) : null }, errors: {}, flash: { status: 'Pesan existing' }, ...props }, url, version: null },
        resolve: () => Page, render: renderToString,
        setup: ({ App, props: appProps }) => React.createElement(App, appProps),
    })).body.replace(/<script\b[^>]*data-page="app"[\s\S]*?<\/script>/g, '');
}

test('beranda publik mengenalkan tiga portal dan hanya menautkan halaman masuk serta bagian publik', async () => {
    const baseBenefits = { instant_verified_emergency: true, verified_incident_summary: true, monthly_gait_report: true };
    const html = await page('Landing', {
        servicePackages: {
            vip: { ...baseBenefits, room_type: 'private', family_live_cctv: true, daily_gait_report: true, weekly_gait_report: true },
            class_2: { ...baseBenefits, room_type: 'shared', family_live_cctv: false, daily_gait_report: false, weekly_gait_report: true },
            class_3: { ...baseBenefits, room_type: 'shared', family_live_cctv: false, daily_gait_report: false, weekly_gait_report: false },
        },
    });
    referencesExist(html);
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
    assert.match(html, /Perawatan lansia, lebih terhubung/);
    assert.deepEqual(
        [...html.matchAll(/data-landing-hero="" style="--landing-motion-index:(\d+)"/g)].map(([, index]) => Number(index)),
        [0, 1, 2, 3, 4, 5, 6, 7],
    );
    for (const [id, expected] of Object.entries({ fitur: 6, paket: 3, pendaftaran: 5, portal: 3 })) {
        const section = html.match(new RegExp(`<section id="${id}"[^>]*data-landing-reveal-group=""[\\s\\S]*?</section>`));
        assert.ok(section, `Grup reveal ${id} tidak ditemukan`);
        assert.equal((section[0].match(/data-landing-reveal=""/g) ?? []).length, expected);
    }
    assert.doesNotMatch(html, /data-landing-reveal="(?:pending|entered)"/);
    assert.match(html, />Admin<.*>Perawat<.*>Keluarga</);
    assert.equal(links(html).filter(href => href === '/login').length, 3);
    assert.deepEqual(new Set(links(html)), new Set(['/', '#konten', '#fitur', '#paket', '#pendaftaran', '#portal', '#faq', '/login']));
    const landingNav = html.match(/<nav aria-label="Navigasi beranda"[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? '';
    assert.deepEqual(links(landingNav), ['#fitur', '#paket', '#pendaftaran', '#portal', '#faq']);
    assert.match(landingNav, /<span class="ui-landing__nav-indicator" aria-hidden="true"><\/span>/);
    assert.doesNotMatch(landingNav, /aria-current/);
    const landingMenuToggle = html.match(/<button\b[^>]*aria-controls="landing-menu"[^>]*>/)?.[0] ?? '';
    assert.match(landingMenuToggle, /aria-expanded="false"/);
    assert.match(landingMenuToggle, /aria-label="Buka menu navigasi"/);
    const landingMenu = html.match(/<div id="landing-menu"[^>]*data-open="false">([\s\S]*?)<\/header>/)?.[1] ?? '';
    assert.deepEqual(links(landingMenu), [...links(landingNav), '/login']);
    assert.match(landingMenu, /Navigasi halaman<\/span><span>5 bagian/);
    assert.equal((landingNav.match(/class="ui-landing__menu-icon ui-landing__menu-chevron"/g) ?? []).length, 5);
    assert.match(landingMenu, /Masuk sesuai peran akun Admin, Perawat, atau Keluarga\./);
    assert.match(landingMenu, /Masuk<span class="ui-landing__menu-login-label"> ke SILANSIA<\/span>/);
    for (const href of links(html).filter(href => href.startsWith('#'))) {
        assert.ok(html.includes(`id="${href.slice(1)}"`));
    }
    const packageCard = (code) => {
        const card = [...html.matchAll(/<article aria-labelledby="landing-package-([^"]+)"[^>]*>(.*?)<\/article>/g)]
            .find(([, key]) => key === code)?.[2];
        assert.ok(card, `Kartu paket tidak ditemukan: ${code}`);
        const benefits = [...card.matchAll(/<li>.*?<span>([^<]+)<\/span><\/li>/g)].map(([, label]) => label);
        return { card, benefits };
    };
    const commonBenefits = ['Pemantauan keselamatan dan notifikasi petugas', 'Notifikasi darurat dan riwayat insiden terverifikasi'];
    const vip = packageCard('vip');
    const classTwo = packageCard('class_2');
    const classThree = packageCard('class_3');
    assert.match(vip.card, />VIP \/ Kelas 1<.*>Terlengkap<.*Kamar privat · Tepat 1 penghuni/);
    assert.match(classTwo.card, />Kelas 2<.*Kamar bersama · Sesuai kapasitas kamar/);
    assert.match(classThree.card, />Kelas 3<.*Kamar bersama · Sesuai kapasitas kamar/);
    assert.deepEqual(vip.benefits, [...commonBenefits, 'Rekap Gait bulanan dan mingguan', 'Laporan Gait harian', 'CCTV simulasi untuk Keluarga']);
    assert.deepEqual(classTwo.benefits, [...commonBenefits, 'Rekap Gait bulanan dan mingguan', 'Laporan Gait harian tidak termasuk', 'CCTV simulasi untuk Keluarga tidak termasuk']);
    assert.deepEqual(classThree.benefits, [...commonBenefits, 'Rekap Gait bulanan', 'Laporan Gait mingguan dan harian tidak termasuk', 'CCTV simulasi untuk Keluarga tidak termasuk']);
    assert.match(html, /7 hari kalender .*3 hari kalender/);
    assert.match(html, /setelah tagihan Lunas/i);
    assert.match(html, /<summary>Berapa tarif tiap paket\?<span class="ui-landing__faq-toggle" aria-hidden="true"><\/span><\/summary>/);
    assert.equal((html.match(/<details><summary>/g) ?? []).length, 7);
    assert.doesNotMatch(html, /<details\b[^>]*\bopen\b/);
    assert.doesNotMatch(html, /Rp\s*\d/);
    assert.doesNotMatch(html, /<form\b|\/register|Integrasi AI aktif/);
});

for (const role of Object.keys(menus)) {
    test('UI-7 sidebar tunggal, identitas, menu dan Bell: ' + role, async () => {
        const html = await page('AppLayout', {}, role, menus[role][0]);
        const aside = html.match(/<aside\b[\s\S]*?<\/aside>/)?.[0];
        assert.ok(aside);
        assert.match(html, /ui-shell--sidebar/);
        assert.deepEqual(links(aside).slice(1), menus[role]);
        const toggle = aside.match(/<button\b[^>]*class="ui-sidebar__toggle"[^>]*>/)?.[0];
        assert.ok(toggle);
        assert.match(toggle, /aria-label="Ringkaskan sidebar"/);
        assert.match(toggle, /aria-expanded="true"/);
        assert.equal(toggle.match(/aria-controls="([^"]+)"/)?.[1], aside.match(/<aside id="([^"]+)"/)?.[1]);
        const navigation = aside.match(/<nav\b[\s\S]*?<\/nav>/)?.[0] ?? '';
        assert.equal((navigation.match(/class="ui-navigation__icon"/g) ?? []).length, menus[role].length);
        const brand = aside.match(/<a[^>]*class="ui-brand"[^>]*>[\s\S]*?<\/a>/)?.[0];
        assert.ok(brand);
        assert.match(brand, /<img[^>]*src="\/resources\/images\/silansia-brand-mark\.png"/);
        assert.ok(brand.includes('<span class="ui-brand-subtitle">' + sidebarSubtitles[role] + '</span>'));
        assert.equal((html.match(/aria-label="Navigasi utama"/g) ?? []).length, 1);
        assert.equal((html.match(/Ringkasan notifikasi staf/g) ?? []).length, role === 'keluarga' ? 0 : 1);
        const topbar = html.match(/<header class="ui-shell__header(?: [^"]*)?">[\s\S]*?<\/header>/)[0];
        assert.doesNotMatch(topbar, /ui-navigation|ui-topbar__family-navigation|Lansia Keluarga/);
        assert.equal(topbar.includes('ui-notification-compact'), role !== 'keluarga');
        assert.equal(topbar.includes('ui-topbar__portal'), role === 'keluarga');
        assert.ok(topbar.includes(userFor(role).name));
        assert.match(topbar, /Buka menu navigasi/);
        assert.equal((html.match(/>Keluar<\/button>/g) ?? []).length, 1);
        assert.doesNotMatch(html, /href="\/logout"/);
        assert.match(html, /href="#main-content"/);
        assert.match(html, /id="main-content" tabindex="-1"/);
        assert.match(html, /Pesan existing/);
        referencesExist(html);
    });
}

test('halaman Admin memakai header notifikasi yang sama melalui AppLayout', async () => {
    const headerFor = async (url) => (await page('AppLayout', {}, 'admin', url))
        .match(/<header class="ui-shell__header [^"]*">[\s\S]*?<\/header>/)?.[0];
    const dashboard = await headerFor('/admin');
    assert.match(dashboard, /ui-notification-compact/);
    assert.match(dashboard, /href="\/monitoring\/open-incidents\?status=pending"/);
    for (const path of [...menus.admin.slice(1), '/admin/residents/create']) {
        assert.equal(await headerFor(path), dashboard, path);
    }
});

test('Kelola akun memakai banner, ringkasan global, filter peran, dan tindakan sesuai izin', async () => {
    const protectedId = '12345678-1234-4234-8234-123456789abe';
    const html = await page('Accounts', {
        filters: { search: 'Uji', status: 'active', role: 'keluarga' },
        roleCounts: { keluarga: 20, perawat: 2, admin: 1 },
        accounts: { total: 2, current_page: 1, last_page: 1, data: [
            { id, name: 'Keluarga Uji', email: 'keluarga@example.test', role: 'keluarga', is_active: true, can: { updateStatus: true, resetPassword: true } },
            { id: protectedId, name: 'Admin Uji', email: 'admin@example.test', role: 'admin', is_active: true, can: { updateStatus: false, resetPassword: false } },
        ] },
    }, 'admin', '/admin/accounts?role=keluarga');
    assert.match(html, /ui-admin-page-banner__inner[\s\S]*Manajemen[\s\S]*23 akun terdaftar[\s\S]*Kelola akun/);
    assert.match(html, /aria-label="Jumlah akun menurut peran"[\s\S]*Akun Keluarga<\/dt><dd>20<\/dd>/);
    assert.match(html, /\/admin\/accounts\?search=Uji&amp;status=active&amp;role=perawat/);
    assert.match(html, /\/admin\/residents\/create\?family_id=/);
    assert.match(html, /Akun dilindungi/);
    assert.doesNotMatch(html, new RegExp(protectedId + '/password'));
    assert.match(html.replace(/<!--[^>]*-->/g, ''), />2 akun[^<]*Halaman/);
    referencesExist(html);
});
for (const [url, active] of [
    ['/keluarga', '/keluarga'],
    ['/keluarga/residents?search=privat', '/keluarga/residents'],
    ['/keluarga/residents/' + id, '/keluarga/residents'],
    ['/keluarga/insiden', '/keluarga/insiden'],
    ['/keluarga/laporan-gait', '/keluarga/laporan-gait'],
    ['/keluarga/notifikasi', '/keluarga/notifikasi'],
]) {
    test('UI-7 active sidebar keluarga pada ' + url, async () => {
        const html = await page('AppLayout', {}, 'keluarga', url);
        const activeLinks = [...html.matchAll(/<a\b[^>]*aria-current="page"[^>]*>/g)].map((match) => match[0]);
        assert.equal(activeLinks.length, 1);
        assert.ok(activeLinks[0].includes('href="' + active + '"'));
        const context = navigationContext('keluarga', url);
        assert.equal(context.activeHref, active);
        assert.doesNotMatch(JSON.stringify(context.breadcrumbs), /privat|12345678/);
        assert.doesNotMatch(html, /href="\/(?:admin|perawat|monitoring|notifications)/);
    });
}
for (const role of ['unknown', 'constructor']) {
    test('UI-7 role tidak dikenal tidak mendapat navigasi privileged: ' + role, async () => {
        const html = await page('AppLayout', {}, role);
        assert.doesNotMatch(html, /<aside|<dialog|Buka menu navigasi|Ringkasan notifikasi staf/);
        assert.doesNotMatch(html, /href="\/(?:admin|perawat|keluarga|monitoring|notifications)/);
        assert.match(html, /Konten existing/);
    });
}

for (const open of [false, true]) {
    test('UI-7 drawer keluarga memiliki judul valid saat open=' + open, () => {
        const html = render('Drawer', { id: 'family-drawer', open, user: userFor('keluarga'), activeHref: '/keluarga/residents', onClose() {} });
        referencesExist(html);
        assert.match(html, /aria-labelledby="family-drawer-title"/);
        assert.match(html, /id="family-drawer-title">Menu navigasi/);
        const close = html.match(/<button\b[^>]*data-drawer-close[^>]*>/)?.[0];
        assert.ok(close);
        assert.match(close, /type="button"/);
        assert.doesNotMatch(html, /<dialog[^>]*\sopen(?:=|>)/); // opened by showModal(), not SSR.
        assert.deepEqual(links(html), open ? ['/keluarga', ...menus.keluarga] : []);
        assert.equal((html.match(/aria-label="Navigasi utama"/g) ?? []).length, open ? 1 : 0);
        if (open) {
            assert.deepEqual([...html.matchAll(/class="ui-navigation__heading">([^<]*)<\/p>/g)].map((match) => match[1]),
                ['Utama', 'Pemantauan', 'Notifikasi', 'Billing']);
            assert.match(html, /<a\b[^>]*aria-current="page"[^>]*href="\/keluarga\/residents"/);
        }
        assert.doesNotMatch(html, /Ringkasan notifikasi staf|href="\/(?:admin|perawat|monitoring|notifications)/);
    });
}

test('UI-7 logout tetap hanya POST /logout', () => {
    const calls = [];
    callback('layouts/AppLayout', (node) => node.type === 'ArrowFunctionExpression' && node.body?.callee?.object?.name === 'logout',
        { logout: { post: (...args) => calls.push(args) } })();
    assert.deepEqual(calls, [['/logout']]);
});
test('UI-7 perubahan URL/akun/role menutup drawer dan link meneruskan close', () => {
    let count = 0;
    const closeMenu = () => count++;
    const { ast, code } = sources['layouts/AppLayout'];
    const effects = [];
    walk(ast, (node) => { if (node.type === 'CallExpression' && node.callee?.name === 'useEffect') effects.push(node); });
    assert.equal(effects.length, 1);
    const effect = effects[0];
    assert.deepEqual(effect.arguments[1].elements.map((node) => code.slice(node.start, node.end)), ['url', 'user.id', 'user.role', 'closeMenu']);
    Function('closeMenu', 'return (' + code.slice(effect.arguments[0].start, effect.arguments[0].end) + ')')(closeMenu)();
    assert.equal(count, 1);
    const { ast: drawer } = sources['components/navigation/NavigationDrawer'];
    let onNavigate;
    walk(drawer, (node) => { if (node.type === 'JSXAttribute' && node.name.name === 'onNavigate') onNavigate = node.value.expression; });
    assert.equal(onNavigate.name, 'onClose');
});
const formFor = (overrides = {}) => ({
    data: { email: 'fixture@example.test', password: '' }, errors: {}, processing: false, setData() {}, ...overrides,
});
test('UI-7 login memakai input existing, label valid dan tanpa autofocus', async () => {
    const html = await page('Login', {}, null, '/login');
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
    assert.equal((html.match(/<form\b/g) ?? []).length, 1);
    const inputs = [...html.matchAll(/<input\b[^>]*>/g)].map((match) => match[0]);
    assert.equal(inputs.length, 2);
    for (const name of ['email', 'password']) {
        assert.match(html, new RegExp('for="' + name + '"'));
        assert.ok(inputs.some((input) => input.includes('name="' + name + '"') && input.includes('required=""')));
    }
    assert.match(inputs[0], /type="email".*autoComplete="username".*maxLength="254"/);
    assert.match(inputs[1], /type="password".*autoComplete="current-password"/);
    assert.doesNotMatch(html, /autofocus|minlength|pattern=|remember|register|forgot|otp/i);
    assert.deepEqual(links(html), ['/']);
    referencesExist(html);
});
test('login langsung dengan akun dan tetap menampilkan ilustrasi serta bantuan', async () => {
    const html = await page('Login', {}, null, '/login');
    assert.match(html, /Masuk ke Panti Anda/);
    assert.match(html, /Portal akan terbuka otomatis sesuai peran akun Anda/);
    assert.doesNotMatch(html, /login-role-label|ui-login__roles|Pilih peran|Masuk ke Portal/);
    assert.match(html, /<label[^>]*for="email"[^>]*>Email</);
    assert.match(html, /<button[^>]*type="submit"[^>]*>Masuk<\/button>/);
    assert.match(html, /<img[^>]*src="\/resources\/images\/login-care-garden\.jpg"/);
    assert.match(html, /aria-label="Tampilkan kata sandi"/);
    assert.match(html, /<dialog[^>]*aria-labelledby="login-help-title"/);
    assert.match(html, /hubungi Admin panti/);
});
test('UI-7 error login tidak hilang/terinterpolasi menjadi markup', () => {
    const errors = { email: 'Email fixture tidak valid.', password: 'Kata sandi <fixture> salah.', account: 'Akun fixture tidak aktif.' };
    const html = render('LoginForm', { form: formFor({ errors }), onSubmit() {} });
    assert.match(html, /role="alert"/);
    assert.match(html, /Kata sandi &lt;fixture&gt; salah\./);
    assert.match(html, /Akun fixture tidak aktif\./);
    for (const name of ['email', 'password']) {
        const input = [...html.matchAll(/<input\b[^>]*>/g)].map((match) => match[0]).find((tag) => tag.includes('name="' + name + '"'));
        assert.match(input, /aria-invalid="true"/);
        assert.ok(input.includes('aria-describedby="' + name + '-error"'));
    }
    referencesExist(html);
});
test('UI-7 login processing menonaktifkan form dan submit', () => {
    const html = render('LoginForm', { form: formFor({ processing: true }), onSubmit() {} });
    assert.match(html, /<form[^>]*aria-busy="true"/);
    assert.match(html, /<fieldset disabled=""/);
    assert.match(html, /<button[^>]*type="submit"[^>]*disabled=""/);
    assert.match(html, /Memeriksa akun…/);
});
test('UI-7 login mempertahankan payload awal dan POST serta reset hanya password', () => {
    const { ast, code } = sources['pages/Auth/Login'];
    let defaults;
    walk(ast, (node) => { if (node.type === 'CallExpression' && node.callee?.name === 'useForm') defaults = node.arguments[0]; });
    assert.deepEqual(Function('return (' + code.slice(defaults.start, defaults.end) + ')')(), { email: '', password: '' });
    const calls = [], resets = [];
    const data = { email: 'fixture@example.test', password: 'Aa123456' };
    const form = { data, post: (...args) => calls.push(args), reset: (...args) => resets.push(args) };
    let prevented = 0;
    callback('pages/Auth/Login', (node) => node.type === 'FunctionDeclaration' && node.id.name === 'submit', { form })({ preventDefault() { prevented++; } });
    assert.equal(prevented, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '/login');
    assert.deepEqual(Object.keys(calls[0][1]), ['onFinish']);
    assert.deepEqual(form.data, data);
    assert.deepEqual(resets, []);
    calls[0][1].onFinish();
    assert.deepEqual(resets, [['password']]);
});
for (const [errors, processing, expected] of [
    [{}, false, null], [{ email: 'Tidak valid' }, false, 'email'],
    [{ account: 'Tidak aktif' }, false, 'summary'], [{ password: 'Tidak valid' }, true, null],
]) {
    test('UI-7 fokus login setelah validasi: ' + JSON.stringify({ errors, processing }), () => {
        const focused = [];
        const elements = { namedItem: (name) => ['email', 'password'].includes(name) ? { focus: () => focused.push(name) } : null };
        const { ast, code } = sources['pages/Auth/Login'];
        let effect;
        walk(ast, (node) => { if (node.type === 'CallExpression' && node.callee?.name === 'useEffect') effect = node.arguments[0]; });
        Function('form', 'element', 'summary', 'focusFormErrors', 'return (' + code.slice(effect.start, effect.end) + ')')(
            formFor({ errors, processing }), { current: { elements } }, { current: { focus: () => focused.push('summary') } }, focusFormErrors,
        )();
        assert.deepEqual(focused, expected ? [expected] : []);
    });
}

for (const [status, title] of [
    [403, 'Akses dibatasi'], [404, 'Halaman tidak ditemukan'], [405, 'Metode tidak tersedia'],
    [409, 'Data telah berubah'], [419, 'Sesi perlu diperbarui'], [429, 'Terlalu banyak permintaan'],
    [500, 'Layanan sedang bermasalah'], [503, 'Layanan belum tersedia'],
]) {
    test('UI-7 error ' + status + ' aman untuk guest dan semua role', async () => {
        for (const role of [null, ...Object.keys(menus)]) {
            const html = await page('Error', { status, message: 'rahasia fixture', trace: 'private fixture', source_reference: 'rtsp://fixture.invalid/private' }, role);
            assert.match(html, new RegExp('<h1[^>]*tabindex="-1"[^>]*>' + title + '</h1>'));
            assert.match(html, new RegExp('>' + status + '</span>'));
            assert.deepEqual(links(html), ['/', '/']);
            assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
            assert.doesNotMatch(html, /<button|<form|rahasia fixture|private fixture|rtsp:|maintenance|pemeliharaan/i);
            assert.equal(html.includes('periksa keadaan data sebelum mengulangi tindakan'), [409, 419, 429, 500, 503].includes(status));
            referencesExist(html);
        }
    });
}
for (const status of [401, 'constructor', '<fixture>']) {
    test('UI-7 status tidak didukung memakai pesan generik: ' + status, async () => {
        const html = await page('Error', { status });
        assert.match(html, /Layanan sedang bermasalah/);
        assert.doesNotMatch(html, /Kode respons|constructor|fixture|401/);
        assert.deepEqual(links(html), ['/', '/']);
    });
}
test('503 pada halaman billing menjelaskan ketersediaan tanpa membocorkan internal atau menyarankan kirim ulang', async () => {
    for (const url of ['/admin/billing/invoices/create', '/admin/pembayaran', '/keluarga/tagihan?private=FIXTURE-QUERY']) {
        const html = await page('Error', { status: 503, message: 'FIXTURE-DATABASE' }, null, url);
        assert.match(html, />Layanan tagihan dan pembayaran belum tersedia<\/h1>/);
        assert.match(html, /Hubungi pengelola bila Anda memerlukan bantuan/);
        assert.doesNotMatch(html, /FIXTURE-(?:DATABASE|QUERY)|<button\b|<form\b|payment_http/);
        assert.deepEqual(links(html), ['/', '/']);
    }
    const other = await page('Error', { status: 503 }, null, '/keluarga/tagihan-lain');
    assert.match(other, />Layanan belum tersedia<\/h1>/);
});
test('UI-7 halaman error memindahkan fokus ke heading tanpa membuat retry', () => {
    const calls = [];
    const { ast, code } = sources['pages/Error'];
    let effect;
    walk(ast, (node) => { if (node.type === 'CallExpression' && node.callee?.name === 'useEffect') effect = node.arguments[0]; });
    Function('heading', 'return (' + code.slice(effect.start, effect.end) + ')')({ current: { focus: () => calls.push('heading') } })();
    assert.deepEqual(calls, ['heading']);
});

test('UI-7 cleanup modal menghapus listener, mempertahankan overflow, dan memulihkan fokus sekali', () => {
    const dialog = new EventTarget(), media = new EventTarget();
    const listeners = new Map();
    for (const [name, target] of [['dialog', dialog], ['media', media]]) {
        const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target);
        target.addEventListener = (type, handler) => { listeners.set(name + type, handler); add(type, handler); };
        target.removeEventListener = (type, handler) => { assert.equal(listeners.get(name + type), handler); listeners.delete(name + type); remove(type, handler); };
    }
    const focused = [];
    dialog.ownerDocument = { body: { style: { overflow: 'scroll' } } };
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event('close')); };
    dialog.querySelector = () => ({ focus: () => focused.push('close') });
    let closed = 0;
    const trigger = { isConnected: false, getClientRects: () => [1], focus: () => focused.push('trigger') };
    const fallback = { isConnected: true, focus: () => focused.push('main') };
    const cleanup = openNavigationDialog({ dialog, media, trigger, fallback, onClose: () => closed++ });
    assert.equal(dialog.ownerDocument.body.style.overflow, 'hidden');
    assert.equal(listeners.size, 5);
    const escape = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(escape);
    assert.ok(escape.defaultPrevented);
    assert.equal(closed, 1);
    cleanup();
    cleanup();
    assert.equal(listeners.size, 0);
    assert.equal(dialog.open, false);
    assert.equal(dialog.ownerDocument.body.style.overflow, 'scroll');
    assert.deepEqual(focused, ['close', 'main']);
    dialog.dispatchEvent(new Event('cancel'));
    const desktop = new Event('change');
    desktop.matches = true;
    media.dispatchEvent(desktop);
    assert.equal(closed, 1);
});

test('UI-7 family/staf memakai breakpoint dan lebar sidebar yang sama; token dan reflow tetap', () => {
    const css = fs.readFileSync(new URL('../../resources/css/app.css', import.meta.url), 'utf8');
    const sidebarCss = fs.readFileSync(new URL('../../resources/css/admin-sidebar.css', import.meta.url), 'utf8');
    assert.equal(desktopNavigationQuery, '(min-width: 80rem)');
    const desktop = css.split('@media ' + desktopNavigationQuery + ' {')[1]?.split('@media')[0] ?? '';
    const collapsed = sidebarCss.split('@media ' + desktopNavigationQuery + ' {')[1]?.split('@media')[0] ?? '';
    assert.match(desktop, /\.ui-shell--sidebar\s*\{[^}]*grid-template-columns:\s*15rem minmax\(0, 1fr\)/);
    assert.match(collapsed, /\.ui-shell--sidebar\.ui-shell--sidebar-collapsed\s*\{[^}]*grid-template-columns:\s*4\.75rem minmax\(0, 1fr\)/);
    assert.match(desktop, /\.ui-topbar__menu\s*\{[^}]*display: none/);
    assert.match(css, /\.ui-sidebar\s*\{[^}]*display: none/);
    assert.doesNotMatch(css, /ui-topbar__family-navigation|ui-navigation--compact/);
    assert.match(css, /\.ui-topbar__identity\s*\{[^}]*min-width: 0/);
    assert.match(css, /\.ui-topbar__name\s*\{[^}]*display: none[^}]*overflow-wrap: anywhere/);
    const tablet = css.split('@media (min-width: 48rem) {').find((block) => block.includes('.ui-topbar__name { display: block; }'));
    assert.match(tablet?.split('@media')[0] ?? '', /\.ui-topbar__name\s*\{[^}]*display: block/);
    assert.match(css, /prefers-reduced-motion: reduce/);
    const scoped = css.slice(css.indexOf('/* UI-7:'));
    assert.match(scoped, /max-width: 31rem/);
    assert.match(scoped, /min-height: 100dvh/);
    assert.match(scoped, /overflow-wrap: anywhere/);
    assert.match(scoped, /forced-colors: active/);
    assert.match(scoped, /:focus-visible\s*\{[^}]*outline:/);
    assert.doesNotMatch(scoped, /#[0-9a-f]{3,8}\b|animation:/i);
});
