# Panduan pameran SILANSIA

## Demo melalui silansia.web.id

Alur hybrid memerlukan persetujuan dan aktivasi terpisah pada VPS demo. Laravel, normalisasi, CCTV, dan notifikasi berjalan pada VPS. Worker Windows menghubungi VPS melalui HTTPS dan menjalankan inferensi pada GPU laptop. Laptop harus tetap menyala, tersambung ke internet, dan tidak masuk mode tidur selama demo.

1. Pastikan [halaman login](https://silansia.web.id/login) dan [health check](https://silansia.web.id/up) dapat dibuka. Gunakan kamera khusus dengan nama berawalan **Simulasi Pameran**, kamar VIP dengan tepat satu penghuni demo, serta akun Perawat dan Keluarga sintetis yang dipetakan.
2. Sebelum menjalankan worker, siapkan checkpoint Fall dan Gait yang dipatok serta virtualenv Python proyek. Gunakan satu terminal PowerShell dari root repositori. Isi empat UUID yang diberikan saat provisioning. Terminal akan meminta kedua secret secara tersembunyi bila belum tersedia pada environment proses.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Start-Silansia-RemoteAI.ps1 `
     -Source '<UUID sumber>' -Camera '<UUID kamera demo>' `
     -ControlKey '<UUID key kontrol>' -EventKey '<UUID key Fall>'
   ```

3. Di **Admin → Manajemen → Kamera → Monitoring AI · Simulasi**, tunggu worker **Online**. Pastikan heartbeat baru dan GPU terdeteksi. Gunakan terminal startup yang sama sepanjang demo. Log ringkas tersimpan pada direktori privat `services/ai-service/artifacts/state/remote-monitoring/`.
4. Unggah klip Fall berizin dari formulir video privat kamera demo. Tunggu **Siap untuk CCTV dan AI**, buka pratinjau, lalu aktifkan kamera. Pilih kamera dan klik **Mulai monitoring**. Panel membedakan menunggu worker, mengunduh, memuat model, inferensi, jumlah kandidat, dan jumlah event yang diterima Laravel. Profil VPS mendukung satu kamera dengan playback maksimal 15 detik atau EOF.
5. Masuk sebagai Perawat. Buka **Notifikasi saya → Buka detail insiden**. Pastikan badge bertambah, lokasi dan waktu sesuai, status awal menunggu tindakan, dan label **Simulasi berbasis video** terlihat. Untuk klip jatuh, akui, pilih identitas penghuni demo secara manual, verifikasi, lalu selesaikan sesuai alur. Untuk kontrol negatif, catat jika ada deteksi dan gunakan prosedur alarm palsu bila kandidat muncul.
6. Masuk sebagai Keluarga demo. Buka **Notifikasi darurat** dan **Riwayat insiden** untuk penghuni yang sama. Verifikasi daftar belum menampilkan insiden sebelum konfirmasi Perawat, lalu pastikan kejadian terverifikasi tampil untuk akun yang berhak. Layar notifikasi memperbarui daftar dan jumlah terverifikasi untuk lansia terpilih.
7. Pilih **Hentikan monitoring** dan tunggu kondisi terminal. Untuk menghentikan worker, tekan **Ctrl+C** pada terminal startup. Jika koneksi putus, periksa koneksi dan heartbeat, tunggu pelepasan sesi sebelumnya, dan jalankan ulang skrip bila proses sudah berhenti. Website dan CCTV dapat dipakai selama worker offline.

### Aktivasi oleh operator VPS

- Gunakan target staging yang sudah disetujui pada port PostgreSQL `55481`. Pertahankan `AI_GATEWAY_ENABLED=false` untuk profil staging umum. Demo hybrid menggunakan opt-in `SILANSIA_REMOTE_AI_DEMO=true` dan registry terpisah. Tetapkan `SILANSIA_REMOTE_AI_SOURCE_ID`, `SILANSIA_REMOTE_AI_CONTROL_KEYS_JSON` dan `SILANSIA_REMOTE_AI_SOURCES_JSON` secara privat pada konfigurasi demo. Pertahankan Gait delivery nonaktif.
- Registry kontrol berbentuk objek UUID key ke secret khusus kontrol dengan format `remote_control_` diikuti 64 digit heksadesimal acak. Registry event memakai format registry Gateway v1 dengan satu sumber, satu UUID kamera, `event_types: ["fall"]`, UUID `demo_perawat_id` dan `demo_family_id`, serta key event terpisah dengan format `remote_event_` diikuti 64 digit heksadesimal acak. Kedua registry menerima maksimal dua key untuk rotasi. Rotasikan saat worker idle. Hapus key lama setelah heartbeat dan pengiriman dengan key baru terverifikasi. Kirim kredensial melalui jalur privat.
- Setelah persetujuan rilis, deploy dengan GitHub Actions dan receiver yang ada. Verifikasi SHA rilis, pemeriksaan staging, worker normalisasi, serta scanner. Untuk menonaktifkan AI hybrid, set kembali `SILANSIA_REMOTE_AI_DEMO=false` pada profil demo, muat ulang PHP-FPM, dan hentikan worker laptop. Jika rilis baru gagal health check, receiver mengaktifkan kembali rilis sebelumnya. Pertahankan skema, database, dan media privat.

### Smoke media VPS

Pada kamera demo yang disetujui, unggah MP4 berizin berukuran lebih dari 3 MiB dan satu format alternatif seperti AVI. Tunggu **Siap** setiap kali. Gunakan DevTools Network untuk melihat status `206` dan `Content-Range` setelah menggeser playback. Cek akses menggunakan Admin, Perawat, Keluarga VIP yang berhak, lalu akun Keluarga lain. Pertahankan kamera yang sudah ada. Penyimpanan dan tayangan CCTV beroperasi melalui VPS.

## Demo development lokal

## Persiapan

- Windows, PowerShell, PHP Herd dengan `pdo_pgsql`, PostgreSQL lokal, Node, dan virtualenv Python yang sudah digunakan proyek. Siapkan checkpoint Fall dan Gait terverifikasi di `services/ai-service/artifacts/weights/`.
- FFmpeg dengan `libx264` dan FFprobe untuk unggahan umum. Jika belum tersedia, instal *Essentials Build* secara eksplisit dengan `winget install "FFmpeg (Essentials Build)"` atau ekstrak arsip portabel dan cocokkan SHA-256 vendor. [Distribusi FFmpeg untuk Windows](https://www.gyan.dev/ffmpeg/builds/)
- Siapkan akun Admin, Perawat, dan Keluarga untuk demo, kamar aktif, masa tinggal penghuni, dan manfaat Keluarga yang sesuai. Gunakan klip yang berizin dan penghuni sintetis. Startup mengatur pengiriman email ke `array` pada proses demo. Notifikasi portal mengikuti aturan SILANSIA.
- Gunakan database PostgreSQL yang disetujui pemilik serta port loopback `8000` untuk web dan `8090` untuk pengendali AI. Periksa suhu GPU di bawah 70 °C, VRAM tersedia minimal 2.048 MiB, RAM tersedia minimal 2.350 MiB, dan hentikan AI runtime lain sebelum inferensi.

## Periksa database dan siapkan build

Jalankan dari root repository. Flag PowerShell berikut berlaku untuk proses yang baru dibuka.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Check-Silansia.ps1 -Database
Push-Location .\services\web
npm.cmd run build
Pop-Location
```

Pemeriksaan database memakai transaksi baca-saja dan menampilkan host, port, database, owner, dan status skema. Cocokkan identitas itu sebelum menyetujui M17. M17 menambahkan tiga kolom nullable pada `cameras` untuk revisi unggahan, status, dan checksum, serta dua kolom nullable pada `camera_operating_periods` untuk referensi artefak terenkripsi dan checksum periode. Media dan rekam lama tetap memakai referensi yang ada. Kamera lama perlu unggah ulang klip melalui antrean agar bisa dipilih untuk AI Monitoring.

Setelah pemilik menyetujui target dan backup PostgreSQL sudah diverifikasi, pasang hanya migration fase ini dari `services/web`.

```powershell
Push-Location .\services\web
$php = Join-Path $env:USERPROFILE '.config/herd/bin/php85/php.exe'
& $php artisan migrate --path=database/migrations/2026_12_14_000017_add_camera_video_normalization.php --no-interaction
Pop-Location
```

Gunakan `pg_dump --format=custom` dari instalasi PostgreSQL yang sesuai untuk backup target terverifikasi. Pilih nama backup baru pada lokasi privat. Isi nama, port, dan role PostgreSQL yang berhak sesuai preflight dan akses yang diberikan pemilik.

```powershell
$pg = 'C:\Program Files\PostgreSQL\18\bin'
$backup = 'C:\lokasi-privat\silansia-sebelum-m17.backup'
& (Join-Path $pg 'pg_dump.exe') --host=127.0.0.1 --port=5432 --username='<role PostgreSQL>' `
  --dbname='<database yang disetujui>' --format=custom --file=$backup --password
& (Join-Path $pg 'pg_restore.exe') --list $backup
```

Pemulihan jika diperlukan dilakukan dengan meninjau backup dan memulihkan ke database terpisah yang disetujui sebelum memutuskan pergantian target.

## Mulai sistem

Isi empat nilai database dari hasil preflight. Flag `-ActivateApprovedDatabase` menyatakan persetujuan menggunakan target tersebut. Script memakai `.env` existing lewat proses Laravel dan tidak menjalankan migration atau seeding. Jalankan pertama kali tanpa UUID kamera jika kamera demo perlu dibuat terlebih dahulu.

```powershell
$dbHost = '127.0.0.1'
$dbPort = 5432
$dbName = '<database yang disetujui>'
$dbOwner = '<owner dari preflight>'
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Start-Silansia.ps1 `
  -ActivateApprovedDatabase -ExpectedDatabaseHost $dbHost -ExpectedDatabasePort $dbPort `
  -ExpectedDatabaseName $dbName -ExpectedDatabaseOwner $dbOwner `
  -FFmpeg 'C:\lokasi-privat\ffmpeg.exe' -FFprobe 'C:\lokasi-privat\ffprobe.exe'
```

Opsi `-Php` menunjuk `php.exe` jika Herd memakai lokasi berbeda. `-FFmpeg` dan `-FFprobe` dapat dihilangkan saat keduanya tersedia di `PATH`. Script menyalakan web, worker video, dan pengendali AI idle tanpa memuat model. Buka `http://127.0.0.1:8000/login` dan gunakan kredensial demo sesuai peran.

## Siapkan satu atau dua kamera

1. Di **Manajemen → Kamera**, pilih **Daftarkan kamera**. Pilih kamar aktif, beri nama kamera, pilih **Berkas video privat**, lalu pilih klip.
2. Batas unggah 100 MiB, durasi maksimal 180 detik, resolusi maksimal 1920 × 1080 atau orientasi potret yang setara, dan frame rate 1–60 FPS. Format input mencakup MP4, MOV, AVI, MKV, WebM, dan M4V sesuai codec dan isi yang dapat didekode. Audio dilepas. Klip yang kompatibel biasanya di-*remux*. Klip lain diubah menjadi MP4 H.264 YUV420P dengan faststart.
3. Tunggu status **Siap untuk CCTV dan AI**. Pratinjau klip lalu pilih **Aktifkan kamera**. Kamera dan periode tetap dicatat oleh Laravel. Ambil UUID kamera dari alamat halaman detail `/admin/cameras/<uuid>`.
4. Untuk mengaktifkan Gateway pameran, jalankan **Stop** lalu ulangi **Start** dengan `-CameraA '<uuid-kamera-a>'`, opsional `-CameraB '<uuid-kamera-b>'`, serta `-DemoPerawatId '<uuid-perawat-demo>'` dan `-DemoFamilyId '<uuid-keluarga-demo>'`. Gunakan nama kamera dengan awalan `Simulasi Pameran ` dan akun sintetis di domain `@silansia-demo.test`. Tempatkan satu penghuni yang terhubung ke akun Keluarga demo di kamar kamera. Kredensial dibuat privat saat kamera pertama kali dipetakan dan dipakai ulang. Penggantian klip di kamera yang sama tidak membutuhkan perubahan credential atau TOML.

## Jalankan simulasi Fall

1. **Admin → Manajemen → Kamera → Monitoring AI · Simulasi**. Centang satu atau dua kamera aktif yang klipnya siap dan pilih **Mulai monitoring**.
2. Tunggu penyiapan dan pemanasan model. Status **Berjalan** berarti model dan sumber siap. Untuk simulasi pendek gunakan `fall-01-h264.mp4` pada A dan `nonfall-01-h264.mp4` pada B. **Hentikan monitoring** meminta penghentian kooperatif. Tunggu status **Selesai** sebelum mengganti klip. **Mulai ulang simulasi** memerlukan klik manual dan dapat menghasilkan insiden demo baru.
3. **Perawat → Insiden terbuka**. Buka insiden, pilih **Akui dan mulai penanganan**, pilih identitas lansia secara manual dari kamar yang sesuai, lalu verifikasi. Buka **Selesaikan penanganan** setelah mendemonstrasikan hasilnya.
4. **Keluarga → Notifikasi darurat** dan **Riwayat insiden**. Notifikasi portal tersedia setelah verifikasi serta mengikuti kepemilikan dan entitlement. CCTV Admin dan Perawat menggunakan artefak yang sama dengan AI. CCTV Keluarga mengikuti benefit dan hak aksesnya. Jam playback browser berjalan independen dari jam inferensi.

## Durasi playback dan Gait Analysis

- Untuk mempertahankan profil Fall yang telah diuji pada AI-8E.2, tambahkan `-ShortPlayback` pada perintah Start dengan pemetaan kamera demo. Batas playback adalah 15 detik dan normalisasi tetap tersedia. Pada startup baru tanpa opsi ini dengan FFprobe, durasi alur operasional diambil dari stream video hasil normalisasi setelah checksum diverifikasi. Tiap kamera berhenti di EOF atau pada durasinya sendiri, maksimal 180 detik. Warmup punya batas terpisah. Mode `-VerifiedClipsOnly` dan profil admission historis tetap memakai batas 15 detik.
- Playback aktual teruji pada klip sintetis 5 dan 20 detik, bersamaan dalam satu runtime GPU. Batas 180 detik diperiksa dengan tes metadata dan jam deterministik. Proteksi suhu, pemantauan resource, penghentian jika sensor hilang, dan batas dua kamera tetap berlaku. Saat pameran, klip hingga 20 detik sudah punya bukti uji GPU fase ini.
- Untuk menguji model Gait, siapkan klip berizin dengan rekaman tubuh utuh, kamera stabil, dan beberapa detik berjalan kontinu pada bidang pandang. Anotasi aktivitas dan rentang waktunya sebelum melihat prediksi. Siapkan klip terpisah untuk berjalan normal, berjalan dengan alat bantu, dan berjalan tidak normal tanpa alat bantu. Gunakan klip diam atau kosong sebagai kontrol. Unggah melalui kamera uji dan tunggu **Siap untuk CCTV dan AI**.
- Panel Admin memisahkan **inferensi**, **deteksi mentah**, **kandidat berjalan**, dan **observasi diterima Laravel**. Kandidat berjalan berarti pipeline memperoleh cukup bukti gerak dan kontinuitas. Pengiriman Gait aktual tetap nonaktif karena klip yang tersedia belum memvalidasi kelas model. Periksa status itu sebelum mendemonstrasikan hasil.
- Buka **Keluarga → Laporan Gait** dan pilih **Harian**, **Mingguan**, atau **Bulanan** serta tanggal acuan WIB. Laporan hanya memasukkan observasi yang valid untuk lansia dan manfaat yang diizinkan. Jika memakai fixture terisolasi untuk menjelaskan layar, beri label **Data simulasi**. Hasil model pada klip simulasi memiliki provenance terpisah dan ditandai di laporan ketika tersedia. Laporan kosong berarti belum ada observasi yang layak ditampilkan.

## Status, penggantian klip, dan fallback

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Check-Silansia.ps1
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Stop-Silansia.ps1
```

- **Klip gagal diproses**. Periksa encoder `libx264`, FFprobe, batas file dan codec. Klik unggah kembali. Jika klip lama tersedia, Admin tetap dapat mempratinjaunya. Untuk mengganti klip sesi aktif, hentikan monitoring dan tunggu pelepasan, nonaktifkan kamera, unggah klip baru, lalu aktifkan kembali untuk membuka periode baru.
- **Fallback MP4 terverifikasi**. Ulangi startup dengan `-VerifiedClipsOnly` sebagai pengganti argumen FFmpeg dan FFprobe. Mode ini hanya menerima dua MP4 H.264 ber-checksum fase AI-8D.1 dari `services/ai-service/artifacts/samples/fall/public/`. Tetap unggah lewat formulir dan tunggu **Siap**.
- **Gateway database development masih menunggu persetujuan**. Gunakan demo disposable di bawah. Jalur ini membuat akun dan kamera sintetis dalam klaster baru serta menyalakan AI dalam keadaan siaga.
- **AI offline atau sensor tidak tersedia**. Jalankan pemeriksaan status, pastikan port benar, GPU terbaca, dan paket serta checkpoint sudah disiapkan. Periksa juga mapping kamera dan status klip. Jalankan ulang hanya setelah sesi dan pelepasan sebelumnya jelas.
- **Shutdown**. Stop meminta AI melepaskan kamera dan model, menunggu konversi yang sedang berjalan, lalu menutup worker, AI, serta web milik invocation. PostgreSQL development tetap berjalan. Bila identitas proses berbeda dari receipt, Stop berhenti untuk pemeriksaan.

## Demo interaktif terisolasi

Jalankan dari `services/web` saat port 8000 dan 8090 kosong. Profil ini memakai dua klip H.264 ber-checksum dan akun uji. Sesi tersedia hingga 10 menit. Guard memverifikasi pin dan ownership PostgreSQL sebelum provisioning. Jika `source_pin_mismatch` muncul, cocokkan checkout dengan profil yang sudah diverifikasi dan pertahankan pin historis.

```powershell
$php = Join-Path $env:USERPROFILE '.config/herd/bin/php85/php.exe'
$manifest = 'tests/Support/gateway-ai-8e-manifest.json'
& $php tests/Support/run-payment-r2-integration.php --authorized-ai-8e check
$digest = (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant()
& $php tests/Support/run-payment-r2-integration.php --authorized-ai-8e demo `
  'C:\Program Files\PostgreSQL\18\bin' $digest 'C:\Program Files\nodejs\node.exe'
```

Biarkan terminal pertama berjalan. Setelah `SILANSIA_DEMO_ROOT` tercetak, tunggu `gateway-demo-ready.json` tersedia di direktori tersebut. Buka URL dari metadata dan gunakan akun sintetis dari `gateway-login.json` hanya pada sesi itu. Kedua kamera siap dipilih di panel Admin. Untuk mengakhiri sebelum batas waktu, buat file kosong `gateway-demo-stop.request` di root yang sama dari terminal lain. Pengendali berhenti dan harness membersihkan klaster serta direktori invocation setelah verifikasi.

```powershell
$demoRoot = '<direktori tepat dari SILANSIA_DEMO_ROOT>'
New-Item -ItemType File -Path (Join-Path $demoRoot 'gateway-demo-stop.request')
```
