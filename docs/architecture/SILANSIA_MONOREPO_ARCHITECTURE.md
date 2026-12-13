# Arsitektur Monorepo SILANSIA

Satu repository Git menampung dua service dengan root dan dependensi masing-masing. Lihat [struktur aktual](../SILANSIA_FOLDER_STRUCTURE.md).

| Lokasi | Tanggung jawab |
| --- | --- |
| [`services/web/`](../../services/web/README.md) | Laravel, React/Inertia, PostgreSQL, akun dan otorisasi, Billing, Service Entitlement, simulasi CCTV, penanganan insiden, histori dan notifikasi. |
| [`services/ai-service/`](../../services/ai-service/README.md) | Fondasi untuk pemrosesan video, inferensi Fall dan Gait, penggabungan temporal, tracking anonim, dan pengiriman event. |
| `infrastructure/deploy/` | Konfigurasi deployment existing dan skrip penerima paket rilis web. |
| `docs/` | Kontrak API, dokumentasi database dan AI, desain, dokumen capstone, dan laporan pengembangan. |

## Komunikasi antarservice

Service AI mengirim event Fall dan Gait ke `POST /api/ai/v1/fall-detections` dan `POST /api/ai/v1/gait-observations`. Web memvalidasi HMAC, identitas sumber, kamera, periode operasi, dan idempotensi. PostgreSQL tetap diakses oleh Web Service. Gunakan [kontrak AI Gateway v1](../api/SILANSIA_AI_GATEWAY_V1.md) untuk payload, autentikasi, dan retry.

## Pengembangan dan pengujian

- Jalankan Artisan, Composer, npm, Vite, dan PHPUnit dari `services/web/`. Akses lokal tetap di `127.0.0.1:8000`. Untuk site yang ditautkan melalui Herd, document root yang tepat sekarang adalah `services/web/public/`. Perubahan konfigurasi Herd di mesin operator dilakukan terpisah.
- Jalankan perintah Python atau uv dari `services/ai-service/`. Pin interpreter dicatat dalam `.python-version` dan metadata package berada di `pyproject.toml`. Simpan lingkungan virtual per service.
- Gunakan unit test PHP dan Node untuk regresi tanpa data development. Browser sintetis memakai fixture frontend. Untuk PostgreSQL gunakan runner terisolasi dan guard existing setelah kompatibilitasnya direview. Baseline sebelum ARCH-1 tetap berlaku sebagai bukti historis.
- Simpan bobot, dataset, notebook asli, media dan output di lokasi yang diabaikan Git mengikuti [panduan artefak](../../services/ai-service/artifacts/README.md). Publikasikan hanya materi yang sudah direview.

## Deployment

CI web menjalankan pemeriksaan PHP, build frontend, dan pengemasan dari `services/web/`. Paket demo berisi berkas Laravel pada level atas agar cocok dengan penerima rilis yang sudah terpasang. Job deploy berjalan dari `main` setelah CI lulus. Push ke `main` yang hanya mengubah berkas AI tidak memulai deploy web.

CI AI memeriksa metadata paket dan sintaks sumber Python saat berkas AI berubah. Pemeriksaan ini berjalan tanpa instalasi dependensi model. Deploy AI masih menunggu tahap implementasi runtime.

Tambahkan modul pada service yang memiliki tanggung jawab atasnya. Untuk service tambahan yang telah disetujui, gunakan folder di `services/`, definisikan kontrak komunikasi, dan dokumentasikan dependensi, entri start, serta cara verifikasi sebelum menambah target deployment.
