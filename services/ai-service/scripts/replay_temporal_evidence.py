"""Validasi temporal offline dengan prediksi AI-3 yang tersimpan."""

import argparse
import json
import tempfile
from contextlib import ExitStack
from dataclasses import replace
from hashlib import file_digest
from pathlib import Path

if __package__:
    from . import analyze_ai3_evaluation as evaluation
    from .run_temporal_inference import OUTPUTS
else:
    import analyze_ai3_evaluation as evaluation
    from run_temporal_inference import OUTPUTS

from silansia_ai.temporal.events import LocalEventSink
from silansia_ai.temporal.pipeline import TemporalPipeline
from silansia_ai.temporal.processors import FallRules, GaitRules


class ReplaySink(LocalEventSink):
    def __init__(self, stream):
        super().__init__(stream, display=lambda _: None)
        self.first = {}

    def emit(self, event):
        emitted = super().emit(event)
        if emitted:
            self.first.setdefault(event.payload()["event_type"], event.source_timestamp_seconds)
        return emitted


def replay(source, rows, stream, *, fall_rules=None, gait_rules=None):
    pipeline = TemporalPipeline(source, ReplaySink(stream), fall_rules=fall_rules, gait_rules=gait_rules)
    for model, timestamp, detections, rate in rows:
        pipeline.feed(model, timestamp, detections, rate)
    summary = pipeline.summary()
    summary["source_id"] = source
    summary["runtime_session_id"] = str(pipeline.session)
    summary["first_candidate_s"] = pipeline.sink.first
    return summary


def check_sample(entry, key):
    model, filename, sequence, sha, frames, rates = evaluation.SAMPLES[key]
    source = evaluation.local_path(evaluation.ARTIFACTS / "samples" / filename, evaluation.ARTIFACTS / "samples")
    with source.open("rb") as file:
        if file_digest(file, "sha256").hexdigest() != sha or entry["sha256"] != sha or entry["sequence_id"] != sequence:
            raise ValueError("Identitas klip AI-3 tidak cocok.")
    _, _, rows = evaluation.checked_run(evaluation.ARTIFACTS / entry["run"], model, rates[-1], frames)
    samples, _ = evaluation.approximate_grid(rows, frames / 30, rates[1], rates[-1])
    return [(model, row["source_timestamp_s"], [d for d in row["detections"] if d["confidence"] >= .5], rates[1])
            for row in samples]


def read_combined(directory):
    directory = evaluation.local_path(directory, evaluation.OUTPUTS / "combined")
    summary = json.loads((directory / "run-summary.json").read_text(encoding="utf-8"))
    if (summary["status"] != "PASS" or summary["profile"] != "balanced" or summary["source_type"] != "authorized_local_mp4"
            or summary["stop_reason"] != "end_of_video" or summary["replay_count"] != 0
            or summary["captured_frames"] != 160 or summary["capture_resolution"] != [320, 240]):
        raise ValueError("Bukti combined AI-3 tidak sesuai.")
    combined = []
    for model, sha, rate in (("fall", evaluation.FALL_CHECKSUM, 5), ("gait", evaluation.GAIT_CHECKSUM, 3)):
        with (directory / f"{model}-predictions.jsonl").open(encoding="utf-8") as file:
            rows = [json.loads(line) for line in file]
        if (len(rows) != summary["detectors"][model]["dispatch_count"]
                or any(row["model_sha256"] != sha or row["synthetic_input"] or row["playback_pass"] != 1 for row in rows)):
            raise ValueError("Log gabungan AI-3 tidak sesuai dengan ringkasan.")
        combined.extend((model, row["source_timestamp_s"], row["detections"], rate) for row in rows)
    return sorted(combined, key=lambda row: (row[1], row[0]))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--combined-run", type=Path, required=True)
    parser.add_argument("--save-events", action="store_true")
    args = parser.parse_args(argv)
    manifest = evaluation.local_path(args.manifest, evaluation.OUTPUTS / "evaluation")
    stored = {entry["sample"]: entry for entry in json.loads(manifest.read_text(encoding="utf-8"))}
    inputs = {key: check_sample(stored[key], key) for key in evaluation.SAMPLES}
    combined = read_combined(args.combined_run)
    OUTPUTS.mkdir(parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="replay-", dir=OUTPUTS))
    cases = {}
    with ExitStack() as resources:
        stream = resources.enter_context((root / "events.jsonl").open("x", encoding="utf-8")) if args.save_events else None
        for index, (tag, rules) in enumerate((
            ("baseline", FallRules()), ("confidence_060", FallRules(confidence=.60)),
            ("window_06", FallRules(window=.6)), ("two_samples", FallRules(minimum_samples=2)),
        )):
            for offset, key in enumerate(("fall", "nonfall"), 1):
                case = replay(f"local-video-{index * 2 + offset}", inputs[key], stream, fall_rules=rules)
                first = case["first_candidate_s"].get("fall_episode_candidate")
                count = case["counts"]["fall_episode_candidate"]
                case["sample"] = key
                case["first_candidate_delay_range_s"] = [first - 3.233, first - 3.0] if first is not None and key == "fall" else None
                case["false_positive_episodes"] = count if key == "nonfall" else None
                case["missed_sequence_candidate"] = key == "fall" and not count
                cases[f"{tag}_{key}"] = case
        fixture = [("gait", i / 3, [{
            "bbox_xyxy": [20 + 10*i, 50, 65 + 10*i, 150], "confidence": .85,
            "class_name": "Normal", "mask_available": True,
        }], 3) for i in range(12)]
        for index, window in enumerate((2, 3)):
            rules = GaitRules(window=window)
            cases[f"walking_adl_{window}s"] = replay(f"local-video-{9+index}", inputs["walking"], stream, gait_rules=rules)
            cases[f"combined_fall_{window}s"] = replay(f"local-video-{11+index}", combined, stream, gait_rules=rules)
            cases[f"synthetic_gait_{window}s"] = replay(f"local-fixture-{index+1}", fixture, stream, gait_rules=rules)
    with (root / "replay-summary.json").open("x", encoding="utf-8") as file:
        json.dump({
            "validation_mode": "offline_replay", "manifest": str(manifest.relative_to(evaluation.ROOT)),
            "combined_log": str(evaluation.local_path(args.combined_run, evaluation.OUTPUTS).relative_to(evaluation.ROOT)),
            "fall_sampling": "Kisi nominal 5 FPS dari log AI-3 8 FPS, tanpa interpolasi prediksi.",
            "cases": cases,
        }, file, indent=2, allow_nan=False)
    print(root.relative_to(evaluation.ROOT))


if __name__ == "__main__":
    main()
