"""Snapshot status agregat. Operasi I/O berada di luar lock."""

from threading import Lock
from time import perf_counter
from typing import Literal

from pydantic import BaseModel, ConfigDict

ModelState = Literal["not_loaded", "loading", "ready", "failed", "released"]
SourceState = Literal["inactive", "starting", "running", "completed", "unavailable", "stopping", "failed"]
ServiceState = Literal["starting", "idle", "running", "degraded", "stopping", "stopped", "failed"]


class Snapshot(BaseModel):
    model_config = ConfigDict(frozen=True)


class Models(Snapshot):
    fall: ModelState = "not_loaded"
    gait: ModelState = "not_loaded"


class Source(Snapshot):
    id: str | None = None
    type: Literal["video", "webcam"] | None = None
    session_id: str | None = None
    state: SourceState = "inactive"
    reason: str | None = None


class Status(Snapshot):
    service: Literal["silansia-ai"] = "silansia-ai"
    profile: Literal["balanced", "eco"]
    event_mode: Literal["local", "gateway"] = "local"
    state: ServiceState
    reason: str | None
    worker_alive: bool
    uptime_seconds: float
    models: Models
    source: Source


class Metrics(Snapshot):
    uptime_seconds: float = 0
    worker_uptime_seconds: float | None = None
    source_fps: float | None = None
    source_frame_count: int = 0
    fall_effective_fps: float | None = None
    gait_effective_fps: float | None = None
    fall_inference_count: int = 0
    gait_inference_count: int = 0
    skipped_frame_count: int = 0
    stale_frame_count: int = 0
    missed_inference_slots: int = 0
    busy_inference_skips: int = 0
    scheduler_delay_ms: float | None = None
    fall_latency_ms: float | None = None
    gait_latency_ms: float | None = None
    temporal_latency_ms: float | None = None
    active_anonymous_tracks: int | None = None
    fall_candidate_count: int = 0
    gait_candidate_count: int = 0
    local_event_failure_count: int = 0
    gpu_temperature_c: float | None = None
    gpu_memory_used_mib: float | None = None
    process_rss_mib: float | None = None
    host_cpu_pct: float | None = None
    thermal_state: Literal["unavailable", "normal", "monitor", "throttle", "stop"] = "unavailable"
    last_fresh_frame_age_seconds: float | None = None
    last_successful_inference_age_seconds: float | None = None
    fall_last_inference_age_seconds: float | None = None
    gait_last_inference_age_seconds: float | None = None


class Live(Snapshot):
    live: Literal[True] = True


class Readiness(Snapshot):
    ready: bool
    reason: str


class SourceDeliveryStatus(Snapshot):
    source_id: str
    mapping_ready: bool
    counts: dict[str, int]
    attempts: int
    retries: int
    last_error: str | None
    last_success_age_seconds: float | None
    acknowledged: bool
    gait_delivered: int = 0
    last_gait_delivery_age_seconds: float | None = None
    end_to_end_available: bool = False


class DeliveryStatus(Snapshot):
    enabled: bool = False
    mode: Literal["local", "gateway"] = "local"
    worker_state: Literal["disabled", "starting", "running", "stopping", "stopped", "failed"] = "disabled"
    health: Literal["disabled", "unavailable", "degraded", "awaiting_ack", "healthy"] = "disabled"
    counts: dict[str, int] | None = None
    capacity_full: bool = False
    last_error: str | None = None
    last_http_status: int | None = None
    last_success_age_seconds: float | None = None
    actual_gait_enabled: bool = False
    gait_suppressed_count: int = 0
    end_to_end_available: bool = False
    sources: tuple[SourceDeliveryStatus, ...] = ()


def age(now, last):
    return None if last is None else round(max(0, now - last), 4)


class HealthRegistry:
    def __init__(self, settings, *, clock=perf_counter):
        self.settings, self.clock = settings, clock
        self.lock = Lock()
        self.started = clock()
        self.state, self.reason = "starting", None
        self.source = Source()
        self.models = Models()
        self.metrics = Metrics()
        self.worker_started = self.worker_ended = self.frame = None
        self.inferences = {}
        self.stopping = False

    def transition(self, state=None, *, reason=None, source=None, model=None, worker=None):
        with self.lock:
            if state is not None and (not self.stopping or state in {"stopped", "stopping", "failed"}):
                self.state, self.reason = state, reason
            if source is not None:
                if not self.stopping or source.state in {"stopping", "completed", "failed", "unavailable"}:
                    self.source = source
            if model is not None:
                name, value = model
                self.models = self.models.model_copy(update={name: value})
            if worker == "started":
                self.worker_started = self.clock()
            elif worker == "ended":
                self.worker_ended = self.clock()

    def begin_shutdown(self):
        with self.lock:
            self.stopping = True
            self.state, self.reason = "stopping", None
            if self.source.state in {"starting", "running"}:
                self.source = self.source.model_copy(update={"state": "stopping"})

    def publish(self, *, frame=None, completed=None, **metrics):
        with self.lock:
            if frame is not None:
                self.frame = frame
            if completed is not None:
                self.inferences.update([completed])
            self.metrics = self.metrics.model_copy(update=metrics)

    def status(self):
        with self.lock:
            return Status(profile=self.settings.profile, event_mode=self.settings.event_mode, state=self.state, reason=self.reason,
                          worker_alive=self.worker_started is not None and self.worker_ended is None,
                          uptime_seconds=age(self.clock(), self.started), models=self.models, source=self.source)

    def metrics_snapshot(self):
        with self.lock:
            now = self.clock()
            return self.metrics.model_copy(update={
                "uptime_seconds": age(now, self.started),
                "worker_uptime_seconds": age(self.worker_ended if self.worker_ended is not None else now, self.worker_started),
                "last_fresh_frame_age_seconds": age(now, self.frame),
                "last_successful_inference_age_seconds": age(now, max(self.inferences.values(), default=None)),
                "fall_last_inference_age_seconds": age(now, self.inferences.get("fall")),
                "gait_last_inference_age_seconds": age(now, self.inferences.get("gait")),
            })

    def readiness(self):
        with self.lock:
            now = self.clock()
            if self.stopping:
                reason = self.reason or "shutdown"
            elif self.state == "failed" or self.source.state != "running":
                reason = self.reason or self.source.reason or "source_inactive"
            elif self.models.fall != "ready" or self.models.gait != "ready":
                reason = "models_not_ready"
            elif self.worker_started is None or self.worker_ended is not None:
                reason = "worker_not_running"
            elif self.frame is None or now - self.frame > self.settings.frame_freshness_seconds:
                reason = "frame_not_fresh"
            elif len(self.inferences) != 2 or any(
                now - timestamp > self.settings.inference_freshness_seconds for timestamp in self.inferences.values()
            ):
                reason = "inference_not_fresh"
            else:
                return Readiness(ready=True, reason=self.reason if self.state == "degraded" and self.reason else "ready")
            return Readiness(ready=False, reason=reason)
