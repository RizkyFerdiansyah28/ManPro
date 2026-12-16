# SILANSIA

SILANSIA adalah aplikasi web akademik untuk pengelolaan dan pemantauan penghuni panti. Admin mengelola data penghuni, kamar, layanan, kamera, dan tagihan. Perawat memantau antrean insiden serta memverifikasi dugaan jatuh. Keluarga melihat informasi penghuni yang terkait dengan akunnya, termasuk notifikasi, riwayat, dan manfaat sesuai hak akses.

## Struktur repositori

| Bagian | Tanggung jawab |
| --- | --- |
| [Web Service](services/web/README.md) | Laravel, React/Inertia, PostgreSQL, pengelolaan akun dan penghuni, pembayaran simulasi, CCTV privat, insiden, serta portal Keluarga. |
| [AI Service](services/ai-service/README.md) | Python, FastAPI, PyTorch, dan OpenCV untuk inferensi Fall dan Gait, pemrosesan temporal, serta pengiriman event. |
| [Skrip lokal](scripts/) | Memulai, memeriksa, dan menghentikan stack Windows. |
| [Dokumentasi teknis](docs/) | Arsitektur, kontrak API, skema database, dan panduan pameran. |

Web Service mengelola PostgreSQL dan menyimpan event yang diterima lewat [AI Gateway v1](docs/api/SILANSIA_AI_GATEWAY_V1.md). Layanan AI berkomunikasi dengan Laravel melalui loopback pada profil lokal. [Arsitektur monorepo](docs/architecture/SILANSIA_MONOREPO_ARCHITECTURE.md) · [Peta direktori](docs/SILANSIA_FOLDER_STRUCTURE.md)

## Mulai cepat di Windows

Gunakan PowerShell dari root repositori. Jika profil privat dan dependensi sudah tersedia, pastikan PostgreSQL lokal berjalan lalu mulai dan periksa stack.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Start-Silansia.ps1
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Check-Silansia.ps1
```

Buka [SILANSIA lokal](http://127.0.0.1:8000/login) dan masuk dengan akun yang sudah dibuat. Web memakai port `8000` dan pengendali AI memakai port loopback `8090`. Startup menjalankan Laravel, worker video dan notifikasi, serta scanner jika profil Billing terdaftar. Pengendali AI menunggu dalam keadaan siaga dan memuat model saat Admin memulai monitoring.

Untuk mematikan stack yang dimulai oleh skrip, gunakan perintah berikut.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Stop-Silansia.ps1
```

### Persiapan checkout baru

1. Siapkan PHP, Composer, Node/npm, PostgreSQL, FFmpeg, dan FFprobe. Pasang dependensi Web Service, siapkan konfigurasi privat, dan buat aset Vite. [Setup Web Service](services/web/README.md#menjalankan-web-service)
2. Siapkan Python 3.12.13, uv, driver NVIDIA yang kompatibel dengan CUDA 12.8, dan checkpoint yang sudah diverifikasi. [Setup AI Service](services/ai-service/README.md#persiapan-runtime-windows)
3. Periksa target PostgreSQL, lalu daftarkan profil seperti langkah di bawah. [Panduan pameran lokal](docs/EXHIBITION_GUIDE.md#demo-development-lokal)

### Registrasi profil lokal

Jalankan `Check-Silansia.ps1 -Database` dari root untuk melihat host, port, nama, owner, dan OID. Gunakan nilai dari target yang telah disetujui. Opsi `-Php`, `-FFmpeg`, dan `-FFprobe` menunjuk executable lokal jika alat belum tersedia di PATH.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\Start-Silansia.ps1 `
  -ActivateApprovedDatabase -ExpectedDatabaseHost '<host>' -ExpectedDatabasePort '<port>' `
  -ExpectedDatabaseName '<nama>' -ExpectedDatabaseOwner '<owner>' -ExpectedDatabaseOid '<oid>'
```

Ganti placeholder sebelum menjalankan perintah. Gunakan `-CameraA` dan opsional `-CameraB` untuk memetakan kamera demo, serta `-DemoPerawatId` dan `-DemoFamilyId` untuk akun demo terkait.

## Alur demo Fall Detection

1. **Admin** membuka **Manajemen → Kamera**, memilih kamera demo yang aktif dengan klip **Siap untuk CCTV dan AI**, lalu memulai monitoring dengan profil Balanced atau Eco.
2. **Perawat** menerima notifikasi dugaan jatuh. Buka insiden, akui, pilih identitas penghuni secara manual, lalu catat hasil verifikasi.
3. **Keluarga** yang berhak menerima notifikasi darurat setelah jatuh dan identitas penghuni terverifikasi. Alarm palsu tidak memicu notifikasi darurat Keluarga.

## Status implementasi lokal

| Area | Hasil verifikasi |
| --- | --- |
| Manajemen dan portal | CRUD sesuai aturan, workflow antarperan, pembayaran simulasi, dan CCTV privat terverifikasi pada PostgreSQL disposable. |
| Fall Detection | Inferensi CUDA dari klip uji, Gateway HTTP 201, penyimpanan, serta alur notifikasi Perawat dan Keluarga telah terverifikasi. |
| Gait Analysis | Inferensi per frame dan kontrak penyimpanan, atribusi, serta laporan sudah diuji. Pengiriman observasi aktual tetap nonaktif sambil menunggu validasi kandidat berjalan dan kontrol negatif. |
| CPU FP32 | Layanan dapat menjalankan inferensi melalui HTTP loopback. Bukti uji Fall belum cukup untuk menjadikannya fallback operasional. |

## Rujukan pengembangan

- Pengujian frontend, PHPUnit, dan PostgreSQL disposable ada di [README Web Service](services/web/README.md#pengujian).
- Diagnostik runtime, tes Python, dan eksperimen model ada di [README AI Service](services/ai-service/README.md#diagnostik-dan-pengujian).
- [Database dan ERD](docs/database/README.md) · [Kontrak pembayaran](docs/api/SILANSIA_PAYMENT_HTTP_CONTRACT.md) · [Aturan pengembangan](AGENTS.md)
