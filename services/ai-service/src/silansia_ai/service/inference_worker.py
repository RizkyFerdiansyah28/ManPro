"""Pemilik tunggal detector dan sesi sumber. Semua inferensi berlangsung di sini."""

from contextlib import ExitStack

from silansia_ai.gateway.contract import parse_utc
from silansia_ai.runtime.common import RunMonitor, prediction_metadata, video_writer, write_jsonl
from silansia_ai.runtime.scheduler import MAX_FRAME_AGE_SECONDS, SequentialScheduler
from silansia_ai.temporal.pipeline import TemporalPipeline

from .event_dispatcher import EventDispatchError
from .model_manager import RuntimeIssue
from .source_manager import CameraSource


UNAVAILABLE = {
    "video_file_missing", "video_unavailable", "video_invalid_fps", "video_capture_failed", "video_resolution_limit",
    "webcam_unavailable", "webcam_backend_unavailable", "webcam_startup_timeout", "webcam_frame_timeout",
    "webcam_frame_read_failed", "webcam_invalid_frame", "webcam_driver_error", "source_no_initial_frame",
}
CLEANUP_FAILURES = {"webcam_cleanup_failed", "webcam_cleanup_timeout", "model_cleanup_failed",
                    "video_cleanup_failed", "event_cleanup_failed", "worker_cleanup_failed"}


class StopRequested(Exception):
    pass


