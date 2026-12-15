"""State machine eksperimen Fall dan agregasi Gait berbasis waktu."""

from collections import Counter
from dataclasses import dataclass, field, replace
from math import hypot
from statistics import fmean, median
from uuid import uuid4

from .events import FallEvidence, GaitEvidence
from .gait_motion import frontal_still, frontal_walk
from .tracking import Window, center, distance, finite, height, iou

EPSILON = 1e-8


def check_config(score, window, count, minimum_duration, gap):
    if (not all(map(finite, (score, window, minimum_duration, gap))) or not 0 < score <= 1
            or not 0 < minimum_duration <= window <= 5 or not 0 < gap <= 5
            or type(count) is not int or not 2 <= count <= 48):
        raise ValueError("Konfigurasi temporal tidak valid.")


@dataclass(frozen=True)
class FallRules:
    confidence: float = .50
    window: float = 1.0
    minimum_samples: int = 3
    minimum_duration: float = .4
    maximum_gap: float = .5
    recovery_window: float = 2.0
    recovery_samples: int = 3
    relink_grace: float = 2.5

    def __post_init__(self):
        check_config(self.confidence, self.window, self.minimum_samples, self.minimum_duration, self.maximum_gap)
        check_config(self.confidence, self.recovery_window, self.recovery_samples, self.recovery_window, self.maximum_gap)
        if not finite(self.relink_grace) or not self.maximum_gap <= self.relink_grace <= 10:
            raise ValueError("Batas relink Fall tidak valid.")


@dataclass(frozen=True)
class GaitRules:
    confidence: float = .50
    window: float = 3.0
    minimum_samples: int = 6
    consistency: float = .70
    maximum_gap: float = .75
    motion_threshold: float = .60

    def __post_init__(self):
        check_config(self.confidence, self.window, self.minimum_samples, self.minimum_duration, self.maximum_gap)
        if (not all(map(finite, (self.consistency, self.motion_threshold)))
                or not .5 <= self.consistency <= 1 or not .2 <= self.motion_threshold <= 4):
            raise ValueError("Ambang Gait tidak valid.")

    @property
    def minimum_duration(self):
        return self.window * 2 / 3


def span(samples):
    return samples[-1].time - samples[0].time if samples else 0.0


def add_contiguous(window, sample, gap):
    if window.samples and sample.time - window.samples[-1].time > gap + EPSILON:
        window.clear()
    window.add(sample)


@dataclass
class Episode:
    id: object
    owner: str
    box: tuple
    anchor_time: float


@dataclass
class FallTrack:
    positives: Window
    recovery: Window
    state: str = "monitoring"
    episode: Episode | None = None

    def unknown(self):
        self.state = "unknown"
        self.positives.clear()
        self.recovery.clear()


