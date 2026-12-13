import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { createInertiaApp } from '@inertiajs/react';
import { createServer } from './isolatedVite.mjs';
import react from '@vitejs/plugin-react';

const id = '12345678-1234-4234-8234-123456789abc';
const second = '12345678-1234-4234-8234-123456789abd';
const long = 'Nama fixture panjang tanpa potongan ' + 'abcdefghij'.repeat(26);
const pages = ['Accounts/Index', 'Accounts/Create', 'Accounts/ResetPassword', 'Residents/Index', 'Residents/Create', 'Residents/Edit', 'Residents/Show', 'ServiceClasses/Index', 'ServiceClasses/Edit', 'ServiceClasses/Show', 'Rooms/Index', 'Rooms/Create', 'Rooms/Edit', 'Rooms/Show', 'Cameras/Index', 'Cameras/Create', 'Cameras/Edit', 'Cameras/Show', 'Operations/Index', 'Operations/CreateEnrollment', 'Operations/StartStay', 'Operations/InitialPackage'];
let vite;
const components = {};
let ManagementControl;
before(async () => {
    vite = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false, envDir: false,
        plugins: [react()], server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, include: [] } });
    for (const path of pages) components[path] = (await vite.ssrLoadModule('/resources/js/pages/Admin/' + path + '.jsx')).default;
    for (const path of ['RoomFields', 'CameraFields', 'CameraRoomSelector', 'FamilySelector', 'OperationSummary', 'CloseOperationAction', 'Management/ManagementForm', 'Management/ManagementActionFeedback']) {
        const module = await vite.ssrLoadModule('/resources/js/components/' + path + '.jsx');
        components[path] = module.default;
        if (path === 'Management/ManagementForm') ManagementControl = module.ManagementControl;
    }
});
after(async () => { await vite?.close(); });

async function render(name, props, options = {}) {
    const Page = () => React.createElement(components[name], props);
    const result = await createInertiaApp({
        page: { component: 'Fixture', props: { auth: { user: { id: second, name: 'Admin fixture', role: options.role ?? 'admin', home_url: '/admin' } }, flash: {}, errors: {} }, url: options.url ?? '/admin/' + name.toLowerCase(), version: null },
        resolve: () => Page, render: renderToString, setup: ({ App, props: appProps }) => React.createElement(App, appProps),
    });
    return result.body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
}
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const inputs = (html) => [...html.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)].map((match) => match[0]);
const named = (html, name) => inputs(html).find((tag) => tag.includes('name="' + name + '"'));
const freeze = (value) => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
const page = (data = [], overrides = {}) => ({ data, total: data.length, current_page: 1, last_page: 1, prev_page_url: null, next_page_url: null, ...overrides });
const family = { id: second, name: 'Keluarga fixture', email: 'family@example.test', is_active: false };
const resident = { id, name: long, birth_date: '1950-01-02', age: 76, is_active: true, family };
function serviceClass(code = 'vip', overrides = {}) {
    const benefits = { room_type: code === 'vip' ? 'private' : 'shared', instant_verified_emergency: true, verified_incident_summary: true, monthly_gait_report: true,
        weekly_gait_report: code !== 'class_3', daily_gait_report: code === 'vip', family_live_cctv: code === 'vip' };
    return { id: code === 'vip' ? id : second, code, name: code === 'vip' ? 'VIP fixture' : code === 'class_2' ? 'Kelas 2 fixture' : 'Kelas 3 fixture', is_active: true, monthly_price: '1234567.89',
        ...benefits, approved_benefits: benefits, staff_ai_monitoring: true, is_canonical: true,
        rooms_count: 3, active_rooms_count: 2, active_stays_count: 1, active_enrollments_count: 2, cameras_count: 1, ...overrides };
}
const room = { id: second, code: 'UJI-01', name: long, capacity: 1, active_occupancy: 1, is_active: true, has_stay_history: true, has_camera: true, service_class: serviceClass() };
const camera = { id, name: long, source_type: 'rtsp', is_active: true, room, detections_count: 4, has_source_reference: true, version: 'a'.repeat(64) };
const enrollment = { id: second, started_at: '2026-01-02T01:02:03Z', ended_at: null, monthly_price: '321000.05', service_class: serviceClass('vip', { monthly_price: '999999.99' }) };
const stay = { id, started_at: '2026-01-02T02:02:03Z', ended_at: null, room };
const operations = { stay, enrollment };
const account = { id, name: long, email: 'fixture@example.test', role: 'perawat', is_active: true, can: { updateStatus: true, resetPassword: true } };
function props(name) {
    const classes = [serviceClass(), serviceClass('class_2'), serviceClass('class_3')];
    return { accounts: page([account]), account, resident, residents: page([resident]), filters: { search: 'fixture', role: '', status: '', service_class_id: '', room_id: '' },
        classes, serviceClass: classes[0], rooms: name === 'Operations/StartStay' ? page([{ ...room, occupancy: 0, available: 1, eligible_capacity: true }]) : page([room]), room,
        cameras: page([camera]), camera, operations: name === 'Operations/StartStay' ? { stay: null, enrollment } : operations,
        stays: page([stay]), enrollments: page([enrollment]), selection: {}, minimumStartDate: '2026-11-24' };
}

