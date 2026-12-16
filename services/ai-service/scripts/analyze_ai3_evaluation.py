"""Analisis offline kandidat AI-3 tanpa menjalankan model."""

import argparse
import csv
import json
import math
import tempfile
from bisect import bisect_left
from collections import Counter
from hashlib import file_digest
from pathlib import Path
from statistics import median

if __package__:
    from .run_fall_inference import ROOT, local_path
else:
    from run_fall_inference import ROOT, local_path

from silansia_ai.detectors.fall_detector import FALL_CHECKSUM
from silansia_ai.detectors.gait_detector import GAIT_CHECKSUM

ARTIFACTS = ROOT / "artifacts"
OUTPUTS = ARTIFACTS / "outputs"
THRESHOLDS = (.30, .40, .50, .60, .70)
SAMPLES = {
    "fall": ("fall", "fall/public/fall-01.mp4", "fall-01",
             "b0a6ab8d9377960739d110d5efe272858bad7a72c14a7e1d3239261054fcda58", 160, (3, 5, 8)),
    "nonfall": ("fall", "fall/public/nonfall-01.mp4", "adl-01",
                "5061e0f0a2e1ab91e234f25ed9c08d8001853e95ba7551b3a1529673b4817248", 150, (3, 5, 8)),
    "walking": ("gait", "gait/public/walking-01.mp4", "adl-01",
                "5061e0f0a2e1ab91e234f25ed9c08d8001853e95ba7551b3a1529673b4817248", 150, (2, 3, 5)),
}
ANNOTATIONS = {
    "fall-01": [
        (0, 1, "berdiri"), (1, 2.867, "berdiri/berjalan sebelum jatuh"),
        (2.867, 3.233, "batas onset tidak pasti"), (3.233, 3.867, "transisi turun/jatuh"),
        (3.867, 160 / 30, "terbaring setelah jatuh"),
    ],
    "adl-01": [
        (0, .833, "ruang kosong"), (.833, 2.167, "masuk/berdiri"),
        (2.167, 2.866, "berjalan, alat bantu tidak terlihat"),
        (2.866, 3.10, "berhenti/berdiri"), (3.10, 4.2, "membungkuk dan mulai berjongkok"),
        (4.2, 5, "berjongkok tanpa jatuh"),
    ],
}


def approximate_grid(rows, duration, target, recorded_rate, fps=30):
    timestamps = [r["source_timestamp_s"] for r in rows]
    tolerance = 1 / recorded_rate + 1 / fps
    indices = set()
    slots = math.ceil(duration * target - 1e-9)
    for i in range(slots):
        due = i / target
        index = bisect_left(timestamps, due - 1e-9)
        if index < len(rows) and timestamps[index] - due <= tolerance:
            indices.add(index)
    return [rows[i] for i in sorted(indices)], slots


def measurements(rows, threshold, sequence, model):
    counts, confidence = Counter(), {}
    positives, detections_at, false_at, transition_missing = [], [], [], []
    transition_sampled = postfall_positive = walking_sampled = walking_with_box = masks = 0
    for row in rows:
        timestamp = row["source_timestamp_s"]
        detections = [item for item in row["detections"] if item["confidence"] > threshold]
        if detections:
            detections_at.append(timestamp)
        for item in detections:
            name = item["class_name"]
            counts[name] += 1
            confidence.setdefault(name, []).append(item["confidence"])
            masks += bool(item.get("mask_available"))
        if model == "gait":
            if 2.167 <= timestamp < 2.866:
                walking_sampled += 1
                walking_with_box += bool(detections)
            continue
        positive = any(item["class_name"] == "Fall Detected" for item in detections)
        if positive:
            positives.append(timestamp)
            if sequence == "adl-01" or timestamp < 2.867:
                false_at.append(timestamp)
            if sequence == "fall-01" and timestamp >= 3.867:
                postfall_positive += 1
        if sequence == "fall-01" and 3.233 <= timestamp < 3.867:
            transition_sampled += 1
            if not positive:
                transition_missing.append(timestamp)
    gaps = [b - a for a, b in zip(positives, positives[1:])]
    highest_raw = [max((row["forward"]["max_class_scores"][i] for row in rows), default=0)
                   for i in range(2 if model == "fall" else 3)]
    return {
        "sampled_frames": len(rows), "frames_with_detection": len(detections_at),
        "frames_without_detection": len(rows) - len(detections_at),
        "detection_coverage": len(detections_at) / len(rows) if rows else None,
        "detections_by_class": dict(counts), "mask_available_count": masks,
        "confidence_distribution": {name: {"min": min(v), "median": median(v), "max": max(v)}
                                    for name, v in confidence.items()},
        "raw_max_scores_by_class_id": highest_raw,
        "detection_timestamps_s": detections_at, "positive_fall_frames": len(positives),
        "fall_positive_timestamps_s": positives, "fall_false_positive_timestamps_s": false_at,
        "transition_sampled": transition_sampled, "transition_missed_timestamps_s": transition_missing,
        "fall_postfall_positive_frames": postfall_positive,
        "first_fall_s": positives[0] if positives else None,
        "last_fall_s": positives[-1] if positives else None, "max_gap_between_fall_candidates_s": max(gaps, default=None),
        "walking_sampled": walking_sampled, "walking_with_box": walking_with_box,
    }


