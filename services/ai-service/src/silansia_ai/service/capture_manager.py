"""Registry capture dengan ownership dan satu slot frame per sesi."""

from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from threading import Condition, Event, Lock, Thread
from time import monotonic, perf_counter
from uuid import uuid4

from .configuration import CaptureSourceSettings, Settings
from .model_manager import RuntimeIssue
from .source_manager import Frame, open_worker_capture


UNAVAILABLE = {"video_file_missing", "video_unavailable", "webcam_unavailable", "webcam_backend_unavailable"}
CLEANUP_FAILURES = {"video_cleanup_failed", "webcam_cleanup_failed"}
CAPTURE_ERRORS = UNAVAILABLE | CLEANUP_FAILURES | {
    "video_invalid_fps", "video_capture_failed", "video_resolution_limit",
    "webcam_frame_read_failed", "webcam_invalid_frame", "webcam_driver_error",
}


@dataclass(frozen=True)
class FrameEnvelope:
    source_id: str
    session_id: str
    sequence: int
    source_timestamp: float
    captured_at: float
    image: object
    evidence_at: float | None = None
    utc_anchor: datetime | None = None

    def age(self, now: float) -> float:
        return max(0.0, now - self.captured_at)

    def evidence_age(self, now: float) -> float:
        return max(self.age(now), now - self.evidence_at) if self.evidence_at is not None else self.age(now)


@dataclass(frozen=True)
class CaptureSnapshot:
    source_id: str
    source_type: str
    state: str
    session_id: str | None = None
    worker_alive: bool = False
    captured_frames: int = 0
    latest_frame_available: bool = False
    latest_frame_fresh: bool = False
    latest_frame_age_seconds: float | None = None
    reported_fps: float | None = None
    observed_fps: float | None = None
    replaced_frames: int = 0
    read_failures: int = 0
    last_error: str | None = None
    reason: str | None = None
    cleanup: str = "not_started"


@dataclass
class _Run:
    session_id: str
    stop: Event
    thread: Thread | None = None
    state: str = "starting"
    frame: FrameEnvelope | None = None
    warmup_frame: Frame | None = None
    captured_frames: int = 0
    replaced_frames: int = 0
    read_failures: int = 0
    first_frame_at: float | None = None
    last_frame_at: float | None = None
    reported_fps: float | None = None
    last_error: str | None = None
    reason: str | None = None
    cleanup: str = "pending"


