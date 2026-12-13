import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { createInertiaApp } from '@inertiajs/react';
import { createServer } from './isolatedVite.mjs';
import react from '@vitejs/plugin-react';
import { parseAst } from 'rolldown/parseAst';
import focusFormErrors from '../../resources/js/utils/focusFormErrors.js';

const id = '12345678-1234-4234-8234-123456789abc';
const second = '12345678-1234-4234-8234-123456789abd';
const instant = '2026-11-12T01:02:03.123456Z';
const long = 'Nama keluarga fixture ' + 'abcdefghij'.repeat(30);
let vite;
const components = {};
before(async () => {
    vite = await createServer({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false, envDir: false,
        plugins: [react()], server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, include: [] } });
    for (const [name, path] of Object.entries({
        Dashboard: 'pages/Family/Dashboard', Index: 'pages/Family/Residents/Index', Show: 'pages/Family/Residents/Show', Monitoring: 'pages/Family/Monitoring',
        Resident: 'components/Family/FamilyResidentCard', Details: 'components/Family/FamilyResidentDetails',
        Service: 'components/Family/FamilyServiceSummary', Benefits: 'components/Family/FamilyBenefitAvailability', Refresh: 'components/Family/FamilyRefresh',
    })) components[name] = (await vite.ssrLoadModule('/resources/js/' + path + '.jsx')).default;
});
after(async () => { await vite?.close(); });
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const freeze = (value) => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
async function render(name, props, { role = 'keluarga', userName = long, url = '/keluarga' } = {}) {
    const Page = () => React.createElement(components[name], props);
    const result = await createInertiaApp({
        page: { component: 'Fixture', props: { auth: { user: { id: second, role, name: userName, home_url: '/keluarga' } }, flash: {}, errors: {} }, url, version: null },
        resolve: () => Page, render: renderToString, setup: ({ App, props: appProps }) => React.createElement(App, appProps),
    });
    return result.body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
}
function catalog(code = 'vip') {
    return { room_type: code === 'vip' ? 'private' : 'shared', instant_verified_emergency: true, verified_incident_summary: true,
        monthly_gait_report: true, weekly_gait_report: code !== 'class_3', daily_gait_report: code === 'vip', family_live_cctv: code === 'vip' };
}
function service(state = 'staying', code = 'vip') {
    const valid = ['staying', 'enrollment_only'].includes(state);
    return { state, catalog_benefits: valid ? catalog(code) : null,
        enrollment: valid ? { started_at: '2026-01-01T01:02:03.654321Z', monthly_price: '1234567.89', service_class: { code, name: 'Kelas fixture ' + code, room_type: code === 'vip' ? 'private' : 'shared' } } : null,
        stay: state === 'staying' ? { room_code: 'UJI-01', room_name: 'Kamar fixture panjang ' + 'x'.repeat(150), started_at: '2026-02-01T01:02:03.654321Z' } : null };
}
function resident(overrides = {}) { return { id, name: long, birth_date: '1950-01-02', age: 73, is_active: true, service: service(), ...overrides }; }
const page = (data = [], overrides = {}) => ({ data, total: data.length, current_page: 1, last_page: 1, prev_page_url: null, next_page_url: null, ...overrides });
const filters = { search: '', status: '', per_page: 5 };
test('detail paket awal menampilkan tagihan Lunas dan aktivasi secara terpisah', async () => {
    const initial_package = {
        service_class: 'VIP', monthly_price: '123456.00', planned_start_on: '2026-11-25', period_ends_on: '2026-11-30',
        activation_status: 'awaiting_activation',
        invoice: { id: second, amount: '24691.20', status: 'paid', due_date: '2026-12-01', grace_period_ends_on: '2026-12-04' },
    };
    const source = { as_of: instant, resident: resident({ initial_package, service: service('none') }) };
    const html = await render('Show', source);
    assert.match(text(html), /Tagihan pertama Lunas Rp 24\.691,20 Lunas — Menunggu Aktivasi/);
    assert.match(text(html), /Paket awal dan tagihan pertama.*VIP.*Rp 123\.456,00.*Rp 24\.691,20/);
    assert.match(html, new RegExp('/keluarga/tagihan/' + second));
    assert.doesNotMatch(html, /\/admin\/billing\/invoices|financial_ownership_period_id/);
    const bare = await render('Show', { ...source, resident: resident({ service: service('none') }) });
    assert.doesNotMatch(text(bare), /Paket awal dan tagihan pertama/);
});
test('progres onboarding berasal dari tagihan, pengajuan, enrollment, dan penempatan terkini', async () => {
    for (const [invoiceStatus, payment, activation, state, label] of [
        ['unpaid', null, 'awaiting_payment', 'none', 'Menunggu Pembayaran'],
        ['unpaid', 'pending', 'awaiting_payment', 'none', 'Menunggu Konfirmasi Admin'],
        ['unpaid', 'rejected', 'awaiting_payment', 'none', 'Pembayaran Ditolak'],
        ['paid', 'verified', 'awaiting_activation', 'none', 'Lunas — Menunggu Aktivasi'],
        ['paid', 'verified', 'activated', 'enrollment_only', 'Menunggu Penempatan Kamar'],
        ['paid', 'verified', 'activated', 'staying', 'Layanan Aktif'],
        ['paid', 'verified', 'activated', 'none', 'Layanan tidak aktif'],
        ['cancelled', 'rejected', 'needs_review', 'none', 'Perlu review Admin'],
    ]) {
        const initial_package = {
            service_class: 'VIP', monthly_price: '123456.00', planned_start_on: '2026-11-25', period_ends_on: '2026-11-30',
            activation_status: activation, latest_payment_status: payment,
            invoice: { id: second, amount: '24691.20', status: invoiceStatus, due_date: '2026-12-01', grace_period_ends_on: '2026-12-04' },
        };
        const html = await render('Show', { as_of: instant, resident: resident({ initial_package, service: service(state) }) });
        assert.match(text(html), new RegExp('Progres layanan ' + label));
        assert.equal(html.includes('UJI-01'), state === 'staying');
        assert.equal(html.includes('melihat alasan penolakan'), invoiceStatus === 'unpaid' && payment === 'rejected');
        assert.doesNotMatch(html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? '', /href="[^"]*(?:cctv|gait)|<video\b/i);
    }
});
const summary = { residents: 6, active_residents: 4, staying: 3, enrolled: 5, needs_review: 1, without_service: 0 };
const emptySummary = { residents: 0, active_residents: 0, staying: 0 };
function props(name) {
    if (name === 'Dashboard') return { summary, residents: page([resident()]), as_of: instant };
    if (name === 'Index') return { summary: { residents: 2, active_residents: 1, staying: 1 }, residents: page([resident(), resident({ id: second, name: 'Nama kedua', is_active: false, service: service('enrollment_only') })]), filters, as_of: instant, errors: {} };
    return { resident: resident(), as_of: instant };
}
const inputs = (html) => [...html.matchAll(/<(?:input|select)\b[^>]*>/g)].map((match) => match[0]);
const withoutBrandImage = (html) => html.replace(/<img\b[^>]*class="ui-brand-mark"[^>]*src="\/resources\/images\/silansia-brand-mark\.png"[^>]*>/g, '');

