"""Ingest only fresh detector outputs into session-local temporal state."""

from collections import Counter
from dataclasses import replace
from math import hypot
from time import perf_counter
from uuid import uuid4

from .events import RAW_CLASSES, make_event
from .gait_motion import FrontalMotion
from .processors import EPSILON, FallProcessor, FallRules, GaitProcessor, GaitRules
from .tracking import AnonymousTracker, Sample, center, finite, height

FALL_LABELS = ("Fall Detected", "NoFall Detected")


def coherent_jump(previous, observed):
    movements = []
    if len(observed) < 2:
        return False
    for key, sample in observed.items():
        if key not in previous:
            return False
        a, b = center(previous[key]), center(sample.box)
        dx, dy = b[0] - a[0], b[1] - a[1]
        norm = hypot(dx, dy)
        if norm < .42 * max(height(previous[key]), height(sample.box)):
            return False
        movements.append((dx, dy, norm))
    dx, dy, norm = movements[0]
    return all((dx * x + dy * y) / (norm * length) >= .96 and .65 <= length / norm <= 1.55
               for x, y, length in movements[1:])


class TemporalPipeline:
    def __init__(self, source, sink, *, fall_rules=None, gait_rules=None, track_expiration=1.25, session_id=None):
        self.source, self.sink = source, sink
        self.fall_rules, self.gait_rules = fall_rules or FallRules(), gait_rules or GaitRules()
        self.track_expiration = track_expiration
        self.metrics = Counter()
        self.aggregate = {"fall": Counter(), "gait": Counter()}
        self.total_cpu_ms = 0.0
        self.replay(session_id=session_id)

    def _emit(self, key, timestamp, evidence, episode):
        event = make_event(self.source, self.session, key, timestamp, evidence, episode=episode)
        self.sink.emit(event)

    def replay(self, *, session_id=None):
        for name, processor in getattr(self, "processors", {}).items():
            self.aggregate[name].update(processor.metrics)
        self.session = session_id if session_id is not None else uuid4()
        self.metrics["source_sessions"] += 1
        self.trackers = {name: AnonymousTracker(name, self.track_expiration) for name in ("fall", "gait")}
        self.processors = {"fall": FallProcessor(self.fall_rules, self._emit), "gait": GaitProcessor(self.gait_rules, self._emit)}
        self.frontal = FrontalMotion()
        self.last = {}
        self.degraded = {"fall": False, "gait": False}
        self.paused = self.unavailable = False
        self.resume_pending = set()

    def pause(self, paused):
        self.paused = paused
        if not paused:
            self.resume_pending = set(self.last)
        self.discontinuity("pause_or_resume")

    def discontinuity(self, reason):
        self.metrics[reason] += 1
        self.frontal.reset()
        for processor in self.processors.values():
            processor.hold()
        for tracker in self.trackers.values():
            for track in tracker.tracks.values():
                track.recent.clear()

    def disconnect(self):
        self.unavailable = True
        self.discontinuity("source_unavailable")

    def close(self):
        self.unavailable = True
        self.frontal.reset()
        self.processors.clear()  # Lepas callback yang merujuk kembali pada pipeline.
        self.trackers.clear()

    def feed(self, name, timestamp, detections, effective_rate, *, frame=None):
        if self.paused or self.unavailable:
            return
        if not finite(timestamp) or timestamp < 0 or not finite(effective_rate) or effective_rate <= 0:
            raise ValueError("Timestamp atau cadence temporal tidak valid.")
        previous = self.last.get(name)
        if previous is not None and timestamp <= previous:
            self.metrics["duplicate_timestamps" if timestamp == previous else "out_of_order_timestamps"] += 1
            return
        started = perf_counter()
        tracker, processor = self.trackers[name], self.processors[name]
        self.last[name] = timestamp
        if name in self.resume_pending:
            self.resume_pending.remove(name)
            if name == "fall":
                processor.freeze_episode_expiration(timestamp - previous)
        if previous is not None and timestamp - previous > processor.rules.maximum_gap + EPSILON:
            processor.hold()
            self.metrics[f"{name}_large_gaps"] += 1
            if name == "gait":
                self.frontal.reset()
        rules = processor.rules
        degraded = (1 / effective_rate > rules.maximum_gap + EPSILON
                    or (rules.minimum_samples - 1) / effective_rate > rules.window + EPSILON)
        labels = FALL_LABELS if name == "fall" else RAW_CLASSES
        before = {key: track.box for key, track in tracker.tracks.items()
                  if track.missing_seconds(timestamp) <= processor.rules.maximum_gap + EPSILON}
        # When overloaded, tracker holds the frame. Do not allocate unbounded samples.
        limit = tracker.capacity + 1
        samples = [Sample.from_detection(timestamp, row, labels) for row in detections[:limit]]
        update = tracker.update(timestamp, samples)
        if coherent_jump(before, update.observed):
            update.discontinuity = True
            self.discontinuity("geometry_discontinuities")
        if name == "gait":
            if (not degraded and not update.discontinuity and not update.ambiguous
                    and len(samples) == len(update.observed) == 1
                    and samples[0].has_mask and samples[0].confidence >= rules.confidence):
                identity, = update.observed
                sample = update.observed[identity]
                evidence = self.frontal.observe(frame, detections[0].get("mask"), sample.box)
                update.observed[identity] = replace(sample, frontal=evidence)
            else:
                self.frontal.reset()
        self.degraded[name] = degraded
        if degraded:
            self.metrics[f"{name}_degraded_updates"] += 1
        processor.update(timestamp, update, tracker.tracks, degraded=degraded)
        self.metrics[f"{name}_fresh_updates"] += 1
        self.metrics[f"{name}_ambiguous_tracks"] += len(update.ambiguous)
        self.total_cpu_ms += (perf_counter() - started) * 1000

    def preview_lines(self, timestamp, *, fall=True, gait=True):
        if self.paused or self.unavailable:
            return ["Temporal: Unknown | pause" if self.paused else "Temporal: Unknown | sumber terputus"]
        lines = []
        for name, enabled in (("fall", fall), ("gait", gait)):
            if not enabled:
                continue
            states = self.processors[name].states
            kind = "fall_episode_candidate" if name == "fall" else "gait_observation_candidate"
            count = self.sink.counts[kind]
            last = self.last.get(name)
            stale = last is None or timestamp is None or timestamp - last > self.processors[name].rules.maximum_gap
            if stale or not states or self.degraded[name]:
                reason = "cadence kurang" if self.degraded[name] else "bukti kurang"
                lines.append(f"{name.upper()} Unknown | {reason} | kandidat {count}")
                continue
            keys = sorted(states, key=lambda key: (self.trackers[name].tracks[key].last_seen, key), reverse=True)
            for key in keys[:2]:
                short = key.rsplit("-", 1)[1]
                state = states[key]
                if name == "fall":
                    badge = {"episode_active": "Episode Candidate", "fall_candidate": "Fall Candidate",
                             "recovery_candidate": "Recovery Candidate", "unknown": "Unknown"}.get(state.state, "Monitoring")
                    episode = f" /{str(state.episode.id)[:6]} Unverified" if state.episode else ""
                    lines.append(f"F#{short} {badge}{episode} | +{len(state.positives.samples)}/{self.fall_rules.window:g}s | E{count}")
                else:
                    badge = "Walking Candidate" if state.motion.state == "walking_candidate" else state.state.replace("_", " ").title()
                    if state.state == "insufficient_evidence":
                        badge = "Insufficient Evidence"
                    dominant = f" {state.dominant} {state.consistency:.0%}" if state.dominant else ""
                    lines.append(f"G#{short} {badge}{dominant} | {len(state.samples.samples)}/{self.gait_rules.minimum_samples} | O{count}")
        return lines

    def summary(self):
        return {
            "counts": dict(self.sink.counts), "metrics": dict(self.metrics),
            "temporal_cpu_ms_total": self.total_cpu_ms, "source_available": not self.unavailable,
            "fall_rules": vars(self.fall_rules), "gait_rules": vars(self.gait_rules),
            "last_source_timestamp_s": dict(self.last),
            "detectors": {
                name: {"metrics": dict(self.aggregate[name] + processor.metrics),
                       "track_states": {key: state.state for key, state in processor.states.items()},
                       "sampling_degraded": self.degraded[name]}
                for name, processor in self.processors.items()
            },
        }