class CaptureManager:
    def __init__(self, settings: Settings, root: Path, *, clock=perf_counter, capture_factory=open_worker_capture):
        if settings.runtime_mode not in {"capture_only", "multi_inference"}:
            raise ValueError("CaptureManager memerlukan konfigurasi daftar sumber.")
        settings.validate_capture_mode()
        self.root = root.resolve()
        settings.validate_paths(self.root)
        self.clock = clock
        self.capture_factory = capture_factory
        self.freshness = settings.frame_freshness_seconds
        self.shutdown_timeout = settings.shutdown_timeout
        self._sources = {source.source_id: source for source in settings.sources}
        self._runs: dict[str, _Run] = {}
        self._lock = Lock()
        self._playback = Condition(self._lock)
        self._video_held = False
        self._video_hold_until = None
        self._closed = False

    def hold_video_playback(self, deadline: float):
        with self._playback:
            if self._runs or self._closed:
                raise RuntimeError("Playback hanya dapat ditahan sebelum capture dimulai.")
            self._video_held = True
            self._video_hold_until = deadline

    def warmup_frame(self) -> Frame | None:
        with self._lock:
            return next((run.warmup_frame for run in self._runs.values() if run.warmup_frame is not None), None)

    def begin_video_playback(self):
        with self._playback:
            self._video_held = False
            self._playback.notify_all()

    def start(self, source_id: str) -> str | None:
        with self._lock:
            source = self._sources[source_id]
            previous = self._runs.get(source_id)
            if self._closed or not source.enabled or (previous and previous.cleanup == "failed"):
                return None
            if previous and previous.thread and previous.thread.is_alive():
                return previous.session_id if previous.state in {"starting", "running"} else None
            run = _Run(str(uuid4()), Event())
            run.thread = Thread(target=self._worker, args=(source, run), name=f"silansia-capture-{source_id}", daemon=True)
            self._runs[source_id] = run
            try:
                run.thread.start()
            except RuntimeError:
                run.state = run.reason = "failed"
                run.last_error = "capture_worker_start_failed"
                run.cleanup = "not_acquired"
                return None
            return run.session_id

    def start_all(self) -> dict[str, str | None]:
        return {source_id: self.start(source_id) for source_id, source in self._sources.items() if source.enabled}

    def stop(self, source_id: str, *, timeout: float | None = None) -> bool:
        with self._lock:
            if source_id not in self._sources:
                raise KeyError(source_id)
            run = self._runs.get(source_id)
            if run is None:
                return True
            self._request_stop(run)
            self._playback.notify_all()
        return self._join(run, self.shutdown_timeout if timeout is None else timeout)

    def wait(self, source_id: str, *, timeout: float) -> bool:
        with self._lock:
            if source_id not in self._sources:
                raise KeyError(source_id)
            run = self._runs.get(source_id)
        return run is None or self._join(run, timeout, stopping=False)

    def request_shutdown(self) -> None:
        with self._lock:
            self._closed = True
            for run in self._runs.values():
                self._request_stop(run)
            self._playback.notify_all()

    def shutdown(self, *, timeout: float | None = None) -> bool:
        deadline = monotonic() + (self.shutdown_timeout if timeout is None else max(0, timeout))
        self.request_shutdown()
        with self._lock:
            runs = tuple(self._runs.values())
        results = [self._join(run, deadline - monotonic()) for run in runs]
        return all(results)

    @staticmethod
    def _request_stop(run: _Run):
        if run.state in {"starting", "running"}:
            run.state = "stopping"
            run.reason = "stop_requested"
            run.frame = None
            run.warmup_frame = None
            run.stop.set()

    def _join(self, run: _Run, timeout: float, *, stopping: bool = True) -> bool:
        if run.thread and run.thread.is_alive():
            run.thread.join(max(0, timeout))
        with self._lock:
            if run.thread and run.thread.is_alive():
                if stopping:
                    run.last_error = "capture_stop_timeout"
                return False
            return run.cleanup != "failed"

    def snapshot(self, source_id: str) -> CaptureSnapshot:
        with self._lock:
            return self._snapshot(self._sources[source_id], self._runs.get(source_id), self.clock())

    def snapshots(self) -> tuple[CaptureSnapshot, ...]:
        with self._lock:
            now = self.clock()
            return tuple(self._snapshot(source, self._runs.get(source_id), now)
                         for source_id, source in self._sources.items())

    def active_sources(self) -> tuple[CaptureSnapshot, ...]:
        return tuple(source for source in self.snapshots() if source.state == "running")

    def is_current(self, source_id: str, session_id: str) -> bool:
        with self._lock:
            run = self._runs.get(source_id)
            return run is not None and run.state == "running" and run.session_id == session_id

    def latest_frame(self, source_id: str, *, session_id: str | None = None, fresh_only: bool = True) -> FrameEnvelope | None:
        with self._lock:
            if source_id not in self._sources:
                raise KeyError(source_id)
            run = self._runs.get(source_id)
            if run is None or run.frame is None or (session_id is not None and run.session_id != session_id):
                return None
            frame = run.frame
            return None if fresh_only and frame.age(self.clock()) > self.freshness else frame

    def _snapshot(self, source: CaptureSourceSettings, run: _Run | None, now: float) -> CaptureSnapshot:
        if run is None:
            return CaptureSnapshot(source.source_id, source.source_type, "configured" if source.enabled else "disabled")
        frame_age = run.frame.age(now) if run.frame is not None else None
        elapsed = (run.last_frame_at - run.first_frame_at) if run.captured_frames > 1 else 0
        return CaptureSnapshot(
            source.source_id, source.source_type, run.state, session_id=run.session_id,
            worker_alive=bool(run.thread and run.thread.is_alive()), captured_frames=run.captured_frames,
            latest_frame_available=frame_age is not None, latest_frame_fresh=frame_age is not None and frame_age <= self.freshness,
            latest_frame_age_seconds=frame_age, reported_fps=run.reported_fps,
            observed_fps=(run.captured_frames - 1) / elapsed if elapsed > 0 else None,
            replaced_frames=run.replaced_frames, read_failures=run.read_failures, last_error=run.last_error,
            reason=run.reason, cleanup=run.cleanup,
        )

    def _worker(self, settings: CaptureSourceSettings, run: _Run):
        entered = False
        state, reason, error_code = "stopped", "stop_requested", None
        cleanup = "not_acquired"
        try:
            if not run.stop.is_set():
                deadline = self.clock() + settings.max_duration
                with self.capture_factory(settings, self.root, self.clock, run.stop) as source:
                    entered = True
                    try:
                        state, reason = self._capture(settings, run, source, deadline)
                        with self._lock:
                            run.read_failures = getattr(source, "read_failures", 0)
                    except Exception as error:
                        error_code = self._error_code(error, "capture_read_failed")
                        state = "unavailable" if error_code in UNAVAILABLE else "failed"
                        reason = "read_failed"
                        with self._lock:
                            run.read_failures = max(run.read_failures + 1, getattr(source, "read_failures", 0))
                    finally:
                        # Fence results before the driver starts releasing the handle.
                        with self._lock:
                            run.frame = None
                            run.warmup_frame = None
                            run.state = "stopping"
                            run.reason = reason
                cleanup = "released"
        except Exception as error:
            error_code = self._error_code(error, "capture_cleanup_failed" if entered else "capture_open_failed")
            if entered or error_code in CLEANUP_FAILURES:
                state, reason, cleanup = "failed", "cleanup_failed", "failed"
            else:
                state, reason = "unavailable", "open_failed"
        finally:
            with self._lock:
                run.frame = None
                if run.stop.is_set() and error_code is None:
                    state, reason = "stopped", "stop_requested"
                run.state, run.reason, run.last_error, run.cleanup = state, reason, error_code, cleanup

    @staticmethod
    def _error_code(error: Exception, fallback: str) -> str:
        return error.code if isinstance(error, RuntimeIssue) and error.code in CAPTURE_ERRORS else fallback

    def _capture(self, settings: CaptureSourceSettings, run: _Run, source, deadline: float) -> tuple[str, str]:
        origin = self.clock()
        with self._lock:
            run.reported_fps = source.fps
            held = settings.source_type == "video" and self._video_held
        frame = None
        if held:
            frame = source.next_frame(deadline)
            if frame is None:
                return "completed", "eof"
            with self._playback:
                if not run.stop.is_set() and self._video_held:
                    run.warmup_frame = frame
                    self._playback.wait_for(lambda: not self._video_held or run.stop.is_set(),
                                            timeout=max(0, self._video_hold_until - self.clock()))
                    run.warmup_frame = None
                if self._video_held and not run.stop.is_set():
                    return "completed", "duration_limit"
            origin = self.clock()
            deadline = origin + settings.max_duration
        while not run.stop.is_set() and self.clock() < deadline:
            if frame is None:
                frame = source.next_frame(deadline)
            if frame is None:
                if run.stop.is_set():
                    break
                if self.clock() >= deadline:
                    return "completed", "duration_limit"
                if settings.source_type == "webcam":
                    raise RuntimeIssue("webcam_frame_read_failed")
                return "completed", "eof"
            scheduled = None
            if settings.source_type == "video":
                scheduled = origin + frame.timestamp
                if scheduled >= deadline:
                    return "completed", "duration_limit"
                run.stop.wait(max(0, scheduled - self.clock()))
            with self._lock:
                if run.stop.is_set() or self.clock() >= deadline:
                    break
                now = self.clock()
                if run.frame is not None:
                    run.replaced_frames += 1
                run.frame = FrameEnvelope(settings.source_id, run.session_id, frame.number, frame.timestamp, now,
                                          frame.image, evidence_at=scheduled, utc_anchor=getattr(source, "utc_anchor", None))
                run.captured_frames += 1
                if run.first_frame_at is None:
                    run.first_frame_at = now
                run.last_frame_at = now
                run.read_failures = getattr(source, "read_failures", 0)
                run.state = "running"
            frame = None
        return ("stopped", "stop_requested") if run.stop.is_set() else ("completed", "duration_limit")