for (const name of ['Dashboard', 'Index', 'Show']) {
    test('portal aktif menjaga props, h1 tunggal, shell dan nama panjang: ' + name, async () => {
        const value = freeze(props(name)), before = JSON.stringify(value);
        const html = await render(name, value, { userName: name === 'Dashboard' ? long : 'Akun keluarga fixture' });
        assert.equal(JSON.stringify(value), before);
        assert.match(html, /class="ui-family-page(?: ui-family-(?:dashboard|directory|detail))?"/);
        assert.match(html, /class="ui-admin-page-banner ui-theme-silansia".*class="ui-family-header".*<h1/);
        assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
        assert.ok(text(html).includes(long));
        assert.match(html, /href="\/keluarga"/);
        assert.match(html, /href="\/keluarga\/residents"/);
        assert.doesNotMatch(html, /href="\/(?:admin|monitoring|notifications)|aria-label="Notifikasi|ui-notification-bell/);
        assert.doesNotMatch(withoutBrandImage(html), /<video\b|<iframe\b|<canvas\b|<img\b|truncate|line-clamp|text-ellipsis/);
        assert.doesNotMatch(html, /Memuat…|aria-busy="true"|type="file"/);
        const timestamps = [...html.matchAll(/\bdatetime="([^"]+)"/gi)].map((match) => match[1]);
        assert.ok(timestamps.includes(instant));
        assert.match(text(html), /WIB/);
    });
}

