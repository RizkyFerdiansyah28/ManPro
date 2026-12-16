"""Satu sumber lokal, dua model terpin, inferensi sekuensial dengan prioritas Fall."""

import argparse
import json
import math
import tempfile
from contextlib import ExitStack
from pathlib import Path
from time import perf_counter, sleep

if __package__:
    from . import run_fall_inference as runtime
else:
    import run_fall_inference as runtime

from silansia_ai.detectors.combined_preview import draw_combined
from silansia_ai.detectors.fall_detector import FallConfig, FallDetector, ModelBlocked
from silansia_ai.detectors.fall_preview import IDLE_LIMIT_SECONDS, PlaybackClock, PredictionOverlay, PreviewWindow
from silansia_ai.detectors.fall_webcam import FRAME_TIMEOUT_SECONDS, STARTUP_TIMEOUT_SECONDS, WebcamCapture, WebcamError
from silansia_ai.detectors.gait_detector import GaitConfig, GaitDetector
from silansia_ai.detectors.yolo_fall_backend import BACKEND as FALL_BACKEND, YoloFallBackend
from silansia_ai.detectors.yolo_gait_backend import BACKEND as GAIT_BACKEND, YoloGaitBackend

from silansia_ai.runtime.scheduler import PROFILES, SequentialScheduler

OUTPUTS = runtime.ROOT / "artifacts" / "outputs" / "combined"
SAMPLES = runtime.ROOT / "artifacts" / "samples"


def parse_args(argv=None, *, parser=None, output_root=OUTPUTS):
    parser = parser or argparse.ArgumentParser(description="Uji Fall dan Gait secara sekuensial dari satu sumber lokal.")
    for option in ("--no-fall-overlay", "--no-gait-overlay", "--no-mask-overlay"):
        parser.add_argument(option, action="store_true")
    args, _ = runtime.parse_args(
        argv, parser=parser, profiles=PROFILES, output_root=output_root, video_limit=15, allow_mock=False,
    )
    if args.single_frame or args.weights or args.imgsz or args.target_fps or args.confidence or args.iou:
        parser.error("Combined memakai dua checkpoint terpin dan parameter inferensi dari profil combined.")
    if args.device not in (None, "cuda:0") or args.precision not in (None, "fp16"):
        parser.error("Combined memakai cuda:0 FP16.")
    args.device, args.precision = "cuda:0", "fp16"
    return args


