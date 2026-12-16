"""CLI Fall Detection lokal. Backend sintetik harus dipilih secara eksplisit."""

import argparse
import json
import math
import tempfile
from contextlib import ExitStack
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter, sleep
from types import SimpleNamespace

from silansia_ai.detectors.fall_detector import FallConfig, FallDetector, ModelBlocked, PROFILES, SyntheticBackend
from silansia_ai.detectors.fall_preview import IDLE_LIMIT_SECONDS, PlaybackClock, PredictionOverlay, PreviewWindow, draw_overlay
from silansia_ai.detectors.fall_webcam import BACKENDS, FRAME_TIMEOUT_SECONDS, STARTUP_TIMEOUT_SECONDS, WebcamCapture, WebcamError
from silansia_ai.detectors.yolo_fall_backend import BACKEND, YoloFallBackend

from silansia_ai.runtime.common import (
    FrameSampler, RunMonitor, prediction_metadata, read_resources, record_latency, thermal_action,
    timestamp_for, video_writer, warmup_cuda, write_jsonl,
)

ROOT = Path(__file__).resolve().parents[1]
WEIGHTS = ROOT / "artifacts" / "weights"
SAMPLES = ROOT / "artifacts" / "samples" / "fall"
OUTPUTS = ROOT / "artifacts" / "outputs" / "fall"
CAMERA_DEFAULTS = {"width": 640, "height": 480, "fps": 30, "backend": "auto"}
WEBCAM_MAX_SECONDS = 60


def local_path(path, root):
    absolute = path.absolute()
    if ".." in absolute.parts or not absolute.is_relative_to(root) or absolute.resolve() != absolute:
        raise ValueError(f"Path harus berada di {root.relative_to(ROOT)} tanpa alias atau traversal.")
    return absolute


def parse_args(argv=None, *, parser=None, profiles=PROFILES, config_type=FallConfig,
               output_root=OUTPUTS, video_limit=10, allow_mock=True):
    parser = parser or argparse.ArgumentParser(description="Uji standalone Fall Detection SILANSIA.")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--source", type=Path, help="MP4 lokal yang diizinkan di direktori sampel model.")
    if allow_mock:
        source.add_argument("--synthetic", action="store_true", help="Buat MP4 lokal dan gunakan backend mock.")
    else:
        parser.set_defaults(synthetic=False)
    source.add_argument("--webcam", type=int, nargs="?", const=0, help="Buka kamera lokal secara eksplisit. Indeks awal 0.")
    parser.add_argument("--camera-width", type=int)
    parser.add_argument("--camera-height", type=int)
    parser.add_argument("--camera-fps", type=int)
    parser.add_argument("--camera-backend", choices=BACKENDS)
    parser.add_argument("--synthetic-input", action="store_true", help="Tandai MP4 sintetis yang diproses model asli.")
    parser.add_argument("--single-frame", action="store_true", help="Jalankan satu forward pass pada frame pertama sumber.")
    parser.add_argument("--weights", type=Path, help="Checkpoint lokal di artifacts/weights.")
    parser.add_argument("--device", help="cpu atau cuda:N.")
    parser.add_argument("--profile", choices=profiles, default="balanced")
    parser.add_argument("--imgsz", type=int)
    parser.add_argument("--confidence", type=float)
    parser.add_argument("--iou", type=float)
    parser.add_argument("--target-fps", type=float)
    parser.add_argument("--precision", choices=("fp32", "fp16"))
    parser.add_argument("--max-duration", type=float)
    parser.add_argument("--output-dir", type=Path, default=output_root)
    parser.add_argument("--mode", choices=("playback", "offline"), default="playback")
    parser.add_argument("--preview", action="store_true", help="Tampilkan video lokal dengan overlay hasil inferensi.")
    parser.add_argument("--save-video", action="store_true")
    parser.add_argument("--save-jsonl", action="store_true")
    args = parser.parse_args(argv)
    camera = {key: getattr(args, f"camera_{key}") for key in CAMERA_DEFAULTS}
    is_webcam = args.webcam is not None
    if is_webcam:
        if not 0 <= args.webcam <= 2**31 - 1:
            parser.error("Indeks webcam harus bilangan bulat nonnegatif dalam rentang int32.")
        if args.synthetic_input or args.single_frame or args.mode != "playback":
            parser.error("--webcam memerlukan mode playback dan model asli.")
        if args.profile == "performance":
            parser.error("Mode webcam mendukung profil balanced dan eco.")
        args.camera = {key: CAMERA_DEFAULTS[key] if value is None else value for key, value in camera.items()}
        for key, maximum in (("width", 1920), ("height", 1080), ("fps", 60)):
            if not 1 <= args.camera[key] <= maximum:
                parser.error(f"--camera-{key} harus berada dalam rentang 1–{maximum}.")
        if args.max_duration is None:
            args.max_duration = 30
        if not 0 < args.max_duration <= WEBCAM_MAX_SECONDS:
            parser.error(f"Durasi webcam harus lebih dari 0 hingga {WEBCAM_MAX_SECONDS} detik.")
    elif any(value is not None for value in camera.values()):
        parser.error("Pengaturan --camera-* hanya berlaku bersama --webcam.")
    if args.preview and (args.mode != "playback" or args.single_frame):
        parser.error("--preview memerlukan mode playback video.")
    if args.synthetic and (args.weights is not None or args.device not in (None, "cpu")):
        parser.error("Mode --synthetic hanya menggunakan CPU dan tidak menerima checkpoint.")
    if args.synthetic and args.synthetic_input:
        parser.error("--synthetic-input hanya berlaku dengan --source.")
    if not args.synthetic and not args.single_frame and args.mode == "offline":
        parser.error("Pengujian video model asli harus memakai playback.")
    if not is_webcam and not args.synthetic and args.max_duration is not None and args.max_duration > video_limit:
        parser.error(f"Run model asli dibatasi {video_limit} detik.")
    try:
        video_duration = args.max_duration
        if not args.synthetic and video_duration is None:
            video_duration = 8
        config = config_type.from_profile(
            args.profile, device="cpu" if args.synthetic else args.device, precision=args.precision,
            imgsz=args.imgsz, confidence=args.confidence, iou=args.iou,
            target_fps=args.target_fps, max_duration=None if is_webcam else video_duration,
        )
    except ValueError as error:
        parser.error(str(error))
    return args, config


