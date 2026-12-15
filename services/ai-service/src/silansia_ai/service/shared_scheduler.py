"""Deadline monoton dan round-robin per model, dengan satu slot frame per sumber."""

from dataclasses import dataclass, field
from math import floor

from silansia_ai.runtime.scheduler import MAX_FRAME_AGE_SECONDS

from .capture_manager import FrameEnvelope


@dataclass
class Schedule:
    due: float
    sequence: int = 0
    examined_at: float | None = None
    attempts: int = 0
    returned: int = 0
    completed: int = 0
    stale: int = 0
    duplicates: int = 0
    missed: int = 0
    busy: int = 0
    discarded: int = 0
    frame_failures: int = 0
    latency_ms: float = 0.0
    first_success: float | None = None
    last_success: float | None = None
    candidates: int = 0
    raw_detections: int = 0


@dataclass
class SourceSchedule:
    session_id: str
    began: float
    models: dict[str, Schedule]
    ended: float | None = None
    last_error: str | None = None


@dataclass(frozen=True)
class Work:
    name: str
    frame: FrameEnvelope
    state: SourceSchedule


class SharedScheduler:
    def __init__(self, fall_rate, gait_rate, freshness):
        self.rates = {"fall": fall_rate, **({"gait": gait_rate} if gait_rate else {})}
        self.gait_rate = gait_rate
        self.freshness = min(MAX_FRAME_AGE_SECONDS, freshness)
        self.sources = {}
        self.last_source = dict.fromkeys(self.rates)
        self.peak_gait_seconds = 0.0
        self.total_completed = dict.fromkeys(self.rates, 0)
        self.total_attempts = dict.fromkeys(self.rates, 0)
        self.total_missed = 0

    @property
    def rate(self):
        return self.rates["fall"]

    def throttle(self, fall_rate):
        self.rates["fall"] = fall_rate
        if self.gait_rate:
            self.rates["gait"] = self.gait_rate / 4
        for source in self.sources.values():
            for name, model in source.models.items():
                if model.examined_at is not None:
                    model.due = max(model.due, model.examined_at + 1 / self.rates[name])

    def synchronize(self, captures, now):
        active = {}
        for capture in captures:
            source = self.sources.get(capture.source_id)
            running = capture.state == "running"
            if source is not None and source.ended is None and (not running or source.session_id != capture.session_id):
                source.ended = now
            if not running:
                continue
            if source is None or source.session_id != capture.session_id:
                source = SourceSchedule(capture.session_id, now, {name: Schedule(now) for name in self.rates})
                self.sources[capture.source_id] = source
            active[capture.source_id] = source
        return active

    def select(self, active, frames, now, deadline):
        for name, rate in self.rates.items():
            keys = list(active)
            if self.last_source[name] in active:
                after = keys.index(self.last_source[name]) + 1
                keys = keys[after:] + keys[:after]
            for source_id in keys:
                source = active[source_id]
                model = source.models[name]
                if model.due > now + 1e-9:
                    continue
                slots = 1 + max(0, floor((now - model.due + 1e-9) * rate))
                model.due += slots / rate
                model.examined_at = now
                self.miss(model, slots - 1)
                frame = frames.get(source_id)
                if frame is None or frame.source_id != source_id or frame.session_id != source.session_id:
                    self.miss(model)
                elif frame.evidence_age(now) >= self.freshness:
                    model.stale += 1
                    self.miss(model)
                elif frame.sequence <= model.sequence:
                    model.duplicates += 1
                    self.miss(model)
                elif name == "gait" and not self.gait_fits(active, frames, now, deadline):
                    model.busy += 1
                    self.miss(model)
                else:
                    model.sequence = frame.sequence
                    self.last_source[name] = source_id
                    return Work(name, frame, source)
        return None

    def gait_fits(self, active, frames, now, deadline):
        fall_due = (source.models["fall"].due for key, source in active.items()
                    if (frame := frames.get(key)) is not None and frame.session_id == source.session_id
                    and frame.evidence_age(now) < self.freshness)
        return now + max(.025, self.peak_gait_seconds * 1.25) < min(deadline, min(fall_due, default=deadline))

    def miss(self, model, slots=1):
        model.missed += slots
        self.total_missed += slots