test('detail Keluarga mengarahkan status pembayaran ke daftar Tagihan tanpa menebak status per lansia', async () => {
    const html = await render('Show', { ...props('Show'), resident: resident({ service: service('none') }) });
    assert.match(html, /href="\/keluarga\/tagihan"[^>]*>Lihat tagihan<\/a>/);
    assert.match(text(html), /periksa status pembayaran|memeriksa status pembayaran/);
    assert.match(text(html), /Belum ada layanan yang berlaku/);
    assert.doesNotMatch(text(html), /\bLunas\b|\bUnpaid\b|Menunggu pembayaran/);
});
test('dashboard mendahulukan ringkasan administratif dan menaruh muat ulang pada banner', async () => {
    const value = { summary: { residents: 3, active_residents: 2, staying: 1, enrolled: 2, needs_review: 1 }, residents: page([resident()], { total: 3 }), as_of: instant };
    const html = await render('Dashboard', value);
    assert.ok(html.indexOf('Ringkasan administratif') < html.indexOf('Aksi cepat'));
    assert.ok(html.indexOf('Aksi cepat') < html.indexOf('Lansia keluarga Anda'));
    const actions = html.match(/<section[^>]*aria-labelledby="family-quick-actions-heading"[\s\S]*?<\/section>/)?.[0] ?? '';
    assert.deepEqual([...actions.matchAll(/href="([^"]+)"/g)].map(match => match[1]), [
        '/keluarga/monitoring/cctv', '/keluarga/insiden', '/keluarga/laporan-gait', '/keluarga/notifikasi',
    ]);
    assert.match(html, /ui-family-header.*Muat ulang data.*<\/header>/);
    assert.match(text(html), /Lansia terkait 3 Lansia aktif administratif 2 Masa tinggal tercatat 1 Layanan tercatat 2 Informasi perlu diperiksa 1/);
    assert.match(text(html), /3 data · Halaman 1 dari 1/);
    assert.match(text(html), /perlu diperiksa Admin/);
    assert.equal((html.match(/class="ui-family-counts"/g) ?? []).length, 1);
});
test('dashboard mengikuti halaman lansia dari server dan mempertahankan akses daftar lengkap', async () => {
    const residents = Array.from({ length: 3 }, (_, index) => resident({ id: id.slice(0, -1) + index, name: 'Urutan server ' + (3 - index) }));
    const html = await render('Dashboard', { summary: { ...summary, residents: 8, needs_review: 0 },
        residents: page(residents, { total: 8, current_page: 2, last_page: 3, prev_page_url: '/keluarga?page=1', next_page_url: '/keluarga?page=3' }), as_of: instant });
    assert.equal((html.match(/class="ui-family-resident"/g) ?? []).length, 3);
    assert.ok(html.indexOf('Urutan server 3') < html.indexOf('Urutan server 1'));
    assert.match(text(html), /8 data · Halaman 2 dari 3/);
    assert.match(html, /href="\/keluarga\?page=1"[^>]*>Sebelumnya<\/a>/);
    assert.match(html, /href="\/keluarga\?page=3"[^>]*>Berikutnya<\/a>/);
    assert.match(html, /href="\/keluarga\/residents"[^>]*>Lihat daftar lengkap/);
    assert.doesNotMatch(html, /ui-family-notice--warning/);
});
test('dashboard kosong menjelaskan hubungan, tanpa pendaftaran atau kesimpulan aman', async () => {
    const html = await render('Dashboard', { summary: { residents: 0, active_residents: 0, staying: 0, enrolled: 0, needs_review: 0 }, residents: page(), as_of: instant });
    assert.match(html, /class="ui-empty-state"/);
    assert.match(text(html), /Belum ada lansia yang terhubung/);
    assert.match(text(html), /Hubungi Admin panti/);
    assert.doesNotMatch(html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? '', /href="\/(?:admin|perawat|monitoring|notifications)(?:["/])|href="[^"]*\/(?:create|register)(?:["/])/);
    assert.match(text(html), /Tidak adanya data bukan bukti kondisi aman/);
    assert.match(html, /href="\/keluarga\/tagihan"[^>]*>Tagihan /);
    assert.match(text(html), /0 data · Halaman 1 dari 1/);
    assert.equal((html.match(/aria-disabled="true"/g) ?? []).length, 2);
    assert.match(text(html), /Lihat tagihan dan status pembayaran simulasi/);
});
test('multi-resident list memakai hanya IDs dari data yang diberikan, mempertahankan urutan dan status', async () => {
    const value = props('Index');
    const html = await render('Index', value, { url: '/keluarga/residents' });
    const list = html.match(/<ul class="ui-family-residents">([\s\S]*?)<\/ul>/)?.[1];
    assert.ok(list);
    assert.ok(list.includes(long));
    assert.ok(list.includes('Nama kedua'));
    assert.ok(list.indexOf(long) < list.indexOf('Nama kedua'));
    for (const item of value.residents.data) assert.ok(html.includes('href="/keluarga/residents/' + item.id + '"'));
    assert.match(text(html), /Lansia aktif administratif/);
    assert.match(text(html), /Lansia nonaktif administratif/);
    assert.match(text(html), /73 tahun/); // No client-side age recalculation.
    assert.match(text(html), /belum ada masa tinggal aktif/);
    assert.equal((html.match(/>Lihat detail\s*<span/g) ?? []).length, 2);
});
test('daftar lansia menampilkan ringkasan seluruh hasil filter sebelum formulir dan muat ulang di banner', async () => {
    const value = props('Index');
    const html = await render('Index', { ...value, summary: { residents: 23, active_residents: 18, staying: 7 }, filters: { ...filters, search: 'demo' } });
    assert.match(html, /ui-family-header.*Muat ulang data.*<\/header>/);
    assert.ok(html.indexOf('Ringkasan lansia sesuai filter') < html.indexOf('Filter lansia keluarga'));
    assert.match(text(html), /Lansia terhubung 23 Aktif administratif 18 Layanan &amp; masa tinggal tercatat 7/);
});
for (const [name, value, expected] of [
    ['tanpa hubungan', { summary: emptySummary, residents: page(), filters, as_of: instant }, /Belum ada lansia yang terhubung/],
    ['filter tanpa hasil', { summary: emptySummary, residents: page(), filters: { ...filters, search: 'fixture' }, as_of: instant }, /Belum ada lansia yang sesuai di halaman ini/],
    ['halaman di luar hasil', { summary: { residents: 20, active_residents: 20, staying: 0 }, residents: page([], { total: 20, current_page: 4, last_page: 2 }), filters, as_of: instant }, /Belum ada lansia yang sesuai di halaman ini/],
]) {
    test('empty list membedakan ' + name, async () => {
        const html = await render('Index', value);
        assert.match(text(html), expected);
        assert.match(html, /class="ui-empty-state"/);
        assert.doesNotMatch(html, /href="[^"]*\/(?:create|register)"/);
    });
}
test('pilihan 5 sampai 25 tampil di footer sebelum tombol halaman dan mempertahankan URL server', async () => {
    const next = '/keluarga/residents?search=dua%20kata&status=inactive&per_page=20&page=3';
    const value = { ...props('Index'), filters: { search: 'dua kata', status: 'inactive', per_page: 20 } };
    value.residents = page(value.residents.data, { total: 65, current_page: 2, last_page: 3, prev_page_url: '/keluarga/residents?page=1', next_page_url: next });
    const html = await render('Index', value);
    const form = html.match(/<form\b[^>]*>[\s\S]*?<\/form>/)?.[0] ?? '';
    const footer = html.match(/<nav\b[^>]*aria-label="Halaman lansia keluarga"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? '';
    assert.deepEqual(inputs(form).map((tag) => tag.match(/name="([^"]+)"/)?.[1]), ['search', 'status']);
    assert.match(html, /maxLength="100"/i);
    assert.deepEqual([...footer.matchAll(/<option\b[^>]*>(\d+)<\/option>/g)].map((match) => Number(match[1])), [5, 10, 15, 20, 25], footer);
    assert.match(footer, /<option\b[^>]*selected=""[^>]*>20<\/option>/);
    assert.ok(footer.indexOf('</select>') < footer.indexOf('Sebelumnya'));
    assert.ok(html.includes(next.replaceAll('&', '&amp;')));
    assert.match(text(html), /65 data · Halaman 2 dari 3/);
    assert.doesNotMatch(html, /name="(?:family_id|sort|room_id|service_class_id)"/);
});
test('error filter terhubung, aman sebagai teks, dan summary bisa difokuskan', async () => {
    const html = await render('Index', { ...props('Index'), errors: { search: '<script>fixture</script>', status: 'Status tidak valid', per_page: 'Jumlah tidak valid', filters: 'Filter tidak diizinkan' } });
    assert.match(html, /tabindex="-1" role="alert"/);
    assert.match(html, /&lt;script&gt;fixture&lt;\/script&gt;/);
    for (const name of ['search', 'status']) {
        const tag = inputs(html).find((input) => input.includes('name="' + name + '"'));
        assert.match(tag, /aria-invalid="true"/);
        const errorId = tag.match(/aria-describedby="([^"]+)"/)[1];
        assert.ok(html.includes('id="' + errorId + '"'));
    }
    assert.match(text(html), /Filter tidak diizinkan/);
    assert.match(text(html), /Jumlah tidak valid/);
});

for (const state of ['none', 'enrollment_only', 'staying', 'needs_review', 'legacy_unknown', 'constructor']) {
    test('service state dipresentasikan tanpa inferensi histori: ' + state, async () => {
        const value = service(state);
        const html = await render('Show', { resident: resident({ service: value }), as_of: instant });
        assert.match(text(html), /Layanan dan kamar saat ini/);
        if (['staying', 'enrollment_only'].includes(state)) {
            assert.ok(text(html).includes(value.enrollment.service_class.name));
            assert.match(text(html), /Rp 1\.234\.567,89/);
            assert.match(text(html), /bukan tagihan atau status pembayaran/);
            assert.ok(html.includes(value.enrollment.started_at));
        } else {
            assert.doesNotMatch(text(html), /Rp |Kelas fixture|Kamar fixture panjang/);
            assert.match(text(html), /Ketentuan kelas belum dapat ditampilkan/);
        }
        if (state === 'staying') {
            assert.ok(text(html).includes(value.stay.room_name));
            assert.ok(html.includes(value.stay.started_at));
            assert.match(text(html), /tidak menunjukkan lokasi fisik/);
        } else if (state === 'enrollment_only') assert.match(text(html), /Belum ada masa tinggal aktif/);
        if (state === 'needs_review') assert.match(text(html), /Informasi layanan belum dapat dipastikan/);
        if (['legacy_unknown', 'constructor'].includes(state)) assert.match(text(html), /Informasi layanan belum tersedia/);
    });
}
for (const [amount, expected] of [[null, 'Tarif belum tercatat'], ['0.00', 'Rp 0,00'], ['123456789012.34', 'Rp 123.456.789.012,34']]) {
    test('snapshot tarif tetap ' + amount + ', tidak memakai tarif master', async () => {
        const value = service();
        value.enrollment.monthly_price = amount;
        value.enrollment.service_class.monthly_price = '999.99';
        const html = await render('Service', { service: freeze(value) });
        assert.ok(text(html).includes(expected));
        assert.doesNotMatch(text(html), /Rp 999,99/);
    });
}
test('histori tersisip tidak dijadikan layanan sekarang atau dibuka bagi keluarga', async () => {
    const value = resident({ service: { ...service('none'), stays: [{ room_name: 'PRIVATE_HISTORY_ROOM' }], enrollments: [{ monthly_price: '999.99' }] }, stays: [{ room_name: 'PRIVATE_HISTORY_ROOM' }], fall_incidents: ['PRIVATE_INCIDENT'], gait_observations: ['PRIVATE_GAIT'] });
    const html = await render('Show', { resident: value, as_of: instant });
    assert.doesNotMatch(html, /PRIVATE_|Rp 999/);
    assert.match(text(html), /Histori masa tinggal dan layanan belum tersedia/);
});
test('needs_review menahan detail dan katalog meski props tak konsisten tersisip', async () => {
    const value = { ...service(), state: 'needs_review' };
    const html = await render('Show', { resident: resident({ service: value }), as_of: instant });
    assert.doesNotMatch(html, /Kelas fixture|Kamar fixture panjang|Rp |Tercantum dalam kelas/);
    assert.match(text(html), /Hubungi Admin panti untuk pemeriksaan/);
});
test('konteks layanan parsial tidak menghasilkan harga/jenis kamar rekaan', async () => {
    const value = { ...service(), enrollment: {}, stay: { room_code: null, room_name: null, started_at: null } };
    const html = await render('Service', { service: value });
    assert.match(text(html), /Jenis kamar belum tersedia/);
    assert.match(text(html), /Tarif belum tercatat/);
    assert.match(text(html), /Kode belum tersedia/);
    assert.doesNotMatch(text(html), /Rp undefined|NaN|Invalid Date/);
});
test('tanpa enrollment pada payload parsial, kamar dan katalog tidak disimpulkan berlaku', async () => {
    const value = { ...service(), enrollment: null };
    const html = await render('Show', { resident: resident({ service: value }), as_of: instant });
    assert.doesNotMatch(html, /Kamar fixture panjang|Tercantum dalam kelas|Rp /);
    assert.match(text(html), /Informasi layanan belum tersedia/);
});
test('flag katalog yang tidak tersedia tidak disimpulkan sebagai tidak tercantum', async () => {
    const html = await render('Benefits', { catalog: {} });
    assert.equal((html.match(/>Ketentuan belum tersedia<\/span>/g) ?? []).length, 6);
    assert.doesNotMatch(html, />Tidak tercantum dalam kelas<\/span>/);
});
test('detail menampilkan keputusan entitlement server dan tautan Tagihan per lansia', async () => {
    const entitlement = { as_of: instant, benefits: {
        instant_verified_emergency: { status: 'unavailable', reason: 'Notifikasi belum tersedia di portal.' },
        verified_incident_summary: { status: 'allowed', reason: 'Sumber terverifikasi pada fixture.' },
        monthly_gait_report: { status: 'payment_restricted', reason: 'Tagihan lansia ini lewat tenggang.' },
        weekly_gait_report: { status: 'needs_review', reason: 'Informasi tagihan perlu diperiksa.' },
        daily_gait_report: { status: 'not_in_class', reason: 'Tidak termasuk paket layanan.' },
        family_live_cctv: { status: 'constructor' },
    } };
    const first = await render('Show', { resident: resident({ service: service('staying', 'class_2'), entitlement }), as_of: instant });
    assert.match(text(first), /Notifikasi keluarga setelah verifikasi Belum tersedia Termasuk paket layanan/);
    assert.match(text(first), /Riwayat insiden terverifikasi Tersedia/);
    assert.match(first, new RegExp('href="/keluarga/insiden\\?resident_id=' + id + '"'));
    assert.match(text(first), /Rekap gait bulanan Dibatasi karena tunggakan Tagihan lansia ini lewat tenggang\./);
    assert.match(text(first), /Rekap gait mingguan Perlu pemeriksaan/);
    assert.match(text(first), /Laporan gait harian Tidak termasuk paket/);
    assert.match(text(first), /CCTV keluarga \(simulasi\) Perlu pemeriksaan/);
    assert.match(first, /href="\/keluarga\/tagihan"[^>]*>Lihat Tagihan untuk menyelesaikan tunggakan<\/a>/);
    assert.doesNotMatch(first.replaceAll('href="/keluarga/monitoring/cctv"', ''), /<video\b|href="[^"]*\/(?:cctv|gait|notifications)/i);
    const other = await render('Show', { resident: resident({ id: second, entitlement: { as_of: instant, benefits: {
        monthly_gait_report: { status: 'unavailable', reason: 'Belum tersedia di portal.' },
    } } }), as_of: instant });
    assert.doesNotMatch(other, /Dibatasi karena tunggakan|menyelesaikan tunggakan/);
    assert.match(text(other), /Rekap gait bulanan Belum tersedia/);
});
test('halaman keluarga memisahkan dua tampilan insiden dan laporan terbatas tanpa merender data privat', async () => {
    const selected = { id, name: 'Lansia fixture' };
    const row = { id: second, status: 'resolved', occurred_at: instant, verified_at: instant, notes: 'PRIVATE-NOTES' };
    for (const mode of ['notifications', 'incidents']) {
        const html = await render('Monitoring', { mode, residents: [selected], selected, access: { status: 'allowed' }, records: page([row]) });
        assert.match(text(html), /Jatuh terverifikasi oleh Perawat Kejadian .* Diverifikasi .* Selesai ditangani/);
        assert.match(html, /ui-family-monitoring__event-icon.*<svg[^>]*aria-hidden="true"/);
        assert.doesNotMatch(html, /PRIVATE-NOTES/);
        assert.equal(html.includes('Lihat riwayat insiden'), mode === 'notifications');
    }
    const range = { mode: 'gait', residents: [selected], selected, period: 'weekly', date: '2026-12-12', today: '2026-12-12', from: '2026-12-07', until: '2026-12-13', counts: [{ category: 'walking_normal', total: 12345 }] };
    const allowed = await render('Monitoring', { ...range, access: { status: 'allowed' } });
    assert.match(text(allowed), /7 Des 2026.*13 Des 2026.*Berjalan normal 12345/);
    const restricted = await render('Monitoring', { ...range, access: { status: 'payment_restricted' } });
    assert.match(text(restricted), /Dibatasi karena tunggakan.*Buka Tagihan/);
    assert.doesNotMatch(text(restricted), /\b12345\b/);
});
test('detail menampilkan MP4 simulasi dari URL privat lansia yang sama setelah entitlement mengizinkan', async () => {
    const privatePath = `/keluarga/residents/${id}/camera/${second}/media`;
    const renderCamera = (status, path = privatePath, kind = 'simulation_mp4', cameraStatus = 'active') => render('Show', { as_of: instant, resident: resident({
        camera: { kind, status: cameraStatus, name: 'Kamera fixture', media_path: path },
        entitlement: { benefits: { family_live_cctv: { status } } },
    }) });
    const html = await renderCamera('allowed');
    const video = html.match(/<video\b[^>]*>/)[0];
    assert.match(video, /\bautoPlay=""|\bautoplay=""/i);
    assert.match(video, /\bmuted=""/);
    assert.match(video, /\bloop=""/);
    assert.doesNotMatch(video, /\bcontrols=/);
    assert.match(text(html), /Layar penuh/);
    assert.ok(html.includes(`src="${privatePath}"`));
    assert.match(text(html), /Video simulasi CCTV.*CCTV keluarga \(simulasi\) Tersedia/);
    const inactive = await renderCamera('allowed', null, 'simulation_mp4', 'inactive');
    assert.match(text(inactive), /Simulasi CCTV Nonaktif Kamera fixture Kamera dinonaktifkan oleh Admin/);
    assert.match(text(inactive), /CCTV keluarga \(simulasi\) Tersedia Kamera nonaktif/);
    assert.doesNotMatch(inactive, /<video\b|\/camera\/[^" ]+\/media/);
    for (const denied of ['payment_restricted', 'not_in_class', 'needs_review', 'unavailable']) {
        assert.doesNotMatch(await renderCamera(denied), /<video\b/);
    }
    assert.doesNotMatch(await renderCamera('allowed', privatePath.replace(id, second)), /<video\b/);
    const invalidSource = await renderCamera('allowed', 'https://example.test/private.mp4');
    assert.doesNotMatch(invalidSource, /<video\b|example\.test/);
    assert.match(text(invalidSource), /CCTV keluarga \(simulasi\) Belum tersedia Sumber video belum tersedia/);
    assert.doesNotMatch(await renderCamera('allowed', privatePath, 'webcam'), /<video\b/);
});
for (const [code, entitled, absent] of [['vip', 6, 0], ['class_2', 4, 2], ['class_3', 3, 3]]) {
    test('katalog ' + code + ' tetap terpisah dari ketersediaan runtime', async () => {
        const html = await render('Benefits', { catalog: freeze(catalog(code)) });
        assert.equal((html.match(/>Tercantum dalam kelas<\/span>/g) ?? []).length, entitled);
        assert.equal((html.match(/>Tidak tercantum dalam kelas<\/span>/g) ?? []).length, absent);
        assert.equal((html.match(/>Belum tersedia di portal<\/span>/g) ?? []).length, 6);
        assert.match(text(html), /terlepas dari pembayaran/);
        assert.match(text(html), code === 'vip' ? /Tipe kamar dalam paket: Kamar privat/ : /Tipe kamar dalam paket: Kamar bersama/);
        assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map(match => match[1]), ['/keluarga/tagihan']);
        assert.doesNotMatch(html, /<button\b/);
        assert.match(text(html), /Tagihan saat layanannya tersedia pada lingkungan ini/);
        assert.match(text(html), /bukan bukti kondisi aman atau pembayaran lunas/);
    });
}
test('NULL/unknown data memberi label, tanpa fallback ID atau field keluarga lain', async () => {
    const value = { name: '', birth_date: null, age: null, is_active: null, service: null, family: { name: 'PRIVATE_OTHER_FAMILY', email: 'PRIVATE_EMAIL' } };
    const html = await render('Details', { resident: value });
    assert.match(text(html), /Belum tersedia/);
    assert.doesNotMatch(html, /PRIVATE_|Invalid Date|NaN|undefined/);
    const card = await render('Resident', { resident: value, showAge: true });
    assert.match(text(card), /Status administratif belum tersedia/);
    assert.match(text(card), /Informasi layanan belum tersedia/);
    assert.doesNotMatch(card, /href=|\/undefined|\/null/);
    const refresh = await render('Refresh', { asOf: null });
    assert.match(text(refresh), /Tidak tersedia/);
    assert.doesNotMatch(refresh, /datetime=|Memuat…|role="alert"/i);
});
test('biodata invalid tanggal tidak melempar atau mengarang umur', async () => {
    const html = await render('Details', { resident: resident({ birth_date: 'not-a-date', age: null }) });
    assert.match(text(html), /Tanggal lahir Belum tersedia/);
    assert.match(text(html), /Usia saat data dimuat Belum tersedia/);
    assert.doesNotMatch(html, /datetime="not-a-date"|\bNaN\b|Invalid Date/i);
});
test('tautan detail tetap mempunyai nama aksesibel ketika nama lansia belum tersedia', async () => {
    const html = await render('Resident', { resident: resident({ name: '' }) });
    assert.match(html, /aria-label="Lihat detail lansia"/);
    assert.match(text(html), /Nama belum tersedia/);
    assert.ok(html.includes('href="/keluarga/residents/' + id + '"'));
});
test('detail hanya merender whitelist, tanpa source kamera, notes, raw AI, jurnal atau URL staf', async () => {
    const value = resident({ family: { name: 'PRIVATE_FAMILY', email: 'PRIVATE_EMAIL' }, medical_notes: 'PRIVATE_MEDICAL', notes: 'PRIVATE_NOTES',
        camera: { source_reference: 'PRIVATE_CAMERA' }, ai_detections: ['PRIVATE_AI'], incident_actions: ['PRIVATE_JOURNAL'], payments: ['PRIVATE_PAYMENT'], family_id: 'PRIVATE_OWNER' });
    const html = await render('Show', { resident: value, as_of: instant });
    assert.doesNotMatch(html, /PRIVATE_|href="\/(?:admin|monitoring|notifications)|<video|type="file"/);
    assert.doesNotMatch(html.replaceAll('href="/keluarga/monitoring/cctv"', ''), /href="[^"]*\/(?:edit|create|cctv|gait|incidents|billing|payments)"/);
    assert.equal(inputs(html).length, 0);
});
test('nama/error di-escape, tidak disembunyikan atau menjadi HTML', async () => {
    const html = await render('Show', { resident: resident({ name: '<img src=x onerror=fixture>' }), as_of: instant });
    assert.match(html, /&lt;img src=x onerror=fixture&gt;/);
    assert.doesNotMatch(withoutBrandImage(html), /<img\b|truncate|line-clamp/);
});
test('label dan heading berjenjang terhubung dengan target yang ada', async () => {
    const html = await render('Index', props('Index'));
    for (const match of html.matchAll(/<label[^>]*for="([^"]+)"/g)) assert.ok(html.includes('id="' + match[1] + '"'));
    const show = await render('Show', props('Show'));
    const portal = show.match(/<div class="ui-family-page ui-family-detail">([\s\S]*?)<\/main>/)?.[1];
    assert.ok(portal);
    for (const match of portal.matchAll(/aria-labelledby="([^"]+)"/g)) assert.ok(portal.includes('id="' + match[1] + '"'));
    assert.match(show, /<h2[^>]*>Biodata lansia<\/h2>/);
    assert.match(show, /aria-label="Ringkasan lansia"/);
    assert.match(show, /ui-family-header[^>]*>.*Daftar lansia.*Muat ulang data.*<\/header>/);
    assert.match(show, /<h3>Layanan yang tercatat<\/h3>/);
    assert.match(show, /<h3>Kamar yang tercatat<\/h3>/);
});
test('CSS keluarga terisolasi, reflow dan target44px tanpa animasi/overflow hiding', () => {
    const css = fs.readFileSync(new URL('../../resources/css/app.css', import.meta.url), 'utf8');
    const family = css.slice(css.indexOf('/* UI-6:'));
    assert.match(family, /--color-ui-primary/);
    assert.match(family, /minmax\(0, 1fr\)/);
    assert.match(family, /flex-wrap: wrap/);
    assert.match(family, /min-height: var\(--spacing-ui-control\)/);
    assert.match(family, /overflow-wrap: anywhere/);
    assert.match(family, /:focus-visible/);
    assert.match(family, /@media \(min-width: 48rem\)/);
    assert.match(family, /@media \(min-width: 64rem\)/);
    assert.doesNotMatch(family, /\.ui-shell|\.ui-management|\.ui-incident|animation:|transition:|overflow: hidden|text-overflow:|line-clamp|#[0-9a-f]{6}/);
});

function walk(node, visit) {
    if (!node || typeof node !== 'object') return;
    if (node.type) visit(node);
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
        else if (value && typeof value === 'object') walk(value, visit);
    }
}
function actualFunction(path, name, bindings) {
    const code = fs.readFileSync(new URL('../../resources/js/' + path + '.jsx', import.meta.url), 'utf8');
    const ast = parseAst(code, { lang: 'jsx' }, path + '.jsx');
    let found;
    walk(ast, (node) => {
        if (node.type === 'FunctionDeclaration' && node.id?.name === name) found = node;
        if (name === 'effect' && node.type === 'CallExpression' && node.callee.name === 'useEffect') found = node.arguments[0];
    });
    assert.ok(found);
    return Function(...Object.keys(bindings), 'return (' + code.slice(found.start, found.end) + ')')(...Object.values(bindings));
}
for (const search of ['', '0', '%_', 'dua kata']) {
    test('GET filter aktual mempertahankan payload/options/error/loading: ' + JSON.stringify(search), () => {
        const calls = [], loading = [], errors = [];
        const loadResidents = actualFunction('pages/Family/Residents/Index', 'loadResidents', { setError: (value) => errors.push(value), setLoading: (value) => loading.push(value), router: { get: (...args) => calls.push(args) } });
        const bindings = { search, status: 'inactive', filters: { per_page: 20 }, loadResidents };
        let prevented = false;
        actualFunction('pages/Family/Residents/Index', 'submit', bindings)({ preventDefault: () => { prevented = true; } });
        assert.equal(prevented, true);
        assert.equal(calls.length, 1);
        const [url, payload, options] = calls[0];
        assert.equal(url, '/keluarga/residents');
        assert.deepEqual(payload, { search, status: 'inactive', per_page: 20 });
        assert.equal(options.preserveState, true);
        assert.equal(options.replace, true);
        assert.equal(options.preserveScroll, false);
        assert.deepEqual(Object.keys(options).sort(), ['onFinish', 'onHttpException', 'onNetworkError', 'onStart', 'preserveScroll', 'preserveState', 'replace'].sort());
        assert.deepEqual(loading, []);
        assert.deepEqual(errors, ['']);
        options.onStart();
        assert.deepEqual(loading, [true]);
        assert.equal(options.onNetworkError(), false);
        assert.equal(options.onHttpException(), false);
        options.onFinish();
        assert.deepEqual(loading, [true, false]);
        assert.equal(errors.at(-1), 'Daftar belum dapat dimuat. Coba kembali.');
        assert.equal(payload.search, search);
    });
}
test('ubah jumlah data memakai filter yang telah diterapkan dan memulai dari halaman pertama', () => {
    const calls = [];
    const loadResidents = actualFunction('pages/Family/Residents/Index', 'loadResidents', { setError() {}, setLoading() {}, router: { get: (...args) => calls.push(args) } });
    const resize = actualFunction('pages/Family/Residents/Index', 'resize', { filters: { search: 'demo', status: 'active', per_page: 5 }, loadResidents });
    resize(10);
    const [url, payload, options] = calls[0];
    assert.equal(url, '/keluarga/residents');
    assert.deepEqual(payload, { search: 'demo', status: 'active', per_page: 10 });
    assert.equal(options.preserveScroll, true);
});
test('refresh aktual tetap reload manual preserveScroll, tidak polling atau navigasi mutation', () => {
    const calls = [], loading = [], errors = [];
    const bindings = { setError: (value) => errors.push(value), setLoading: (value) => loading.push(value), router: { reload: (options) => calls.push(options) } };
    actualFunction('components/Family/FamilyRefresh', 'refresh', bindings)();
    assert.equal(calls.length, 1);
    const options = calls[0];
    assert.equal(options.preserveScroll, true);
    assert.deepEqual(Object.keys(options).sort(), ['onFinish', 'onHttpException', 'onNetworkError', 'onStart', 'preserveScroll'].sort());
    assert.deepEqual(loading, []);
    options.onStart();
    assert.equal(options.onNetworkError(), false);
    assert.equal(options.onHttpException(), false);
    options.onFinish();
    assert.deepEqual(loading, [true, false]);
    assert.deepEqual(errors, ['', 'Data belum dapat diperbarui. Coba kembali atau hubungi Admin panti.', 'Data belum dapat diperbarui. Coba kembali atau hubungi Admin panti.']);
});
test('effect fokus aktual menuju kontrol atau summary, tidak mencuri fokus saat loading/bersih', () => {
    let focused;
    const summary = { focus: () => { focused = 'summary'; } };
    const form = { elements: { namedItem: (field) => field === 'search' ? { focus: () => { focused = field; } } : null } };
    const bindings = { loading: false, hasErrors: true, error: '', errors: { search: 'Periksa pencarian' }, formRef: { current: form }, errorRef: { current: summary }, focusFormErrors };
    const effect = (overrides = {}) => actualFunction('pages/Family/Residents/Index', 'effect', { ...bindings, ...overrides })();
    effect();
    assert.equal(focused, 'search');
    effect({ errors: { filters: 'Filter salah' } });
    assert.equal(focused, 'summary');
    focused = undefined;
    effect({ loading: true });
    assert.equal(focused, undefined);
    effect({ hasErrors: false });
    assert.equal(focused, undefined);
    effect({ error: 'Request gagal' });
    assert.equal(focused, 'summary');
    focused = undefined;
    actualFunction('components/Family/FamilyRefresh', 'effect', { error: '', errorRef: { current: summary } })();
    assert.equal(focused, undefined);
    actualFunction('components/Family/FamilyRefresh', 'effect', { error: 'Request gagal', errorRef: { current: summary } })();
    assert.equal(focused, 'summary');
});