def synthetic_source(cv2, path):
    import numpy as np

    with ExitStack() as resources:
        writer = video_writer(cv2, path, 30, (160, 120), resources)
        for index in range(180):
            frame = np.full((120, 160, 3), 64, dtype=np.uint8)
            x = index % 105
            cv2.rectangle(frame, (x, 30), (x + 45, 85), (160, 200, 100), -1)
            writer.write(frame)


def run_video(cv2, source, run_dir, config, args, detector, summary, read=read_resources, start_backend=None,
              *, detector_factory=None, render=None):
    detector_factory = detector_factory or FallDetector
    render = render or draw_overlay
    totals = {}
    previous, last_dispatch = -1.0, None
    sampler = FrameSampler(config.target_fps)
    start = perf_counter()
    clock = None
    completed_elapsed = 0.0
    with ExitStack() as resources:
        metrics = resources.enter_context((run_dir / "resource-metrics.jsonl").open("x", encoding="utf-8"))
        monitor = RunMonitor(metrics, config, sampler, read=read, clock=perf_counter)
        media = resources.enter_context(ExitStack())
        backend = None
        predictions = None
        writer = None
        try:
            initial_action = monitor.sample("before")
            if monitor.stopped:
                summary["stop_reason"] = "temperature_limit"
                return
            if config.device.startswith("cuda:") and initial_action == "throttle":
                summary["stop_reason"] = "initial_temperature_throttle"
                return
            capture = cv2.VideoCapture(str(source))
            media.callback(capture.release)
            if not capture.isOpened():
                raise RuntimeError("Video MP4 tidak dapat dibuka.")
            fps = capture.get(cv2.CAP_PROP_FPS)
            if not math.isfinite(fps) or fps <= 0:
                raise RuntimeError("FPS sumber tidak valid.")
            summary["source_fps"] = fps
            if args.save_jsonl:
                predictions = media.enter_context((run_dir / "predictions.jsonl").open("x", encoding="utf-8"))
            if start_backend:
                backend = start_backend()
                detector = media.enter_context(detector_factory(config, backend))
                summary.update(model_sha256=backend.model_sha256, model_initialization_ms=backend.initialization_ms)
                if config.device.startswith("cuda:") and not args.single_frame:
                    if perf_counter() >= monitor.next_at:
                        monitor.sample("during", memory=backend.memory())
                    if monitor.stopped:
                        summary["stop_reason"] = "temperature_limit"
                        return
                    ok, warmup_frame = capture.read()
                    if not ok or warmup_frame is None or not warmup_frame.size:
                        raise RuntimeError("Frame warm-up tidak tersedia.")
                    if not warmup_cuda(detector, backend, monitor, summary, warmup_frame):
                        summary["stop_reason"] = "temperature_limit"
                        return
                    del warmup_frame
                    if not capture.set(cv2.CAP_PROP_POS_FRAMES, 0):
                        raise RuntimeError("Video tidak dapat dikembalikan ke frame pertama.")

            preview = media.enter_context(PreviewWindow(cv2, getattr(args, "preview_title", None))) if args.preview else None
            dense = bool(preview or args.save_video)
            overlay_options = SimpleNamespace(
                synthetic=args.synthetic, profile=args.profile, device=config.device, precision=config.precision,
            )
            summary.update(stop_reason="end_of_video", annotated_frames=0, replay_count=0)
            if args.save_video:
                summary["annotated_fps"] = fps
            clock = PlaybackClock(perf_counter())
            index = -1
            last_frame = prediction = None
            last_render = 0.0
            clip_processed = 0
            first_dispatch = None
            observed_fps = 0.0
            while True:
                if perf_counter() >= monitor.next_at:
                    monitor.sample("during", None if index < 0 else previous, backend.memory() if backend else None)
                if monitor.stopped:
                    summary["stop_reason"] = "temperature_limit"
                    break
                if preview:
                    command = preview.poll(20 if clock.waiting else 1)
                    now = perf_counter()
                    if command in {"quit", "closed"}:
                        summary["stop_reason"] = "preview_" + command
                        break
                    if command == "pause":
                        clock.toggle_pause(now)
                    if command == "replay" and not summary["replay_count"]:
                        if not capture.set(cv2.CAP_PROP_POS_FRAMES, 0):
                            raise RuntimeError("Video tidak dapat diulang dari frame pertama.")
                        completed_elapsed += clock.elapsed(now)
                        clock.replay(now)
                        summary["replay_count"] += 1
                        summary["stop_reason"] = "end_of_video"
                        sampler.replay()
                        index, previous, last_dispatch = -1, -1.0, None
                        prediction = last_frame = None
                        clip_processed = 0
                        first_dispatch = None
                        observed_fps = 0.0
                    if clock.waiting:
                        if clock.idle(now) >= IDLE_LIMIT_SECONDS:
                            summary["stop_reason"] = "preview_idle_timeout"
                            break
                        if last_frame is not None and now - last_render >= 0.25:
                            notice = "Jeda | SPACE lanjut, R ulang, Q keluar" if clock.paused_at is not None else "Selesai | R ulang, Q keluar"
                            preview.show(render(
                                cv2, last_frame, prediction, previous, now, overlay_options, sampler.rate,
                                observed_fps, monitor.latest, notice,
                            ))
                            last_render = now
                        continue
                now = perf_counter()
                if clock.elapsed(now) >= monitor.limit:
                    summary["stop_reason"] = "wall_duration_limit"
                    if preview and not summary["replay_count"]:
                        clock.finish(now)
                        continue
                    break
                if dense and args.mode == "playback":
                    next_due = clock.started + (index + 1) / fps
                    if now < next_due:
                        sleep(min(next_due - now, 0.02))
                        continue
                if not capture.grab():
                    summary["stop_reason"] = "end_of_video"
                    if preview and not summary["replay_count"]:
                        clock.finish(perf_counter())
                        continue
                    break
                index += 1
                timestamp = timestamp_for(index, fps, capture.get(cv2.CAP_PROP_POS_MSEC), previous)
                previous = timestamp
                if timestamp >= monitor.limit:
                    summary["stop_reason"] = "source_duration_limit"
                    if preview and not summary["replay_count"]:
                        clock.finish(perf_counter())
                        continue
                    break
                now = perf_counter()
                paced = args.mode == "playback" or sampler.rate < config.target_fps
                interval_due = last_dispatch + 1 / sampler.rate if last_dispatch is not None and paced else now
                ready = not dense or interval_due - now <= min(0.02, 0.5 / fps)
                infer = ready and sampler.select(timestamp)
                if infer:
                    due = max(clock.started + timestamp, interval_due) if args.mode == "playback" else interval_due
                    delay = min(due, clock.started + monitor.limit) - now
                    if delay > 0:
                        sleep(delay)
                    if clock.elapsed(perf_counter()) >= monitor.limit:
                        summary["stop_reason"] = "wall_duration_limit"
                        if preview and not summary["replay_count"]:
                            clock.finish(perf_counter())
                            continue
                        break
                    if perf_counter() >= monitor.next_at:
                        monitor.sample("during", timestamp, backend.memory() if backend else None)
                        if monitor.stopped:
                            summary["stop_reason"] = "temperature_limit"
                            break
                        if clock.elapsed(perf_counter()) >= monitor.limit:
                            summary["stop_reason"] = "wall_duration_limit"
                            break
                        if last_dispatch is not None and paced and perf_counter() < last_dispatch + 1 / sampler.rate:
                            infer = False
                if not infer:
                    summary["skipped_frames"] += 1
                    if not dense:
                        continue
                ok, frame = capture.retrieve()
                if not ok or frame is None or not frame.size:
                    raise RuntimeError("Frame video terpilih kosong atau gagal didekode.")
                if infer:
                    last_dispatch = perf_counter()
                    if first_dispatch is None:
                        first_dispatch = last_dispatch
                    detections, latency = detector.predict(frame)
                    forward = backend.last_prediction if backend else None
                    prediction = PredictionOverlay(timestamp, perf_counter(), detections, latency["frame_total_ms"])
                    summary["processed_frames"] += 1
                    clip_processed += 1
                    if last_dispatch > first_dispatch:
                        observed_fps = (clip_processed - 1) / (last_dispatch - first_dispatch)
                    record_latency(totals, latency, forward)
                    if predictions:
                        write_jsonl(predictions, {
                            "synthetic": args.synthetic, "synthetic_input": args.synthetic or args.synthetic_input,
                            "input_type": summary.get("input_type"), "backend": summary.get("backend"),
                            "model_sha256": summary.get("model_sha256"), "profile": args.profile,
                            "device": config.device, "precision": config.precision, "imgsz": config.imgsz,
                            "frame_index": index, "source_timestamp_s": timestamp, "playback_pass": 1 + summary["replay_count"],
                            "detections": prediction_metadata(detections), "latency_ms": latency, "forward": forward,
                        })
                recording = args.save_video and not summary["replay_count"]
                now = perf_counter()
                show = preview and now - (clock.started + index / fps) < 0.15
                if recording or show:
                    render_start = perf_counter()
                    annotated = render(
                        cv2, frame, prediction, timestamp, now, overlay_options, sampler.rate,
                        observed_fps, monitor.latest,
                    )
                    summary["rendered_frames"] = summary.get("rendered_frames", 0) + 1
                    summary["rendering_ms_total"] = summary.get("rendering_ms_total", 0.0) + (perf_counter() - render_start) * 1000
                if recording:
                    if writer is None:
                        writer = video_writer(
                            cv2, run_dir / "annotated.mp4", fps, (frame.shape[1], frame.shape[0]), media,
                        )
                    writer.write(annotated)
                    summary["annotated_frames"] += 1
                if preview:
                    last_frame = frame
                    if show:
                        preview.show(annotated)
                        last_render = now
                if args.single_frame:
                    summary["stop_reason"] = "single_frame_complete"
                    break
            if summary["processed_frames"] == 0 and summary["stop_reason"] not in {
                "temperature_limit", "preview_closed", "preview_quit", "preview_idle_timeout",
            }:
                raise RuntimeError("Tidak ada frame yang berhasil diproses.")
        finally:
            now = perf_counter()
            elapsed = completed_elapsed + (clock.elapsed(now) if clock else now - start)
            try:
                memory = backend.memory() if backend else {}
            finally:
                media.close()
            monitor.finish(summary, totals, elapsed, None if previous < 0 else previous, memory)


