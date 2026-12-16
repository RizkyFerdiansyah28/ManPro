"""Kandidat lokal yang tidak memuat identitas, koordinat, atau media."""

import json
import re
from collections import deque
from dataclasses import asdict, dataclass
from uuid import UUID, uuid4

from .tracking import finite

RAW_CLASSES = ("Assistive", "Non Assistive", "Normal")


def probability(value):
    return finite(value) and 0 <= value <= 1


def duration(value):
    return finite(value) and value >= 0


@dataclass(frozen=True)
class FallEvidence:
    positive_samples: int
    window_seconds: float
    started_at_seconds: float
    evidence_duration_seconds: float
    maximum_confidence: float
    mean_confidence: float

    def __post_init__(self):
        if (type(self.positive_samples) is not int or self.positive_samples < 2
                or not all(map(duration, (self.window_seconds, self.started_at_seconds, self.evidence_duration_seconds)))
                or not 0 < self.evidence_duration_seconds <= self.window_seconds + 1e-9
                or not all(map(probability, (self.maximum_confidence, self.mean_confidence)))
                or self.mean_confidence > self.maximum_confidence):
            raise ValueError("Evidence Fall tidak valid.")


@dataclass(frozen=True)
class GaitEvidence:
    observation_duration_seconds: float
    valid_samples: int
    dominant_raw_class: str
    class_consistency: float
    raw_class_counts: dict
    class_proportions: dict
    mean_confidence_by_class: dict
    movement_state: str
    normalized_displacement: float
    direction_consistency: float
    mask_samples: int
    track_continuity: bool

    def __post_init__(self):
        keys = set(self.raw_class_counts)
        if (type(self.valid_samples) is not int or self.valid_samples < 2
                or not keys or not keys <= set(RAW_CLASSES) or self.dominant_raw_class not in keys
                or keys != set(self.class_proportions) or keys != set(self.mean_confidence_by_class)
                or any(type(count) is not int or count < 1 for count in self.raw_class_counts.values())
                or sum(self.raw_class_counts.values()) != self.valid_samples
                or not all(map(probability, (*self.class_proportions.values(), *self.mean_confidence_by_class.values(),
                                             self.class_consistency, self.direction_consistency)))
                or any(abs(self.class_proportions[label] - self.raw_class_counts[label] / self.valid_samples) > 1e-8 for label in keys)
                or abs(self.class_consistency - max(self.class_proportions.values())) > 1e-8
                or abs(self.class_consistency - self.class_proportions[self.dominant_raw_class]) > 1e-8
                or not duration(self.observation_duration_seconds) or self.observation_duration_seconds <= 0
                or not duration(self.normalized_displacement)
                or type(self.mask_samples) is not int or not 0 <= self.mask_samples <= self.valid_samples
                or self.track_continuity is not True or self.movement_state != "walking_candidate"):
            raise ValueError("Evidence Gait tidak valid.")


@dataclass(frozen=True)
class CandidateEvent:
    source_id: str
    runtime_session_id: UUID
    anonymous_track_id: str
    source_timestamp_seconds: float
    evidence: FallEvidence | GaitEvidence
    event_id: UUID
    episode_id: UUID | None = None

    def payload(self):
        if (type(self.runtime_session_id) is not UUID or type(self.event_id) is not UUID
                or not re.fullmatch(r"local-(video|webcam|fixture)(-[0-9]{1,4})?", self.source_id)
                or not duration(self.source_timestamp_seconds)):
            raise ValueError("Identitas sesi atau timestamp event tidak valid.")
        fall = type(self.evidence) is FallEvidence
        prefix = "fall" if fall else "gait"
        if not re.fullmatch(rf"{prefix}-track-[1-9][0-9]*", self.anonymous_track_id):
            raise ValueError("ID track event tidak valid.")
        if fall:
            if (type(self.episode_id) is not UUID
                    or abs(self.source_timestamp_seconds - self.evidence.started_at_seconds
                           - self.evidence.evidence_duration_seconds) > 1e-8):
                raise ValueError("Episode atau timeline Fall tidak valid.")
        elif (type(self.evidence) is not GaitEvidence or self.episode_id is not None
              or self.evidence.observation_duration_seconds > self.source_timestamp_seconds + 1e-9):
            raise ValueError("Timeline atau payload Gait tidak valid.")
        self.evidence.__post_init__()
        payload = {
            "schema_version": 1, "event_id": str(self.event_id),
            "event_type": "fall_episode_candidate" if fall else "gait_observation_candidate",
            "source_id": self.source_id, "runtime_session_id": str(self.runtime_session_id),
            "anonymous_track_id": self.anonymous_track_id, "source_timestamp_seconds": self.source_timestamp_seconds,
            "verification_status": "unverified" if fall else "experimental", "evidence": asdict(self.evidence),
        }
        if fall:
            payload["episode_id"] = str(self.episode_id)
        return payload


class LocalEventSink:
    def __init__(self, stream=None, display=print):
        self.stream, self.display = stream, display
        self.recent = deque(maxlen=256)
        self.counts = {"fall_episode_candidate": 0, "gait_observation_candidate": 0}

    def emit(self, event):
        payload = event.payload()
        if event.event_id in self.recent:
            return False
        if self.stream is not None:
            self.stream.write(json.dumps(payload, allow_nan=False, ensure_ascii=False) + "\n")
            self.stream.flush()
        self.recent.append(event.event_id)
        self.counts[payload["event_type"]] += 1
        self.display(f'{payload["event_type"]} [{payload["verification_status"]}] '
                     f'{event.anonymous_track_id} @ {event.source_timestamp_seconds:.3f}s')
        return True


def make_event(source, session, track, timestamp, evidence, *, episode=None):
    return CandidateEvent(source, session, track, timestamp, evidence, uuid4(), episode)