def run_frames(cv2, args, root, capture, camera, scheduler, detectors, backends, monitor, summary, media,
               *, camera_started=None, temporal=None):
    fps = camera.reported_fps if camera else capture.get(cv2.CAP_PROP_FPS)
    if not camera and (not math.isfinite(fps) or fps <= 0):
        raise RuntimeError("FPS MP4 tidak valid.")
    summary.update(source_fps=fps, captured_frames=0, overwritten_frames=0, annotated_frames=0, replay_count=0)
    preview = media.enter_context(PreviewWindow(cv2, "SILANSIA - Fall dan Gait")) if args.preview else None
    streams = ({name: media.enter_context((root / f"{name}-predictions.jsonl").open("x", encoding="utf-8"))
                for name in detectors} if args.save_jsonl else {})
    writer, frame, recording_start, last_annotated = None, None, None, None
    last_index, previous, first_capture = -1, -1.0, None
    last_render, last_timestamp = 0.0, None
    recorded_fps = min(15, fps or args.camera["fps"]) if camera else fps
    started = perf_counter()
    session_start = started if camera_started is None else camera_started
    clock = PlaybackClock(started)
    excluded_from_fps = 0.0
    pause_at = None
    resume_after = started
    briefing = {"fall": FALL_BACKEND, "gait": GAIT_BACKEND}
    stopped = "wall_duration_limit"

    def render(timestamp, now, notice=None):
        options = {}
        if temporal is not None:
            source_now = timestamp if clock.waiting else max(timestamp or 0, now - clock.started)
            options["temporal_lines"] = temporal.preview_lines(
                source_now, fall=not args.no_fall_overlay, gait=not args.no_gait_overlay,
            )
        return draw_combined(cv2, frame, scheduler, timestamp, now, now - started, fps, monitor.latest, args, notice,
                             **options)

    try:
        while True:
            now = perf_counter()
            if now >= monitor.next_at:
                monitor.sample("during", last_timestamp, backends["fall"].memory())
                now = perf_counter()
            deadline = session_start + monitor.limit
            if monitor.stopped or now >= deadline:
                break
            command = preview.poll(1) if preview and frame is not None else None
            if command in ("quit", "closed"):
                stopped = "preview_" + command
                break
            now = perf_counter()
            if command == "pause" and clock.ended_at is None:
                scheduler.toggle_pause(last_timestamp or 0)
                if temporal is not None:
                    temporal.pause(scheduler.paused)
                if not camera:
                    clock.toggle_pause(now)
                if scheduler.paused:
                    pause_at = now
                else:
                    excluded_from_fps += now - pause_at
                    pause_at = None
                    resume_after = now
            if command == "replay" and not camera and not summary["replay_count"]:
                if not capture.set(cv2.CAP_PROP_POS_FRAMES, 0):
                    raise RuntimeError("MP4 tidak dapat diputar ulang.")
                if pause_at is not None:
                    excluded_from_fps += now - pause_at
                    pause_at = None
                if clock.ended_at is not None:
                    excluded_from_fps += now - clock.ended_at
                clock.replay(now)
                scheduler.replay()
                if temporal is not None:
                    temporal.replay()
                summary["replay_count"] += 1
                last_index, previous, frame, last_timestamp = -1, -1.0, None, None
            if not camera and clock.waiting:
                if clock.idle(now) >= IDLE_LIMIT_SECONDS:
                    stopped = "end_of_video" if clock.ended_at is not None else "preview_idle_timeout"
                    break
                if preview and frame is not None and (command == "pause" or now - last_render >= .25):
                    notice = "Selesai | R ulang, Q keluar" if clock.ended_at is not None else "Jeda | Space lanjut"
                    preview.show(render(last_timestamp, now, notice))
                    last_render = now
                sleep(.005)
                continue

            if camera:
                sample = camera.latest()
                if (sample is None and now - started >= STARTUP_TIMEOUT_SECONDS
                        or sample is not None and now - sample.captured_at >= FRAME_TIMEOUT_SECONDS):
                    raise WebcamError("webcam_frame_timeout", "Webcam combined berhenti mengirim frame.")
                if sample is None or sample.number - 1 == last_index:
                    if preview and frame is not None and (command == "pause" or now - last_render >= .25):
                        notice = "Inferensi dijeda | kamera aktif" if scheduler.paused else None
                        preview.show(render(last_timestamp, now, notice))
                        last_render = now
                    sleep(.005)
                    continue
                index = sample.number - 1
                timestamp = max(0.0, sample.captured_at - started)
                summary["overwritten_frames"] += index - last_index - 1
                first_capture = first_capture or (sample.number, sample.captured_at)
                delta = sample.captured_at - first_capture[1]
                if delta > 0:
                    fps = (sample.number - first_capture[0]) / delta
                frame, origin = sample.image, started
            else:
                if now < clock.started + (last_index + 1) / fps:
                    sleep(min(.01, clock.started + (last_index + 1) / fps - now))
                    continue
                if not capture.grab():
                    stopped = "end_of_video"
                    if preview and not summary["replay_count"]:
                        clock.finish(now)
                        scheduler.replay()
                        continue
                    break
                index, origin = last_index + 1, clock.started
                timestamp = runtime.timestamp_for(index, fps, capture.get(cv2.CAP_PROP_POS_MSEC), previous)
                ok, frame = capture.retrieve()
                if not ok or frame is None or not frame.size:
                    raise RuntimeError("Frame MP4 combined gagal didekode.")
            last_index, previous, last_timestamp = index, timestamp, timestamp
            summary["captured_frames"] += 1
            summary["capture_observed_fps"] = fps
            resolution = [frame.shape[1], frame.shape[0]]
            if camera and summary.get("capture_resolution", resolution) != resolution:
                raise WebcamError("webcam_resolution_changed", "Resolusi webcam berubah saat sesi combined.")
            summary["capture_resolution"] = resolution

            def emit(name, due, dispatched, completed, age_ms, delay_ms, detections, latency):
                if temporal is not None:
                    temporal.feed(name, timestamp, detections, scheduler.states[name].sampler.rate, frame=frame)
                if name in streams:
                    runtime.write_jsonl(streams[name], {
                        "backend": briefing[name], "model_sha256": backends[name].model_sha256,
                        "synthetic_input": args.synthetic_input, "frame_index": index, "source_timestamp_s": timestamp,
                        "playback_pass": 1 + summary["replay_count"], "scheduled_source_s": due,
                        "dispatch_monotonic_s": dispatched, "dispatch_elapsed_s": dispatched - started,
                        "completion_elapsed_s": completed - started, "frame_age_ms": age_ms,
                        "scheduler_delay_ms": delay_ms, "latency_ms": latency,
                        "detections": runtime.prediction_metadata(detections),
                    })

            if not camera or sample.captured_at >= resume_after:
                scheduler.dispatch(frame, timestamp, origin, detectors, backends, deadline, emit, now=perf_counter)
            recording = args.save_video and not summary["replay_count"]
            if preview or recording:
                render_start = perf_counter()
                notice = "Inferensi dijeda | kamera aktif" if camera and scheduler.paused else None
                rendered = render(timestamp, render_start, notice)
                summary["rendered_frames"] = summary.get("rendered_frames", 0) + 1
                summary["render_ms_total"] = summary.get("render_ms_total", 0.0) + (perf_counter() - render_start) * 1000
                if preview:
                    preview.show(rendered)
                    last_render = render_start
                if recording:
                    if writer is None:
                        writer = runtime.video_writer(cv2, root / "annotated.mp4", recorded_fps,
                                                      (frame.shape[1], frame.shape[0]), media)
                        recording_start = timestamp
                        summary["annotated_fps"] = recorded_fps
                    if camera:
                        position = int((timestamp - recording_start) * recorded_fps)
                        while summary["annotated_frames"] < position:
                            writer.write(last_annotated)
                            summary["annotated_frames"] += 1
                        if summary["annotated_frames"] == position:
                            writer.write(rendered)
                            summary["annotated_frames"] += 1
                        last_annotated = rendered
                    else:
                        writer.write(rendered)
                        summary["annotated_frames"] += 1
    finally:
        elapsed = perf_counter() - started
        inactive = (perf_counter() - pause_at if pause_at is not None else 0)
        if clock.ended_at is not None:
            inactive += perf_counter() - clock.ended_at
        active = max(0, elapsed - excluded_from_fps - inactive)
        summary.update(stop_reason="temperature_limit" if monitor.stopped else stopped,
                       elapsed_s=elapsed, active_playback_s=active, source_last_s=last_timestamp,
                       detectors={name: state.summary(active) for name, state in scheduler.states.items()})