def run_webcam(cv2, run_dir, config, args, summary, start_backend, read=read_resources, *, detector_factory=None, render=None):
    detector_factory = detector_factory or FallDetector
    render = render or draw_overlay
    totals = {}
    backend = None
    started = perf_counter()
    timestamp = None
    sampler = FrameSampler(config.target_fps)
    summary.update(
        camera_index=args.webcam, camera_requested=args.camera, camera_backend=None, camera_resolution=None,
        camera_reported_fps=None, camera_observed_fps=None, camera_captured_frames=0, camera_overwritten_frames=0,
        annotated_frames=0,
    )
    with ExitStack() as resources:
        metrics = resources.enter_context((run_dir / "resource-metrics.jsonl").open("x", encoding="utf-8"))
        monitor = RunMonitor(metrics, config, sampler, read=read, limit=args.max_duration, clock=perf_counter)
        media = resources.enter_context(ExitStack())
        camera_resources = resources.enter_context(ExitStack())
        try:
            action = monitor.sample("before")
            if monitor.stopped or (config.device.startswith("cuda:") and action == "throttle"):
                summary["stop_reason"] = "temperature_limit" if monitor.stopped else "initial_temperature_throttle"
                return
            backend = start_backend()
            detector = media.enter_context(detector_factory(config, backend))
            summary.update(model_sha256=backend.model_sha256, model_initialization_ms=backend.initialization_ms)
            if perf_counter() >= monitor.next_at:
                monitor.sample("during", memory=backend.memory())
            if monitor.stopped:
                return

            started = perf_counter()
            camera = camera_resources.enter_context(WebcamCapture(cv2, args.webcam, **args.camera))
            while (first_frame := camera.latest()) is None:
                now = perf_counter()
                if now >= monitor.next_at:
                    monitor.sample("during", memory=backend.memory())
                if monitor.stopped:
                    return
                if now - started >= STARTUP_TIMEOUT_SECONDS:
                    raise WebcamError("webcam_startup_timeout", "Webcam tidak mengirim frame pertama dalam 5 detik.")
                if now - started >= monitor.limit:
                    summary["stop_reason"] = "webcam_no_inference"
                    return
                sleep(0.01)

            height, width = first_frame.image.shape[:2]
            first_number, first_captured_at = first_frame.number, first_frame.captured_at
            if first_captured_at - started >= STARTUP_TIMEOUT_SECONDS:
                raise WebcamError("webcam_startup_timeout", "Webcam tidak mengirim frame pertama dalam 5 detik.")
            summary.update(camera_backend=camera.active_backend, camera_resolution=[width, height],
                           camera_reported_fps=camera.reported_fps, source_fps=camera.reported_fps,
                           camera_captured_frames=first_number, camera_overwritten_frames=first_number - 1)
            if (width, height) != (args.camera["width"], args.camera["height"]):
                print(f"INFO Resolusi webcam aktual {width}×{height}. Driver memakai mode berbeda dari permintaan.")
            if perf_counter() - started >= monitor.limit:
                summary["stop_reason"] = "webcam_no_inference"
                return
            if config.device.startswith("cuda:"):
                if not warmup_cuda(detector, backend, monitor, summary, first_frame.image, session_started=started):
                    summary["stop_reason"] = "temperature_limit" if monitor.stopped else "webcam_no_inference"
                    return
                if perf_counter() - started >= monitor.limit:
                    summary["stop_reason"] = "webcam_no_inference"
                    return
            del first_frame

            preview = media.enter_context(PreviewWindow(cv2, getattr(args, "preview_title", None))) if args.preview else None
            predictions = (media.enter_context((run_dir / "predictions.jsonl").open("x", encoding="utf-8"))
                           if args.save_jsonl else None)
            recording_fps = min(15, camera.reported_fps or args.camera["fps"])
            writer = recording_start = last_annotated = None
            options = SimpleNamespace(synthetic=False, profile=args.profile, device=config.device, precision=config.precision)
            last_number, last_dispatch, first_dispatch = first_number, None, None
            paused, prediction, resume_after = False, None, started
            last_render = observed_fps = 0.0
            while True:
                now = perf_counter()
                if now >= monitor.next_at:
                    monitor.sample("during", timestamp, backend.memory())
                    now = perf_counter()
                if monitor.stopped:
                    break
                if now - started >= monitor.limit:
                    summary["stop_reason"] = "wall_duration_limit" if summary["processed_frames"] else "webcam_no_inference"
                    break
                command = preview.poll(1) if preview and last_render else None
                if command in {"quit", "closed"}:
                    summary["stop_reason"] = "preview_" + command
                    break
                now = perf_counter()
                if now - started >= monitor.limit:
                    continue
                if command == "pause":
                    paused = not paused
                    prediction = None
                    resume_after = now
                sample = camera.latest()
                now = perf_counter()
                if now - started >= monitor.limit or now >= monitor.next_at:
                    continue
                if now - sample.captured_at >= FRAME_TIMEOUT_SECONDS:
                    raise WebcamError("webcam_frame_timeout", "Webcam berhenti mengirim frame. Periksa sambungan atau driver.")
                timestamp = sample.captured_at - started
                capture_elapsed = sample.captured_at - first_captured_at
                capture_fps = (sample.number - first_number) / capture_elapsed if capture_elapsed > 0 else None
                if sample.number != last_number:
                    summary["camera_captured_frames"] = sample.number
                    summary["camera_overwritten_frames"] += sample.number - last_number - 1
                    summary["camera_observed_fps"] = capture_fps
                    last_number = sample.number
                    if sample.image.shape[:2] != (height, width):
                        raise WebcamError("webcam_resolution_changed", "Resolusi webcam berubah saat sesi berjalan.")
                    interval_due = last_dispatch + 1 / sampler.rate if last_dispatch is not None else started
                    if not paused and sample.captured_at >= resume_after and now >= interval_due and sampler.select(timestamp):
                        last_dispatch = now
                        if first_dispatch is None:
                            first_dispatch = now
                        detections, latency = detector.predict(sample.image)
                        summary["processed_frames"] += 1
                        # Live freshness includes time spent waiting on inference.
                        prediction = PredictionOverlay(timestamp, sample.captured_at, detections, latency["frame_total_ms"])
                        if now > first_dispatch:
                            observed_fps = (summary["processed_frames"] - 1) / (now - first_dispatch)
                        record_latency(totals, latency, backend.last_prediction)
                        if predictions:
                            write_jsonl(predictions, {
                                "synthetic": False, "synthetic_input": False, "input_type": "local_webcam",
                                "backend": summary["backend"], "model_sha256": summary["model_sha256"],
                                "device": config.device, "precision": config.precision, "profile": args.profile,
                                "imgsz": config.imgsz, "frame_index": sample.number - 1, "source_timestamp_s": timestamp,
                                "detections": prediction_metadata(detections), "latency_ms": latency,
                                "forward": backend.last_prediction,
                            })
                    else:
                        summary["skipped_frames"] += 1
                    # Fetch the newest frame on the next iteration if inference took longer than this preview frame.
                    if perf_counter() - sample.captured_at >= 0.15:
                        continue
                elif command != "pause" and (not preview or now - last_render < 0.25):
                    sleep(0.005)
                    continue

                now = perf_counter()
                notice = "Inferensi dijeda | Webcam tetap aktif" if paused else None
                if preview or args.save_video:
                    render_start = perf_counter()
                    annotated = render(
                        cv2, sample.image, prediction, timestamp, now, options, sampler.rate,
                        0.0 if paused else observed_fps, monitor.latest, notice,
                        capture_fps=capture_fps, elapsed=now - started,
                    )
                    summary["rendered_frames"] = summary.get("rendered_frames", 0) + 1
                    summary["rendering_ms_total"] = summary.get("rendering_ms_total", 0.0) + (perf_counter() - render_start) * 1000
                if preview:
                    preview.show(annotated)
                    last_render = now
                if args.save_video:
                    if writer is None:
                        writer = video_writer(cv2, run_dir / "annotated.mp4", recording_fps, (width, height), media)
                        recording_start = timestamp
                        summary["annotated_fps"] = recording_fps
                    position = int((timestamp - recording_start) * recording_fps)
                    while summary["annotated_frames"] < position:
                        writer.write(last_annotated)
                        summary["annotated_frames"] += 1
                    if summary["annotated_frames"] == position:
                        writer.write(annotated)
                        summary["annotated_frames"] += 1
                    last_annotated = annotated
        finally:
            elapsed = perf_counter() - started
            memory = {}
            try:
                memory = backend.memory() if backend else {}
            finally:
                try:
                    camera_resources.close()
                finally:
                    try:
                        media.close()
                    finally:
                        monitor.finish(summary, totals, elapsed, timestamp, memory)


