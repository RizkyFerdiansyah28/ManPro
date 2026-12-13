# SILANSIA AI Service

Service ini memakai src layout dan package `silansia_ai`, dengan Python 3.12.13 yang tercatat di `.python-version`. Gunakan uv untuk pengelolaan dependensi pada tahap runtime yang disetujui.

Layanan AI akan mengirim event Fall Detection dan observasi Gait ke aplikasi web melalui [AI Gateway v1](../../docs/api/SILANSIA_AI_GATEWAY_V1.md). Laravel menangani penyimpanan event, verifikasi insiden oleh Perawat, dan akses pengguna.

Tahap ARCH-1 menyiapkan metadata dan package Python. Integrasi model, worker, dan pengiriman event masuk tahap implementasi berikutnya. Lihat [panduan artefak](artifacts/README.md) dan [aturan service](AGENTS.md) sebelum menyiapkan checkpoint atau dataset.