def run_session(cv2, args, root, source, summary, read=runtime.read_resources, *, temporal=None):
    size, fall_rate, gait_rate = PROFILES[args.profile]
    configs = {"fall": FallConfig(imgsz=size, target_fps=fall_rate), "gait": GaitConfig(imgsz=size, target_fps=gait_rate)}
    scheduler = SequentialScheduler(fall_rate, gait_rate)
    backends, detectors = {}, {}
    with ExitStack() as resources:
        metrics = resources.enter_context((root / "resource-metrics.jsonl").open("x", encoding="utf-8"))
        monitor = runtime.RunMonitor(metrics, configs["fall"], scheduler, read=read,
                                     limit=args.max_duration or 30, clock=perf_counter)
        media, devices = ExitStack(), ExitStack()
        memory = {}
        try:
            action = monitor.sample("before")
            if action in ("throttle", "stop"):
                summary["stop_reason"] = "temperature_limit" if monitor.stopped else "initial_temperature_throttle"
                return
            summary["initialization"], summary["warmup"] = {}, {}
            for name, factory, detector_type, weight in (
                ("fall", YoloFallBackend, FallDetector, "fall detection.pt.zip"),
                ("gait", YoloGaitBackend, GaitDetector, "gait.pt.zip"),
            ):
                summary["stage"] = f"{name}_initialization"
                path = runtime.local_path(runtime.WEIGHTS / weight, runtime.WEIGHTS)
                backend = backends[name] = factory(path, configs[name], root)
                detectors[name] = media.enter_context(detector_type(configs[name], backend))
                summary["initialization"][name] = {
                    "duration_ms": backend.initialization_ms, "sha256": backend.model_sha256,
                }
                if perf_counter() >= monitor.next_at:
                    monitor.sample("during", memory=backend.memory())
                if monitor.stopped:
                    return
            summary["stage"] = "source_open"
            camera = capture = None
            camera_started = None
            if args.webcam is not None:
                camera_started = perf_counter()
                camera = devices.enter_context(WebcamCapture(cv2, args.webcam, **args.camera))
                until = camera_started + min(STARTUP_TIMEOUT_SECONDS, monitor.limit)
                while (sample := camera.latest()) is None:
                    if perf_counter() >= monitor.next_at:
                        monitor.sample("during", memory=backends["fall"].memory())
                    if monitor.stopped:
                        return
                    if perf_counter() >= until:
                        raise WebcamError("webcam_startup_timeout", "Webcam combined tidak mengirim frame pertama.")
                    sleep(.01)
                frame = sample.image
                del sample
                summary["camera_backend"] = camera.active_backend
            else:
                capture = cv2.VideoCapture(str(source))
                devices.callback(capture.release)
                ok, frame = capture.read() if capture.isOpened() else (False, None)
                if not ok or frame is None or not frame.size:
                    raise RuntimeError("Frame pertama MP4 combined tidak dapat dibuka.")
            for name in detectors:
                summary["stage"] = f"{name}_warmup"
                evidence = summary["warmup"][name] = {}
                if not runtime.warmup_cuda(detectors[name], backends[name], monitor, evidence, frame,
                                           session_started=camera_started):
                    summary["stop_reason"] = "temperature_limit" if monitor.stopped else "webcam_no_inference"
                    return
            del frame
            if capture is not None and not capture.set(cv2.CAP_PROP_POS_FRAMES, 0):
                raise RuntimeError("MP4 combined tidak dapat dikembalikan ke frame pertama.")
            if camera_started is not None and perf_counter() - camera_started >= monitor.limit:
                summary["stop_reason"] = "webcam_no_inference"
                return
            backends["fall"].reset_peak()
            summary["stage"] = "inference"
            run_frames(cv2, args, root, capture, camera, scheduler, detectors, backends, monitor, summary, media,
                       camera_started=camera_started, temporal=temporal)
        finally:
            try:
                if backends:
                    memory = next(iter(backends.values())).memory()
            finally:
                try:
                    with ExitStack() as cleanup:
                        cleanup.callback(media.close)
                        cleanup.callback(devices.close)
                    summary["cleanup"] = "released"
                finally:
                    monitor.sample("after", summary.get("source_last_s"), memory)
                    summary.update(max_temperature_c=monitor.maximum, duration_limit_s=monitor.limit, **memory)
                    if monitor.stopped:
                        summary["stop_reason"] = "temperature_limit"


