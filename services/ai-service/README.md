# SILANSIA AI Service

AI Service memproses video dengan OpenCV, menjalankan model Fall Detection dan Gait dengan PyTorch, lalu mengevaluasi hasil antarframe melalui pipeline temporal. Pada stack lokal, pengendali memulai dan menghentikan inferensi sesuai tindakan Admin. Kandidat Fall dikirim ke Laravel melalui [AI Gateway v1](../../docs/api/SILANSIA_AI_GATEWAY_V1.md). Laravel menangani penyimpanan dan alur verifikasi Perawat.

## Status model

| Area | Status lokal |
| --- | --- |
| Fall Detection | Inferensi CUDA FP16 pada klip uji menghasilkan kandidat yang diterima Gateway dan tersimpan sebagai insiden pending. Perawat memverifikasi insiden secara manual. |
| Gait Analysis | Inferensi per frame dan pipeline temporal tersedia. Kontrak penyimpanan, atribusi, dan laporan diuji terpisah. Pengiriman hasil aktual tetap nonaktif sampai kandidat berjalan dan kontrol negatif lolos validasi. |
| CPU FP32 | Smoke test layanan HTTP berhasil, dengan laju Fall di bawah target pada klip uji dan tanpa kandidat. Profil operasional lokal tetap menggunakan CUDA. |

## Persiapan runtime Windows

Gunakan Windows x64, uv, Python `3.12.13`, dan driver NVIDIA yang kompatibel dengan CUDA 12.8. Lockfile menetapkan PyTorch `2.11.0+cu128`, Torchvision `0.26.0+cu128`, Ultralytics `8.4.171`, dan OpenCV `4.13.0.92`.

Dari root repositori, buat virtualenv service dengan dependensi terkunci.

```powershell
Set-Location services/ai-service
$env:UV_PYTHON_DOWNLOADS = 'never'
uv sync --locked --group test
```

Simpan checkpoint Fall `fall detection.pt.zip` dan Gait `gait.pt.zip` di `artifacts/weights/`. Gunakan checkpoint yang diotorisasi dengan SHA-256 sesuai pin dan simpan media uji berizin di `artifacts/samples/`. Bobot, rekaman, hasil inferensi, dan kredensial disimpan lokal di luar Git. [Panduan artefak](artifacts/README.md)

## Menjalankan monitoring dari Admin

