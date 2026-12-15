"""Bukti fase kaki dan perubahan kedalaman yang dikoreksi gerak kamera."""

from dataclasses import dataclass
from math import hypot, log


@dataclass(frozen=True, slots=True)
class FrontalSample:
    continuity: int
    depth: float
    phase: float


def silhouette_phase(mask, box, shape):
    import cv2
    import numpy as np

    if not isinstance(mask, np.ndarray) or mask.shape != shape or mask.dtype != bool:
        return None
    x1, y1, x2, y2 = map(round, box)
    h, w = y2 - y1, x2 - x1
    if not (0 <= x1 < x2 <= shape[1] and 0 <= y1 < y2 <= shape[0] and h >= 64 and .18 <= w / h <= .82):
        return None
    silhouette = cv2.resize(mask[y1:y2, x1:x2].view(np.uint8), (48, 64), interpolation=cv2.INTER_NEAREST)
    _, torso_x = np.nonzero(silhouette[16:32])
    if len(torso_x) < 100 or not 10 <= (axis := round(float(np.median(torso_x)))) <= 37:
        return None
    half_width = min(axis, 48 - axis, round(.18 * h / w * 48))
    legs = silhouette[40:63, axis - half_width:axis + half_width]
    # Ignore isolated mask pixels and the outer columns where assistive devices often appear.
    tips = []
    for side in (legs[:, :half_width], legs[:, half_width:]):
        occupied = side.sum(axis=1) >= 2
        rows = np.flatnonzero(occupied[:-1] & occupied[1:])
        if rows.size < 5:
            return None
        tips.append(int(rows[-1]) + 1)
    return (tips[0] - tips[1]) / 64


def scene_transform(previous, current, previous_background, current_background):
    import cv2
    import numpy as np

    points = cv2.goodFeaturesToTrack(previous, 40, .015, 7, mask=previous_background)
    if points is None or len(points) < 12:
        return None
    flow = {"winSize": (15, 15), "maxLevel": 1,
            "criteria": (cv2.TERM_CRITERIA_COUNT | cv2.TERM_CRITERIA_EPS, 12, .04)}
    following, forward, _ = cv2.calcOpticalFlowPyrLK(previous, current, points, None, **flow)
    if following is None:
        return None
    reverse, backward, _ = cv2.calcOpticalFlowPyrLK(current, previous, following, None, **flow)
    if reverse is None:
        return None
    starts = points.reshape(-1, 2)
    ends = following.reshape(-1, 2)
    valid = forward.ravel().astype(bool) & backward.ravel().astype(bool)
    valid &= np.linalg.norm(reverse.reshape(-1, 2) - starts, axis=1) <= 1.5
    height, width = current.shape
    valid &= (ends[:, 0] >= 0) & (ends[:, 0] < width) & (ends[:, 1] >= 0) & (ends[:, 1] < height)
    starts, ends = starts[valid], ends[valid]
    px = ends.astype(np.intp)
    outside = current_background[px[:, 1], px[:, 0]] > 0
    starts, ends = starts[outside], ends[outside]
    if len(starts) < 12:
        return None
    transform, inliers = cv2.estimateAffinePartial2D(starts, ends, method=cv2.RANSAC,
                                                       ransacReprojThreshold=1.5, maxIters=64, refineIters=3)
    if transform is None or not np.isfinite(transform).all():
        return None
    supported = starts[inliers.ravel().astype(bool)]
    if len(supported) < max(12, .75 * len(starts)):
        return None
    if (np.ptp(supported, axis=0) < [.30 * width, .30 * height]).any():
        return None
    scale = hypot(transform[0, 0], transform[1, 0])
    if not .80 <= scale <= 1.25 or abs(transform[1, 0]) > .18:
        return None
    return scale, hypot(transform[0, 2], transform[1, 2]) / max(width, height), len(supported)


