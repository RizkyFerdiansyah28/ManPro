"""Satu owner inferensi, dengan satu pipeline temporal per sesi capture."""

from contextlib import ExitStack
from dataclasses import dataclass, replace
from threading import Lock
from uuid import UUID

from silansia_ai.runtime.common import RunMonitor
from silansia_ai.temporal.pipeline import TemporalPipeline

from .event_dispatcher import EventDispatchError
from .health import Readiness, age
from .inference_worker import InferenceWorker, StopRequested
from .model_manager import RuntimeIssue
from .shared_scheduler import SharedScheduler


POLL_SECONDS = .01
ACTIVE_STATES = {"configured", "starting", "running"}


class FrameRejected(Exception):
    """Galat input lokal yang tidak menyentuh state backend bersama."""


def valid_image(image):
    return (getattr(image, "ndim", None) == 3 and image.shape[2] == 3 and image.size
            and image.dtype.name == "uint8" and image.shape[0] * image.shape[1] <= 3840 * 2160)


class PendingEvents:
    def __init__(self):
        self.events = []

    def emit(self, event):
        if len(self.events) >= 24:
            raise RuntimeIssue("temporal_event_capacity_exceeded")
        self.events.append(event)


@dataclass(frozen=True)
class ModelInference:
    target_fps: float
    effective_fps: float = 0
    inference_count: int = 0
    inference_attempts: int = 0
    stale_frame_skips: int = 0
    duplicate_frame_skips: int = 0
    missed_inference_slots: int = 0
    busy_skips: int = 0
    discarded_results: int = 0
    frame_failures: int = 0
    mean_inference_latency_ms: float | None = None
    last_successful_inference_age_seconds: float | None = None
    candidate_count: int = 0
    raw_detection_count: int = 0


@dataclass(frozen=True)
class SourceInference:
    source_id: str
    session_id: str | None
    state: str
    ready: bool
    active_inference_duration_seconds: float
    failure_reason: str | None
    models: dict[str, ModelInference]


@dataclass(frozen=True)
class SharedInference:
    scheduler_state: str
    thermal_state: str
    active_source_count: int
    ready_source_count: int
    model_load_counts: dict[str, int]
    model_warmup_counts: dict[str, int]
    model_release_counts: dict[str, int]
    models_ready: bool
    fall_inference_count: int
    gait_inference_count: int
    fall_inference_attempts: int
    gait_inference_attempts: int
    missed_inference_slots: int
    runtime_failure_count: int
    temporal_context_count: int
    sources: tuple[SourceInference, ...]


