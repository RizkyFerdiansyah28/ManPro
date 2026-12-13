# AGENTS.md — SILANSIA Monorepo

## Struktur dan batas service

SILANSIA adalah aplikasi web akademik untuk pengelolaan dan pemantauan penghuni panti. Pengembangan berlangsung dalam satu Git repository di root.

- [Web Service](services/web/AGENTS.md) memiliki Laravel, React/Inertia, PostgreSQL, HTTP, autentikasi, Billing, Service Entitlement, CCTV, penanganan insiden, laporan Gait, dan notifikasi.
- [AI Service](services/ai-service/AGENTS.md) memiliki pipeline video dan inferensi, pemrosesan temporal, tracking anonim, serta pengiriman event Fall dan Gait pada fase yang telah disetujui.
- [AI Gateway v1](docs/api/SILANSIA_AI_GATEWAY_V1.md) adalah batas komunikasi. Pertahankan versi, HMAC, otorisasi sumber dan kamera, serta idempotensi. AI tidak terhubung langsung ke PostgreSQL milik web.
- Konfigurasi deployment berada di `infrastructure/deploy/`. Kontrak bersama dan dokumentasi tetap di `docs/`. Jangan membuat nested Git repository, submodule, native app, atau infrastruktur yang berada di luar fase yang disetujui.

## Cara bekerja

- Periksa branch, Git status dan staging, instruksi service, versi dependensi aktual, dan sumber yang terkait sebelum mengubah file. Pertahankan pekerjaan pengguna. Jangan mengubah framework atau memperluas scope, menambah dependensi, atau mengubah workflow keamanan tanpa persetujuan.
- Ikuti konvensi service, gunakan kembali dependensi yang tersedia, dan pertahankan source yang dapat diuji. Gunakan Bahasa Indonesia untuk penjelasan, konten pengguna, dan laporan. Bedakan implementasi, rencana, simulasi, dan verifikasi aktual.
- Pakai hak akses minimum, validasi input, isolasi tenant/ownership, dan hormati semua guard. Simpan secret, data medis/pribadi, credential kamera, dan artefak privat di luar Git dan respons frontend. Jangan menimpa `.env`, mengganti key instalasi, atau membocorkan isi konfigurasi dan log.
- Pertahankan data, histori, permission, bukti, baseline dan checksum. Periksa target koneksi sebelum perintah database. Gunakan runtime disposable terverifikasi untuk tes mutasi. Jangan melakukan reset, penghapusan data, rollback destruktif, atau perubahan database development/production tanpa persetujuan spesifik.
- Jangan mengubah aturan Git ignore tanpa persetujuan. Jangan stage, commit, push, membuka PR, atau deploy tanpa persetujuan. Minta persetujuan sebelum tindakan destruktif, tidak dapat dibatalkan, atau sensitif secara keamanan.
- Jalankan pemeriksaan yang relevan dari root service masing-masing. Laporkan perintah, hasil, peringatan, tes yang tidak dijalankan, dan keterbatasan. Jangan mengklaim readiness produksi atau integrasi model nyata tanpa bukti.
- Selesaikan hanya fase yang disetujui, lalu tunggu review sebelum melanjutkan ke fase berikutnya.

## 15. Report Management and Required Documentation

All Codex-generated implementation reports, code reviews, audit findings, remediation reports, and phase completion reports must be stored in:

`docs/report/`

This path is relative to the **repository root**. The directory is intended for personal development documentation and may be ignored by Git.

### 15.1 Report Storage Rules

1. Create `docs/report/` if it does not exist.
2. Never create new implementation, audit, review, remediation, or phase reports directly in the repository root.
3. Use clear, phase-specific filenames.
4. Preserve previous reports as historical documentation.
5. Do not overwrite an earlier phase's report unless explicitly requested.
6. Do not modify `.gitignore` without explicit approval.
7. Keep technical documentation such as ERD diagrams, database guides, API contracts, and application setup instructions in their existing tracked documentation locations.
8. Do not move, rename, or delete existing reports without explicit approval.
9. Do not create or update a duplicate root-level `SILANSIA_IMPLEMENTATION_REPORT.md`.
10. At the end of each task, summarize results in the Codex conversation and identify the generated report path.
11. Do not include real credentials, secrets, private video URLs, or sensitive personal data in reports.
12. If `docs/report/` is Git-ignored, do not attempt to force-add it to Git without approval.

### 15.2 Report Naming Convention

Use the following filenames:

- Phase implementation: `docs/report/SILANSIA_PHASE_{N}_REPORT.md`
- Phase code review: `docs/report/SILANSIA_PHASE_{N}_CODE_REVIEW.md`
- Phase remediation: `docs/report/SILANSIA_PHASE_{N}_FIX_REPORT.md`
- Phase audit, when separate: `docs/report/SILANSIA_PHASE_{N}_AUDIT_REPORT.md`

Replace `{N}` with the actual phase number, for example:

- `docs/report/SILANSIA_PHASE_1_REPORT.md`
- `docs/report/SILANSIA_PHASE_1_CODE_REVIEW.md`
- `docs/report/SILANSIA_PHASE_1_FIX_REPORT.md`
- `docs/report/SILANSIA_PHASE_2_REPORT.md`
- `docs/report/SILANSIA_PHASE_2_CODE_REVIEW.md`
- `docs/report/SILANSIA_PHASE_3_REPORT.md`

For additional reports, choose a descriptive filename within `docs/report/` and avoid overwriting existing work.

### 15.3 Required Report Contents

All reports must be written in Indonesian and include, as applicable:

1. Repository audit and initial conditions
2. Scope and phase boundaries
3. Architecture decisions and rationale
4. Database schema and migration changes, or explicit confirmation that none were needed
5. Features implemented in the current phase
6. Important files created or modified
7. Authentication and authorization changes, if applicable
8. AI integration contracts and limitations, if applicable
9. Billing and benefit restrictions, if applicable
10. Testing results and actual commands executed
11. Security considerations and verification
12. Known issues, limitations, and unverified behavior
13. Pending decisions and manual checks
14. Local setup and run instructions, when applicable
15. Final completion checklist
16. Recommendations for the next phase

### 15.4 Reporting Quality Requirements

- Clearly distinguish **completed**, **partial**, **blocked**, and **unverified** functionality.
- Report actual test results; never fabricate successful execution.
- Explain tests that were skipped or could not be performed.
- Identify whether findings are based on code inspection, automated tests, manual browser testing, or external integration tests.
- Do not claim production readiness without production verification.
- Preserve previous phase reports and do not modify unrelated reports.
- Keep historical results distinguishable from the latest results when updating a report.
- Stop after completing the authorized phase and wait for user approval.

The final Codex response must summarize the work and identify the report path, for example:

`docs/report/SILANSIA_PHASE_3_REPORT.md`