1. Mulai stack dengan skrip dari [README utama](../../README.md#mulai-cepat-di-windows) dan periksa status dengan `Check-Silansia.ps1`.
2. Di **Admin → Manajemen → Kamera**, gunakan kamera demo yang sudah dipetakan, aktif, dan klipnya berstatus **Siap untuk CCTV dan AI**.
3. Pilih **Balanced** atau **Eco** lalu tekan **Mulai monitoring**. Panel membedakan jumlah inferensi, deteksi mentah, kandidat temporal, dan event yang diterima Laravel.
4. Pilih **Hentikan monitoring** untuk menghentikan sesi. Playback lokal berakhir pada EOF atau batas durasi dari metadata video terverifikasi, maksimal 180 detik per sumber. Profil singkat menggunakan batas 15 detik. [Panduan pameran lokal](../../docs/EXHIBITION_GUIDE.md#demo-development-lokal)

## Diagnostik dan pengujian

Jalankan dari `services/ai-service/`.

```powershell
uv run --locked --no-sync --offline python -I -B scripts/check_environment.py
uv run --locked --no-sync --offline python -B -m unittest discover -s tests -v
uv run --locked --no-sync --offline python -B -m unittest discover -s tests/service -v
```

Diagnostik memeriksa runtime, GPU, operasi FP32/FP16, dan decode video sintetis. Exit code `0` berarti lulus, `1` berarti gagal, dan `2` berarti prasyarat belum terpenuhi. Suite unit dan smoke sintetis menguji kontrak serta lifecycle. Gunakan klip berizin dan model terpin untuk membuktikan inferensi aktual.

GitHub Actions menjalankan kedua suite pada Ubuntu dengan PyTorch CPU dan OpenCV headless. Dependensi tes CI ada di [`requirements-ci.txt`](requirements-ci.txt). Profil Windows tetap memakai lockfile CUDA.

Untuk mengecek pipeline Fall secara standalone dengan MP4 sintetis dan backend mock, gunakan:

```powershell
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --synthetic --profile balanced --max-duration 8 --save-jsonl
```

## Struktur AI Service

| Lokasi | Isi |
| --- | --- |
| [`detectors/`](src/silansia_ai/detectors/) | Loader checkpoint, detektor, dan preview. |
| [`runtime/`](src/silansia_ai/runtime/) | Profil inferensi, penjadwalan dan pemantauan resource. |
| [`temporal/`](src/silansia_ai/temporal/) | Tracking anonim, evaluasi waktu dan gerak, serta kandidat event. |
| [`service/`](src/silansia_ai/service/) | FastAPI, lifecycle sumber, pengendali lokal, dan worker. |
| [`gateway/`](src/silansia_ai/gateway/) | Payload, autentikasi HMAC, outbox, retry, dan delivery. |
| [`scripts/`](scripts/) dan [`tests/`](tests/) | Entrypoint eksperimen, diagnostik dan tes. |

## Referensi teknis dan riwayat fase

Contoh berikut mencatat pengembangan per fase. Gunakan bagian **Menjalankan monitoring dari Admin** untuk profil lokal saat ini.

<details>
<summary>Inferensi standalone, webcam, dan evaluasi temporal</summary>

## Fall Detection standalone

Dari `services/ai-service/`, jalankan smoke test pipeline dengan klip sintetis yang dibuat CLI:

```powershell
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --synthetic --profile balanced --max-duration 8 --save-jsonl --save-video
```

Mode `--synthetic` memakai CPU FP32 dan backend mock. Kotak, confidence, dan kelas pada log merupakan fixture pengujian.

### Model Fall asli

Tempatkan checkpoint terpin `fall detection.pt.zip` di `artifacts/weights/` dan gunakan MP4 yang diizinkan dari `artifacts/samples/fall/`. Flag `--synthetic-input` menandai bahwa MP4 berisi data sintetis. Contoh memakai fixture lokal AI-2B yang dibuat secara sintetis.

```powershell
# Dari services/ai-service/
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --source artifacts/samples/fall/ai2b-synthetic-validation.mp4 --synthetic-input --single-frame --device cpu --precision fp32 --profile balanced --max-duration 8 --save-jsonl
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --source artifacts/samples/fall/ai2b-synthetic-validation.mp4 --synthetic-input --device cuda:0 --precision fp16 --profile balanced --max-duration 6.25 --save-jsonl
```

Untuk Eco, ubah `--profile balanced` menjadi `--profile eco` pada perintah playback. Pengujian awal CUDA memakai satu GPU lokal pada indeks 0. Mulai dengan `--single-frame --device cuda:0 --precision fp32` untuk baseline ketika runtime berubah, sebelum menguji FP16. Video model asli dibatasi maksimal 10 detik dalam mode playback dan menjalankan satu warm-up CUDA sebelum pengukuran. Satu operasi CUDA yang sudah berjalan diselesaikan sebelum batas waktu atau suhu diperiksa kembali.

Backend memverifikasi ukuran dan SHA-256 byte yang akan dimuat, mencocokkan simbol dengan daftar yang telah direview, lalu memakai `torch.load(..., weights_only=True, map_location="cpu")` dengan `safe_globals` hanya selama pemuatan. Loader standar Ultralytics tidak dipanggil. Hanya checkpoint Fall terpin yang memiliki jalur admission ini. [Panduan serialisasi PyTorch](https://docs.pytorch.org/docs/2.11/notes/serialization.html)

| Profil | Ukuran input | Target FPS | Presisi kandidat CUDA |
| --- | ---: | ---: | --- |
| Eco | 416 | 3 | FP16 |
| Balanced (default) | 640 | 5 | FP16 |
| Performance | 640 | 10 | FP16 |

Gunakan `--imgsz`, `--target-fps`, `--confidence`, dan `--iou` untuk mengganti parameter profil. CPU memakai FP32. Nilai threshold merupakan kandidat pengujian teknis.

- **Playback** (default) memberi jarak antarframe yang dipilih mengikuti timeline video dan batas laju aktual. **Offline** memakai target FPS sebagai kepadatan sampling. Sampling memakai timestamp sumber ketika valid, atau posisi yang dihitung dari FPS sumber.
- **Termal** memakai `nvidia-smi` sebelum, kira-kira tiap lima detik, dan sesudah run. Di bawah 70 °C normal, 70 hingga di bawah 75 °C dipantau, 75 hingga di bawah 80 °C menurunkan target menjadi separuh selama sisa run, dan pembacaan minimal 80 °C menghentikan run. Suhu awal minimal 75 °C menunda inisialisasi CUDA. Jika suhu tidak terbaca, run dibatasi lima detik dan proteksi suhu tidak dapat dipastikan.
- **Artefak** tersimpan di `artifacts/outputs/fall/<run-id>/`. `run-summary.json` mencatat laju, inisialisasi, warm-up, latensi, suhu, puncak VRAM, dan alasan berhenti. `resource-metrics.jsonl` membedakan snapshot seluruh GPU dari alokasi/reservasi proses PyTorch. `--save-jsonl` mencatat backend, checksum model, `synthetic_input`, dan putaran playback. Pada playback, `--save-video` menyimpan frame yang dilewati pada putaran pertama sesuai FPS sumber. Prediksi tetap disampel sesuai profil. Periksa alasan berhenti dan jumlah frame untuk membedakan klip lengkap dari keluaran parsial.

Hasil standalone hanya berisi kandidat deteksi. Frame tanpa deteksi tidak menetapkan kondisi aman. `NoFall Detected` mencakup berdiri berdasarkan klarifikasi pembuat. Aktivitas lainnya, akurasi model, efektivitas profil Eco, dan pengambilan keputusan insiden masih memerlukan validasi.

### Preview video manusia publik

Jalankan dari `services/ai-service/` pada sesi Windows yang dapat membuka jendela. Kedua input berada di `artifacts/samples/fall/public/` dan tercatat di `dataset-manifest.json`. Sampel berasal dari panel RGB pratinjau resmi UR Fall Detection Dataset berlisensi CC BY-NC-SA 4.0. [Sumber dataset dan atribusi](https://fenix.ur.edu.pl/~mkepski/ds/uf.html)

```powershell
# Simulasi jatuh, Balanced
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --source artifacts/samples/fall/public/fall-01.mp4 --profile balanced --max-duration 8 --preview --save-jsonl
# Aktivitas sehari-hari, Balanced
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --source artifacts/samples/fall/public/nonfall-01.mp4 --profile balanced --max-duration 8 --preview --save-jsonl
# Simulasi jatuh, Eco
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --source artifacts/samples/fall/public/fall-01.mp4 --profile eco --max-duration 8 --preview --save-jsonl
```

Gunakan **Space** untuk jeda dan lanjut, **R** untuk satu kali putar ulang manual dengan model yang sama, serta **Q**, **Esc**, atau tombol tutup jendela untuk keluar. Jeda menghentikan inferensi. Jendela menunggu sampai 30 detik saat jeda atau selesai. Subtitle diagnostik menunjukkan waktu sumber, profil, perangkat, presisi, FPS inferensi, latensi, suhu jika tersedia, dan umur prediksi. Kotak lama dilepas ketika prediksi kedaluwarsa. Frame tertinggal dapat dilewati pada tampilan untuk menghindari antrean.

Untuk menyimpan MP4 beranotasi tanpa membuka jendela, ganti `--preview` dengan `--save-video`. Hasilnya bernama `annotated.mp4`. Perintah `uv run --locked --no-sync --offline python -B -m scripts.prepare_urfall_samples` hanya diperlukan jika menyiapkan ulang input dari berkas MP4 dan CSV resmi yang sudah diverifikasi di subfolder `public/source/`.

### Webcam lokal

Dari `services/ai-service/`, jalankan satu perintah pada satu waktu di PowerShell. Opsi `--webcam 0` membuka indeks 0. Jika itu kamera lain, pilih indeks yang benar, misalnya `--webcam 1`. `--webcam` tanpa angka juga memilih indeks 0.

```powershell
# Balanced, target inferensi 5 FPS
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --webcam 0 --profile balanced --preview --max-duration 30
# Eco, target inferensi 3 FPS
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --webcam 0 --profile eco --preview --max-duration 30
# Minta 640 × 480 pada 30 FPS melalui DirectShow
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --webcam 0 --camera-width 640 --camera-height 480 --camera-fps 30 --camera-backend dshow --profile balanced --preview --max-duration 30
# Simpan log prediksi tanpa menyimpan video
uv run --locked --no-sync --offline python -B scripts/run_fall_inference.py --webcam 0 --profile balanced --preview --max-duration 30 --save-jsonl
```

Default webcam meminta 640 × 480 pada 30 FPS dan memakai `--camera-backend auto`. Untuk memilih Media Foundation, gunakan `--camera-backend msmf`. Resolusi aktual berasal dari frame. `run-summary.json` juga membedakan FPS yang dilaporkan driver dari FPS tangkapan yang terukur. Durasi kamera default 30 detik dan bisa diatur sampai 60 detik. Jeda tetap dihitung dalam durasi. Jika sensor suhu tidak tersedia, batas aktif turun menjadi lima detik.

Fokuskan jendela preview. **Space** menjeda atau melanjutkan inferensi. Kamera dan preview tetap berjalan saat jeda, dan resume memakai frame baru. **Q**, **Esc**, atau tombol tutup jendela menghentikan sesi. Dari terminal, **Ctrl+C** juga menghentikan sesi. Replay tersedia untuk MP4.

Jika kamera gagal dibuka, periksa indeks dan sakelar fisik, tutup aplikasi yang sedang memakai kamera, lalu periksa izin kamera aplikasi desktop di pengaturan privasi Windows. Bila masalah berlanjut, coba `dshow` atau `msmf`. Jika driver memilih resolusi lain, CLI mencatat ukuran yang diterima. Untuk smoke test, periksa preview sambil duduk atau berdiri biasa dan pastikan indikator kamera padam setelah CLI keluar.

Frame diproses lokal tanpa audio. Secara default hanya ringkasan run dan metrik resource ditulis ke `artifacts/outputs/fall/<run-id>/`, yang diabaikan Git. `--save-jsonl` menyimpan prediksi dan koordinat kotak. `--save-video` menyimpan MP4 beranotasi, termasuk tayangan selama inferensi dijeda. Aktifkan penyimpanan hanya pada sesi yang layak direkam.

## Gait Analysis standalone

`gait.pt.zip` memuat YOLOv8n-seg dengan 3.264.201 parameter, stride 8/16/32, 32 koefisien mask, serta 64 kanal internal Proto. Checkpoint berasal dari Ultralytics 8.4.142. Runtime memakai 8.4.171 yang terpin. CLI memeriksa ukuran dan SHA-256 arsip, simbol khusus Gait, tipe root dan head, metadata, serta execution hooks. Pemuatan memakai scope `safe_globals` dan `weights_only=True` pada buffer yang sama dengan verifikasi hash.

| ID | Label asli | Warna overlay |
| --- | --- | --- |
| 0 | `Assistive` | Oranye |
| 1 | `Non Assistive` | Biru |
| 2 | `Normal` | Hijau |

Model menghasilkan kotak, confidence, kategori, dan mask instans **per frame**. Penggunaan alat bantu atau label `Normal` belum cukup untuk menilai pola berjalan. `No Detection` menunjukkan hasil kosong atau kedaluwarsa. Analisis temporal, diagnosis, dan pelaporan ke aplikasi web berada di luar cakupan CLI ini.

| Profil | Ukuran input | Target inferensi | Presisi CUDA |
| --- | ---: | ---: | --- |
| Eco | 416 | 2 FPS | FP16 |
| Balanced | 640 | 3 FPS | FP16 |
| Performance | 640 | 5 FPS | FP16, kandidat yang belum diuji |

Dari `services/ai-service/`, jalankan satu proses inferensi pada satu waktu. Sample `walking-01.mp4` berasal dari pratinjau RGB `adl-01` UR Fall, dengan informasi asal dan lisensi di `artifacts/samples/gait/public/dataset-manifest.json`. [UR Fall Detection Dataset](https://fenix.ur.edu.pl/mkepski/ds/uf.html)

```powershell
# Video Balanced dengan mask
uv run --locked --no-sync --offline python -B scripts/run_gait_inference.py --source artifacts/samples/gait/public/walking-01.mp4 --profile balanced --preview --max-duration 15
# Video Eco, overlay kotak saja
uv run --locked --no-sync --offline python -B scripts/run_gait_inference.py --source artifacts/samples/gait/public/walking-01.mp4 --profile eco --preview --no-mask-overlay --max-duration 15
# Webcam Balanced
uv run --locked --no-sync --offline python -B scripts/run_gait_inference.py --webcam 0 --profile balanced --preview --max-duration 30
# Webcam Eco dengan pengaturan kamera eksplisit
uv run --locked --no-sync --offline python -B scripts/run_gait_inference.py --webcam 0 --camera-width 640 --camera-height 480 --camera-fps 30 --camera-backend dshow --profile eco --preview --max-duration 30
# Ekspor video dan metadata prediksi
uv run --locked --no-sync --offline python -B scripts/run_gait_inference.py --source artifacts/samples/gait/public/walking-01.mp4 --profile balanced --max-duration 15 --save-video --save-jsonl
```

**Space** menjeda dan melanjutkan inferensi. Pada webcam, kamera tetap aktif saat jeda. **R** mengulang MP4 sekali dengan model yang sama. **Q**, **Esc**, atau tombol tutup jendela keluar. Gunakan `auto`, `dshow`, atau `msmf` untuk backend webcam. Default sesi webcam 30 detik dan dapat dinaikkan hingga 60 detik. Jendela Gait dan webcam fisik menunggu smoke test interaktif pengguna.

`--no-mask-overlay` menyembunyikan mask visual, termasuk pada ekspor, dan mempertahankan perhitungan prediksi. Output memakai `artifacts/outputs/gait/<run-id>/`. Ringkasan dan telemetri resource ditulis secara default. `--save-jsonl` mencatat metadata kotak, kategori, dan ketersediaan mask. `--save-video` menulis MP4 beranotasi. Array mask tidak ditulis ke log. Pengaman termal sama dengan Fall dan telemetri membedakan memori PyTorch dari pemakaian GPU seluruh sistem.

## Validasi AI-3 dan inferensi gabungan

Runner combined memuat checkpoint Fall dan Gait satu kali dalam proses yang sama. Video atau webcam memakai satu sumber. Scheduler menjalankan Fall lebih dahulu saat keduanya jatuh tempo, lalu memberi giliran Gait bila waktu yang tersisa cukup. Balanced memakai input 640 dengan target Fall 5 FPS dan Gait 3 FPS. Eco memakai input 416 dengan target 3 dan 2 FPS. Keduanya memakai CUDA FP16.

Jalankan dari `services/ai-service/`.

```powershell
# Satu video publik dengan overlay kedua model
uv run --locked --no-sync --offline python -B scripts/run_combined_inference.py --source artifacts/samples/fall/public/fall-01.mp4 --profile balanced --preview --max-duration 15
# Webcam, Balanced atau Eco
uv run --locked --no-sync --offline python -B scripts/run_combined_inference.py --webcam 0 --profile balanced --preview --max-duration 30
uv run --locked --no-sync --offline python -B scripts/run_combined_inference.py --webcam 0 --profile eco --preview --max-duration 30
# Ekspor video beranotasi dan log prediksi kedua model
uv run --locked --no-sync --offline python -B scripts/run_combined_inference.py --source artifacts/samples/fall/public/fall-01.mp4 --profile balanced --max-duration 15 --save-video --save-jsonl
```

Tekan **Space** untuk menjeda inferensi kedua model. Webcam tetap aktif saat jeda. **R** hanya mengulang MP4 dan memakai model yang sudah dimuat. **Q**, **Esc**, atau tombol tutup jendela mengakhiri sesi. `--no-fall-overlay`, `--no-gait-overlay`, dan `--no-mask-overlay` hanya mengubah tampilan. Model tidak mengaitkan dua kotak sebagai identitas yang sama.

Secara default runner hanya menyimpan ringkasan dan telemetri di `artifacts/outputs/combined/<run-id>/`. `--save-jsonl` menyimpan dua log terpisah berisi timestamp sumber, waktu dispatch, confidence, box dan ketersediaan mask. `--save-video` menyimpan MP4 beranotasi pada putaran pertama. Pengujian webcam combined masih menunggu smoke test manual.

Untuk mengulang analisis ambang dan sampling tanpa inferensi tambahan, gunakan log evaluasi AI-3 yang telah dihasilkan.

```powershell
uv run --locked --no-sync --offline python -B scripts/analyze_ai3_evaluation.py --fall-run artifacts/outputs/fall/ai3-eval-fall/run-cadytzhh --nonfall-run artifacts/outputs/fall/ai3-eval-nonfall/run-xblo4tcy --walking-run artifacts/outputs/gait/ai3-eval-walking/run-8agrw4th
```

Manifest, ringkasan dan kedua CSV dibuat di `artifacts/outputs/evaluation/<run-id>/`. Ambang dan laju sampling masih kandidat pengembangan. Hasil model per frame belum cukup untuk menetapkan kejadian atau observasi gait.

## Pemrosesan temporal AI-4

`run_temporal_inference.py` memakai scheduler combined dan mengolah hasil segar kedua detector di CPU. Setiap model mempunyai tracker geometri tersendiri dengan ID hanya berlaku selama sesi. Track menyimpan riwayat terbatas dan memakai pencocokan satu-ke-satu berdasarkan IoU serta jarak pusat kotak. Asosiasi yang ambigu menghentikan pengumpulan bukti pada track terkait.

- **Fall** mengikuti `monitoring`, `fall_candidate`, `episode_active`, `recovery_candidate`, dan `unknown`. Satu episode aktif mengeluarkan satu kandidat berstatus `unverified`. Prediksi positif berulang tidak menciptakan insiden baru. Kandidat tetap memerlukan verifikasi Perawat sebelum digunakan sebagai insiden.
- **Gait** membedakan bukti kurang, diam, bergerak, kandidat berjalan, pengumpulan observasi, dan kandidat siap. Heuristik memakai perpindahan pusat kotak yang dinormalisasi terhadap tinggi median kotak dan menguji konsistensi arah. Agregasi menjaga kategori mentah `Assistive`, `Non Assistive`, dan `Normal`. Hasil masih eksperimental dan belum membuktikan pola berjalan atau diagnosis.
- **Waktu** berasal dari timeline video atau jam monoton webcam. Timestamp duplikat atau mundur diabaikan. Jeda membersihkan evidence aktif dan tidak dihitung sebagai recovery. Replay memulai sesi dan tracker baru dengan model yang sama.

| Parameter development | Default |
| --- | --- |
| Fall confidence, window, minimum sampel | 0,50 · 1 s · 3 |
| Fall rentang positif minimum, gap maksimum | 0,4 s · 0,5 s |
| Fall recovery | 3 sampel minimum dengan rentang 2 s |
| Gait confidence, window, minimum sampel dan konsistensi | 0,50 · 3 s · 6 · 70% |
| Gait perpindahan minimum dan gap maksimum | 0,60 tinggi median kotak · 0,75 s |
| Kedaluwarsa track dan batas relink Fall | 1,25 s · 2,5 s |

Dari `services/ai-service/`, jalankan satu sesi pada satu waktu.

```powershell
# Klip jatuh
uv run --locked --no-sync --offline python -B scripts/run_temporal_inference.py --source artifacts/samples/fall/public/fall-01.mp4 --profile balanced --preview --max-duration 15
# Klip aktivitas sehari-hari
uv run --locked --no-sync --offline python -B scripts/run_temporal_inference.py --source artifacts/samples/fall/public/nonfall-01.mp4 --profile balanced --preview --max-duration 15
# Webcam lokal
uv run --locked --no-sync --offline python -B scripts/run_temporal_inference.py --webcam 0 --profile balanced --preview --max-duration 30
# Ekspor dan uji ambang temporal kandidat
uv run --locked --no-sync --offline python -B scripts/run_temporal_inference.py --source artifacts/samples/fall/public/fall-01.mp4 --fall-confidence 0.60 --save-events --save-jsonl --save-video --max-duration 15
# Replay log AI-3 tanpa webcam, checkpoint, atau GPU
uv run --locked --no-sync --offline python -B scripts/replay_temporal_evidence.py --manifest artifacts/outputs/evaluation/run-6px8wazn/sample-manifest.json --combined-run artifacts/outputs/combined/ai3-balanced/run-pjho8ar_ --save-events
```

Tekan **Space** untuk jeda dan lanjut. Webcam tetap aktif saat jeda. **R** mengulang MP4 dan memulai sesi baru. **Q**, **Esc**, atau tutup jendela untuk keluar. Jalankan `--help` untuk parameter tambahan. Ambang temporal live minimal 0,50 karena detector combined sudah menyaring prediksi di ambang tersebut.

`artifacts/outputs/temporal/<run-id>/` hanya memuat ringkasan dan metrik secara default. `--save-events` menyimpan `events.jsonl`, `--save-jsonl` menyimpan log prediksi, dan `--save-video` menyimpan MP4 beranotasi. Kandidat lokal menggunakan skema versi 1 dengan UUID event dan sesi, ID track anonim, waktu sumber, evidence terbatas, serta status `unverified` atau `experimental`. Kandidat Fall juga memuat ID episode. Event tidak memuat identitas penghuni, gambar, kotak, atau mask penuh.

Akurasi formal dan keputusan klinis belum tervalidasi. Pengolahan temporal dapat menahan kandidat ketika bukti kurang, dan klasifikasi mentah masih bisa salah. Pemilik proyek telah mengonfirmasi uji manual preview video dan webcam pada AI-4.

</details>

<details>
<summary>Managed service, Gateway, dan runtime dua kamera</summary>

## Managed AI Service (AI-5)

Service ini merupakan prototipe pengembangan lokal. FastAPI melayani enam endpoint baca melalui satu worker Uvicorn di loopback. Worker inferensi berjalan pada thread terpisah. Model Manager memuat dua checkpoint melalui loader terpin, menjalankan warm-up, lalu melepaskan backend dari thread pemilik model. Source Manager membuka satu MP4 atau satu webcam. Scheduler combined yang sama memprioritaskan Fall, menjalankan Gait sesuai slot tersendiri, dan membuang frame kedaluwarsa. Webcam memakai satu slot frame terbaru. Temporal Pipeline membuat sesi dan track anonim, lalu Event Dispatcher memvalidasi kandidat skema v1 sebelum meneruskannya ke handler lokal. Integrasi Laravel dan pengiriman event melalui jaringan berada di luar AI-5.

### Konfigurasi dan pemasangan

Gunakan Python 3.12.13 dan lock Windows existing. FastAPI, Uvicorn, Pydantic, serta `httpx2` untuk `TestClient` terpin di metadata. Jalankan dari `services/ai-service/`.

~~~powershell
uv sync --locked --group test
uv lock --check --offline
~~~

Urutan konfigurasi dari prioritas tertinggi adalah CLI, environment `SILANSIA_AI_`, TOML lokal, dan default. Opsi `--config` atau `SILANSIA_AI_CONFIG` menunjuk ke TOML dengan key datar seperti `profile = "eco"` dan `source_enabled = false`. Contoh nama environment ada di [.env.example](.env.example). Set environment melalui shell atau gunakan TOML. Path bobot dan MP4 relatif terhadap root AI Service, masing-masing dalam `artifacts/weights/` dan `artifacts/samples/`. Alias dan traversal ditolak. ID sumber mengikuti skema kandidat existing, misalnya `local-video-1` atau `local-webcam-1`.

| Konfigurasi | Default |
| --- | --- |
| Host, port, log | `127.0.0.1`, `8090`, `INFO` |
| Device dan precision | `cuda:0`, `fp16`. Mode `--device cpu` memakai FP32 jika precision tidak diisi |
| Balanced | 640 px, Fall 5 FPS dan Gait 3 FPS |
| Eco | 416 px, Fall 3 FPS dan Gait 2 FPS |
| Confidence dan IoU | Kedua model 0,50 dan 0,45 |
| Webcam | 640 × 480, 30 FPS, backend `auto` |
| Durasi sumber | 30 detik, maksimum 60 detik. CUDA tanpa sensor dibatasi hingga 5 detik |
| Freshness dan shutdown | Frame 2 detik, keberhasilan masing-masing detector 3 detik, join worker 5 detik |

Nama konfigurasi tambahan meliputi `FALL_WEIGHTS`, `GAIT_WEIGHTS`, `FALL_CONFIDENCE`, `GAIT_CONFIDENCE`, `CAPTURE_WIDTH`, `CAPTURE_HEIGHT`, `CAPTURE_FPS`, `CAMERA_BACKEND`, `THERMAL_SAMPLE_SECONDS`, `FRAME_FRESHNESS_SECONDS`, dan `INFERENCE_FRESHNESS_SECONDS` dengan prefix yang sama. Aturan temporal memakai baseline AI-4, termasuk syarat bukti gerak Gait. Termal di bawah 70 °C berjalan normal, 70–<75 °C dipantau, 75–<80 °C memicu throttle dan menahan startup model, serta ≥80 °C menghentikan kerja. Model atau sumber yang gagal memerlukan proses baru setelah penyebabnya diperbaiki.

### Terminal 1 · Jalankan satu mode

~~~powershell
# Idle
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --idle --host 127.0.0.1 --port 8090

# Klip publik pada Balanced
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --source artifacts/samples/fall/public/fall-01.mp4 --profile balanced --max-duration 15

# Webcam lokal. Jalankan saat siap menguji kamera fisik.
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --webcam 0 --profile balanced --max-duration 30

# Klip publik dengan penyimpanan kandidat lokal
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --source artifacts/samples/fall/public/fall-01.mp4 --profile balanced --max-duration 15 --save-events
~~~

Service berjalan headless. Untuk melihat overlay dan kontrol replay, gunakan runner temporal standalone. Selesainya klip menutup capture dan mengembalikan API ke idle. Model dilepas saat `Ctrl+C`. Shutdown menonaktifkan readiness, memberi sinyal stop, menunggu inferensi yang sedang berjalan, lalu menutup capture, output, handler, dan model. `shutdown_timeout` berarti pelepasan masih menunggu operasi native.

### Terminal 2 · Periksa status

~~~powershell
Invoke-RestMethod http://127.0.0.1:8090/health/live
Invoke-RestMethod http://127.0.0.1:8090/api/v1/status
Invoke-RestMethod http://127.0.0.1:8090/api/v1/models
Invoke-RestMethod http://127.0.0.1:8090/api/v1/sources
Invoke-RestMethod http://127.0.0.1:8090/api/v1/metrics

# Jalankan saat webcam aktif. HTTP 503 sah saat idle, warm-up, atau sumber selesai.
1..35 | ForEach-Object {
    curl.exe -sS -w "\nHTTP %{http_code}\n" http://127.0.0.1:8090/health/ready
    Start-Sleep -Seconds 1
}
~~~

`/health/live` mengonfirmasi HTTP masih merespons. `/health/ready` memberi HTTP 200 saat sumber berjalan, kedua model siap, dan frame serta kedua inferensi masih segar. Throttle bisa tetap siap selama syarat tersebut terpenuhi. Kegagalan sumber, model, proses event, freshness, atau penghentian menghasilkan HTTP 503. `/api/v1/models` berisi state per model, sedangkan `/api/v1/sources` memuat state sumber dan ID sesi. `/api/v1/metrics` menyediakan hitungan, FPS, usia frame, latensi, slot yang terlewat, dan snapshot resource. Metrik yang belum terukur bernilai `null`.

`artifacts/outputs/service/<run-id>/` memuat `service-summary.json` dan `resource-metrics.jsonl`. Peristiwa lifecycle dicatat sebagai JSON dengan waktu UTC. `--save-service-log` menyimpan salinannya, `--save-events` menyimpan kandidat, `--save-predictions` menyimpan metadata deteksi tanpa mask, dan `--save-video` merekam frame sumber secara eksplisit. Semua opsi tersebut mati secara default. Pakai video yang diotorisasi dan simpan artefak privat di luar Git. API hanya memberikan status dan agregat.

### Tes dan batas verifikasi

~~~powershell
# Suite unit yang juga digunakan CI
uv run --locked --no-sync --offline python -B -m unittest discover -s tests
# Suite HTTP dan lifecycle sintetis tanpa kamera, GPU atau checkpoint
uv run --locked --no-sync --offline python -B -m unittest discover -s tests/service
# Smoke test HTTP loopback dengan socket sementara
uv run --locked --no-sync --offline python -B tests/service/smoke_service.py idle
uv run --locked --no-sync --offline python -B tests/service/smoke_service.py mock
# Opsional, satu klip dengan GPU lokal dan checkpoint terpin
uv run --locked --no-sync --offline python -B tests/service/smoke_service.py video
~~~

Smoke test menyimpan `health-check-results.json` per sesi. Pengujian webcam fisik AI-5 dilakukan manual oleh pemilik proyek. Validasi akurasi formal terblokir oleh dataset. Bukti AI-4 mencakup kandidat Fall pada klip jatuh, serta observasi Gait pada fixture sintetis. Gait manusia pada replay AI-4 belum membentuk observasi. Label mentah Gait belum tervalidasi secara klinis. Tracking anonim dapat kehilangan kontinuitas dan deduplikasi setelah kehilangan track berkepanjangan.

## Gateway Laravel v1 (AI-6)

Mode default adalah `local`. Pada mode `gateway`, dispatcher memetakan kandidat Fall ke kontrak Laravel v1, menyimpan body dan UUID sebagai satu transaksi SQLite, lalu worker delivery yang terpisah mengirim request. Satu worker delivery berjalan per outbox. Timeout Gateway dan backoff tidak menahan scheduler inferensi. Hasil Gait dari model hanya diproses secara lokal. Kategori domain Gait tersedia untuk fixture contract test.

### Konfigurasi dan scope

Mode Gateway memerlukan `SILANSIA_AI_ENV=test`, `SILANSIA_AI_EVENT_MODE=gateway`, serta `SILANSIA_AI_GATEWAY_ENABLED=true`. Pasang variabel proses secara privat. Konfigurasi nonrahasia juga dapat diatur dalam tabel `[gateway]` pada TOML AI Service. `SILANSIA_AI_GATEWAY_SECRET` hanya dibaca dari environment proses.

| Field Gateway | Nilai untuk pengujian |
| --- | --- |
| `base_url` | IP loopback literal pada port eksplisit instance uji. Port development 8000 ditolak dalam mode Gateway |
| `audience` | Audience Laravel yang cocok, `silansia-test` atau nama dengan suffix untuk invocation uji |
| `source_id`, `key_id` | UUID source dan key uji yang diprovisi oleh Laravel |
| `mapping` | Mapping eksplisit dan aktif untuk satu sumber, satu kamera, dan satu periode |
| `video_test_anchor_utc` | Timestamp UTC sintetis yang dipilih operator, wajib ketika mengirim dari MP4 |
| `connect_timeout_seconds` / `read_timeout_seconds` | 3 / 5 |
| `max_attempts` / `retry_base_seconds` / `retry_max_seconds` | 5 / 1 / 30 |
| `outbox_path` / `outbox_capacity` / `event_expiration_seconds` | `artifacts/state/gateway-outbox.sqlite3` / 1.000 unresolved / 86.400 detik |
| `gait_enabled` | `false` |

Untuk lingkungan proses, gunakan prefix `SILANSIA_AI_GATEWAY_` dan nama field uppercase. `SILANSIA_AI_GATEWAY_MAPPING` menerima JSON object dengan `local_source_id`, `source_type`, `source_id`, `camera_id`, `camera_period_id`, `opened_at`, opsional `closed_at`, dan `enabled`. Gunakan ID serta tanggal periode dari instance uji yang sudah diverifikasi. Laravel menjadi otoritas akhir untuk otorisasi sumber, kamera, jenis event, dan interval operasi. Origin loopback adalah pemeriksaan alamat. Pembuktian identitas proses, database, fixture, credential, dan transport notifikasi dilakukan sebelum actual delivery.

### Body, waktu, dan HMAC

Fall mengirim UUID kandidat sebagai `external_event_id`, ID kamera dan periode yang diprovisi, `occurred_at` UTC, serta confidence maksimum evidence dengan lima desimal. Confidence itu adalah skor model. Anonymous track, episode, identitas lansia, media, dan metadata deteksi tetap di luar body wire. Webcam menautkan anchor UTC ke jam monoton capture. Untuk MP4, posisi frame ditambahkan ke anchor sintetis. UUID, waktu kejadian, dan byte body tetap pada retry.

Client melakukan POST ke path persis dan membuat HMAC-SHA256 dari sembilan baris kontrak, termasuk hash body mentah. Audience, source, key, signature, Unix seconds, dan nonce dipakai sesuai kontrak. Nonce dibuat baru untuk tiap percobaan. Client terhubung langsung tanpa proxy atau redirect. Acknowledgment sah adalah 201 dengan `duplicate=false` atau 200 dengan `duplicate=true`, keduanya dengan `accepted=true` dan UUID `detection_id`. [Kontrak Gateway v1](../../docs/api/SILANSIA_AI_GATEWAY_V1.md)

### Retry, restart, dan status

Transport gagal, timeout, HTTP 429, 5xx, dan acknowledgment ambigu dapat dijadwalkan ulang dengan exponential backoff, jitter, dan `Retry-After` yang masih berada dalam batas. HTTP 401, 403, 409, dan 422 memerlukan peninjauan. Respons `camera_state_changed` ditahan sampai operator memeriksa konteks. Scope outbox mengikat origin, audience, source, key UUID, dan mapping periode. Perubahan scope saat restart menahan event lama. Mode lokal membiarkan outbox yang ada tetap tersimpan.

Event `in_flight` tanpa acknowledgment dipulihkan saat restart dengan UUID dan body asli, selama batas waktu dan attempt masih berlaku. Worker memberi at-least-once dalam batas kebijakan. Laravel melakukan deduplikasi. Outbox memiliki batas 1.000 unresolved dan batas total sepuluh kali kapasitas. Record delivered dipertahankan tujuh hari. Record dead letter, expired, dan blocked tetap dapat diperiksa melalui status agregat. Penuh atau gagal menulis tampil sebagai kegagalan delivery dan mengikuti kebijakan kegagalan dispatcher. Simpan outbox di direktori privat. Penanganan antrean gagal memerlukan pemeriksaan dan keputusan operator, tanpa replay otomatis.

`GET /api/v1/delivery` menyediakan state worker, agregat outbox, usia acknowledgment terakhir, dan error tersanitasi. `/health/ready` tetap mengukur inferensi. `end_to_end_available` memerlukan inference readiness dan acknowledgment yang sudah diamati pada scope ini tanpa kondisi delivery terdegradasi. `Ctrl+C` memberi sinyal stop kepada inference dan delivery, menunggu dalam batas konfigurasi, dan mempertahankan antrean. Timeout dapat meninggalkan in-flight untuk dipulihkan saat restart.

### Pengujian dari root AI Service

~~~powershell
# Validasi konfigurasi tanpa memulai listener, GPU, atau SQLite
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --check-config --event-mode local --idle
# Mode lokal
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --event-mode local --idle
# Terminal kedua
Invoke-RestMethod http://127.0.0.1:8090/api/v1/delivery
# Mock HTTP dengan port sementara, SQLite sementara, dan data sintetis
uv run --locked --no-sync --offline python -B tests/smoke_gateway.py mock
# Vector lintas bahasa tanpa bootstrap aplikasi atau database
$phpExecutable = php -r 'echo PHP_BINARY;'
uv run --locked --no-sync --offline python -B tests/smoke_gateway.py php-contract --php $phpExecutable
~~~

Untuk pengujian Laravel, mulai dari root `services/web` dan periksa launcher disposable existing terlebih dahulu.

~~~powershell
php tests/Support/run-payment-r2-integration.php --authorized-billing-c2 preflight 'C:/Program Files/PostgreSQL/18/bin'
~~~

Lanjutkan suite `php vendor/bin/phpunit --configuration phpunit.pgsql.xml tests/Feature/AiGateway` hanya dari invocation yang sudah mengikat ownership dan koneksi disposable sesuai `PostgresTestGuard`. Suite kernel tersebut terpisah dari smoke HTTP lintas proses. Actual delivery memerlukan dedicated Laravel test instance dan verifikasi efek notifikasi. Preflight AI-6 pada workspace ini berhenti di `source_pin_mismatch`. Jangan gunakan instance development sebagai pengganti.

Setelah actual synthetic ingestion dan asersi database lulus pada instance uji, jalankan satu klip publik dengan konfigurasi Gateway privat yang telah diverifikasi. Perintah berikut bergantung pada environment uji, termasuk timeline sintetis, mapping, dan outbox khusus invocation.

~~~powershell
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --check-config --event-mode gateway --source artifacts/samples/fall/public/fall-01.mp4 --max-duration 15
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --event-mode gateway --source artifacts/samples/fall/public/fall-01.mp4 --profile balanced --max-duration 15
~~~

Hasil AI-6 pada fase ini adalah mock HTTP dan kompatibilitas kontrak PHP. Ingestion PostgreSQL serta GPU-to-Gateway masih menunggu harness yang lolos preflight.

## Capture dua sumber lokal (AI-8A)

Mode `capture_only` menjalankan capture pada CPU dan menyediakan status per sumber melalui API loopback. Daftar dapat berisi hingga delapan descriptor dengan satu atau dua sumber aktif. `runtime_mode = "inference"` tetap menjadi default untuk alur satu kamera, termasuk konfigurasi Gateway yang sudah ada. Memakai `[[sources]]` pada mode inferensi menghasilkan `multi_source_inference_unsupported`.

### Konfigurasi TOML lokal

Simpan contoh berikut sebagai `capture-local.toml` pada lokasi privat. Gunakan MP4 yang telah diotorisasi dan tersedia di `artifacts/samples/`.

```toml
runtime_mode = "capture_only"
device = "cpu"
host = "127.0.0.1"
port = 8090
frame_freshness_seconds = 2
shutdown_timeout = 5

[[sources]]
source_id = "local-video-1"
source_type = "video"
source_path = "artifacts/samples/fall/public/fall-01-h264.mp4"
enabled = true
max_duration = 10

[[sources]]
source_id = "local-video-2"
source_type = "video"
source_path = "artifacts/samples/fall/public/nonfall-01.mp4"
enabled = true
max_duration = 10
```

Untuk descriptor `webcam`, gunakan `source_id = "local-webcam-1"`, `source_type = "webcam"`, dan `webcam_index = 0` sebagai pengganti referensi MP4. `camera_backend` menerima `auto`, `dshow`, atau `msmf`. `capture_width`, `capture_height`, dan `capture_fps` adalah permintaan ke driver. Setiap webcam aktif memerlukan indeks berbeda, termasuk saat backend berbeda. Durasi per sumber dibatasi maksimal 60 detik. Sumber nonaktif tetap terlihat di snapshot. Mode ini memakai daftar TOML tanpa `--source`, `--webcam`, atau `--idle`.

```powershell
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --check-config --config capture-local.toml
uv run --locked --no-sync --offline python -B scripts/run_ai_service.py --config capture-local.toml
```

Jalankan dari root AI Service. Dalam terminal lain, `Invoke-RestMethod http://127.0.0.1:8090/api/v1/capture-sources` menampilkan state, UUID sesi, FPS, usia frame, jumlah read failure, dan status cleanup. `/health/live` mengukur respons HTTP. `/health/ready` mengukur kesiapan inferensi dan mengembalikan 503 pada mode `capture_only`. Skema `/api/v1/sources` tetap untuk konsumen satu kamera. `/api/v1/capture-sources` menyediakan snapshot terpisah tanpa raw frame, referensi file, atau konfigurasi privat.

### Lifecycle, buffer, dan batas integrasi

- Sumber aktif mulai dari `configured`, lalu `starting` dan `running` saat frame pertama tersedia. EOF dan batas durasi menghasilkan `completed` dengan alasan berbeda. Stop bergerak melalui `stopping` ke `stopped`. Kegagalan membuka atau membaca sumber menghasilkan `unavailable` atau `failed` dengan kode tersanitasi.
- Satu thread per sesi membuka, membaca, dan melepas capture. Read webcam yang gagal dibatasi hingga tiga percobaan berturut-turut. Restart dilakukan melalui manager di dalam proses dan memberi UUID baru. Pemanggilan `start()` berulang saat `starting` atau `running` mengembalikan UUID yang sedang aktif.
- Setiap source memiliki satu slot terbaru. Publikasi mengganti frame di slot dan menambah `replaced_frames`. Angka ini mengukur penggantian isi slot, terlepas dari apakah konsumen sempat membaca frame lama. Stop dan akhir lifecycle mengosongkan slot. EOF MP4 mengakhiri sesi tanpa replay otomatis.
- `Ctrl+C` meminta semua worker berhenti dan menunggu dengan satu tenggat. Timeout operasi native muncul pada status cleanup. Worker lama tetap memegang perangkat sampai operasi kembali. Jika release gagal, manager menahan restart sumber tersebut sampai proses diganti.
- Untuk AI-8B, `CaptureManager.active_sources()` menyediakan daftar sumber berjalan dan `latest_frame(source_id, session_id=...)` menyediakan frame segar sesuai sesi. Konsumen memperlakukan image sebagai baca-saja dan menyalinnya sebelum mengubah piksel. Gunakan pasangan source dan session ID untuk state temporal, lalu sequence untuk mencegah pemrosesan ulang frame. Kontrol start dan stop hanya tersedia di dalam proses. Batas dua sumber berlaku untuk capture pengembangan.

Smoke test dua MP4 publik memeriksa checksum, capture paralel, EOF independen, dan pelepasan resource. Jalankan `uv run --locked --no-sync --offline python -B tests/service/smoke_dual_capture.py`. Mode ini berjalan tanpa model, Gateway, dan penyimpanan video atau prediksi.

## Inferensi bersama dua sumber (AI-8B)

Gunakan TOML daftar sumber di atas dengan `runtime_mode = "multi_inference"`. `profile = "balanced"` menargetkan 5 FPS Fall dan 3 FPS Gait per sumber. `profile = "eco"` menargetkan 3 FPS Fall dan 2 FPS Gait per sumber. `max_duration` di tingkat runtime membatasi masa kerja scheduler dan `max_duration` per descriptor membatasi sesi capture. Mode ini menerima satu atau dua sumber aktif dan mempertahankan batas registry AI-8A. `event_mode = "local"` menjalankan inferensi bersama dengan event lokal. Jika diaktifkan, `save_events = true` menulis paling banyak 4.096 kandidat melalui handler lokal. `save_video` dan `save_predictions` disediakan untuk alur satu kamera.

`--check-config` memvalidasi TOML tanpa memuat model atau membuka kamera. Validasi fase AI-8B memakai `uv run --locked --no-sync --offline python -B tests/service/smoke_shared_inference.py`, yang membuka dua MP4 publik di CPU dan menjalankan model sintetis. Menjalankan entry point normal tanpa `--check-config` mengikuti perangkat dan checkpoint yang dikonfigurasi melalui loader existing.

### Penjadwalan dan ownership

- Satu thread memuat, melakukan warmup, menjalankan, dan melepas satu model Fall serta satu model Gait. Capture tetap dimiliki worker per sumber. Restart sumber membuat UUID baru dan tidak memuat ulang model.
- Untuk MP4, worker mendekode dan menahan frame pertama sampai warmup model selesai. Setelah itu, setiap worker memulai jam playback sendiri dan memublikasikan frame yang ditahan tanpa membaca ulang video. Hasil warmup dibuang. Deadline inferensi dan denominator per sumber mulai ketika playback berlangsung. Webcam tetap mengikuti jam capture perangkat.
- Deadline berdasarkan jam monoton, terpisah dari timestamp media yang diberikan pada pipeline. Scheduler mendahulukan Fall fresh yang sudah due dan menggeser giliran antarsumber setelah dispatch. Gait memakai slot jika sebelum deadline Fall berikutnya masih tersedia waktu sebesar maksimum 25 ms atau 1,25 kali latensi Gait terlama yang teramati. Selama call pertama, cadangan 25 ms berlaku sebagai estimasi awal.
- Slot yang tertinggal dihitung sekaligus. Scheduler memeriksa satu frame terbaru pada kesempatan berikutnya. Deadline yang lapsed, frame tidak tersedia, frame stale, frame duplikat, dan Gait yang tertahan oleh prioritas Fall tercermin di metrik. Inferensi model berjalan sekuensial dan sebuah call yang panjang bisa menunda deadline berikutnya. FPS adalah target, sementara throughput actual menunggu fase AI-8C.
- Freshness memakai batas yang lebih ketat antara konfigurasi dan 150 ms existing. Untuk MP4, umur juga dihitung terhadap posisi playback terjadwal. Scheduler mengingat sequence terakhir per model dan sesi. UUID, lifecycle, freshness, thermal stop, dan tenggat dicek ulang sesudah inferensi. Worker memeriksa ulang sebelum meneruskan setiap kandidat lokal.
- Pipeline temporal yang sama digunakan per pasangan ID sumber dan UUID sesi. Tiap konteks memiliki tracker Fall dan Gait, history, episode, serta Gait bout sendiri. Sesi terminal melepas konteks tanpa menghasilkan recovery atau event tambahan. Kandidat memakai skema existing, termasuk timestamp sumber dan UUID sesi capture. Gait tetap menghasilkan kandidat eksperimental lokal pada bukti yang cukup.
- Frame yang ditolak sebelum backend dicatat per sumber. Kegagalan backend yang tak terklasifikasi menghentikan runtime bersama. Shutdown meminta stop capture lebih dulu dan menunggu call yang sedang berjalan dalam batas existing. Preflight thermal tetap menolak startup ketika throttle atau stop. Throttle saat berjalan membagi dua target Fall tiap sumber dan memakai seperempat target Gait. Sensor GPU yang tidak tersedia membatasi durasi global menjadi lima detik.

### Readiness dan diagnostik

`GET /api/v1/shared-inference` menyediakan status scheduler, jumlah sumber aktif dan siap, jumlah load, warmup dan release model, metrik thermal, serta hitungan kegagalan, inferensi, latency dan kandidat per sumber dan model. `inference_attempts` menghitung panggilan backend. `inference_count` menghitung hasil fresh yang diterima. Rata-rata latency mencakup call yang mengembalikan hasil, termasuk yang kemudian dibuang. Effective FPS adalah hasil fresh yang diterima dibagi waktu sejak scheduler mengamati sesi `running` sampai sesi berakhir atau snapshot terakhir, termasuk interval ketika frame tidak memenuhi syarat. Angka ini terpisah dari uptime service. Metrik per sumber mengikuti sesi terkini dan hitungan global bersifat kumulatif selama runtime.

Pada `multi_inference`, `/health/ready` memberi HTTP 200 `all_sources_ready` bila semua sumber aktif yang dikonfigurasi memiliki frame fresh dan hasil kedua model yang masih fresh. HTTP 503 membedakan `partial_sources_ready`, `no_source_ready`, `shared_models_not_ready`, `sources_completed`, shutdown, dan kegagalan runtime. Endpoint `/api/v1/capture-sources` tetap menunjukkan state capture per sumber dan `/api/v1/sources` mempertahankan kontrak satu sumber. Kontrol lifecycle ada di dalam proses. HTTP diagnostik tetap di loopback dan hanya mengembalikan metadata.

## Gateway dua kamera untuk pengujian terisolasi (AI-8D)

Pada konfigurasi `multi_inference`, set `env = "test"` dan `event_mode = "gateway"`. Gunakan `[gateway]` dengan `enabled = true`, `audience` berawalan `silansia-test`, dan `base_url` loopback literal pada port instance uji yang sudah diverifikasi. Setiap entry `[[gateway.sources]]` harus cocok dengan satu `[[sources]]` aktif. Isi `key_id`, `credential_ref`, `allowed_event_types = ["fall"]`, dan `video_test_anchor_utc` untuk video. Letakkan metadata berikut pada `[gateway.sources.mapping]` di bawah entry tersebut.

| Field mapping | Nilai |
| --- | --- |
| `local_source_id` / `source_type` | ID dan tipe yang sama dengan descriptor capture |
| `source_id` | UUID principal Laravel yang hanya diberi akses kamera ini |
| `camera_id` / `camera_period_id` | UUID kamera dan periode operasi terbuka yang cocok |
| `opened_at` / `enabled` | Awal periode RFC3339 UTC `Z` dan status aktif |

Ulangi block untuk sumber kedua dengan UUID source, key, kamera, periode, dan credential berbeda. `credential_ref` menunjuk nama variabel proses seperti `SILANSIA_AI_GATEWAY_SOURCE_A_SECRET`. Secret hanya diterima dari environment proses. Jalankan `--check-config` untuk memvalidasi bentuk konfigurasi sebelum menyalakan sumber atau model. Gateway memeriksa timeline saat startup. Mode capture-only tetap lokal. Konfigurasi `[gateway.mapping]` dan `SILANSIA_AI_GATEWAY_SECRET` tetap untuk mode satu sumber.

Worker inferensi meneruskan UUID sesi dan timestamp sumber ke handler. Hanya kandidat Fall dari sesi yang cocok dapat masuk outbox untuk dikirim. SQLite menyimpan byte wire, scope credential, sumber, kamera, periode, serta UUID sesi dan episode untuk audit lokal. Scope yang berubah menandai event tertunda sebagai `blocked`. Satu worker mengambil job siap dari scope berbeda secara bergiliran. Backoff satu sumber tidak menahan job sumber lainnya. Gait aktual tetap menghasilkan bukti lokal saja.

`shared_startup_timeout` membatasi penahanan frame dan warmup mode multi-kamera, dengan default 30 detik dan maksimum 40 detik. Budget playback aktif mulai setelah warmup. Jika sensor thermal GPU tidak tersedia, batas konservatif lima detik tetap dihitung sejak startup capture.

`/api/v1/delivery` menyediakan penghitung state, percobaan, retry, galat tersanitasi, dan usia acknowledgment terakhir per sumber. `end_to_end_available` global memerlukan bukti pengiriman dan inference readiness dari semua sumber aktif. Kamera sehat yang belum menghasilkan kandidat memiliki bukti inference readiness saja. Konfigurasi kamera dan periode diubah melalui restart terkontrol. Normalisasi video otomatis tetap di luar fase ini.

Admisi khusus AI-8D memakai `services/web/tests/Support/gateway-ai-8d-manifest.json`. `--authorized-ai-8d check` pada launcher existing memverifikasi pin dan negative probes tanpa provisioning. `--authorized-ai-8d e2e` menggunakan digest manifest tersebut dan binary PostgreSQL serta Node yang terverifikasi. Launcher tetap memakai disposable cluster, verifikasi identity dan ownership, dan cleanup existing. Manifest `gateway-test-manifest.json` tetap menjadi baseline historis.

</details>
