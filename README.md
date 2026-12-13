# SILANSIA

SILANSIA adalah aplikasi web pemantauan lansia untuk panti. Repository ini memuat [Web Service Laravel dan React](services/web/README.md) dan [fondasi Python AI Service](services/ai-service/README.md). Lihat [struktur folder](docs/SILANSIA_FOLDER_STRUCTURE.md) serta [arsitektur dan batas antarservice](docs/architecture/SILANSIA_MONOREPO_ARCHITECTURE.md).

## Menjalankan Web Service

Dari root repository, masuk ke service dan jalankan server development biasa.

```powershell
Set-Location services/web
php artisan serve --host=127.0.0.1 --port=8000
```

Buka `http://127.0.0.1:8000/`. Jika PHP tersedia lewat Herd, gunakan executable PHP Herd yang sesuai. Untuk checkout baru, jalankan `composer install` dan `npm ci` di `services/web/` jika dependensi belum tersedia. Ikuti [panduan database](docs/database/README.md) sebelum inisialisasi. Pertahankan `.env` dan `APP_KEY` instalasi yang sudah digunakan.

Frontend memakai Vite dari `services/web/`. Jalankan `npm run dev` di terminal terpisah saat mengedit frontend, atau `npm run build` untuk membuat aset di `public/build/` milik service.

## Pengujian Web Service

Jalankan dari `services/web/`.

```powershell
php vendor/bin/phpunit --testsuite Unit --do-not-cache-result
node --test tests/Frontend/*.test.mjs
npm run build
```

Untuk skenario browser sintetis, lihat [panduan browser](services/web/tests/Browser/README.md). Suite PostgreSQL memerlukan runner disposable dengan identitas dan ownership terverifikasi. Runner historis yang menyematkan root, source pin, atau baseline memerlukan review sebelum digunakan pada layout baru.

## Fondasi layanan AI

Python dipatok pada 3.12.13 dan pengelolaan dependensi ditujukan untuk uv. Siapkan runtime dan dependensi pada tahap AI yang disetujui. Untuk penempatan bobot, notebook, dan data uji lokal, lihat [panduan artefak](services/ai-service/artifacts/README.md). Event Fall dan Gait akan dikirim lewat [AI Gateway v1](docs/api/SILANSIA_AI_GATEWAY_V1.md).

## Dokumentasi

- [Panduan database dan ERD](docs/database/README.md)
- [Kontrak Payment HTTP](docs/api/SILANSIA_PAYMENT_HTTP_CONTRACT.md)
- [Aturan pengembangan monorepo](AGENTS.md)
