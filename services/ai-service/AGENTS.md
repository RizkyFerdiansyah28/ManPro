# AGENTS.md — SILANSIA AI Service

Ikuti [aturan monorepo](../../AGENTS.md). Instruksi berikut berlaku di `services/ai-service/`.

- Gunakan Python 3.12.13, uv, dan paket `silansia_ai` dengan src layout. Verifikasi kompatibilitas Python, PyTorch, Ultralytics, driver GPU, dan CUDA sebelum menyetujui versi runtime. Instalasi dan inferensi memerlukan persetujuan tahap yang mencakupnya.
- Verifikasi asal, lisensi, format, dan SHA-256 artefak. Jangan mengekstrak atau melakukan deserialisasi checkpoint tak tepercaya. Jangan memperluas allowlist loader atau menjalankan notebook dengan keluaran/kode yang belum ditinjau.
- Simpan bobot, dataset, rekaman, hasil inferensi, notebook asli, dan secret lokal di lokasi yang diabaikan Git. Gunakan fixture sintetis atau yang diotorisasi dan lindungi identitas penghuni.
- Fall Detection menghasilkan dugaan kejadian untuk verifikasi Perawat. Gait mengirim kategori `walking_normal`, `walking_abnormal`, atau `no_walking_detected` sesuai kontrak web. Jangan menyimpulkan diagnosis atau membuat observasi tanpa data.
- Uji threshold, penggabungan temporal, latensi, duplikasi, dan atribusi sebelum mengandalkan keluaran model. Tracking hanya anonim dan tidak memakai identifikasi biometrik atau face recognition.
- Kirim event melalui [AI Gateway v1](../../docs/api/SILANSIA_AI_GATEWAY_V1.md). Selaraskan payload, otorisasi kamera, HMAC, idempotensi, dan retry dengan kontrak existing. Jangan mengakses PostgreSQL web secara langsung.
- Pisahkan inspeksi statis, tes sintetis, evaluasi model, dan pengujian integrasi nyata dalam laporan. Jangan mengklaim kinerja, kesiapan GPU, atau integrasi nyata tanpa pengukuran.