def checked_run(path, model, expected_rate, source_frames):
    directory = local_path(path, OUTPUTS / model)
    summary = json.loads((directory / "run-summary.json").read_text(encoding="utf-8"))
    rows = [json.loads(row) for row in (directory / "predictions.jsonl").read_text(encoding="utf-8").splitlines()]
    checksum = FALL_CHECKSUM if model == "fall" else GAIT_CHECKSUM
    if (summary["status"] != "PASS" or summary["stop_reason"] != "end_of_video" or summary["profile"] != "balanced"
            or summary["confidence"] != .30 or summary["target_inference_fps"] != expected_rate
            or summary["effective_target_fps"] != expected_rate or summary["iou"] != .45
            or summary["processed_frames"] != len(rows) or not rows
            or summary["processed_frames"] + summary["skipped_frames"] != source_frames
            or any(row["model_sha256"] != checksum or row["synthetic_input"] for row in rows)
            or any(a["source_timestamp_s"] >= b["source_timestamp_s"] for a, b in zip(rows, rows[1:]))):
        raise ValueError(f"Run evaluasi tidak sesuai kontrak {model}: {directory.name}")
    return directory, summary, rows


def csv_output(path, data):
    with path.open("x", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=list(data[0]))
        writer.writeheader()
        for row in data:
            writer.writerow({k: json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v
                             for k, v in row.items()})


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for key in SAMPLES:
        parser.add_argument(f"--{key}-run", type=Path, required=True)
    args = parser.parse_args(argv)
    manifest, thresholds, samplings, evidence = [], [], [], {}
    for key, (model, sample, sequence, checksum, frames, rates) in SAMPLES.items():
        source = local_path(ARTIFACTS / "samples" / sample, ARTIFACTS / "samples")
        with source.open("rb") as file:
            if file_digest(file, "sha256").hexdigest() != checksum:
                raise ValueError(f"SHA-256 sampel {key} berbeda.")
        directory, capture, rows = checked_run(getattr(args, f"{key}_run"), model, rates[-1], frames)
        duration = frames / 30
        manifest.append({
            "sample": key, "model": model, "source": sample, "sequence_id": sequence, "sha256": checksum,
            "dataset": "UR Fall Detection Dataset", "dataset_source": "https://fenix.ur.edu.pl/mkepski/ds/uf.html",
            "original_media": f"https://fenix.ur.edu.pl/~mkepski/ds/data/{sequence}-cam0.mp4",
            "license": "CC BY-NC-SA 4.0", "attribution": "Bogdan Kwolek dan Michal Kepski (2014), CMPB 117(3), 489–501.",
            "source_frames": frames, "conversion": "Klip RGB terverifikasi dari AI-2B.2, tanpa konversi ulang.",
            "fps": 30, "duration_s": duration, "resolution": [320, 240],
            "expected_activity": "simulasi jatuh" if sequence == "fall-01" else "ADL tanpa jatuh; berjalan dan berjongkok",
            "official_annotation": "label sequence Fall" if sequence == "fall-01" else "label sequence ADL",
            "manual_annotations_s": ANNOTATIONS[sequence], "annotation_source": "Tinjauan frame RGB pada AI-3.",
            "onset_bracket_s": [3.000, 3.233] if sequence == "fall-01" else None,
            "frame_level_ground_truth": "Tidak ada ground truth per-frame tervalidasi untuk tugas model, box atau mask.",
            "training_overlap": "Belum diketahui.",
            "limitations": "adl-01 dipakai dua model dengan byte identik; aktivitas manual berupa interval perkiraan.",
            "run": str(directory.relative_to(ARTIFACTS)),
        })
        baseline_rows, baseline_slots = approximate_grid(rows, duration, rates[1], rates[-1])
        for threshold in THRESHOLDS:
            measures = measurements(baseline_rows, threshold, sequence, model)
            thresholds.append({"sample": key, "model": model, "target_fps": rates[1], "target_slots": baseline_slots,
                               "threshold": threshold, **measures})
        for rate in rates:
            selection, slots = (rows, math.ceil(duration * rate - 1e-9)) if rate == rates[-1] else approximate_grid(
                rows, duration, rate, rates[-1],
            )
            samplings.append({"sample": key, "model": model, "target_fps": rate, "target_slots": slots,
                              "selection": "recorded" if rate == rates[-1] else "approximated",
                              "threshold": .50, **measurements(selection, .50, sequence, model)})
        evidence[key] = {
            "actual_effective_fps": capture["effective_inference_fps"], "actual_frames": len(rows),
            "recorded_rate": rates[-1], "observed_max_kept_per_frame": max(len(row["detections"]) for row in rows),
            "elapsed_s": capture["elapsed_s"], "warmup_elapsed_s": capture["warmup_elapsed_s"],
        }

    target = OUTPUTS / "evaluation"
    target.mkdir(parents=True, exist_ok=True)
    output = Path(tempfile.mkdtemp(prefix="run-", dir=target))
    summary = {
        "status": "exploratory", "formal_accuracy": "BLOCKED", "evidence": evidence,
        "threshold_method": "Satu NMS class-aware pada .30, filter keluaran dengan confidence > kandidat. "
                            "Pemilihan greedy berurutan confidence dan top cap tetap; presisi FP16 dan hasil dekat ambang dapat berbeda.",
        "sampling_method": "Target lebih rendah mengambil sampel rekaman pertama pada/ setelah jadwal; "
                           "toleransi satu interval rekaman plus satu frame sumber, setiap frame paling banyak satu kali.",
        "false_negative_method": "Frame kosong atau tanpa Fall dalam interval transisi konservatif adalah miss proxy, "
                                 "tanpa klaim ground truth frame-level.",
        "confidence": thresholds, "sampling": samplings,
    }
    for filename, document in (("sample-manifest.json", manifest), ("evaluation-summary.json", summary)):
        with (output / filename).open("x", encoding="utf-8") as file:
            json.dump(document, file, ensure_ascii=False, indent=2, allow_nan=False)
    csv_output(output / "confidence-analysis.csv", thresholds)
    csv_output(output / "sampling-analysis.csv", samplings)
    print(output.relative_to(ROOT))


if __name__ == "__main__":
    main()
