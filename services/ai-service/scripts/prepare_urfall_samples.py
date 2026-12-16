"""Konversi panel RGB dua preview publik URFD yang telah ditinjau."""

import csv
import json
from hashlib import file_digest

from scripts.run_fall_inference import SAMPLES, local_path

DATASET = "UR Fall Detection Dataset"
PAGE = "https://fenix.ur.edu.pl/~mkepski/ds/uf.html"
LICENSE = "CC BY-NC-SA 4.0"
ATTRIBUTION = "Bogdan Kwolek dan Michal Kepski, University of Rzeszów, UR Fall Detection Dataset."
FILES = (
    (
        "fall-01", "fall-01.mp4", 160, "Simulasi jatuh; berdiri, berjalan, turun dan berakhir di lantai.",
        "5fcb77e5b5a35d73ab8cda856ea58bd9e6acd7552e16fc6d22a623556bee76bc",
        "60e156223725e401155b4fd25a672c498ed5b4e17897337c6971d90041818bcc",
    ),
    (
        "adl-01", "nonfall-01.mp4", 150, "Aktivitas sehari-hari; masuk, berdiri, berjalan dan berjongkok. Tidak terlihat jatuh.",
        "b7b0220c8081a9a8b284174f55b7ca56e5bf9a525af1bfda0ae29c73d06016f8",
        "218bedf426ee8434a05999f1c0f8b718f493a14ccc95dda429278b471b211dc9",
    ),
)


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def convert(cv2, public, sequence, name, expected, activity, video_hash, csv_hash):
    original_name = f"{sequence}-cam0.mp4"
    timing_name = f"{sequence}-data.csv"
    original = local_path(public / "source" / original_name, SAMPLES)
    timing = local_path(public / "source" / timing_name, SAMPLES)
    if digest(original) != video_hash or digest(timing) != csv_hash:
        raise ValueError(f"Integritas sumber {sequence} tidak cocok.")
    with timing.open(newline="", encoding="utf-8") as stream:
        rows = [(int(row[0]), int(row[1])) for row in csv.reader(stream)]
    if [index for index, _ in rows] != list(range(1, expected + 1)):
        raise ValueError(f"Urutan metadata {sequence} tidak cocok dengan preview.")
    if any(a[1] >= b[1] for a, b in zip(rows, rows[1:])):
        raise ValueError(f"Timestamp metadata {sequence} harus meningkat.")
    fps = 30
    timing_error = max(abs(ms - (index - 1) * 1000 / fps) for index, ms in rows)
    if timing_error > 1000 / fps:
        raise ValueError(f"Timeline CFR {sequence} menyimpang melebihi satu frame.")

    output, pending = public / name, public / f"{sequence}.pending.mp4"
    if output.exists() or pending.exists():
        raise FileExistsError(f"Output {name} sudah ada.")
    capture = cv2.VideoCapture(str(original))
    try:
        if not capture.isOpened() or capture.get(cv2.CAP_PROP_FPS) != fps:
            raise ValueError(f"Preview resmi {sequence} tidak memiliki FPS yang diharapkan.")
        writer = cv2.VideoWriter(str(pending), cv2.VideoWriter_fourcc(*"mp4v"), fps, (320, 240))
        try:
            if not writer.isOpened():
                raise RuntimeError("Encoder MP4 mp4v tidak tersedia.")
            for _ in range(expected):
                ok, frame = capture.read()
                if not ok or frame.shape != (240, 640, 3):
                    raise ValueError(f"Frame preview {sequence} tidak sesuai.")
                writer.write(frame[:, 320:640])
            if capture.grab():
                raise ValueError(f"Preview {sequence} berisi lebih banyak frame dari metadata.")
        finally:
            writer.release()
    finally:
        capture.release()
    pending.rename(output)
    return {
        "dataset": DATASET, "dataset_page": PAGE, "sequence_id": sequence, "camera": "cam0",
        "source_url": f"https://fenix.ur.edu.pl/~mkepski/ds/data/{original_name}",
        "timing_url": f"https://fenix.ur.edu.pl/~mkepski/ds/data/{timing_name}",
        "license": LICENSE, "license_url": "https://creativecommons.org/licenses/by-nc-sa/4.0/",
        "expected_activity": activity, "original_filename": original_name, "local_filename": name,
        "original_sha256": video_hash, "timing_sha256": csv_hash, "sha256": digest(output),
        "conversion": "OpenCV mp4v CFR; ambil panel RGB kanan (x=320..639), tanpa panel depth, audio, atau resize.",
        "original_size_bytes": original.stat().st_size,
        "resolution": [320, 240], "fps": fps, "frames": expected, "duration_s": expected / fps,
        "timestamp_deviation_max_ms": round(timing_error, 3), "attribution": ATTRIBUTION,
        "training_overlap": "Belum diperiksa",
    }


def main():
    import cv2

    public = local_path(SAMPLES / "public", SAMPLES)
    path = public / "dataset-manifest.json"
    if path.exists():
        raise FileExistsError("Manifest URFD sudah ada.")
    samples = [convert(cv2, public, *item) for item in FILES]
    with path.open("x", encoding="utf-8") as stream:
        json.dump(samples, stream, indent=2, ensure_ascii=False)
        stream.write("\n")
    print(path.name)


if __name__ == "__main__":
    main()
