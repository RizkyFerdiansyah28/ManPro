"""Asosiasi geometri sementara per model dan per sesi."""

from collections import deque
from dataclasses import dataclass, field
from math import hypot, isfinite

from .gait_motion import FrontalSample


def finite(value):
    return type(value) in (int, float) and isfinite(value)


def center(box):
    return (box[0] + box[2]) * .5, (box[1] + box[3]) * .5


def height(box):
    return box[3] - box[1]


def distance(a, b):
    first, second = center(a), center(b)
    return hypot(first[0] - second[0], first[1] - second[1]) / max(height(a), height(b))


def iou(a, b):
    intersection = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    return intersection / ((a[2] - a[0]) * height(a) + (b[2] - b[0]) * height(b) - intersection)


@dataclass(frozen=True, slots=True)
class Sample:
    time: float
    box: tuple
    label: str
    confidence: float
    has_mask: bool
    frontal: FrontalSample | None = None

    @classmethod
    def from_detection(cls, timestamp, detection, labels):
        box, score = detection.get("bbox_xyxy"), detection.get("confidence")
        label = detection.get("class_name")
        if (not isinstance(box, (tuple, list)) or len(box) != 4 or not all(map(finite, box))
                or not 0 <= box[0] < box[2] <= 100_000 or not 0 <= box[1] < box[3] <= 100_000
                or not finite(score) or not 0 <= score <= 1 or label not in labels):
            raise ValueError("Prediksi temporal lokal tidak valid.")
        return cls(timestamp, tuple(box), label, score, detection.get("mask_available") is True)


class Window:
    def __init__(self, seconds, capacity=64):
        self.seconds = seconds
        self.samples = deque(maxlen=capacity)

    def prune(self, timestamp):
        while self.samples and timestamp - self.samples[0].time > self.seconds + 1e-9:
            self.samples.popleft()

    def add(self, sample):
        if self.samples and sample.time <= self.samples[-1].time:
            return False
        self.prune(sample.time)
        self.samples.append(sample)
        return True

    def clear(self):
        self.samples.clear()


@dataclass(slots=True)
class Track:
    id: str
    first_seen: float
    last_seen: float
    box: tuple
    recent: Window = field(default_factory=lambda: Window(3.5))
    association: float | None = None
    ambiguous: bool = False

    def missing_seconds(self, now):
        return now - self.last_seen

    def age_seconds(self, now):
        return now - self.first_seen

    def expected_box(self, time):
        if len(self.recent.samples) < 2:
            return self.box
        previous, latest = self.recent.samples[-2], self.recent.samples[-1]
        dt = latest.time - previous.time
        if dt > .5:
            return self.box
        a, b = center(previous.box), center(latest.box)
        ratio = min(time - latest.time, .25) / max(dt, .001)
        limit = .3 * height(self.box)
        dx, dy = (max(-limit, min(limit, (y - x) * ratio)) for x, y in zip(a, b))
        x1, y1, x2, y2 = self.box
        return (x1 + dx, y1 + dy, x2 + dx, y2 + dy)


@dataclass
class TrackUpdate:
    observed: dict = field(default_factory=dict)
    ambiguous: set = field(default_factory=set)
    expired: list = field(default_factory=list)
    discontinuity: bool = False


class AnonymousTracker:
    def __init__(self, prefix, expiration=1.25, capacity=24):
        if not finite(expiration) or expiration <= 0 or type(capacity) is not int or capacity < 1:
            raise ValueError("Batas tracker tidak valid.")
        self.prefix = prefix
        self.expiration = expiration
        self.capacity = capacity
        self.tracks = {}
        self.last_timestamp = None
        self.serial = 0

    def update(self, timestamp, samples):
        result = TrackUpdate()
        if not finite(timestamp) or timestamp < 0 or (self.last_timestamp is not None and timestamp <= self.last_timestamp):
            raise ValueError("Timestamp tracker harus meningkat.")
        self.last_timestamp = timestamp
        for track_id, track in list(self.tracks.items()):
            if track.missing_seconds(timestamp) > self.expiration:
                result.expired.append(self.tracks.pop(track_id))
            else:
                track.recent.prune(timestamp)
                track.ambiguous = False
        if len(samples) > self.capacity:
            result.ambiguous.update(self.tracks)
            for track in self.tracks.values():
                track.ambiguous = True
            result.discontinuity = True
            return result

        edges = []
        for key, track in self.tracks.items():
            predicted = track.expected_box(timestamp)
            for index, sample in enumerate(samples):
                overlap, gap = iou(predicted, sample.box), distance(predicted, sample.box)
                if overlap >= .12 or gap <= .58:
                    score = .65 * overlap + .35 * max(0, 1 - gap / .8)
                    edges.append((score, key, index))
        edges.sort(key=lambda edge: (-edge[0], edge[1], edge[2]))
        by_track, by_sample = {}, {}
        for edge in edges:
            _, key, index = edge
            by_track.setdefault(key, []).append(edge)
            by_sample.setdefault(index, []).append(edge)
        blocked_samples = set()
        for groups in (by_track, by_sample):
            for group in groups.values():
                if len(group) >= 2 and group[0][0] - group[1][0] <= .10:
                    for _, key, index in group:
                        result.ambiguous.add(key)
                        blocked_samples.add(index)
        # An overlapping pair can switch identities even when one score is slightly higher.
        proposal_boxes = [(key, options[0][2]) for key, options in by_track.items()]
        for ordinal, (first, i) in enumerate(proposal_boxes):
            for second, j in proposal_boxes[ordinal + 1:]:
                if i != j and iou(samples[i].box, samples[j].box) >= .62:
                    result.ambiguous.update((first, second))
                    blocked_samples.update((i, j))
        # Withhold the entire plausible component rather than minting an ID through an ambiguous match.
        while True:
            before = len(result.ambiguous) + len(blocked_samples)
            for _, key, index in edges:
                if key in result.ambiguous or index in blocked_samples:
                    result.ambiguous.add(key)
                    blocked_samples.add(index)
            if len(result.ambiguous) + len(blocked_samples) == before:
                break
        for key in result.ambiguous:
            self.tracks[key].ambiguous = True
            self.tracks[key].association = None

        used = set(blocked_samples)
        for score, key, index in edges:
            if key not in result.observed and key not in result.ambiguous and index not in used:
                item = samples[index]
                track = self.tracks[key]
                track.last_seen, track.box, track.association = timestamp, item.box, score
                track.recent.add(item)
                result.observed[key] = item
                used.add(index)
        for index, item in enumerate(samples):
            if index not in used and len(self.tracks) < self.capacity:
                self.serial += 1
                key = f"{self.prefix}-track-{self.serial}"
                track = Track(key, timestamp, timestamp, item.box)
                track.recent.add(item)
                self.tracks[key] = track
                result.observed[key] = item
        return result