class FallProcessor:
    def __init__(self, rules, emit, capacity=24):
        self.rules, self.emit = rules, emit
        self.capacity = capacity
        self.states, self.episodes = {}, {}
        self.metrics = Counter()

    def hold(self):
        for state in self.states.values():
            state.unknown()

    def freeze_episode_expiration(self, elapsed):
        for episode in self.episodes.values():
            episode.anchor_time += elapsed

    def _match_fragments(self, observations, tracks):
        options, owners = {}, Counter()
        for key, sample in observations.items():
            state = self.states.get(key)
            if state is not None and state.episode is not None:
                continue
            nearby = [e for e in self.episodes.values()
                      if e.owner not in observations and (iou(e.box, sample.box) >= .25 or distance(e.box, sample.box) <= .36)]
            if nearby:
                options[key] = nearby
                owners.update(e.id for e in nearby)
        held, linked = set(), {}
        for key, candidates in options.items():
            episode = candidates[0]
            if (len(candidates) == 1 and owners[episode.id] == 1 and episode.owner not in tracks
                    and iou(episode.box, observations[key].box) >= .55
                    and distance(episode.box, observations[key].box) <= .25):
                linked[key] = episode
            else:
                held.add(key)
        return held, linked

    def update(self, timestamp, update, tracks, *, degraded=False):
        r = self.rules
        for expired in update.expired:
            self.states.pop(expired.id, None)
        for identity, episode in list(self.episodes.items()):
            if timestamp - episode.anchor_time > r.relink_grace and episode.owner not in tracks:
                del self.episodes[identity]
        held, linked = self._match_fragments(update.observed, tracks)
        if update.ambiguous or update.discontinuity or degraded:
            self.metrics["unknown_updates"] += 1
        for key, state in self.states.items():
            if key in update.ambiguous or tracks[key].missing_seconds(timestamp) > r.maximum_gap + EPSILON:
                state.unknown()
        for key, sample in update.observed.items():
            if sample.label == "Fall Detected" and sample.confidence >= r.confidence:
                self.metrics["raw_positive_boxes"] += 1
            state = self.states.get(key)
            if state is None:
                state = self.states[key] = FallTrack(Window(r.window), Window(r.recovery_window + r.maximum_gap))
            if degraded or update.discontinuity or key in held:
                state.unknown()
                if key in held:
                    self.metrics["ambiguous_fragment_samples"] += 1
                continue
            if key in linked:
                episode = linked[key]
                episode.owner = key
                state.episode = episode
                self.metrics["relinked_episodes"] += 1
            positive = sample.label == "Fall Detected" and sample.confidence >= r.confidence
            contrary = sample.label == "NoFall Detected" and sample.confidence >= r.confidence
            if state.episode is not None:
                # Geometric continuity keeps a candidate open through empty/low-confidence output.
                state.episode.box, state.episode.anchor_time = sample.box, timestamp
                if positive:
                    self.metrics["duplicate_positive_suppressed"] += 1
                    state.recovery.clear()
                    state.state = "episode_active"
                elif contrary:
                    add_contiguous(state.recovery, sample, r.maximum_gap)
                    state.state = "recovery_candidate"
                    samples = state.recovery.samples
                    if len(samples) >= r.recovery_samples and span(samples) + EPSILON >= r.recovery_window:
                        self.episodes.pop(state.episode.id)
                        state.episode = None
                        state.recovery.clear()
                        state.positives.clear()
                        state.state = "monitoring"
                        self.metrics["episodes_closed_by_evidence"] += 1
                else:
                    state.state = "unknown"
                continue
            if contrary:
                state.positives.clear()
                state.state = "monitoring"
            elif positive:
                add_contiguous(state.positives, sample, r.maximum_gap)
                samples = state.positives.samples
                state.state = "fall_candidate"
                if len(samples) >= r.minimum_samples and span(samples) + EPSILON >= r.minimum_duration:
                    if len(self.episodes) >= self.capacity:
                        state.unknown()
                        self.metrics["episode_capacity_holds"] += 1
                        continue
                    episode = Episode(uuid4(), key, sample.box, timestamp)
                    evidence = FallEvidence(len(samples), r.window, samples[0].time, span(samples),
                                            max(s.confidence for s in samples), fmean(s.confidence for s in samples))
                    self.emit(key, timestamp, evidence, episode.id)
                    self.episodes[episode.id] = state.episode = episode
                    state.state = "episode_active"
            else:
                state.positives.prune(timestamp)
                state.state = "fall_candidate" if state.positives.samples else "unknown"
        if not update.observed:
            self.metrics["empty_updates"] += 1
        self.metrics["unknown_track_updates"] += sum(state.state == "unknown" for state in self.states.values())


@dataclass(frozen=True)
class Motion:
    state: str
    displacement: float = 0.0
    direction: float = 0.0


def movement(samples, threshold):
    if len(samples) < 3 or span(samples) < .4:
        return Motion("insufficient_evidence")
    scale = median(height(s.box) for s in samples)
    centers = [center(s.box) for s in samples]
    steps = [hypot(b[0] - a[0], b[1] - a[1]) / scale for a, b in zip(centers, centers[1:])]
    net = hypot(centers[-1][0] - centers[0][0], centers[-1][1] - centers[0][1]) / scale
    path = sum(steps)
    direction = min(1, net / path) if path else 0.0
    if max(steps) > .45 or max(height(s.box) for s in samples) / min(height(s.box) for s in samples) > 1.45:
        return Motion("insufficient_evidence", net, direction)
    if path <= .15:
        return Motion("stationary_candidate", net, direction)
    moving_steps = sum(step >= .035 for step in steps) / len(steps)
    horizontal = abs(centers[-1][0] - centers[0][0]) / scale
    if net >= threshold and horizontal >= .65 * net and direction >= .72 and moving_steps >= .60:
        return Motion("walking_candidate", net, direction)
    return Motion("movement_candidate", net, direction)