def main(argv=None, *, args=None, output_root=OUTPUTS, temporal_factory=None):
    args = args if args is not None else parse_args(argv)
    try:
        output = runtime.local_path(args.output_dir, output_root)
        source = runtime.local_path(args.source, SAMPLES) if args.webcam is None else None
        if source and (source.suffix.lower() != ".mp4" or not source.is_file()):
            raise ValueError("Gunakan MP4 lokal terotorisasi di artifacts/samples.")
    except (OSError, ValueError) as error:
        print(f"BLOCKED {error}")
        return 2
    import cv2

    output.mkdir(parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="run-", dir=output))
    summary = {
        "status": "BLOCKED", "stop_reason": "initializing", "stage": "admission", "profile": args.profile,
        "source_type": "webcam" if args.webcam is not None else "authorized_local_mp4",
        "device": args.device, "precision": args.precision, "sequential": True,
    }
    temporal = None
    try:
        with ExitStack() as extra:
            if temporal_factory is not None:
                temporal = temporal_factory(args, root, extra)
            run_session(cv2, args, root, source, summary, temporal=temporal)
        counts = summary.get("detectors", {})
        complete = counts and all(result["dispatch_count"] > 0 for result in counts.values())
        if summary["stop_reason"] in {"end_of_video", "wall_duration_limit", "preview_quit", "preview_closed"}:
            if complete:
                summary["status"] = "PASS"
            else:
                summary["stop_reason"] = "both_detectors_not_observed"
    except ModelBlocked as error:
        summary.update(stop_reason="model_admission", error=str(error))
    except KeyboardInterrupt:
        summary["stop_reason"] = "interrupted"
    except WebcamError as error:
        summary.update(status="FAIL", stop_reason=error.code, error=str(error))
        if temporal is not None:
            temporal.disconnect()
    except (OSError, RuntimeError, ValueError, cv2.error) as error:
        summary.update(status="FAIL", stop_reason="pipeline_error", error=str(error))
        if temporal is not None:
            temporal.discontinuity("runtime_error")
    if temporal is not None:
        summary["temporal"] = temporal.summary()
    if summary.get("rendered_frames"):
        summary["average_rendering_ms"] = summary["render_ms_total"] / summary["rendered_frames"]
    (root / "run-summary.json").write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"{summary['status']} {summary['stage']} {summary['stop_reason']} | artefak {root.relative_to(runtime.ROOT)}")
    if "error" in summary:
        print(summary["error"])
    return {"PASS": 0, "FAIL": 1, "BLOCKED": 2}[summary["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
