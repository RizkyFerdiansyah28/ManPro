# Struktur Folder SILANSIA

Gunakan [README root](../README.md) sebagai titik masuk pengembangan dan [arsitektur monorepo](architecture/SILANSIA_MONOREPO_ARCHITECTURE.md) untuk pembagian tanggung jawab. Pohon berikut menunjukkan kelompok utama setelah ARCH-1.

```text
ManPro/
├── .github/workflows/                # CI dan paket rilis Web Service
├── services/
│   ├── web/
│   │   ├── app/                     # HTTP, model, policy, layanan, job, dan CLI
│   │   ├── bootstrap/               # Inisialisasi Laravel
│   │   ├── config/                  # Konfigurasi Laravel, Billing, dan AI Gateway
│   │   ├── database/                # Migration, factory, seeder, dan staging
│   │   ├── public/                  # Document root dan hasil build Vite lokal
│   │   ├── resources/
│   │   │   ├── css/                 # Design system dan gaya halaman
│   │   │   ├── images/              # Aset gambar
│   │   │   ├── js/                  # Komponen, layout, hook, halaman, dan utilitas
│   │   │   └── views/               # Template Blade
│   │   ├── routes/                  # Rute web, API, Billing, dan console
│   │   ├── storage/                 # File privat dan runtime Laravel
│   │   ├── tests/                   # Unit, Feature, Frontend, dan Browser
│   │   ├── .env.example
│   │   ├── AGENTS.md
│   │   ├── README.md
│   │   ├── artisan
│   │   ├── composer.json
│   │   ├── composer.lock
│   │   ├── package.json
│   │   ├── package-lock.json
│   │   ├── phpunit.xml
│   │   └── vite.config.js
│   └── ai-service/
│       ├── src/silansia_ai/          # Fondasi package Python
│       ├── artifacts/               # Panduan dan lokasi artefak lokal
│       │   ├── weights/             # Arsip model lokal
│       │   ├── datasets/            # Dataset lokal
│       │   ├── samples/             # Sampel lokal
│       │   └── outputs/             # Output lokal
│       ├── notebooks/               # Panduan dan notebook pelatihan lokal
│       ├── .env.example
│       ├── .gitignore
│       ├── .python-version
│       ├── AGENTS.md
│       ├── README.md
│       └── pyproject.toml
├── infrastructure/
│   └── deploy/demo-https/           # Nginx, PHP-FPM, systemd, dan penerima rilis
├── docs/
│   ├── architecture/
│   ├── ai/
│   ├── api/
│   ├── cd/
│   ├── database/
│   ├── design/
│   ├── report/                      # Bukti dan laporan lokal, diabaikan Git
│   └── SILANSIA_FOLDER_STRUCTURE.md
├── .editorconfig
├── .gitattributes
├── .gitignore
├── AGENTS.md
└── README.md
```

`.env`, dependensi terpasang, build Vite, artefak model, dan notebook asli merupakan berkas lokal. Checkout baru membawa template dan dokumentasi penempatan. Tambahkan folder scripts atau tests AI saat pekerjaan tahap selanjutnya memerlukannya.

Laravel dan React tetap berada dalam Web Service karena memakai Inertia. Service AI akan berkomunikasi dengan web melalui [AI Gateway v1](api/SILANSIA_AI_GATEWAY_V1.md). [Laporan ARCH-1](report/SILANSIA_ARCH_1_MONOREPO_RESTRUCTURING_REPORT.md) menyimpan bukti relokasi dan hasil verifikasi pada workspace ini.