class SharedInferenceWorker(InferenceWorker):
    def __init__(self, service):
        super().__init__(service)
        self.capture = service.capture_manager
        configs = self.models.configs
        self.scheduler = SharedScheduler(configs["fall"].target_fps,
                                         configs["gait"].target_fps if self.settings.gait_inference else None,
                                         self.settings.frame_freshness_seconds)
        self.contexts = {}
        self.pending = PendingEvents()
        self.published = {}
        self.snapshot_lock = Lock()
        self.phase = "starting"
        self.failure = None
        self.runtime_failure_count = 0
        self.deadline = None

    def run(self):
        self.health.transition(worker="started")
        self.log("shared_worker_started")
        try:
            with ExitStack() as resources:
                metrics = resources.enter_context((self.root / "resource-metrics.jsonl").open("x", encoding="utf-8"))
                self.monitor = RunMonitor(metrics, self.models.configs["fall"], self.scheduler,
                                          read=self.service.read_resources, limit=self.settings.max_duration,
                                          gpu=self.settings.device != "cpu", clock=self.clock,
                                          interval=self.settings.thermal_sample_seconds)
                resources.callback(self.sample, "after")
                self.preflight()
                pair = self.models.load(resources, self.root, self.preflight)
                self.preflight()
                self.dispatcher = self.service.make_dispatcher(self.root)
                resources.callback(self.close_dispatcher)
                resources.callback(self.close_captures)
                self.startup_started_at = self.capture_started_at = self.clock()
                self.capture.hold_video_playback(self.startup_deadline())
                self.capture.start_all()
                self.run_sources(pair)
        except StopRequested:
            self.phase = "stopped"
        except Exception as error:
            self.phase = "failed"
            self.runtime_failure_count += 1
            self.failure = (error.code if isinstance(error, RuntimeIssue) else
                            "local_event_failure" if isinstance(error, EventDispatchError) else "shared_runtime_failure")
            self.cleanup_failed |= self.failure in {"model_cleanup_failed", "event_cleanup_failed", "capture_cleanup_failed"}
            self.health.transition("failed", reason=self.failure)
            self.log("shared_worker_failure", level="ERROR", reason=self.failure)
        finally:
            self.capture.request_shutdown()
            self.retire_contexts({})
            self.pending.events.clear()
            self.health.transition(worker="ended")
            self.service.resource_result = "cleanup_failed" if self.cleanup_failed else "released"
            captures = self.capture.snapshots()
            self.scheduler.synchronize(captures, self.clock())
            self.publish(captures)
            self.service.write_summary()

    def preflight(self):
        if self.clock() >= self.monitor.next_at:
            self.sample("before" if self.monitor.next_at == 0 else "during")
        self.check_runtime()
        if self.monitor.action == "throttle":
            raise RuntimeIssue("initial_temperature_throttle")

    def check_runtime(self):
        super().check_runtime()
        if self.settings.exhibition_playback and self.monitor.unavailable:
            raise RuntimeIssue("thermal_sensor_unavailable")

    def close_captures(self):
        if not self.capture.shutdown():
            self.cleanup_failed = True
            raise RuntimeIssue("capture_cleanup_failed")

    def retire_contexts(self, active):
        for source_id, (session, pipeline) in tuple(self.contexts.items()):
            if source_id not in active or session != active[source_id].session_id:
                pipeline.close()
                del self.contexts[source_id]

    def run_sources(self, pair):
        warmed = False
        while True:
            self.check_runtime()
            if self.clock() >= self.monitor.next_at:
                self.sample("during", pair)
                self.check_runtime()
            self.deadline = self.runtime_deadline() if warmed else self.startup_deadline()
            now = self.clock()
            if now >= self.deadline:
                if not warmed:
                    raise RuntimeIssue("source_startup_timeout")
                self.phase = "completed"
                self.health.transition("idle", reason="duration_limit")
                return
            captures = self.capture.snapshots()
            if self.settings.exhibition_playback and warmed and not any(row.state in ACTIVE_STATES for row in captures):
                if any(row.state in {"failed", "unavailable"} for row in captures):
                    raise RuntimeIssue("video_capture_failed")
                self.phase = "completed"
                self.health.transition("idle", reason="sources_completed")
                return
            if not warmed:
                if first := self.warmup_frame(captures):
                    self.phase = "warming"
                    self.publish(captures)
                    self.models.warm(pair, self.monitor, first.image, self.warmup, self.check_startup,
                                     cancelled=self.startup_cancelled)
                    self.check_startup()
                    del first
                    self.capture_started_at = self.clock()
                    self.capture.begin_video_playback()
                    warmed = True
                    continue  # Ambil frame kembali setelah warmup.
            active = self.scheduler.synchronize(captures, now) if warmed else {}
            self.retire_contexts(active)
            frames = {key: self.capture.latest_frame(key, session_id=state.session_id, fresh_only=False)
                      for key, state in active.items()}
            self.phase = "running" if active and warmed else (
                "starting" if any(row.state in ACTIVE_STATES for row in captures) else "idle"
            )
            self.publish(captures)
            if warmed and (work := self.scheduler.select(active, frames, now, self.deadline)):
                del frames
                self.infer(work, pair)
                del work
                continue
            self.stop.wait(min(.05 if self.phase == "idle" else POLL_SECONDS, max(0, self.deadline - self.clock())))

    def runtime_deadline(self):
        began = self.startup_started_at if self.monitor.unavailable else self.capture_started_at
        return began + self.monitor.limit

    def startup_deadline(self):
        budget = self.settings.shared_startup_timeout
        if self.monitor.unavailable:
            budget = min(budget, self.monitor.limit)
        return self.startup_started_at + budget

    def startup_cancelled(self):
        return self.stop.is_set() or self.clock() >= self.startup_deadline()

    def check_startup(self):
        self.check_runtime()
        if self.clock() >= self.startup_deadline():
            raise RuntimeIssue("source_startup_timeout")

    def warmup_frame(self, captures):
        prepared = self.capture.warmup_frame()
        if prepared is not None and valid_image(prepared.image):
            return prepared
        for row in captures:
            if row.source_type == "webcam" and row.state == "running":
                frame = self.capture.latest_frame(row.source_id, session_id=row.session_id, fresh_only=False)
                if frame is not None and self.valid(frame) and valid_image(frame.image):
                    return frame
        return None

    def valid(self, frame, *, result=False):
        now = self.clock()
        # Admission keeps the normal frame-age limit. For recorded VPS CPU video,
        # allow a completed result up to one existing Fall temporal sample gap.
        freshness = (self.settings.fall_maximum_gap
                     if result and self.settings.env == "vps_cpu" else self.scheduler.freshness)
        return (not self.stop.is_set() and not self.monitor.stopped and now < self.runtime_deadline()
                and frame.evidence_age(now) < freshness
                and self.capture.is_current(frame.source_id, frame.session_id))

    def infer(self, work, pair):
        name, frame, state = work.name, work.frame, work.state
        model = state.models[name]
        if not self.valid(frame):
            model.discarded += 1
            self.scheduler.miss(model)
            return
        began = self.clock()
        try:
            image = frame.image
            if not valid_image(image):
                raise FrameRejected
            model.attempts += 1
            self.scheduler.total_attempts[name] += 1
            detections, _ = pair.detectors[name].predict(image)
        except FrameRejected:
            model.frame_failures += 1
            state.last_error = "frame_rejected"
            self.scheduler.miss(model)
            return
        except Exception as error:
            # Backend exceptions cannot be classified as frame-local by their message.
            raise RuntimeIssue("shared_inference_failure") from error
        finished = self.clock()
        model.returned += 1
        model.raw_detections += len(detections)
        model.latency_ms += (finished - began) * 1000
        if name == "gait":
            self.scheduler.peak_gait_seconds = max(self.scheduler.peak_gait_seconds, finished - began)
        if finished >= self.monitor.next_at and not self.stop.is_set():
            self.sample("during", pair)
        self.check_runtime()
        if not self.valid(frame, result=True):
            model.discarded += 1
            self.scheduler.miss(model)
            return
        self.feed(work, detections, finished)
        model.completed += 1
        self.scheduler.total_completed[name] += 1
        model.last_success = finished
        if model.first_success is None:
            model.first_success = finished

    def feed(self, work, detections, finished):
        frame, name, state = work.frame, work.name, work.state
        model = state.models[name]
        session, pipeline = self.contexts.get(frame.source_id, (None, None))
        if session != frame.session_id:
            if pipeline is not None:
                pipeline.close()
            if self.service.delivery is not None:
                self.dispatcher.handler.bind_session(frame.source_id, frame.session_id, frame.utc_anchor)
            pipeline = TemporalPipeline(frame.source_id, self.pending, session_id=UUID(frame.session_id),
                                        **self.settings.temporal_rules())
            self.contexts[frame.source_id] = (frame.session_id, pipeline)
        elapsed = finished - model.first_success if model.first_success is not None else 0
        cadence = (min(self.scheduler.rates[name], model.completed / elapsed)
                   if elapsed > 0 else self.scheduler.rates[name])
        try:
            pipeline.feed(name, frame.source_timestamp, detections, cadence, frame=frame.image)
            for event in self.pending.events:
                if self.valid(frame, result=True) and self.dispatcher.emit(event):
                    model.candidates += 1
        finally:
            self.pending.events.clear()

    def publish(self, captures):
        now = self.clock()
        with self.snapshot_lock:
            self.published = {row.source_id: self.source_metrics(row, now) for row in captures}
            self.published_at = now
            self.context_count = len(self.contexts)
        self.health.publish(fall_inference_count=self.scheduler.total_completed["fall"],
                            gait_inference_count=self.scheduler.total_completed.get("gait", 0),
                            missed_inference_slots=self.scheduler.total_missed,
                            **(self.event_counts() if self.dispatcher is not None else {}))
        if self.phase in {"starting", "warming", "running", "idle"}:
            ready = self.readiness()
            if self.phase == "running":
                self.health.transition("running" if ready.ready else "degraded", reason=ready.reason)
            elif self.phase == "idle":
                self.health.transition("idle" if ready.reason == "sources_completed" else "degraded", reason=ready.reason)

    def source_metrics(self, row, now):
        session = self.scheduler.sources.get(row.source_id)
        if session is None or session.session_id != row.session_id:
            return SourceInference(row.source_id, row.session_id, row.state, False, 0, row.last_error,
                                   {name: ModelInference(rate) for name, rate in self.scheduler.rates.items()})
        elapsed = max(0, (session.ended if session.ended is not None else now) - session.began)
        models = {}
        for name, state in session.models.items():
            count = state.completed
            models[name] = ModelInference(
                self.scheduler.rates[name], count / elapsed if elapsed else 0, count, state.attempts,
                state.stale, state.duplicates, state.missed, state.busy, state.discarded, state.frame_failures,
                state.latency_ms / state.returned if state.returned else None, age(now, state.last_success), state.candidates,
                state.raw_detections,
            )
        return SourceInference(row.source_id, row.session_id, row.state, False, elapsed, row.last_error or session.last_error, models)

    def snapshot(self):
        captures = self.capture.snapshots()
        status = self.health.status()
        models_ready = status.models.fall == "ready" and (not self.settings.gait_inference or status.models.gait == "ready")
        with self.snapshot_lock:
            observed = self.published
            delay = self.clock() - self.published_at if observed else 0
            contexts = self.context_count if observed else 0
        sources = []
        for row in captures:
            data = observed.get(row.source_id)
            if data is None or data.session_id != row.session_id:
                sources.append(SourceInference(row.source_id, row.session_id, row.state, False, 0, row.last_error, {}))
                continue
            models = {name: replace(model, last_successful_inference_age_seconds=(
                None if model.last_successful_inference_age_seconds is None else model.last_successful_inference_age_seconds + delay
            )) for name, model in data.models.items()}
            fresh = all(model.last_successful_inference_age_seconds is not None
                        and model.last_successful_inference_age_seconds <= self.settings.inference_freshness_seconds
                        for model in models.values())
            ready = (self.phase == "running" and not self.stop.is_set() and models_ready and row.state == "running"
                     and row.latest_frame_fresh and fresh)
            sources.append(replace(data, state=row.state, ready=ready, failure_reason=row.last_error or data.failure_reason,
                                   models=models))
        return SharedInference(
            self.phase, self.thermal_state(),
            sum(row.state == "running" for row in captures), sum(row.ready for row in sources),
            dict(self.models.load_counts), dict(self.models.warmup_counts), dict(self.models.release_counts),
            models_ready, self.scheduler.total_completed["fall"], self.scheduler.total_completed.get("gait", 0),
            self.scheduler.total_attempts["fall"], self.scheduler.total_attempts.get("gait", 0),
            self.scheduler.total_missed, self.runtime_failure_count, contexts, tuple(sources),
        )

    def thermal_state(self):
        if self.monitor is None:
            return "unavailable"
        return "stop" if self.monitor.stopped else self.monitor.action

    def readiness(self):
        status = self.snapshot()
        enabled = tuple(row for row in status.sources if row.state != "disabled")
        if self.stop.is_set():
            reason = "shutdown"
        elif self.failure:
            reason = self.failure
        elif enabled and all(row.ready for row in enabled):
            return Readiness(ready=True, reason="all_sources_ready")
        elif status.ready_source_count:
            reason = "partial_sources_ready"
        elif status.scheduler_state == "completed" or (enabled and all(row.state in {"completed", "stopped"} for row in enabled)):
            reason = "sources_completed"
        elif not status.models_ready and (status.active_source_count or status.scheduler_state in {"starting", "warming"}):
            reason = "shared_models_not_ready"
        else:
            reason = "no_source_ready"
        return Readiness(ready=False, reason=reason)