class FrontalMotion:
    def __init__(self):
        self.continuity = 0
        self.reset()

    def reset(self):
        self.continuity += 1
        self.previous = self.background = None
        self.log_zoom = 0.0
        self.reason = "scene_unavailable"
        self.camera = None

    def observe(self, frame, mask, box):
        if frame is None:
            self.reset()
            return None
        import cv2

        try:
            return self._measure(frame, mask, box)
        except cv2.error:
            # Unavailable auxiliary evidence must not interrupt either shared model.
            self.reset()
            self.reason = "scene_processing_failed"
            return None

    def _measure(self, frame, mask, box):
        import cv2
        import numpy as np

        if getattr(frame, "ndim", 0) != 3 or frame.shape[2] != 3 or frame.dtype != np.uint8:
            self.reset()
            return None
        phase = silhouette_phase(mask, box, frame.shape[:2])
        if phase is None:
            self.reset()
            self.reason = "silhouette_unusable"
            return None
        h, w = frame.shape[:2]
        ratio = min(1, 256 / max(h, w))
        if min(h, w) * ratio < 32:
            self.reset()
            return None
        image = cv2.cvtColor(cv2.resize(frame, (round(w * ratio), round(h * ratio)), interpolation=cv2.INTER_AREA),
                             cv2.COLOR_BGR2GRAY)
        background = np.full(image.shape, 255, dtype=np.uint8)
        x1, y1, x2, y2 = (round(n * ratio) for n in box)
        pad = max(3, (y2 - y1) // 12)
        background[max(0, y1 - pad):y2 + pad, max(0, x1 - pad):x2 + pad] = 0
        self.camera = None
        had_previous = self.previous is not None
        if had_previous and self.previous.shape == image.shape:
            self.camera = scene_transform(self.previous, image, self.background, background)
        if self.camera is None:
            self.reset()
            self.reason = "scene_unconfirmed" if had_previous else "scene_baseline"
        else:
            self.log_zoom += log(self.camera[0])
            self.reason = "scene_tracked"
        self.previous, self.background = image, background
        return FrontalSample(self.continuity, log(box[3] - box[1]) - self.log_zoom, phase)


def frontal_walk(samples):
    evidence = [row.frontal for row in samples]
    if not evidence or any(item is None or item.continuity != evidence[0].continuity for item in evidence):
        return "scene_or_silhouette_unconfirmed"
    depths = [item.depth for item in evidence]
    steps = [b - a for a, b in zip(depths, depths[1:])]
    net = depths[-1] - depths[0]
    # Require sustained apparent-height progression after removing measured camera zoom.
    if (abs(net) < log(1.16) or max(map(abs, steps), default=0) > log(1.28)
            or abs(net) < .80 * sum(map(abs, steps))
            or sum(step * net > .01 * abs(net) for step in steps) < .60 * len(steps)):
        return "depth_inconsistent"
    # Alternating lower silhouette extension must survive dropout and phase deadband.
    previous_sign, previous_time, reversals = 0, 0.0, 0
    for row, item in zip(samples, evidence):
        sign = 1 if item.phase >= .08 else -1 if item.phase <= -.08 else 0
        if sign and sign != previous_sign:
            elapsed = row.time - previous_time
            reversals = reversals + 1 if previous_sign and .22 <= elapsed <= 1.25 else 0
            previous_sign, previous_time = sign, row.time
    return "frontal_walking" if reversals >= 2 else "leg_phase_unconfirmed"


def frontal_still(samples, now):
    recent = [row for row in samples if row.time >= now - 1.5]
    evidence = [row.frontal for row in recent]
    if (len(recent) < 3 or now - recent[0].time < 1
            or any(item is None or item.continuity != evidence[0].continuity for item in evidence)):
        return False
    phases = [item.phase for item in evidence]
    depths = [item.depth for item in evidence]
    return max(phases) - min(phases) <= .045 and max(depths) - min(depths) <= log(1.05)
