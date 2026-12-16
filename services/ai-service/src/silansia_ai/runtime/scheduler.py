"""Sampling Fall dan Gait sekuensial untuk semua runner combined."""

from dataclasses import dataclass, field
from time import perf_counter

from silansia_ai.detectors.fall_preview import PredictionOverlay

from .common import FrameSampler, record_latency

PROFILES = {"balanced": (640, 5, 3), "eco": (416, 3, 2)}
MAX_FRAME_AGE_SECONDS = .15


@dataclass
class DetectorSchedule:
    sampler: FrameSampler
    prediction: PredictionOverlay | None = None
    first_dispatch: float | None = None
    pass_dispatches: int = 0
    dispatches: int = 0
    missed_slots: int = 0
    busy_skips: int = 0
    stale_skips: int = 0
    observed_fps: float = 0.0
    latency: dict = field(default_factory=dict)
    peak_detector_seconds: float = 0.0
    frame_age_ms_total: float = 0.0
    scheduler_delay_ms_total: float = 0.0
    peak_frame_age_ms: float = 0.0
    peak_scheduler_delay_ms: float = 0.0

    def take_due(self, timestamp):
        first_due = self.sampler.next_due
        if not self.sampler.select(timestamp):
            return None
        period = 1.0 / self.sampler.rate
        last_due = max(first_due, self.sampler.next_due - period)
        self.missed_slots += max(0, round((last_due - first_due) / period))
        return last_due

    def reset(self, floor=0.0):
        self.sampler.replay()
        self.sampler.next_due = floor
        self.prediction = None
        self.first_dispatch = None
        self.observed_fps = 0.0
        self.pass_dispatches = 0

    def summary(self, active_seconds):
        count = self.dispatches
        return {
            "dispatch_count": count, "missed_slots": self.missed_slots,
            "busy_skips": self.busy_skips, "stale_skips": self.stale_skips,
            "effective_fps": count / active_seconds if active_seconds else 0,
            "target_fps_final": self.sampler.rate,
            "mean_frame_age_ms": self.frame_age_ms_total / count if count else None,
            "mean_scheduler_delay_ms": self.scheduler_delay_ms_total / count if count else None,
            "max_frame_age_ms": self.peak_frame_age_ms if count else None,
            "max_scheduler_delay_ms": self.peak_scheduler_delay_ms if count else None,
            "average_latency_ms": {k: v / count for k, v in self.latency.items()} if count else {},
        }


class SequentialScheduler:
    def __init__(self, fall_rate, gait_rate):
        self.gait_rate = gait_rate
        self.states = {name: DetectorSchedule(FrameSampler(rate))
                       for name, rate in (("fall", fall_rate), ("gait", gait_rate))}
        self.paused = False

    @property
    def rate(self):
        return self.states["fall"].sampler.rate

    def throttle(self, fall_rate):
        self.states["fall"].sampler.throttle(fall_rate)
        self.states["gait"].sampler.throttle(self.gait_rate / 4)

    def toggle_pause(self, timestamp):
        self.paused = not self.paused
        for state in self.states.values():
            state.reset(timestamp)

    def replay(self):
        self.paused = False
        for state in self.states.values():
            state.reset()

    def dispatch(self, frame, timestamp, origin, detectors, backends, deadline, emit,
                 now=perf_counter, cancelled=None):
        if self.paused:
            return
        for name, state in self.states.items():
            if cancelled is not None and cancelled():
                return
            due = state.take_due(timestamp)
            if due is None:
                continue
            dispatched = now()
            age = dispatched - (origin + timestamp)
            if dispatched >= deadline or age >= MAX_FRAME_AGE_SECONDS:
                state.stale_skips += 1
                continue
            if name == "gait":
                reserve = max(.025, state.peak_detector_seconds * 1.25)
                if dispatched + reserve >= min(deadline, origin + self.states["fall"].sampler.next_due):
                    state.busy_skips += 1
                    continue
            if state.first_dispatch is None:
                state.first_dispatch = dispatched
            try:
                detections, latency = detectors[name].predict(frame)
            except (RuntimeError, ValueError) as error:
                raise RuntimeError(f"Inferensi {name.upper()} gagal. Sesi gabungan dihentikan. {error}") from error
            completed = now()
            record_latency(state.latency, latency, backends[name].last_prediction)
            state.peak_detector_seconds = max(state.peak_detector_seconds, completed - dispatched)
            state.dispatches += 1
            state.pass_dispatches += 1
            if dispatched > state.first_dispatch:
                state.observed_fps = (state.pass_dispatches - 1) / (dispatched - state.first_dispatch)
            age_ms = max(0, age) * 1000
            delay_ms = max(0, dispatched - (origin + due)) * 1000
            state.frame_age_ms_total += age_ms
            state.scheduler_delay_ms_total += delay_ms
            state.peak_frame_age_ms = max(state.peak_frame_age_ms, age_ms)
            state.peak_scheduler_delay_ms = max(state.peak_scheduler_delay_ms, delay_ms)
            state.prediction = PredictionOverlay(timestamp, origin + timestamp, detections, latency["frame_total_ms"])
            emit(name, due, dispatched, completed, age_ms, delay_ms, detections, latency)