def run_local_inference(args, config, *, samples_root=SAMPLES, output_root=OUTPUTS,
                        checkpoint_name="fall detection.pt.zip", backend_type=YoloFallBackend,
                        backend_label=BACKEND, detector_factory=None, render=None):
    source = None
    try:
        target = local_path(args.output_dir, output_root)
        if not args.synthetic:
            if args.webcam is None:
                source = local_path(args.source, samples_root)
                if source.suffix.lower() != ".mp4" or not source.is_file():
                    raise ModelBlocked(f"Sediakan MP4 lokal yang diizinkan di {samples_root.relative_to(ROOT)}.")
            weights = local_path(args.weights or WEIGHTS / checkpoint_name, WEIGHTS)
            if not weights.is_file():
                raise ModelBlocked(f"Checkpoint lokal {checkpoint_name} tidak tersedia.")
    except (OSError, ValueError, ModelBlocked) as error:
        print(f"BLOCKED {error}")
        return 2

    import cv2

    target.mkdir(parents=True, exist_ok=True)
    run_dir = Path(tempfile.mkdtemp(prefix="run-", dir=target))
    summary = {
        "backend": "synthetic_mock" if args.synthetic else backend_label,
        "input_type": "synthetic_mp4" if args.synthetic or args.synthetic_input else "authorized_local_mp4",
        "synthetic_input": args.synthetic or args.synthetic_input,
        "model_sha256": None, "profile": args.profile, "mode": args.mode,
        "device": config.device, "precision": config.precision, "imgsz": config.imgsz, "batch_size": 1,
        "confidence": config.confidence, "iou": config.iou, "source_fps": None,
        "target_inference_fps": config.target_fps, "processed_frames": 0, "skipped_frames": 0,
        "torch_peak_allocated_mib": None, "torch_peak_reserved_mib": None, "stop_reason": "initializing",
    }
    if args.webcam is not None:
        summary.update(input_type="local_webcam", mode="webcam")
    try:
        if args.synthetic:
            source = run_dir / "synthetic.mp4"
            synthetic_source(cv2, source)
            with FallDetector(config, SyntheticBackend()) as detector:
                run_video(cv2, source, run_dir, config, args, detector, summary)
        elif args.webcam is not None:
            run_webcam(cv2, run_dir, config, args, summary, start_backend=lambda: backend_type(weights, config, run_dir),
                       detector_factory=detector_factory, render=render)
        else:
            run_video(
                cv2, source, run_dir, config, args, None, summary,
                start_backend=lambda: backend_type(weights, config, run_dir),
                detector_factory=detector_factory, render=render,
            )
        status = "BLOCKED" if summary["stop_reason"] in {
            "temperature_limit", "initial_temperature_throttle", "webcam_no_inference",
        } else "PASS"
    except ModelBlocked as error:
        summary["stop_reason"], status = "model_admission", "BLOCKED"
        print(f"{status} {error}")
    except KeyboardInterrupt:
        summary["stop_reason"], status = "interrupted", "BLOCKED"
    except WebcamError as error:
        summary["stop_reason"], status = error.code, "FAIL"
        print(f"{status} {error}")
    except (OSError, RuntimeError, ValueError, cv2.error) as error:
        summary["stop_reason"], status = "pipeline_error", "FAIL"
        print(f"{status} {error}")
    summary["status"] = status
    if summary.get("rendered_frames"):
        summary["average_rendering_ms"] = summary["rendering_ms_total"] / summary["rendered_frames"]
    (run_dir / "run-summary.json").write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"{status} {summary['stop_reason']} | artefak {run_dir.relative_to(ROOT)}")
    return {"PASS": 0, "FAIL": 1, "BLOCKED": 2}[status]


def main(argv=None):
    args, config = parse_args(argv)
    return run_local_inference(args, config, backend_type=YoloFallBackend)


if __name__ == "__main__":
    raise SystemExit(main())