class InferenceWorker:
    def __init__(self, service):
        self.service = service
        self.settings, self.health = service.settings, service.health
        self.root, self.stop, self.clock = service.run_dir, service.stop_signal, service.clock
        self.models, self.log = service.models, service.log
        self.dispatcher = self.monitor = self.pipeline = self.source = None
        self.warmup = {}
        self.initialization = {}
        self.inference_memory = {}
        self.stage = "worker_setup"
        self.peak_process_rss_mib = self.peak_gpu_memory_used_mib = None
        self.cleanup_failed = False

    def check_runtime(self):
        if self.stop.is_set():
            raise StopRequested
        if self.monitor.stopped:
            raise RuntimeIssue("thermal_stop")

    def run(self):
        self.health.transition(worker="started")
        self.log("worker_started")
        try:
            with ExitStack() as resources:
                try:
                    self.run_session(resources)
                except StopRequested:
                    self.finish_source("completed", "shutdown")
                except Exception as error:
                    self.fail_source(error)
                finally:
                    self.publish_final_summary()
        except Exception as error:
            self.cleanup_failed = True
            self.fail_source(error, fallback="worker_cleanup_failed")
        finally:
            self.health.transition(worker="ended")
            self.service.resource_result = "cleanup_failed" if self.cleanup_failed else "released"
            if not self.cleanup_failed:
                self.log("worker_resources_released")
            self.service.write_summary(self.summary())

    def run_session(self, resources):
        settings = self.settings
        configs = self.models.configs
        scheduler = SequentialScheduler(configs["fall"].target_fps, configs["gait"].target_fps)
        metrics = resources.enter_context((self.root / "resource-metrics.jsonl").open("x", encoding="utf-8"))
        self.monitor = RunMonitor(metrics, configs["fall"], scheduler, read=self.service.read_resources,
                                  limit=settings.max_duration, gpu=settings.device != "cpu",
                                  clock=self.clock, interval=settings.thermal_sample_seconds)
        self.stage = "resource_monitor"
        resources.callback(self.sample, "after")
        initial = self.sample("before")
        self.check_runtime()
        if initial == "throttle":
            raise RuntimeIssue("initial_temperature_throttle")

        self.stage = "model_initialization"
        with ExitStack() as model_resources:
            pair = self.models.load(model_resources, self.root, self.check_runtime)
            for name, backend in pair.backends.items():
                self.initialization[name] = {"duration_ms": backend.initialization_ms, "sha256": backend.model_sha256}
            self.stage = "source_open"
            if self.clock() >= self.monitor.next_at:
                self.sample("during", pair)
            self.check_runtime()
            if self.monitor.action == "throttle":
                raise RuntimeIssue("initial_temperature_throttle")

            # Outer cleanup samples resources after releasing capture, outputs and detectors.
            with ExitStack() as outputs:
                self.dispatcher = self.service.make_dispatcher(self.root)
                outputs.callback(self.close_dispatcher)
                self.pipeline = TemporalPipeline(settings.effective_source_id, self.dispatcher,
                                                 **settings.temporal_rules())
                self.source = self.health.status().source.model_copy(update={"session_id": str(self.pipeline.session)})
                self.health.transition(source=self.source)
                self.log("source_starting", source_type=settings.source_type)
                with self.service.source_manager.open() as source:
                    try:
                        self.process_source(source, scheduler, pair, outputs)
                    except StopRequested:
                        raise
                    except Exception as error:
                        self.fail_source(error)
                        return
            self.stage = "idle_after_source"
            self.publish_final_summary()
            # Models remain resident until shutdown. The same thread owns release.
            self.stop.wait()

    def process_source(self, source, scheduler, pair, outputs):
        startup_deadline = self.clock() + self.monitor.limit
        first = source.next_frame(startup_deadline)
        self.check_runtime()
        if first is None:
            raise RuntimeIssue("source_no_initial_frame")
        self.stage = "model_warmup"
        webcam_origin = source.origin if isinstance(source, CameraSource) else None
        if self.service.delivery is not None:
            anchor = source.utc_anchor if webcam_origin is not None else parse_utc(self.settings.gateway.video_test_anchor_utc)
            self.dispatcher.handler.set_anchor(anchor)
        self.models.warm(pair, self.monitor, first.image, self.warmup, self.check_runtime,
                         session_started=webcam_origin, cancelled=self.stop.is_set)
        self.check_runtime()
        self.stage = "inference"
        self.finish_source("running")
        self.log("source_ready", source_type=self.settings.source_type)
        reason = self.run_frames(source, first, webcam_origin, scheduler, pair, outputs)
        self.finish_source("completed", reason)
        self.inference_memory = pair.backends["fall"].memory()

    def run_frames(self, source, first, webcam_origin, scheduler, pair, outputs):
        settings, clock = self.settings, self.clock
        predictions = (outputs.enter_context((self.root / "predictions.jsonl").open("x", encoding="utf-8"))
                       if settings.save_predictions else None)
        recorder = None
        if settings.save_video:
            import cv2

            height, width = first.image.shape[:2]
            recorder = video_writer(cv2, self.root / "capture.mp4", source.fps or settings.capture_fps,
                                    (width, height), outputs)

        origin = clock() if webcam_origin is None else webcam_origin
        if webcam_origin is not None:
            # A frame retained during warm-up is never submitted as fresh evidence.
            first = None
        sample = first
        frames = gaps = stale = skipped = 0
        previous_number = 0
        while clock() < origin + self.monitor.limit:
            self.check_runtime()
            if clock() >= self.monitor.next_at:
                self.sample("during", pair)
                self.check_runtime()
            deadline = origin + self.monitor.limit
            if clock() >= deadline:
                break
            if sample is None:
                sample = source.next_frame(deadline)
            self.check_runtime()
            if sample is None:
                return "duration_limit" if clock() >= deadline else "source_completed"
            capture_time = origin + sample.timestamp
            if capture_time >= deadline:
                break
            while capture_time > clock():
                self.stop.wait(max(0, min(capture_time, self.monitor.next_at, deadline) - clock()))
                self.check_runtime()
                if clock() >= self.monitor.next_at:
                    self.sample("during", pair)
                if clock() >= origin + self.monitor.limit:
                    return "duration_limit"
            self.check_runtime()
            frames += 1
            gaps += sample.number - previous_number - 1
            previous_number = sample.number
            now = clock()
            fresh = now - capture_time < MAX_FRAME_AGE_SECONDS
            if not fresh:
                stale += 1
            if recorder is not None:
                recorder.write(sample.image)
            dispatched = 0

            def emit(name, due, started, completed, frame_age, delay, detections, latency):
                nonlocal dispatched
                dispatched += 1
                if self.stop.is_set():
                    return
                try:
                    status = scheduler.states[name]
                    cadence = min(status.sampler.rate, status.observed_fps) if status.pass_dispatches > 1 else status.sampler.rate
                    self.pipeline.feed(name, sample.timestamp, detections, cadence, frame=sample.image)
                except EventDispatchError:
                    raise
                except Exception as error:
                    raise RuntimeIssue("temporal_processing_failure") from error
                if predictions is not None:
                    write_jsonl(predictions, {"detector": name, "source_timestamp_seconds": sample.timestamp,
                                             "detections": prediction_metadata(detections)})
                self.health.publish(completed=(name, completed))

            try:
                scheduler.dispatch(sample.image, sample.timestamp, origin, pair.detectors, pair.backends,
                                   min(deadline, origin + self.monitor.limit), emit, now=clock,
                                   cancelled=self.stop.is_set)
            finally:
                skipped += dispatched == 0
                self.publish_metrics(scheduler, max(0, clock() - origin), source.fps, frames, gaps + skipped, stale,
                                     capture_time if fresh else None)
            sample = None
        self.check_runtime()
        return "duration_limit"

    def sample(self, phase, pair=None):
        memory = pair.backends["fall"].memory() if pair is not None else None
        previous = self.monitor.action
        action = self.monitor.sample(phase, memory=memory)
        data = self.monitor.snapshot
        measured = {key: data.get(key) for key in ("gpu_temperature_c", "gpu_memory_used_mib", "process_rss_mib",
                                                   "host_cpu_pct")}
        for key in ("gpu_memory_used_mib", "process_rss_mib"):
            if measured[key] is not None:
                peak_key = f"peak_{key}"
                setattr(self, peak_key, max(getattr(self, peak_key) or 0, measured[key]))
        self.health.publish(thermal_state=action, **measured)
        if action != previous and action in {"monitor", "throttle", "stop", "unavailable"}:
            self.log("thermal_state_changed", level="WARNING", thermal_state=action)
        if self.source is not None and self.source.state == "running" and phase == "during":
            if self.monitor.stopped:
                self.health.transition("failed", reason="thermal_stop")
            elif action == "throttle" or self.monitor.unavailable or self.monitor.rate_limited:
                self.health.transition("degraded", reason="thermal_throttle" if self.monitor.rate_limited
                                       else "thermal_unavailable")
        return action

    def publish_metrics(self, scheduler, elapsed, fps, frames, skipped, stale, frame):
        fall, gait = scheduler.states.values()
        count = fall.dispatches + gait.dispatches
        self.health.publish(
            frame=frame, source_fps=fps, source_frame_count=frames,
            fall_effective_fps=fall.dispatches / elapsed if elapsed else None,
            gait_effective_fps=gait.dispatches / elapsed if elapsed else None,
            fall_inference_count=fall.dispatches, gait_inference_count=gait.dispatches,
            skipped_frame_count=skipped, stale_frame_count=stale,
            missed_inference_slots=fall.missed_slots + gait.missed_slots,
            busy_inference_skips=fall.busy_skips + gait.busy_skips,
            scheduler_delay_ms=(fall.scheduler_delay_ms_total + gait.scheduler_delay_ms_total) / count if count else None,
            fall_latency_ms=fall.latency["frame_total_ms"] / fall.dispatches if fall.dispatches else None,
            gait_latency_ms=gait.latency["frame_total_ms"] / gait.dispatches if gait.dispatches else None,
            temporal_latency_ms=self.pipeline.total_cpu_ms / count if count else None,
            active_anonymous_tracks=sum(len(tracker.tracks) for tracker in self.pipeline.trackers.values()),
            **self.event_counts(),
        )

    def event_counts(self):
        return {
            "fall_candidate_count": self.dispatcher.counts["fall_episode_candidate"],
            "gait_candidate_count": self.dispatcher.counts["gait_observation_candidate"],
            "local_event_failure_count": self.dispatcher.failures,
        }

    def close_dispatcher(self):
        try:
            self.dispatcher.close()
        except Exception as error:
            raise RuntimeIssue("event_cleanup_failed") from error

    def finish_source(self, state, reason=None):
        source = self.source or self.health.status().source
        self.source = source.model_copy(update={"state": state, "reason": reason})
        if state == "running":
            degraded = self.monitor.rate_limited or self.monitor.unavailable
            reason = "thermal_throttle" if self.monitor.rate_limited else "thermal_unavailable" if degraded else None
            self.health.transition("degraded" if degraded else "running", reason=reason, source=self.source)
        elif state == "completed":
            self.health.transition("idle", reason=reason, source=self.source)
            self.log("source_completed", reason=reason)
        else:
            self.health.transition("failed", reason=reason, source=self.source)

    def fail_source(self, error, fallback=None):
        if isinstance(error, EventDispatchError):
            code = "local_event_failure"
            self.log("event_failure", level="ERROR", event_id=str(error.event_id))
        elif isinstance(error, RuntimeIssue):
            code = error.code
        else:
            code = fallback or f"{self.stage}_failure"
        self.cleanup_failed |= code in CLEANUP_FAILURES
        unavailable = code in UNAVAILABLE
        if self.pipeline is not None:
            if unavailable:
                self.pipeline.disconnect()
            else:
                self.pipeline.discontinuity(code)
        self.finish_source("unavailable" if unavailable else "failed", code)
        self.log("source_unavailable" if unavailable else "worker_failure", level="ERROR", reason=code)

    def publish_final_summary(self):
        if self.dispatcher is not None:
            counts = self.event_counts()
            self.health.publish(**counts)
            self.log("local_event_counts", **counts)
        self.service.write_summary(self.summary())

    def summary(self):
        return {
            "initialization": self.initialization,
            "warmup": self.warmup,
            "temperature_peak_c": self.monitor.maximum if self.monitor is not None else None,
            "effective_duration_limit_seconds": self.monitor.limit if self.monitor is not None else None,
            "peak_gpu_memory_used_mib": self.peak_gpu_memory_used_mib,
            "peak_process_rss_mib": self.peak_process_rss_mib,
            "inference_memory": self.inference_memory,
            "temporal_fresh_updates": {name: self.pipeline.metrics[f"{name}_fresh_updates"] for name in ("fall", "gait")}
            if self.pipeline is not None else {},
        }