@dataclass
class GaitTrack:
    samples: Window
    state: str = "insufficient_evidence"
    motion: Motion = field(default_factory=lambda: Motion("insufficient_evidence"))
    already_emitted: bool = False
    stationary_since: float | None = None
    dominant: str | None = None
    consistency: float | None = None
    frontal_reason: str | None = None
    frontal_latched: bool = False

    def hold(self):
        self.samples.clear()
        self.state = "insufficient_evidence"
        self.motion = Motion("insufficient_evidence")
        self.stationary_since = self.dominant = self.consistency = None
        self.frontal_reason = None


class GaitProcessor:
    def __init__(self, rules, emit):
        self.rules, self.emit = rules, emit
        self.states = {}
        self.metrics = Counter()

    def hold(self):
        for state in self.states.values():
            state.hold()

    def update(self, timestamp, update, tracks, *, degraded=False):
        r = self.rules
        for expired in update.expired:
            self.states.pop(expired.id, None)
        for key, state in self.states.items():
            if key in update.ambiguous or key not in update.observed:
                state.state = "insufficient_evidence"
                state.stationary_since = None
                if key in update.ambiguous or tracks[key].missing_seconds(timestamp) > r.maximum_gap + EPSILON:
                    state.hold()
        for key, sample in update.observed.items():
            if key not in self.states:
                self.states[key] = GaitTrack(Window(r.window))
            state = self.states[key]
            if degraded or update.discontinuity or sample.confidence < r.confidence:
                state.hold()
                self.metrics["insufficient_samples"] += 1
                continue
            add_contiguous(state.samples, sample, r.maximum_gap)
            samples = state.samples.samples
            state.motion = movement(samples, r.motion_threshold)
            enough_evidence = len(samples) >= r.minimum_samples and span(samples) + EPSILON >= r.minimum_duration
            state.frontal_reason = None
            if enough_evidence and state.motion.state in {"stationary_candidate", "movement_candidate"}:
                state.frontal_reason = frontal_walk(samples)
                if state.frontal_reason == "frontal_walking":
                    state.motion = replace(state.motion, state="walking_candidate")
                else:
                    self.metrics[state.frontal_reason] += 1
            state.state = state.motion.state
            counts = Counter(s.label for s in samples)
            dominant, n = counts.most_common(1)[0]
            state.dominant, state.consistency = dominant, n / len(samples)
            if state.state == "stationary_candidate":
                if state.stationary_since is None:
                    state.stationary_since = timestamp
                if timestamp - state.stationary_since >= 1 and (not state.frontal_latched or frontal_still(samples, timestamp)):
                    state.already_emitted = False
                    state.frontal_latched = False
                continue
            state.stationary_since = None
            if state.motion.state != "walking_candidate":
                continue
            if not enough_evidence:
                state.state = "collecting_observation"
                continue
            if state.consistency < r.consistency:
                state.state = "insufficient_evidence"
                self.metrics["mixed_class_holds"] += 1
                continue
            state.state = "observation_candidate_ready"
            if state.already_emitted:
                self.metrics["duplicate_observation_suppressed"] += 1
                continue
            count = len(samples)
            evidence = GaitEvidence(
                span(samples), count, dominant, state.consistency, dict(counts),
                {label: value / count for label, value in counts.items()},
                {label: fmean(s.confidence for s in samples if s.label == label) for label in counts},
                state.motion.state, state.motion.displacement, state.motion.direction,
                sum(s.has_mask for s in samples), True,
            )
            self.emit(key, timestamp, evidence, None)
            state.already_emitted = True
            state.frontal_latched = state.frontal_reason == "frontal_walking"
            if state.frontal_latched:
                self.metrics["frontal_candidates"] += 1
        if not update.observed:
            self.metrics["empty_updates"] += 1
