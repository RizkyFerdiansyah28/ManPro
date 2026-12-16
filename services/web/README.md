# SILANSIA Web Service

Web Service menyediakan aplikasi Laravel dan React/Inertia untuk Admin, Perawat, dan Keluarga. Service ini mengelola PostgreSQL, otorisasi berbasis sesi, Billing simulasi, Service Entitlement, video privat, serta penerimaan event AI.

## Fitur berdasarkan peran

| Peran | Beranda | Cakupan |
| --- | --- | --- |
| Admin | `/admin` | Kelola akun Perawat dan Keluarga, lansia, penanggung jawab, kelas layanan, kamar, masa tinggal, enrollment, kamera, invoice, dan pemeriksaan pembayaran. |
| Perawat | `/perawat` | Pantau CCTV dan rekaman, terima notifikasi dugaan jatuh, verifikasi identitas dan insiden, serta selesaikan penanganan atau tandai alarm palsu. |
| Keluarga | `/keluarga` | Lihat lansia yang terhubung, tagihan dan pembayaran simulasi, notifikasi darurat, riwayat insiden terverifikasi, laporan Gait, dan CCTV VIP sesuai hak akses. |

Masuk dari `/login`. Admin membuat dan mengaktifkan akun Perawat dan Keluarga. Ketiga peran dapat memperbarui nama tampilan melalui **Profil saya**.

Perlindungan staf dan penanganan insiden berlaku untuk semua kelas terlepas dari status tagihan. Hak Keluarga dinilai per penghuni berdasarkan hubungan akun, manfaat kelas dan kondisi layanan. Video CCTV serta bukti pembayaran tetap berada di penyimpanan privat. [Kontrak AI Gateway v1](../../docs/api/SILANSIA_AI_GATEWAY_V1.md) · [Kontrak pembayaran](../../docs/api/SILANSIA_PAYMENT_HTTP_CONTRACT.md)

## Menjalankan Web Service

Gunakan PHP yang sesuai dengan `composer.lock` dan ekstensi `pdo_pgsql`, Composer, PostgreSQL, serta Node/npm. Vite yang terkunci menerima Node `20.19+` pada cabang 20, atau `22.12+`. Untuk normalisasi video, sediakan FFmpeg dengan `libx264` dan FFprobe.

Dari root repositori, pasang dependensi dan buat aset frontend.

```powershell
Set-Location services/web
composer install
npm ci
npm run build
```

Untuk instalasi baru, buat `.env` dari [`.env.example`](.env.example) hanya jika file belum ada. Isi koneksi PostgreSQL secara privat. Buat `APP_KEY` dengan `php artisan key:generate` hanya pada instalasi baru tanpa key. Verifikasi target dan ikuti panduan skema sebelum menjalankan migration atau seeder. Untuk database yang sudah digunakan, pertahankan `.env` dan key instalasinya. [Panduan database](../../docs/database/README.md)