for (const name of pages) {
    test('halaman aktif memakai shell, header, dan data utuh: ' + name, async () => {
        const value = freeze(props(name));
        const before = JSON.stringify(value);
        const html = await render(name, value);
        assert.equal(JSON.stringify(value), before);
        assert.match(html, /class="ui-management-page(?: [^"]*)?"/);
        assert.match(html, /class="ui-management-header"/);
        assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
        assert.doesNotMatch(html, /<video\b|<iframe\b|<canvas\b|type="file"|href="[^"]*\/delete/);
        assert.doesNotMatch(html, /truncate|text-ellipsis|line-clamp/);
        if (/Index|Show|ResetPassword/.test(name) && !name.startsWith('ServiceClasses')) assert.ok(text(html).includes(long), name);
    });
}

test('daftar akun hanya membuka tautan pendaftaran dari akun Keluarga aktif', async () => {
    const eligible = { ...account, role: 'keluarga', name: 'Keluarga aktif' };
    const inactive = { ...eligible, id: second, is_active: false, name: 'Keluarga nonaktif' };
    const caregiver = { ...account, id: id.slice(0, -1) + 'e', name: 'Perawat aktif' };
    const html = await render('Accounts/Index', { ...props('Accounts/Index'), accounts: page([eligible, inactive, caregiver]) });
    assert.deepEqual([...html.matchAll(/href="\/admin\/residents\/create\?family_id=([^"]+)"/g)].map((match) => match[1]), [eligible.id]);
    assert.match(html, /aria-label="Daftarkan lansia untuk Keluarga aktif"/);
});

test('form lansia mempertahankan pemilih Keluarga dan menjelaskan tautan yang kedaluwarsa', async () => {
    const selected = await render('Residents/Create', { initialFamily: { ...family, is_active: true } });
    assert.match(text(selected), /Dipilih: Keluarga fixture \(\s*family@example.test\s*\)/);
    assert.match(selected, /href="\/admin\/accounts\?role=keluarga"/);
    const expired = await render('Residents/Create', { familyUnavailable: true });
    assert.match(text(expired), /Akun keluarga dari tautan tidak tersedia/);
    assert.doesNotMatch(expired, /family@example.test|Dipilih:/);
});

test('detail lansia menyediakan pratinjau awal secara terpisah dari enrollment aktif dan penempatan', async () => {
    const value = props('Residents/Show');
    const unattached = { enrollment: null, stay: null };
    const html = await render('Residents/Show', { ...value, operations: unattached });
    const packageLink = html.match(/<a[^>]*href="[^"]*\/initial-package"[^>]*>Pratinjau paket awal<\/a>/)?.[0] ?? '';
    assert.match(packageLink, /class="ui-button ui-button--primary"/);
    assert.match(html, /\/enrollments\/create"[^>]*>Buat enrollment/);
    for (const props of [value, { ...value, operations: unattached, resident: { ...resident, is_active: false } }]) {
        assert.doesNotMatch(await render('Residents/Show', props), /\/initial-package"/);
    }
    const initialPackage = { service_class: 'VIP fixture', monthly_price: '90000.00',
        planned_start_on: '2026-11-24', period_ends_on: '2026-12-23', activation_status: 'awaiting_payment',
        invoice: { id: second, amount: '90000.00', status: 'cancelled', due_date: '2026-12-01', grace_period_ends_on: '2026-12-04' } };
    const saved = { ...value, operations: unattached, initialPackage };
    assert.doesNotMatch(await render('Residents/Show', saved), /\/initial-package"/);
    assert.match(await render('Residents/Show', saved), /\/initial-package\?view=saved"[^>]*>Lihat paket awal/);
    assert.match(await render('Residents/Show', { ...saved, canReplacePackage: true }), /\/initial-package"[^>]*>Pratinjau tagihan pengganti/);
});

test('lansia wajib onboarding diarahkan ke paket awal sebelum enrollment dan penempatan', async () => {
    for (const pageName of ['Residents/Show', 'Operations/Index']) {
        const value = props(pageName);
        const html = await render(pageName, {
            ...value,
            operations: { enrollment: null, stay: null },
            initialPackageRequired: true,
        });
        assert.equal([...html.matchAll(/\/initial-package"/g)].length, 1, pageName);
        assert.match(html, pageName === 'Residents/Show' ? /\/initial-package"[^>]*>Pratinjau paket awal/ : /\/initial-package"[^>]*>Pilih paket awal/);
        assert.match(text(html), /lunasi tagihan pertama sebelum aktivasi/);
        assert.doesNotMatch(html, /\/enrollments\/create|\/stays\/create/);
    }
});

test('aktivasi paket memakai kelas tetap, tarif snapshot, dan penempatan hanya setelah enrollment', async () => {
    const operations = { enrollment: null, stay: null };
    const initialPackage = { service_class: 'VIP fixture', service_class_id: id, monthly_price: '150000.00',
        planned_start_on: '2026-11-24', period_ends_on: '2026-11-30', activation_today: true, activation_status: 'awaiting_activation',
        invoice: { id: second, amount: '35000.00', status: 'paid', due_date: '2026-12-01', grace_period_ends_on: '2026-12-04' } };
    const detailProps = { ...props('Residents/Show'), operations, initialPackage };
    const ready = await render('Residents/Show', detailProps);
    assert.match(ready, /\/enrollments\/create"[^>]*>Aktifkan layanan/);
    assert.doesNotMatch(ready, /\/stays\/create/);
    const form = await render('Operations/CreateEnrollment', { ...props('Operations/CreateEnrollment'), operations, initialPackage });
    assert.match(text(form), /VIP fixture.*Rp 150\.000,00.*24 Nov 2026/);
    assert.doesNotMatch(form, /1\.234\.567,89|name="service_class_id"|name="monthly_price"/);
    assert.match(form, /<button[^>]*disabled=""[^>]*><svg[^>]*>.*?<\/svg>Aktifkan layanan/);
    assert.match(form, new RegExp(`class="ui-button ui-button--secondary" href="/admin/residents/${id}"`));
    assert.match(text(form), /Penempatan kamar Kamar dipilih setelah enrollment aktif/);
    for (const changes of [{ activation_today: false }, { activation_status: 'awaiting_payment', invoice: { ...initialPackage.invoice, status: 'unpaid' } },
        { activation_status: 'needs_review' }]) {
        const unavailable = { ...initialPackage, ...changes };
        assert.doesNotMatch(await render('Residents/Show', { ...detailProps, initialPackage: unavailable }), /\/enrollments\/create/);
        const form = await render('Operations/CreateEnrollment', { ...props('Operations/CreateEnrollment'), operations, initialPackage: unavailable });
        assert.doesNotMatch(form, /type="submit"/);
    }
    const activated = await render('Residents/Show', { ...detailProps, operations: { stay: null, enrollment },
        initialPackage: { ...initialPackage, activation_status: 'activated' } });
    assert.match(activated, /\/stays\/create"[^>]*>Tentukan kamar/);
    assert.doesNotMatch(activated, /\/enrollments\/create/);
    assert.match(activated, /\/initial-package\?view=saved"[^>]*>Lihat paket awal/);
});

test('paket lunas dengan kamar aktif dapat dibuka sebagai ringkasan tersimpan tanpa form konfirmasi', async () => {
    const savedPackage = { service_class: 'VIP fixture', monthly_price: '1000000.00',
        planned_start_on: '2026-11-25', period_ends_on: '2026-12-24', activation_status: 'activated',
        invoice: { id: second, amount: '1000000.00', status: 'paid', due_date: '2026-12-02', grace_period_ends_on: '2026-12-05' } };
    const details = await render('Residents/Show', { ...props('Residents/Show'), initialPackage: savedPackage });
    assert.match(details, /\/initial-package\?view=saved"[^>]*>Lihat paket awal/);
    assert.doesNotMatch(details, /\/initial-package"[^>]*>Pratinjau/);
    const html = await render('Operations/InitialPackage', { resident, savedPackage, serviceState: 'staying' });
    assert.match(text(html), /Paket awal tersimpan.*VIP fixture.*Rp 1\.000\.000,00.*Lunas.*Layanan Aktif.*25 Nov 2026 – 24 Des 2026/);
    assert.match(html, new RegExp('/admin/billing/invoices/' + second));
    assert.doesNotMatch(html, /Tampilkan pratinjau|Konfirmasi Paket|name="(?:planned_start_on|service_class_id)"/);
});

test('pratinjau menampilkan paket, tarif server, tipe kamar, manfaat, dan tanggal tanpa aksi checkout', async () => {
    const value = props('Operations/InitialPackage');
    const html = await render('Operations/InitialPackage', { ...value,
        selection: { service_class_id: id, planned_start_on: '2026-11-26' } });
    assert.match(text(html), /VIP fixture.*Tarif bulanan Rp 1\.234\.567,89.*Tipe kamar: Kamar privat.*26 Nov 2026/);
    assert.match(html, /role="tablist"[^>]*aria-label="Informasi paket awal"/);
    assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Manfaat kelas \(8\)/);
    assert.match(text(html), /CCTV keluarga \(simulasi\)/);
    assert.match(html, /type="date" min="2026-11-24"/);
    assert.match(text(html), /Paket belum disimpan untuk Keluarga/);
    assert.doesNotMatch(html.slice(html.indexOf('class="ui-management-page"')), /Bayar sekarang|Simpan paket|\/checkout|\/billing\/invoices|name="monthly_price"|name="room_id"/);
    const empty = await render('Operations/InitialPackage', { ...value, classes: [] });
    assert.match(text(empty), /Belum ada paket yang dapat dipilih/);
    assert.doesNotMatch(empty, /Tampilkan pratinjau/);
});

test('estimasi tagihan awal menampilkan prorata server tanpa status invoice atau aksi konfirmasi', async () => {
    const value = props('Operations/InitialPackage');
    const firstInvoicePreview = { period_ends_on: '2026-11-30', chargeable_days: 5, days_in_month: 30,
        amount: '205761.32', due_date: '2026-12-01', grace_period_ends_on: '2026-12-04' };
    const selection = { service_class_id: id, planned_start_on: '2026-11-26' };
    const html = await render('Operations/InitialPackage', { ...value, selection, firstInvoicePreview });
    assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Estimasi tagihan pertama/);
    assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*>Manfaat kelas \(8\)/);
    assert.match(text(html), /Estimasi tagihan pertama.*26 Nov 2026 – 30 Nov 2026/);
    assert.match(text(html), /5 dari 30 hari.*Rp 205\.761,32/);
    assert.match(text(html), /Perkiraan jatuh tempo 1 Des 2026.*Perkiraan akhir masa tenggang 4 Des 2026/);
    assert.doesNotMatch(text(html), /Menunggu Pembayaran|\bLunas\b|Konfirmasi paket/);
    const zero = await render('Operations/InitialPackage', { ...value, selection, firstInvoicePreview: { ...firstInvoicePreview, amount: '0.00' } });
    assert.match(text(zero), /Rp 0,00.*Estimasi tanpa biaya/);
    assert.doesNotMatch(await render('Operations/InitialPackage', { ...value, firstInvoicePreview }), /Estimasi tagihan pertama/);
});

test('paket dapat dikonfirmasi hanya dengan pratinjau dan intent yang diberikan server', async () => {
    const value = props('Operations/InitialPackage');
    const firstInvoicePreview = { period_ends_on: '2026-11-30', chargeable_days: 5, days_in_month: 30,
        amount: '205761.32', due_date: '2026-12-01', grace_period_ends_on: '2026-12-04' };
    const selection = { service_class_id: id, planned_start_on: '2026-11-26' };
    const confirmation = { request_id: id, quote: 'a'.repeat(64) };
    const html = await render('Operations/InitialPackage', { ...value, selection, firstInvoicePreview, confirmation });
    assert.match(text(html), /Konfirmasi Paket/);
    assert.doesNotMatch(html, /name="(?:amount|monthly_price|family_id)"|a{64}/);
    assert.doesNotMatch(await render('Operations/InitialPackage', { ...value, firstInvoicePreview, confirmation }), /Konfirmasi Paket/);
});

for (const [name, key, caption, createHref] of [
    ['Accounts/Index', 'accounts', 'Daftar akun pengguna dan pengaturan akses', '/admin/accounts/create'],
    ['Residents/Index', 'residents', 'Daftar lansia', '/admin/residents/create'],
    ['Rooms/Index', 'rooms', 'Daftar kamar dan okupansi aktif', '/admin/rooms/create'],
    ['Cameras/Index', 'cameras', 'Daftar konfigurasi kamera', '/admin/cameras/create'],
]) {
    test('tabel lokal, seluruh kolom, dan pagination server dipertahankan: ' + name, async () => {
        const value = props(name);
        const next = '/admin/fixture?search=dua%20kata&status=inactive&page=3&room_id=' + second;
        value[key] = page(value[key].data, { total: 41, current_page: 2, last_page: 3, prev_page_url: '/admin/fixture?page=1', next_page_url: next });
        const html = await render(name, value);
        assert.match(html, /role="region"[^>]*tabindex="0"/);
        assert.ok(html.includes('aria-label="' + caption + '"'));
        assert.ok(html.includes('<caption class="sr-only">' + caption + '</caption>'));
        assert.ok((html.match(/scope="col"/g) ?? []).length >= 4);
        assert.ok(html.includes(next.replaceAll('&', '&amp;')));
        assert.match(text(html), /41 .*Halaman 2 dari 3/);
    });
    test('tampilan kosong mempertahankan kolom, pagination, dan aksi pembuatan resmi: ' + name, async () => {
        const html = await render(name, { ...props(name), [key]: page() });
        assert.ok(html.includes('<caption class="sr-only">' + caption + '</caption>'));
        assert.match(html, /<thead><tr><th scope="col">/);
        assert.match(html, /<tbody><\/tbody>/);
        assert.match(html, /class="ui-empty-state"/);
        assert.match(html, /aria-hidden="true" class="ui-empty-state__icon"/);
        assert.match(text(html), /Belum ada/);
        const empty = html.split('class="ui-empty-state"')[1].split('</section>')[0];
        assert.ok(empty.includes('href="' + createHref + '"'));
        assert.match(empty, /aria-disabled="true"[^>]*>[^<]*Sebelumnya/);
        assert.match(empty, /aria-disabled="true"[^>]*>[^<]*Berikutnya/);
        assert.doesNotMatch(empty, /aman seluruhnya|Hapus data|Lihat detail/);
    });
}

test('akun protected mengikuti can server, role dan status tetap terpisah', async () => {
    const html = await render('Accounts/Index', { ...props('Accounts/Index'), accounts: page([
        { ...account, role: 'admin', can: { updateStatus: false, resetPassword: false } },
        { ...account, id: second, name: 'Keluarga fixture', role: 'keluarga', is_active: false, can: { updateStatus: true, resetPassword: false } },
    ]) });
    assert.match(text(html), /Akun dilindungi/);
    assert.match(text(html), /Keluarga.*Nonaktif.*Aktifkan/);
    assert.doesNotMatch(html, /Reset sandi|Nonaktifkan/);
});
test('Kelola lansia menampilkan banner, jumlah global, filter status, dan kamar aktual', async () => {
    const html = await render('Residents/Index', {
        ...props('Residents/Index'), filters: { search: 'keluarga uji', status: 'active' },
        residentCounts: { total: 4, active: 3, inactive: 1 },
        residents: page([{ ...resident, current_room_name: 'Kamar Uji' }, { ...resident, id: second, is_active: false, current_room_name: null }]),
    });
    assert.match(html, /ui-admin-page-banner__inner[\s\S]*4 lansia terdaftar[\s\S]*Kelola lansia/);
    assert.match(html, /Lansia aktif<\/dt><dd>3<\/dd>/);
    assert.match(html, /\/admin\/residents\?search=keluarga\+uji&amp;status=inactive/);
    assert.match(text(html), /Kamar Uji.*Belum ditempatkan/);
    assert.match(html, /aria-label="Cari lansia"/);
});
test('password tetap minimum 8 dan maksimum existing, tanpa aturan browser tambahan', async () => {
    for (const name of ['Accounts/Create', 'Accounts/ResetPassword']) {
        const html = await render(name, props(name));
        assert.match(text(html), /Minimal 8 karakter/);
        assert.match(text(html), /huruf besar.*kecil.*angka/);
        assert.match(text(html), /72 byte/);
        assert.match(named(html, 'password'), /type="password"/);
        assert.match(named(html, 'password'), /maxLength="72"/i);
        assert.doesNotMatch(named(html, 'password'), /minlength|pattern/i);
    }
});
test('Buat akun memakai banner Admin, panduan aktivasi, dan pratinjau identitas', async () => {
    const html = await render('Accounts/Create', {});
    assert.match(html, /ui-admin-page-banner__inner[\s\S]*Buat akun baru[\s\S]*Kembali ke daftar akun/);
    assert.match(html, /aria-label="Alur pembuatan dan aktivasi akun"[\s\S]*Peran dan identitas[\s\S]*Kata sandi awal[\s\S]*Aktivasi di daftar akun/);
    assert.match(html, /value="perawat" checked=""|checked="" value="perawat"/);
    assert.match(html, /ui-account-create__preview" data-role="perawat"[\s\S]*Nama pengguna baru[\s\S]*email@domain\.com/);
    assert.match(html, /Pratinjau di daftar akun<\/h2><span[^>]*>Nonaktif<\/span>/);
});
test('Reset kata sandi menampilkan identitas, status akun, dan tiga kolom tersamarkan', async () => {
    const html = await render('Accounts/ResetPassword', { account: { ...account, role: 'keluarga', is_active: false } });
    assert.match(html, /ui-admin-page-banner__inner[\s\S]*Reset kata sandi[\s\S]*Kembali ke daftar akun/);
    assert.match(html, /Akun yang diperbarui<\/h2><span[^>]*>Nonaktif<\/span>/);
    assert.match(html, /Konfirmasi identitas Admin[\s\S]*Tetapkan kata sandi baru/);
    for (const name of ['current_password', 'password', 'password_confirmation']) {
        assert.match(named(html, name), /type="password"/);
        assert.match(html, new RegExp('aria-controls="' + name + '" aria-label="Tampilkan '));
    }
    assert.match(named(html, 'current_password'), /autoComplete="current-password"/);
    assert.match(named(html, 'password_confirmation'), /aria-describedby="reset-password-rules"/);
});
test('ownership keluarga nonaktif tetap ditampilkan, biodata dan perpindahan adalah form terpisah', async () => {
    const html = await render('Residents/Edit', { ...props('Residents/Edit'), currentRoomName: 'Kamar Uji' }, { url: `/admin/residents/${id}/edit` });
    assert.match(text(html), /Saat ini: Keluarga fixture/);
    assert.match(text(html), /hubungan tetap dipertahankan/i);
    assert.match(text(html), /76 tahun · Kamar Uji/);
    assert.match(html, /ui-admin-page-banner/);
    assert.match(html, /aria-label="Biodata lansia"/);
    assert.match(html, /aria-label="Ubah keluarga penanggung jawab"/);
    assert.match(named(html, 'confirm_reassignment'), /type="checkbox"/);
    assert.match(html, /aria-describedby="family-selector-help family-selector-error"/);
    assert.match(html, /Ubah keluarga<\/button>/);
    assert.match(html, /<button[^>]*disabled=""[^>]*>Ubah keluarga/);
});

for (const [code, yes, no] of [['vip', 8, 0], ['class_2', 5, 3], ['class_3', 4, 4]]) {
    test('manfaat ' + code + ' read-only, matriks final dan harga tetap ditampilkan', async () => {
        const value = serviceClass(code);
        const html = await render('ServiceClasses/Show', { serviceClass: value });
        assert.equal((html.match(/>Ya<\/span>/g) ?? []).length, yes);
        assert.equal((html.match(/>Tidak<\/span>/g) ?? []).length, no);
        assert.match(text(html), /Rp 1\.234\.567,89/);
        assert.match(text(html), /simulasi CCTV untuk lansia VIP yang memenuhi syarat/);
        assert.match(text(html), /insiden setelah identitas terverifikasi, laporan Gait dari observasi yang dapat diatribusikan/);
        assert.match(text(html), /terlepas dari status pembayaran/);
        assert.equal(inputs(html).length, 0);
    });
}
test('kelas NULL berbeda dari nol; legacy tidak canonical tidak memperoleh izin simpan', async () => {
    const html = await render('ServiceClasses/Index', { classes: [serviceClass('vip', { monthly_price: null }), serviceClass('class_2', { monthly_price: '0.00', is_canonical: false })] });
    assert.match(text(html), /Belum diatur/);
    assert.match(text(html), /Rp 0,00/);
    assert.match(text(html), /Konfigurasi manfaat perlu diperiksa/);
    const edit = await render('ServiceClasses/Edit', { serviceClass: serviceClass('vip', { is_canonical: false }) });
    assert.match(edit, /<button[^>]*disabled=""[^>]*><svg[^>]*>[^]*?<\/svg>Simpan perubahan/);
    assert.deepEqual(inputs(edit).map((tag) => tag.match(/name="([^"]+)"/)?.[1]), ['name', 'monthly_price']);
    assert.match(named(edit, 'monthly_price'), /aria-describedby="class-price-hint"/);
});
test('kapasitas, okupansi, histori dan kamera tetap dibedakan', async () => {
    const html = await render('Rooms/Show', { room: { ...room, capacity: 3, active_occupancy: 2, is_active: false } });
    assert.match(text(html), /Nonaktif/);
    assert.match(text(html), /Kapasitas 3 penghuni/);
    assert.match(text(html), /Penghuni aktif 2/);
    assert.match(text(html), /Riwayat masa tinggal Tersedia/);
    assert.match(text(html), /Kamera tertaut Ada/);
    assert.match(text(html), /2 \/ 3 terisi \(67%\)/);
});
test('kamar menampilkan ringkasan server dan pilihan kapasitas khusus untuk pembuatan', async () => {
    const list = await render('Rooms/Index', { ...props('Rooms/Index'), roomSummary: { active: 17, occupied: 8, capacity: 24, vip: 7 } });
    assert.match(text(list), /Total kamar aktif 17 kamar Total penghuni \/ kapasitas 8 \/ 24 tempat Kamar VIP \/ Kelas 1 7 kamar/);
    const create = await render('Rooms/Create', props('Rooms/Create'));
    const options = inputs(create).filter((tag) => tag.includes('name="capacity_choice"'));
    assert.equal(options.length, 4);
    assert.deepEqual(options.map((tag) => tag.match(/value="([^"]+)"/)?.[1]), ['1', '2', '4', 'custom']);
    assert.match(text(create), /1 Tempat \(VIP\) 2 Tempat 4 Tempat Custom/);
    assert.equal(named(create, 'capacity'), undefined);
    assert.doesNotMatch(await render('Rooms/Edit', props('Rooms/Edit')), /name="capacity_choice"/);
});
for (const reason of ['has_stay_history', 'has_camera']) {
    test('kelas kamar tetap terkunci karena ' + reason, async () => {
        const value = { ...room, has_stay_history: false, has_camera: false, [reason]: true };
        const form = { data: { code: 'UJI', name: 'Fixture', service_class_id: id, capacity: '1' }, errors: {}, setData() {} };
        const html = await render('RoomFields', { room: value, classes: [serviceClass()], form });
        assert.match(named(html, 'service_class_id'), /disabled=""/);
        assert.match(named(html, 'capacity'), /min="1"/);
        assert.match(named(html, 'capacity'), /max="2147483647"/);
        assert.match(text(html), /VIP harus berkapasitas tepat 1/);
    });
}
test('kamera hanya status administrasi, tidak memantulkan sumber atau membuat halaman periode', async () => {
    const html = await render('Cameras/Show', { camera: { ...camera, source_reference: 'SECRET_MUST_NOT_RENDER', operating_periods: [{ opened_at: 'SECRET_PERIOD_PROP' }] } });
    assert.match(text(html), /Status administrasi Aktif/);
    assert.match(text(html), /Status aktif menentukan apakah klip CCTV dapat ditayangkan/);
    assert.match(text(html), /nilai disembunyikan/);
    assert.doesNotMatch(html, /SECRET_|<video|<iframe|\/operating-periods|type="datetime/);
    const edit = await render('Cameras/Edit', { camera: { ...camera, source_reference: 'SECRET_MUST_NOT_RENDER' } });
    assert.equal(named(edit, 'source_reference'), undefined);
    assert.match(named(edit, 'source_type'), /disabled=""/);
    assert.match(named(edit, 'source_action'), /disabled=""/);
    assert.match(text(edit), /Kamar dipertahankan/);
    assert.doesNotMatch(edit, /SECRET_MUST_NOT_RENDER/);
});
test('kamera nonaktif dengan deteksi mengunci tipe dan kamar, penggantian sumber tetap eksplisit', async () => {
    const value = { ...camera, is_active: false };
    const form = { data: { room_id: room.id, name: 'Fixture', source_type: 'rtsp', source_action: 'replace', source_reference: '' }, errors: {}, setData() {} };
    const html = await render('CameraFields', { camera: value, form });
    assert.match(named(html, 'source_type'), /disabled=""/);
    assert.doesNotMatch(named(html, 'source_action'), /disabled/);
    assert.match(named(html, 'source_reference'), /type="password"/);
    assert.match(named(html, 'source_reference'), /value=""/);
    assert.match(text(html), /Disimpan terenkripsi tanpa koneksi/);
});
test('jenis sumber legacy tidak diinterpretasi sebagai kamera online', async () => {
    const html = await render('Cameras/Show', { camera: { ...camera, source_type: 'legacy_unknown', has_source_reference: false } });
    assert.match(text(html), /Jenis sumber tidak dikenali/);
    assert.match(text(html), /klip CCTV dapat ditayangkan kepada penonton yang berhak/);
    assert.match(text(html), /Belum diatur/);
});
test('Admin dapat mengunggah dan melihat pratinjau privat pada kamera nonaktif', async () => {
    const path = `/admin/cameras/${camera.id}/simulation/preview`;
    const cameraProps = { ...camera, is_active: false, source_type: 'uploaded_video' };
    const simulation = { status: 'inactive', name: 'Kamera uji', kind: 'simulation_mp4', media_path: path };
    const html = await render('Cameras/Show', { camera: cameraProps, simulation, upload_limit_bytes: 2097152 });
    assert.match(text(html), /Unggah klip MP4.*Maksimal 2 MiB.*Simpan klip/);
    assert.ok(html.includes(`src="${path}"`));
    assert.match(html, /ui-camera-preview__controls/);
    assert.match(html, /ui-camera-preview__upload/);
    assert.doesNotMatch(html.match(/<video\b[^>]*>/)[0], /controls=/);
    const active = await render('Cameras/Show', { camera, simulation: { ...simulation, media_path: 'https://example.test/private.mp4' } });
    assert.match(text(active), /Nonaktifkan kamera sebelum mengganti klip/);
    assert.doesNotMatch(active, /<video\b|name="video"/);
});
test('ringkasan kamera memakai angka server dan tidak menampilkan arsip pada kamera aktif', async () => {
    const value = props('Cameras/Index');
    const active = { ...camera, archive_block_reason: 'Nonaktifkan kamera sebelum mengarsipkannya.', deletion_block_reason: 'Nonaktifkan kamera sebelum menghapusnya.' };
    const eligible = { ...camera, id: second, name: 'Kamera operasional lama', is_active: false, archive_block_reason: null, deletion_block_reason: 'Riwayat dipertahankan.' };
    const html = await render('Cameras/Index', { ...value, cameras: page([active, eligible]), cameraSummary: { total: 5, active: 2, rooms: 5 } });
    assert.match(text(html), /Total kamera terdaftar 5 kamera Aktif administrasi 2 kamera Kamar terpasang 5 kamar/);
    assert.deepEqual(Array.from(html.matchAll(/aria-label="Arsipkan kamera ([^"]+)"/g), (match) => match[1]), [eligible.name]);
    const create = await render('Cameras/Create', props('Cameras/Create'));
    const sourceTypes = inputs(create).filter((control) => control.includes('name="source_type"'));
    assert.deepEqual(sourceTypes.map((control) => control.match(/value="([^"]+)"/)?.[1]), ['webcam', 'uploaded_video', 'rtsp']);
});
test('sumber MP4 saat pendaftaran menampilkan unggahan, batas, dan status tanpa referensi privat', async () => {
    const form = { data: { room_id: room.id, name: 'Fixture', source_type: 'uploaded_video', video: { name: 'klip.mp4', size: 2097152 } },
        errors: {}, progress: { percentage: 25 }, setData() {} };
    const html = await render('CameraFields', { form, uploadLimit: 104857600 });
    assert.match(named(html, 'video'), /type="file"[^>]*required=""/);
    assert.equal(named(html, 'source_reference'), undefined);
    assert.match(text(html), /Maksimal 100 MiB.*klip\.mp4 · 2 MiB/);
    assert.match(html, /<progress[^>]*value="25"/);
    const overflow = await render('CameraFields', { form, uploadLimit: 1048576 });
    assert.match(text(overflow), /Ukuran klip melebihi batas unggah 1 MiB/);
});
test('enrollment kosong, aktif, kelas nonaktif, NULL, dan legacy tetap diblokir sesuai kontrak', async () => {
    const html = await render('Operations/CreateEnrollment', { resident, operations: { stay: null, enrollment: null }, classes: [serviceClass('vip', { monthly_price: null }), serviceClass('class_2', { is_active: false }), serviceClass('class_3', { is_canonical: false })] });
    assert.equal((html.match(/<option[^>]*disabled=""/g) ?? []).length, 3);
    assert.equal(named(html, 'monthly_price'), undefined);
    assert.match(named(html, 'confirm_start'), /required=""/);
    assert.match(text(html), /Tarif kosong ditolak/);
    const blocked = await render('Operations/CreateEnrollment', props('Operations/CreateEnrollment'));
    assert.match(named(blocked, 'service_class_id'), /disabled=""/);
    assert.match(blocked, /<button[^>]*disabled=""[^>]*><svg[^>]*>.*?<\/svg>Buat enrollment/);
    assert.match(html, new RegExp(`class="ui-button ui-button--secondary" href="/admin/residents/${id}/operations"`));
    assert.match(text(html), /Snapshot tarif Pilih kelas terlebih dahulu.*Ketentuan snapshot tarif/);
});
test('stay memerlukan enrollment, kamar penuh atau kapasitas tidak sah tidak dapat dipilih', async () => {
    const value = props('Operations/StartStay');
    value.rooms = page([{ ...room, available: 0, occupancy: 1, eligible_capacity: true }, { ...room, id, available: 1, occupancy: 0, eligible_capacity: false }]);
    const html = await render('Operations/StartStay', value);
    const radios = inputs(html).filter((tag) => tag.includes('type="radio"'));
    assert.equal(radios.length, 2);
    assert.ok(radios.every((tag) => tag.includes('disabled=""') && tag.includes('required=""')));
    assert.match(text(html), /0 kamar tersedia.*Penuh.*Kapasitas perlu diperiksa operator.*Perlu diperiksa/);
    assert.match(html, /<button[^>]*type="submit"[^>]*disabled=""[^>]*>.*?<\/svg>Mulai masa tinggal/);
    assert.match(text(html), /Ketersediaan diperiksa ulang/);
    const blocked = await render('Operations/StartStay', { ...value, operations: { stay: null, enrollment: null } });
    assert.match(blocked, /<fieldset[^>]*disabled=""/);
    assert.match(text(blocked), /Belum ada enrollment aktif/);
});
test('mulai masa tinggal menampilkan header Admin, jumlah kamar pada halaman, dan pilihan tanpa tercentang otomatis', async () => {
    const value = props('Operations/StartStay');
    value.rooms = page([{ ...room, available: 1, occupancy: 0, eligible_capacity: true }], { total: 18, last_page: 2 });
    const html = await render('Operations/StartStay', value, { url: '/admin/residents/' + id + '/stays/create' });
    assert.match(html, /ui-admin-page-banner/);
    assert.match(html, /class="ui-button ui-button--secondary" href="\/admin\/residents\/[^"]+\/operations"/);
    assert.match(text(html), /1 kamar tersedia di halaman ini/);
    assert.match(text(html), /Penghuni aktif 0 \/ 1 Tersedia 1/);
    assert.doesNotMatch(named(html, 'room_id'), /checked=""|disabled=""/);
    assert.match(named(html, 'confirm_start'), /required=""/);
});
test('histori mempertahankan snapshot, dua timestamp dan pagination independen', async () => {
    const base = '/admin/residents/' + id + '/operations';
    const staysUrl = base + '?stays_page=2&enrollments_page=1';
    const enrollmentsUrl = base + '?history=enrollments&stays_page=1&enrollments_page=2';
    const value = { resident, operations, stays: page([stay], { next_page_url: staysUrl }),
        enrollments: page([{ ...enrollment, ended_at: '2026-01-03T02:03:00Z' }], { next_page_url: enrollmentsUrl }) };
    const html = await render('Operations/Index', value, { url: base + '?stays_page=1&enrollments_page=1' });
    assert.match(text(html), /Snapshot tarif: Rp 321\.000,05/);
    assert.doesNotMatch(text(html), /Rp 999\.999,99/);
    assert.match(text(html), /2 Jan 2026, 09\.02 WIB Masih aktif/);
    assert.match(text(html), /2 Jan 2026, 08\.02 WIB 3 Jan 2026, 09\.03 WIB/);
    assert.ok(html.includes(staysUrl.replaceAll('&', '&amp;')));
    assert.ok(html.includes(enrollmentsUrl.replaceAll('&', '&amp;')));
    assert.match(html, /<button[^>]*disabled=""[^>]*>.*?<\/svg>Tutup enrollment/);
    assert.match(html, /aria-current="page"[^>]*><svg[^>]*>.*?<\/svg>Riwayat masa tinggal/);
    const activeEnrollments = await render('Operations/Index', value, { url: enrollmentsUrl });
    assert.match(activeEnrollments, /aria-current="page"[^>]*><svg[^>]*>.*?<\/svg>Riwayat enrollment/);
});
test('riwayat kosong dan NULL tarif tidak diubah menjadi harga/penempatan fiktif', async () => {
    const html = await render('Operations/Index', { resident, operations: { stay: null, enrollment: { ...enrollment, monthly_price: null } }, stays: page(), enrollments: page() });
    assert.match(text(html), /Belum ada masa tinggal aktif/);
    assert.match(text(html), /Snapshot tarif: Belum diatur/);
    assert.match(text(html), /Belum ada riwayat masa tinggal/);
    assert.match(text(html), /Belum ada riwayat enrollment/);
});

test('summary error aman, kontrol terkait, processing menonaktifkan form, dan input tetap ada', async () => {
    const errors = { service_class_id: '<script>fixture</script>', confirm_start: 'Konfirmasi wajib', version: 'Versi berubah' };
    const form = { data: { service_class_id: id }, errors, processing: true, isDirty: true, recentlySuccessful: false };
    const children = [React.createElement(ManagementControl, { key: 'class', as: 'select', id: 'class', field: 'service_class_id', value: id, onChange() {} }, React.createElement('option', { value: id }, 'Fixture')),
        React.createElement('label', { key: 'choice' }, React.createElement(ManagementControl, { type: 'checkbox', field: 'confirm_start', checked: false, onChange() {} }), 'Konfirmasi')];
    const html = await render('Management/ManagementForm', { form, label: 'Form fixture', onSubmit() {}, children });
    assert.match(html, /aria-busy="true"/);
    assert.match(html, /<fieldset disabled=""/);
    assert.match(html, /tabindex="-1" role="alert"/);
    assert.match(html, /&lt;script&gt;fixture&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script/);
    const control = named(html, 'service_class_id');
    assert.match(control, /aria-invalid="true"/);
    const errorId = control.match(/aria-describedby="([^"]+)"/)[1];
    assert.ok(html.includes('id="' + errorId + '"'));
    const choiceId = named(html, 'confirm_start').match(/aria-describedby="([^"]+)"/)[1];
    assert.ok(html.includes('id="' + choiceId + '"'));
    assert.match(html, /value="12345678-1234-4234-8234-123456789abc" selected=""/);
    assert.match(text(html), /Ada perubahan yang belum disimpan/);
});
test('filter tidak mendapat guard editor atau pesan isian belum disimpan', async () => {
    const html = await render('Management/ManagementForm', { form: { errors: {}, isDirty: true, processing: false }, label: 'Filter fixture', kind: 'filters', onSubmit() {} });
    assert.doesNotMatch(html, /belum disimpan|role="alert"/);
});
test('feedback aksi menampilkan error teks aman dan tujuan fokus tanpa status sukses optimistis', async () => {
    const html = await render('Management/ManagementActionFeedback', { errors: { status: '<img src=x>' } });
    assert.match(html, /tabindex="-1" role="alert"/);
    assert.match(text(html), /Tindakan belum dapat disimpan/);
    assert.doesNotMatch(html, /<img|Berhasil/);
});
test('CSS management memakai tokens, reflow, target44px, tabel lokal dan tidak menambah animasi', () => {
    const css = fs.readFileSync(new URL('../../resources/css/app.css', import.meta.url), 'utf8');
    const management = css.slice(css.indexOf('/* UI-4:'), css.indexOf('@source'));
    assert.match(management, /--color-ui-primary/);
    assert.match(management, /minmax\(0, 1fr\)/);
    assert.match(management, /@media \(min-width: 48rem\)/);
    assert.match(management, /@media \(min-width: 64rem\)/);
    assert.match(management, /min-height: var\(--spacing-ui-control\)/);
    assert.match(management, /overflow-wrap: anywhere/);
    assert.doesNotMatch(management, /animation:|transition:|text-overflow:|line-clamp|overflow: hidden/);
});