Untuk menjalankan web beserta pengendali AI dan worker, ikuti [mulai cepat di README utama](../../README.md#mulai-cepat-di-windows). Untuk mengerjakan web dan frontend saja, gunakan server berikut dari `services/web/` saat stack utama berhenti.

| Terminal | Perintah | Kegunaan |
| --- | --- | --- |
| Laravel | `php artisan serve --host=127.0.0.1 --port=8000` | Menjalankan aplikasi di [port 8000](http://127.0.0.1:8000/login). |
| Vite | `npm run dev` | Memuat ulang perubahan frontend. Jalankan di terminal lain bila diperlukan. |

PHP Herd dapat dipanggil lewat path executable jika `php` belum tersedia di PATH. Pada instalasi yang belum memiliki Admin, bootstrap awal dilakukan secara interaktif lewat `php artisan silansia:bootstrap-admin`. Perintah ini meminta kata sandi tersembunyi.

## Struktur Web Service

| Lokasi | Isi |
| --- | --- |
| [`app/`](app/) | Controller, model, validasi, otorisasi, layanan domain, dan job. |
| [`routes/`](routes/) | Rute web dan endpoint integrasi. |
| [`resources/js/`](resources/js/) | Halaman React/Inertia dan komponen antarmuka. |
| [`database/`](database/) | Migration, factory, dan seeder. |
| [`tests/`](tests/) | Unit dan feature test PHP, regresi frontend, dan acceptance browser. |

## Pengujian

Jalankan dari `services/web/`.

```powershell
php vendor/bin/phpunit --testsuite Unit --do-not-cache-result
node --test tests/Frontend/*.test.mjs
npm run build
```

Untuk HTTP regression pada PostgreSQL, profil `LOCAL-FINAL` membandingkan digest source sebelum membuat klaster disposable baru. Ia memerlukan Windows, dependensi proyek, dan PostgreSQL 18 di `C:\Program Files\PostgreSQL\18\bin`. Runner memverifikasi ownership dan identitas target, serta memakai root runtime privat per invocation.

```powershell
$snapshot = php tests/Support/run-local-final.php snapshot | ConvertFrom-Json
php tests/Support/run-local-final.php run $snapshot.digest management
```

Kelompok lain yang tersedia adalah `family`, `ledger`, `ledger-schema`, dan `workflow`. Untuk `workflow`, siapkan path FFmpeg dan FFprobe melalui `SILANSIA_LOCAL_FINAL_FFMPEG` dan `SILANSIA_LOCAL_FINAL_FFPROBE`, serta klip `artifacts/samples/fall/public/fall-01-h264.mp4` di AI Service sesuai checksum runner. Saat pengujian berjalan, tunda build Vite agar aset yang diawasi guard tetap stabil. [Runner LOCAL-FINAL](tests/Support/run-local-final.php) · [Panduan artefak AI](../ai-service/artifacts/README.md)

Acceptance browser Billing memakai fixture sintetis yang terpisah dari HTTP regression PostgreSQL. [Panduan browser](tests/Browser/README.md)

## Catatan fase terdahulu

<details>
<summary>Riwayat modul web dan keputusan tiap fase</summary>

Catatan berikut merekam kondisi setiap fase saat dikerjakan. Untuk menjalankan snapshot saat ini, gunakan konfigurasi dan perintah di atas.

## Membuat Admin awal

Jalankan sendiri setelah meninjau implementasi dan menyetujui pembuatan akun:

~~~powershell
& $php artisan silansia:bootstrap-admin
~~~

Command meminta nama, email, kata sandi tersembunyi, dan konfirmasi. Kata sandi baru minimal 8 karakter, mencakup huruf besar/kecil dan angka, maksimal 72 byte. Ketentuan yang sama berlaku pada pembuatan akun dan reset password oleh Admin. Command tidak menerima kata sandi lewat argumen, tidak menyediakan kredensial bawaan, dan menolak mode noninteraktif maupun bootstrap kedua bila Admin sudah ada. Input tersembunyi memerlukan terminal yang mendukung; kegagalan tidak beralih ke input kata sandi terbuka.

Bootstrap Admin tidak dijalankan otomatis. Bila Admin belum tersedia, lakukan bootstrap secara manual. Buka /login, lalu Admin membuat akun perawat/keluarga melalui /admin/accounts/create. Akun baru nonaktif; sampaikan kredensial secara aman lalu aktifkan melalui daftar akun.

## Akses akun

| Role aktif | Beranda | Kelola akun |
| --- | --- | --- |
| admin | /admin | Ya, hanya perawat/keluarga |
| perawat | /perawat | Tidak |
| keluarga | /keluarga | Tidak |

Daftar akun memiliki pencarian nama/email, filter role/status, dan pagination 15 akun. Reset kata sandi membutuhkan kata sandi Admin saat ini, mempertahankan status/role, dan mencabut sesi akun tujuan. UI tidak menyediakan perubahan role, pengelolaan Admin, atau pemulihan Admin yang lupa kata sandi.

Login meregenerasi sesi. Logout menginvalidasi sesi dan mengganti token CSRF. Akun nonaktif ditolak saat login maupun pada permintaan berikutnya. Middleware auth.session menolak sesi dengan hash kata sandi lama. Pembatasan login: 5 kegagalan per email/IP dalam 60 detik, ditambah 30 permintaan per IP/menit. Reset Admin dibatasi 6 permintaan per Admin/menit.

Gunakan SESSION_DRIVER=database seperti konfigurasi proyek agar deactivation/reset dapat menghapus semua sesi akun tujuan. Driver sesi lain belum dijadikan kontrak operasional Phase 2; jangan menggantinya tanpa pengujian revokasi.

Di luar lingkungan local, gunakan HTTPS, APP_DEBUG=false, cookie sesi Secure/HttpOnly dan SameSite yang sesuai, serta konfigurasi proxy terpercaya. Enkripsi riwayat Inertia aktif secara default di luar local. Untuk mengaktifkannya secara lokal, gunakan HTTPS/localhost dan INERTIA_ENCRYPT_HISTORY=true; HTTP domain Herd non-HTTPS tidak mendukung Web Crypto. Tidak ada perubahan .env otomatis.

## Pengelolaan lansia — Phase 3A

Admin membuka `/admin/residents` untuk mencari, memfilter status, menambah, dan melihat detail lansia. Nama serta tanggal lahir dapat diubah melalui halaman edit. Usia dihitung dari tanggal lahir, tanpa kolom usia tersimpan. Data baru berstatus aktif; penetapan status memakai tindakan terpisah dengan konfirmasi.

Pilih penanggung jawab dari selector keluarga aktif yang dapat dicari berdasarkan nama/email, maksimal 15 akun per halaman. Satu keluarga dapat memiliki beberapa lansia. Pergantian keluarga melalui form khusus dengan konfirmasi, bukan payload edit biodata. Form yang sudah usang akan ditolak bila keluarga saat ini telah berubah.

Keluarga yang dinonaktifkan tetap menjadi referensi historis; edit biodata tidak menghapus atau mengganti hubungan itu. Penetapan baru hanya menerima akun keluarga aktif. Setelah reassignment, akses baca mengikuti keluarga yang baru; keluarga lama tidak dapat membuka detail tersebut lagi. Record invoice, pembayaran, insiden, gait, stay, dan enrollment tidak diubah.

Sesuai keputusan pengguna, **penonaktifan lansia ditolak jika masih ada masa tinggal atau enrollment aktif**. Tidak ada penutupan otomatis; penutupan relasi perlu workflow fase berikutnya. Tidak tersedia hard-delete lansia.

Keluarga membuka `/keluarga/residents` untuk melihat daftar/detail miliknya sendiri, termasuk status nonaktif. Tidak tersedia tindakan perubahan. Akses lintas keluarga menghasilkan 404; perawat tetap hanya memakai akses Phase 2 dan tidak memperoleh akses data lansia melalui Phase 3A.

## Kelas layanan dan kamar — Phase 3B

Admin membuka `/admin/service-classes` untuk melihat tiga kelas resmi: VIP (`vip`, pribadi), Kelas 2 (`class_2`, bersama), dan Kelas 3 (`class_3`, bersama). Nama dan tarif bulanan dapat diedit. Tarif boleh kosong, atau angka nonnegatif dengan maksimal 12 digit sebelum titik dan 2 digit desimal. Perubahan tarif hanya berlaku pada konfigurasi kelas, tanpa mengubah snapshot enrollment, invoice, atau pembayaran. Kode, jenis kamar, dan manfaat tidak dapat diubah melalui web; konfigurasi yang menyimpang dari aturan resmi memerlukan pemeriksaan operator.

Matriks manfaat final yang disetujui 22 Oktober 2026:

| Manfaat | VIP | Kelas 2 | Kelas 3 |
| --- | --- | --- | --- |
| Kamar privat | Ya | Tidak | Tidak |
| Monitoring AI oleh petugas | Ya | Ya | Ya |
| Notifikasi darurat instan ke keluarga setelah verifikasi | Ya | Ya | Ya |
| Riwayat insiden terverifikasi | Ya | Ya | Ya |
| Rekap gait bulanan | Ya | Ya | Ya |
| Rekap gait mingguan | Ya | Ya | Tidak |
| Laporan gait harian | Ya | Tidak | Tidak |
| CCTV live untuk keluarga | Ya | Tidak | Tidak |

Monitoring AI dan alert petugas merupakan aturan keselamatan global dan tidak bergantung pada kelas maupun pembayaran. Matriks ini menggantikan aturan manfaat lama, termasuk ketentuan lama yang mengecualikan notifikasi instan bagi Kelas 3. Matriks tidak berarti integrasi AI/notifikasi/CCTV sudah berjalan.

Seeder membuat kelas yang belum ada menggunakan matriks final, tetapi **tidak menyinkronkan baris existing**. Menjalankan seeder ulang tidak memperbaiki flag lama. Halaman manfaat membedakan matriks final dari konfigurasi tersimpan yang belum sesuai. Guard canonical tetap menolak mutasi yang memerlukan konfigurasi sesuai sampai sinkronisasi data disetujui dan dilaksanakan. Tidak ada sinkronisasi otomatis pada startup, request, migration, atau seeder. Lihat [laporan revisi manfaat](../../docs/report/SILANSIA_PHASE_3B_BENEFIT_REVISION_REPORT.md) untuk selisih data dan langkah sinkronisasi yang menjaga nama, harga, UUID, status, serta riwayat.

Admin membuka `/admin/rooms` untuk mencari kode/nama kamar, memfilter kelas/status, menambah kamar, dan mengedit informasi. Daftar menampilkan 15 kamar per halaman dan jumlah penghuni dari stay dengan `ended_at IS NULL`. Kamar baru aktif dan harus memakai kelas aktif. Kode tetap unik mengikuti constraint PostgreSQL yang sudah ada; VIP wajib kapasitas tepat 1, sedangkan kamar bersama memiliki kapasitas positif. Batas 2147483647 adalah batas teknis kolom integer, bukan batas operasional yang dianjurkan.

Sesuai keputusan pengguna:

- Penonaktifan kelas ditolak jika terdapat kamar aktif, stay aktif pada kamarnya, enrollment aktif, atau kamera tertaut pada kamarnya, termasuk kamera nonaktif.
- Perubahan kelas kamar hanya diizinkan jika kamar belum pernah memiliki stay dan tidak memiliki kamera. Kelas tujuan harus aktif dan perubahan dikonfirmasi. Form usang ditolak jika referensi kelas saat ini sudah berubah.
- Penonaktifan kamar ditolak selama terdapat stay aktif atau kamera tertaut. Kamar dengan hanya stay yang sudah ditutup dapat dinonaktifkan.
- Edit nama/kode/kapasitas dalam kelas yang sama tetap diizinkan bila aman, termasuk mempertahankan kelas saat ini yang nonaktif. Kapasitas tidak boleh kurang dari jumlah penghuni aktif. Aktivasi kamar memerlukan kelas aktif.

Aktivasi/penonaktifan membutuhkan konfirmasi dan tidak mengubah dependensi secara otomatis. Kelas dan kamar tidak memiliki tindakan hard-delete. Perawat maupun keluarga tidak mendapat akses pengelolaan ini. UI manfaat hanya menampilkan konfigurasi; CCTV, laporan gait, notifikasi, dan billing belum diimplementasikan.

Mutasi memakai transaksi serta lock berurutan pada actor, kelas (urut UUID jika lebih dari satu), lalu kamar. Workflow penempatan/enrollment/kamera pada fase mendatang harus mengikuti protokol lock dan memeriksa status/kapasitas ulang; Phase 3B tidak menyediakan workflow tersebut.

## Masa tinggal dan enrollment — Phase 3C

Dari detail lansia Admin (`/admin/residents/{id}`), buka **Lihat riwayat masa tinggal dan enrollment**. Halaman `/admin/residents/{id}/operations` memuat status aktif dan riwayat masing-masing 15 record per halaman. Status kamar/kelas saat ini hanya ditambahkan pada halaman Admin; keluarga tidak mendapat akses operasional baru.

Keputusan pengguna untuk Phase 3C:

- Buat enrollment terlebih dahulu. Enrollment boleh aktif tanpa masa tinggal.
- Enrollment baru membutuhkan kelas aktif dengan konfigurasi canonical final dan tarif yang sudah diatur. Tarif NULL ditolak; nilai nol yang sengaja dikonfigurasi tetap valid. Snapshot disalin dari tarif kelas yang dikunci saat transaksi, tanpa harga bebas dari form. Snapshot tidak berubah ketika tarif kelas kemudian diperbarui.
- Mulai masa tinggal melalui pemilihan kamar aktif yang kelasnya sesuai enrollment aktif. Ketersediaan dalam UI berasal dari stay aktif, tetapi kapasitas diperiksa ulang setelah lock saat penyimpanan. Tidak ada transfer otomatis atau penggantian record aktif.
- Tutup masa tinggal dengan konfirmasi; enrollment tetap aktif. Penutupan enrollment ditolak selama ada masa tinggal aktif. Tutup enrollment melalui tindakan terpisah setelah masa tinggal ditutup.
- Lansia nonaktif tidak dapat memulai operasi baru. Penutupan tetap tersedia bagi Admin untuk menyelesaikan record lama meskipun entitas terkait sudah nonaktif; riwayat tidak dihapus.

Waktu mulai/akhir memakai waktu server dengan presisi detik dan ditampilkan dalam WIB. Tidak ada input backdate atau penjadwalan. Waktu akhir harus lebih besar daripada waktu mulai; penutupan pada detik yang sama ditolak sampai waktu mulai terlewati. Riwayat dengan waktu akhir di masa depan memerlukan pemeriksaan operator sebelum memulai record baru.

Tidak ada invoice, payment, perubahan kamera, integrasi AI, pengiriman notifikasi, atau pembatasan benefit berdasarkan pembayaran yang dibuat oleh workflow ini. Semua mutasi hanya tersedia bagi Admin aktif melalui autentikasi sesi, Policy, Form Request, CSRF, dan scoped binding lansia/record.

Sesuai persetujuan pengguna, tidak ada migration atau trigger baru. Integritas lintas tabel ditegakkan melalui layanan transaksi PostgreSQL **READ COMMITTED**, dengan urutan actor → kelas menurut UUID → kamar → lansia → record operasional. Isolation level lain ditolak sebelum penulisan karena perhitungan okupansi setelah menunggu lock memerlukan snapshot statement terbaru. Partial unique index lama tetap melindungi duplikasi aktif. SQL langsung yang melewati layanan tidak memperoleh seluruh jaminan lintas tabel ini.

Tes konkurensi memakai worker terpisah yang hanya menerima konteks database acak milik runner. Jangan menjalankan `tests/Support/operations-worker.php` secara langsung. Fixture committed serta cleanup di tes tersebut dibatasi oleh guard dan UUID fixture pada DB sementara; tidak memakai database pengembangan.

## Konfigurasi kamera — Phase 4A

Admin membuka `/admin/cameras` untuk mencari nama kamera atau kode/nama kamar, memfilter status, melihat detail, mendaftarkan, dan mengedit kamera. Daftar berisi 15 record per halaman. Kamera memakai UUID dan satu kamera maksimum per kamar, termasuk kamera nonaktif. Nama kamera tidak diberi aturan unik baru yang tidak ada pada schema.

Kamera baru berstatus **nonaktif**. Aktivasi/penonaktifan adalah tindakan terpisah dengan konfirmasi. Status ini adalah konfigurasi administrasi, bukan bukti kamera online, tersambung, atau menghasilkan deteksi. Tidak ada koneksi jaringan kamera, streaming, playback, webcam capture, upload video, snapshot endpoint, atau AI ingestion/inference dalam Phase 4A.

Kebijakan yang disetujui pengguna:

- Penetapan kamera baru dan pemindahan memerlukan kamar aktif tanpa kamera; kamar tidak diaktifkan otomatis. Aktivasi kamera memerlukan kamar dan kelas yang aktif. Semua kelas dapat dikelola, tanpa memeriksa hak CCTV keluarga atau pembayaran.
- Pemindahan hanya untuk kamera nonaktif yang belum pernah memiliki deteksi AI, dengan konfirmasi eksplisit. Kamera historis tidak dapat dipindah. Asosiasi existing pada kamar nonaktif tetap dipertahankan; metadata yang aman dapat diperbarui.
- Jenis sumber tidak dapat diubah setelah ada deteksi. Penggantian/pengosongan referensi sumber harus eksplisit dan kamera harus nonaktif. Nama dapat diedit tanpa mengubah sumber atau riwayat.
- Webcam tidak memakai referensi. `uploaded_video` hanya menyimpan path relatif file yang sudah ada di disk `local` privat, tanpa upload/penyajian file. Referensi absolut, URL, traversal, dan lokasi di luar root privat ditolak. Ini bukan verifikasi codec/playback video.
- `rtsp` hanya menerima URL `rtsp`/`rtsps` sebagai konfigurasi terenkripsi, tanpa DNS lookup atau koneksi kamera. Sumber boleh belum diatur pada kamera nonaktif; aktivasi RTSP/berkas memerlukan referensi yang valid.

Referensi memakai encrypted cast dan hidden attribute existing. Resource hanya mengirim indikator sumber sudah diatur, tanpa plaintext, ciphertext, host, credential, atau path tersimpan. Form edit menawarkan pertahankan/ganti/kosongkan tanpa mengisi ulang nilai lama. Sumber baru ditampilkan sebagai input terlindung, tidak disalin ke old input saat validasi gagal, dan dikosongkan pada state form setelah respons. Token versi konfigurasi menolak edit usang, termasuk perubahan pada detik yang sama.

Penonaktifan kamera tidak melepas kamar atau riwayat. Guard Phase 3B tetap menolak penonaktifan kamar/kelas selama kamera tertaut, termasuk kamera nonaktif. Tidak ada hard-delete, detach, atau workflow pensiun kamera historis pada fase ini. Kelas 2/3 tidak mendapat akses CCTV keluarga; Phase 4A tidak memberi akses stream kepada keluarga mana pun.

Mutasi menggunakan PostgreSQL READ COMMITTED dengan urutan actor → kelas menurut UUID → kamar menurut UUID → kamera. Integrasi AI mendatang tetap harus memvalidasi status/asosiasi kamera dan waktu event dengan protokol lock yang konsisten; konfigurasi ini belum merupakan kontrak ingestion. Jangan menjalankan worker tes `tests/Support/camera-worker.php` secara langsung; worker hanya menerima context DB acak milik runner.

## Gateway hasil AI — Phase 4B

Dua endpoint JSON stateless (`POST /api/ai/v1/fall-detections` dan `POST /api/ai/v1/gait-observations`) menerima hasil terstruktur dari sumber mesin yang diizinkan. Autentikasi HMAC, timestamp request, nonce database cache bersama, allowlist kamera/type, rate limit, dan idempotensi terpisah dari sesi manusia. Tidak ada model, inference, akses webcam/RTSP, streaming, atau pengiriman notifikasi. Gateway tetap disabled dengan registry kosong; `.env` existing tidak diubah.

Dua migration aditif menambah `camera_operating_periods`, FK gabungan periode/kamera pada deteksi, dan presisi `occurred_at`/`received_at` menjadi mikrodetik. Aktivasi membuka periode baru; penonaktifan menutupnya dalam transaksi yang sama. Kamera existing tidak di-backfill atau di-toggle. Kamera aktif legacy tanpa periode perlu transisi Admin yang nyata sebelum capture baru dapat mempunyai konteks gateway yang sah. Event historis membaca kamar dari periode, bukan asosiasi kamera sekarang.

Event baru maksimal terlambat 24 jam, tidak di masa depan, dan berada dalam periode capture yang sah. Kamera boleh kini nonaktif/berpindah untuk event periode lama. Fall membuat insiden pending tanpa identitas/verifikasi otomatis. Gait hanya tiga kategori existing; shared selalu unknown, VIP memerlukan satu stay/enrollment historis yang cocok. Billing/benefit tidak membatasi ingestion keselamatan. Retry identik mengembalikan ID sama tanpa menulis ulang histori.

Lihat [kontrak API v1](../../docs/api/SILANSIA_AI_GATEWAY_V1.md), [audit yang disetujui](../../docs/report/SILANSIA_PHASE_4B_AUDIT_REPORT.md), dan [laporan implementasi Phase 4B](../../docs/report/SILANSIA_PHASE_4B_REPORT.md). CLI `silansia:ai-gateway-manifest --source=<UUID>` hanya membaca ID periode/kamera yang diizinkan tanpa secret, URL, atau penghuni. Pengaktifan gateway dan integrasi layanan AI nyata memerlukan konfigurasi serta persetujuan tersendiri.

## Monitoring petugas — Phase 5

Beranda `/admin` dan `/perawat` menampilkan statistik dan rekaman monitoring tersimpan. Hanya Admin/Perawat aktif yang boleh membuka `/monitoring/records` dan `/monitoring/open-incidents`. Perawat membaca monitoring seluruh kamar dengan identitas minimum yang sah, tanpa akses profil lengkap lansia, keluarga, billing, atau konfigurasi kamera Admin. Hak Keluarga tidak diperluas.

Filter rekaman berdasarkan `occurred_at`: 24 jam terakhir, 7 hari, 30 hari, atau tanggal WIB maksimal 90 hari inklusif. Waktu kejadian dan diterima ditampilkan terpisah dalam WIB (UTC+07:00). Pencarian kamera/kamar historis, jenis event, status/verifikasi, kategori gait, kelas, konteks legacy, identitas, dan pagination 15/30/50 diproses server. Hasil dapat berubah antarhalaman karena data baru; bukan export snapshot yang dibekukan.

Insiden terbuka mencakup `pending` dan `acknowledged` **seluruh waktu**, termasuk insiden lama di luar filter dashboard, dengan urutan kejadian tertua. Pending bukan fall terverifikasi; acknowledged belum selesai. `verified_at`/`verified_by` adalah atribut terpisah, bukan status baru. Tidak ada tombol acknowledge, verifikasi, false alarm, penyelesaian, notifikasi, atau pembaruan otomatis pada Phase 5. Gunakan tombol **Muat ulang data**.

Lokasi mengikuti `camera_operating_periods`, bukan kamar kamera sekarang. Label master kamera/kamar/kelas dapat berubah dan bukan snapshot nama historis. Legacy tanpa periode tidak diberi lokasi perkiraan. Gait hanya menampilkan nama bila atribusi VIP dan stay/enrollment historis cocok; shared/ambigu/legacy tetap unknown. Identitas fall hanya dibaca dari verifikasi yang tersimpan. Tidak ada inference, streaming/CCTV, atau diagnosis.

Monitoring keselamatan tersedia untuk semua kelas tanpa syarat pembayaran, benefit keluarga, status aktif konfigurasi sekarang, atau pengaktifan gateway. Tidak ada migration, seeder, atau sinkronisasi data baru untuk dashboard.

Inertia DevTools dinonaktifkan secara eksplisit dalam `config/inertia.php` agar request/props privat tidak direkam dan dibaca melalui route debug lokal tanpa batas akun. Jangan mengaktifkannya pada aplikasi berisi data pribadi. Rekaman existing tidak dihapus otomatis. `.env` dan history/session security existing dipertahankan.

Rancangan dan keputusan ada pada [audit Phase 5](../../docs/report/SILANSIA_PHASE_5_AUDIT_REPORT.md); hasil pengujian aktual dan batasan ada pada [laporan Phase 5](../../docs/report/SILANSIA_PHASE_5_REPORT.md).

## Verifikasi

~~~powershell
& $php tests/Support/run-postgres.php
& $php artisan test --no-ansi
node --test tests/Frontend/notificationPoller.test.mjs
& $php vendor/bin/pint --test app routes tests/Feature tests/Support config/ai_gateway.php bootstrap/app.php config/inertia.php database/migrations/2026_10_24_000004_create_camera_operating_periods.php database/migrations/2026_10_24_000005_link_ai_detections_to_camera_periods.php --no-ansi
npm.cmd run build
git diff --check
~~~

Runner PostgreSQL membuat database acak miliknya sendiri, memeriksa identitas/OID/owner/server/token serta cache child, dan membersihkannya setelah selesai. Role PostgreSQL memerlukan CREATEDB. Suite autentikasi dan database memakai transaksi setelah guard lulus. Jangan menjalankan child langsung atau mengarahkan suite ke database pengembangan.

Tes Laravel umum memakai SQLite in-memory; kasus PostgreSQL sengaja skipped di sana dan harus diverifikasi melalui runner. Jangan menggunakan migrate:fresh, db:wipe, atau rollback pada database pengembangan.

Lihat [laporan Phase 4A](../../docs/report/SILANSIA_PHASE_4A_REPORT.md) untuk konfigurasi kamera terbaru, [laporan Phase 3C](../../docs/report/SILANSIA_PHASE_3C_REPORT.md) untuk workflow operasional, serta [laporan revisi manfaat Phase 3B](../../docs/report/SILANSIA_PHASE_3B_BENEFIT_REVISION_REPORT.md) dan [hasil sinkronisasi manfaat](../../docs/report/SILANSIA_PHASE_3B_BENEFIT_SYNC_FINAL_REPORT.md). [Laporan Phase 3B awal](../../docs/report/SILANSIA_PHASE_3B_REPORT.md) dan [laporan Phase 3A](../../docs/report/SILANSIA_PHASE_3A_REPORT.md) dipertahankan sebagai riwayat. Ketentuan manfaat lama pada laporan historis digantikan matriks final di atas. Lihat juga [panduan database](../../docs/database/README.md) dan [ERD](../../docs/database/SILANSIA_ERD.md) untuk fondasi Phase 1. Laporan pribadi dalam docs/report/ dapat diabaikan oleh Git dan tidak selalu tersedia pada checkout lain.

## Penanganan insiden — Phase 6

`/monitoring/incidents` menyediakan seluruh insiden sepanjang waktu dengan filter empat status dan pagination. Tautan detail tersedia dari dashboard, antrean terbuka, dan rekaman. Admin aktif mengawasi secara read-only; Perawat aktif dapat menangani bersama. Petugas acknowledge pertama tetap tersimpan, sedangkan jurnal mencatat pelaku setiap tindakan.

Alur manual: pending → acknowledge → acknowledged belum diverifikasi → verify jatuh benar → acknowledged terverifikasi → resolve. Alternatif false_alarm hanya dari acknowledged belum diverifikasi. Acknowledge terpisah wajib; tidak ada reopen/koreksi identitas/edit jurnal. Catatan wajib pada verify/resolve/false_alarm (maksimal 2.000 karakter), opsional pada acknowledge. Catatan operasional hanya tersedia pada detail staf yang berwenang.

Identitas boleh tetap unknown sampai resolved. Pilihan bernama harus dipilih manual dari stay historis di kamar/periode saat kejadian, tanpa overlap ambigu. VIP atau satu penghuni tidak dipilih otomatis. Legacy tanpa konteks cukup tetap unknown; tidak menebak dari posisi kamera sekarang atau memblokir penanganan karena billing/benefit.

Migration aditif Phase 6 menambah `fall_incident_actions` dan memperluas lima timestamp insiden ke mikrodetik, tanpa backfill histori spekulatif. Row lock, token versi, dan request UUID menjaga konflik/retry. Request yang sama dapat diulang tanpa menulis jurnal/waktu ulang; intent baru yang stale harus memuat ulang detail.

Pada instalasi existing, periksa environment/koneksi/database dan backup/preservasi sesuai prosedur lokal sebelum `artisan migrate` aditif. Jangan reset, menjalankan seeder ulang, atau rollback untuk menampilkan contoh data. Implementasi ini tidak membuat fixture pada database development.

Hasil aktual dan keterbatasan: [laporan Phase 6](../../docs/report/SILANSIA_PHASE_6_REPORT.md), dengan [audit/desain historis](../../docs/report/SILANSIA_PHASE_6_AUDIT_REPORT.md) tetap dipertahankan. Notifikasi staf tersedia pada Phase 7 di bawah. Stage B AI nyata, CCTV/streaming, laporan keluarga, dan billing belum termasuk. Tidak ada otomatisasi transfer penghuni.

## Notifikasi staf — Phase 7

Admin dan Perawat aktif memiliki inbox sendiri pada `/notifications`, dengan filter semua/belum dibaca/sudah dibaca dan pagination 15/30/50. Bell menampilkan jumlah belum dibaca milik akun, terpisah dari jumlah seluruh insiden pending yang dihitung langsung dari sumber insiden. GET halaman/detail tidak menandai dibaca. POST tandai dibaca hanya mengisi `read_at` pertama; tandai semua memerlukan konfirmasi dan mencakup seluruh notifikasi insiden milik akun yang tersimpan saat statement diproses, termasuk halaman/filter lain. Keduanya tidak mengakui, memverifikasi, atau menyelesaikan insiden.

Ringkasan dipoll setiap 15 detik hanya saat tab visible dan online, tanpa navigasi Inertia atau reload form insiden. Tersedia refresh manual, timeout request 10 detik, pembatalan saat tab disembunyikan, retry dengan jeda 30–60 detik saat gagal, penanda data lama, serta penghentian saat sesi/izin hilang. Beberapa tab dapat meminta ringkasan masing-masing. Daftar inbox dimuat ulang manual. Ini bukan jaminan alarm saat tab tertutup, offline, atau layanan gagal.

Fall baru yang committed menjadwalkan job `ReconcileFallNotifications` pada queue `notifications`. Fan-out memakai transaksi terpisah; hanya Admin/Perawat aktif menerima satu notifikasi per insiden. Rekonsiliasi setiap menit mencari pending yang belum terkirim, termasuk untuk staf baru/aktif kembali. Jika insiden sudah ditangani sebelum fan-out, notifikasi baru boleh dilewati. Retry tidak menjadikan row yang sudah dibaca sebagai unread kembali. Transisi penanganan tetap melalui jurnal Phase 6 tanpa notifikasi tambahan. Jalur keselamatan staf tidak dibatasi kelas, benefit keluarga, kamera aktif sekarang, atau pembayaran.

Setelah memverifikasi environment, koneksi, database, dan migration aditif pada instalasi lokal, proses berikut dapat dijalankan di terminal terpisah:

~~~powershell
& $php artisan queue:work database --queue=notifications --tries=3 --timeout=20
& $php artisan schedule:work
~~~

Worker harus mendengarkan queue `notifications`; worker yang hanya mendengarkan `default` tidak memproses job ini. Rekonsiliasi `silansia:reconcile-notifications --limit=100` (batas 1–500) berjalan langsung dari scheduler dengan mutex dua menit. Perintah ini menulis inbox, bukan pemeriksaan read-only. Kegagalan enqueue/delivery tidak membatalkan commit sumber; pending dapat dipulihkan rekonsiliasi. Tanpa outbox tidak ada jaminan cohort penerima saat kejadian atau pemulihan notifikasi yang sudah ditangani sebelum fan-out. Proses worker/scheduler pengembangan tidak diaktifkan otomatis oleh implementasi.

Migration `2026_11_10_000007_harden_staff_notifications.php` menambah CHECK FK insiden dan partial UNIQUE recipient/kind/insiden khusus `silansia.fall_pending.v1`, tanpa tabel/kolom baru atau perubahan data legacy. Gunakan domain writer, bukan native `notify()` yang tidak mengisi FK insiden top-level. Resource hanya mengirim pesan statis, waktu, dan konteks/tautan insiden tervalidasi tanpa raw payload privat. Notifikasi keluarga/gait ditunda sampai ownership historis, Portal, dan billing/entitlement siap.

Jangan menjalankan `tests/Support/notification-worker.php` langsung; worker tes dan queue nyata dibatasi DB acak owned runner. Tes polling Node, HTTP/Inertia, concurrency, queue retry, dan build berbeda dari smoke browser atau verifikasi produksi. Hasil aktual: [laporan Phase 7](../../docs/report/SILANSIA_PHASE_7_REPORT.md); rancangan historis: [audit Phase 7](../../docs/report/SILANSIA_PHASE_7_AUDIT_REPORT.md).

## Portal dasar keluarga — Phase 8

Keluarga aktif membuka `/keluarga` untuk ringkasan lansia miliknya, `/keluarga/residents` untuk pencarian/status dan pagination 15/30/50, lalu detail UUID untuk biodata dan layanan saat ini. Admin/Perawat tetap tidak dapat memakai route keluarga. Tidak ada edit mandiri atau mutator keluarga baru.

Ownership, biodata dan layanan dibaca dalam satu snapshot statement PostgreSQL. Enrollment boleh ada tanpa stay. Interval masa depan/ambigu, kelas tidak cocok, kapasitas tidak sah/terlampaui, atau konfigurasi manfaat menyimpang ditandai perlu pemeriksaan; detail layanan yang meragukan disembunyikan. Biodata tetap dapat dibaca pemilik yang sah. Master kamar/kelas nonaktif tidak otomatis mengakhiri record berjalan. Label nama mengikuti master sekarang, bukan snapshot nama historis.

Tarif berasal dari snapshot enrollment yang sah dan sedang berlaku, bukan tarif kelas terbaru atau nominal tagihan. NULL berarti belum tercatat; nilai nol yang sengaja dikonfigurasi tetap nol. Katalog manfaat final ditampilkan terpisah dari ketersediaan fitur. Histori insiden, laporan gait, notifikasi keluarga, invoice/payment/bukti, enforcement billing dan live CCTV tetap ditunda. Tidak ada angka keselamatan/perangkat online atau status lunas buatan.

Sesudah transfer committed, request baru keluarga lama ditolak untuk lansia yang dipindahkan; lansia lainnya tetap dapat dibaca. Keluarga baru dapat membaca kondisi layanan kini termasuk snapshot tarif, tanpa histori sebelum transfer. Response yang sudah mengambil snapshot sebelum transfer dapat selesai memakai snapshot lama; data yang sudah diterima browser tidak dapat ditarik kembali. Sesi seluruh keluarga tidak ditutup akibat transfer. No-store, autentikasi, revocation, scope actor dan input/URL allowlist tetap berlaku.

Pembaruan portal memakai tombol manual tanpa polling staf. Halaman Family dimuat sebagai chunk terpisah. Tidak ada migration/seeder/sinkronisasi atau perubahan data development dalam fase ini. Worker `tests/Support/family-portal-worker.php` hanya untuk HTTP concurrency tests pada DB owned runner, jangan dijalankan langsung.

Rancangan historis: [audit Phase 8](../../docs/report/SILANSIA_PHASE_8_AUDIT_REPORT.md). Hasil aktual, batas browser dan smoke test: [laporan Phase 8](../../docs/report/SILANSIA_PHASE_8_REPORT.md).

</details>
