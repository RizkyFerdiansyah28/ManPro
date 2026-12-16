import io
import json
import tempfile
import unittest
from contextlib import ExitStack
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

from scripts import run_combined_inference as combined
from scripts import run_temporal_inference as cli
from silansia_ai.temporal.events import FallEvidence, GaitEvidence, LocalEventSink, make_event
from silansia_ai.temporal.pipeline import TemporalPipeline
from silansia_ai.temporal.processors import FallRules, GaitRules, movement
from silansia_ai.temporal.tracking import AnonymousTracker, Sample, Window


def detection(label="Fall Detected", x=20, score=.85):
    return {"class_name": label, "confidence": score, "bbox_xyxy": (x, 20, x + 45, 120), "mask_available": True}


class TrackerTest(unittest.TestCase):
    def test_labels_never_affect_geometric_id_and_tracks_expire(self):
        tracker = AnonymousTracker("fall")
        first = tracker.update(0, [Sample.from_detection(0, detection(), ("Fall Detected",))])
        second_sample = Sample.from_detection(.2, detection("NoFall Detected", 25), ("NoFall Detected",))
        second = tracker.update(.2, [second_sample])
        self.assertEqual(list(first.observed), list(second.observed))
        track = tracker.tracks[next(iter(first.observed))]
        self.assertEqual(track.first_seen, 0)
        self.assertEqual(track.last_seen, .2)
        self.assertEqual(track.missing_seconds(.5), .3)
        self.assertEqual(track.age_seconds(.5), .5)
        self.assertEqual(tracker.update(1.6, []).expired, [track])

    def test_window_bounds_time_and_count_and_rejects_reordered_sample(self):
        window = Window(1, capacity=3)
        for i in range(8):
            window.add(Sample(i / 10, (10, 20, 40, 80), "Normal", .8, True))
        self.assertEqual(len(window.samples), 3)
        self.assertFalse(window.add(window.samples[-1]))
        window.prune(2)
        self.assertFalse(window.samples)

    def test_tracker_overload_withholds_update(self):
        tracker = AnonymousTracker("gait", capacity=1)
        sample = Sample(0, (10, 20, 40, 80), "Normal", .8, True)
        key = next(iter(tracker.update(0, [sample]).observed))
        result = tracker.update(.1, [replace(sample, time=.1), replace(sample, time=.1, box=(90, 20, 115, 80))])
        self.assertEqual(result.ambiguous, {key})
        self.assertTrue(result.discontinuity)
        self.assertFalse(result.observed)


class PipelineTest(unittest.TestCase):
    def setUp(self):
        self.stream = io.StringIO()
        self.sink = LocalEventSink(self.stream, display=lambda _: None)
        self.p = TemporalPipeline("local-fixture-1", self.sink)

    def fall(self, *times, label="Fall Detected", x=20, score=.85):
        for time in times:
            self.p.feed("fall", time, [detection(label, x, score)], 5)

    def gait(self, count, *, start=0, step=10, base=20, label="Normal", score=.85):
        for i in range(count):
            raw = label[i % len(label)] if isinstance(label, tuple) else label
            self.p.feed("gait", start + i / 3, [detection(raw, base + step * i, score)], 3)

    def events(self):
        return [json.loads(line) for line in self.stream.getvalue().splitlines()]

    def fall_state(self, key="fall-track-1"):
        return self.p.processors["fall"].states[key].state

    def gait_state(self, key="gait-track-1"):
        return self.p.processors["gait"].states[key].state

    def test_single_positive_remains_a_candidate(self):
        self.fall(0)
        self.assertEqual(self.fall_state(), "fall_candidate")
        self.assertFalse(self.events())

    def test_positive_samples_need_minimum_span(self):
        self.fall(0, .1, .2)
        self.assertFalse(self.events())
        self.fall(.4)
        self.assertEqual(self.events()[0]["source_timestamp_seconds"], .4)

    def test_active_event_and_persistent_floor_emit_once(self):
        self.fall(0, .2, .4, .6, .8, 1, 1.2)
        self.assertEqual(self.fall_state(), "episode_active")
        event, = self.events()
        self.assertEqual(event["verification_status"], "unverified")
        self.assertEqual(event["evidence"]["positive_samples"], 3)
        self.assertEqual(self.p.processors["fall"].metrics["duplicate_positive_suppressed"], 4)

    def test_temporary_empty_detection_does_not_close_an_episode(self):
        self.fall(0, .2, .4)
        self.p.feed("fall", .6, [], 5)
        self.fall(.8)
        self.assertEqual(self.fall_state(), "episode_active")
        self.assertEqual(len(self.events()), 1)

    def test_conflicting_nofall_interrupts_candidate(self):
        self.fall(0, .2)
        self.fall(.4, label="NoFall Detected")
        self.fall(.6, .8)
        self.assertFalse(self.events())
        self.assertEqual(self.fall_state(), "fall_candidate")

    def test_recovery_requires_sustained_evidence_and_allows_next_episode(self):
        self.fall(0, .2, .4)
        self.fall(.6, .8, 1.0, label="NoFall Detected")
        self.assertEqual(self.fall_state(), "recovery_candidate")
        self.fall(*(i / 5 for i in range(6, 14)), label="NoFall Detected")
        self.assertEqual(self.fall_state(), "monitoring")
        self.fall(2.8, 3.0, 3.2)
        self.assertEqual(len(self.events()), 2)
        self.assertNotEqual(self.events()[0]["episode_id"], self.events()[1]["episode_id"])

    def test_two_people_generate_distinct_episodes(self):
        for time in (0, .2, .4):
            self.p.feed("fall", time, [detection(x=20), detection(x=210)], 5)
        self.assertEqual(len({event["episode_id"] for event in self.events()}), 2)
        self.assertEqual(len({event["anonymous_track_id"] for event in self.events()}), 2)

    def test_fragment_relinks_only_one_strong_match(self):
        self.fall(0, .2, .4)
        self.fall(1.8, 2.0, 2.2, x=23)
        self.assertEqual(self.fall_state("fall-track-2"), "episode_active")
        self.assertEqual(self.p.processors["fall"].metrics["relinked_episodes"], 1)
        self.assertEqual(len(self.events()), 1)

    def test_competing_fragments_are_not_joined_or_emitted(self):
        self.fall(0, .2, .4)
        self.p.feed("fall", 1.8, [detection(x=18), detection(x=23)], 5)
        self.assertEqual({self.fall_state("fall-track-2"), self.fall_state("fall-track-3")}, {"unknown"})
        self.assertEqual(len(self.events()), 1)
        self.assertEqual(self.p.processors["fall"].metrics["ambiguous_fragment_samples"], 2)

    def test_crossing_withholds_fall_association(self):
        self.p.feed("fall", 0, [detection(x=20), detection(x=60)], 5)
        for time in (.2, .4, .6):
            self.p.feed("fall", time, [detection(x=38), detection(x=42)], 5)
        self.assertEqual(self.fall_state(), "unknown")
        self.assertFalse(self.events())
        self.assertGreater(self.p.metrics["fall_ambiguous_tracks"], 0)

    def test_duplicate_and_out_of_order_do_not_count(self):
        self.fall(.2, .2, .1, .4)
        self.assertFalse(self.events())
        self.fall(.6)
        self.assertEqual(len(self.events()), 1)
        self.assertEqual(self.p.metrics["duplicate_timestamps"], 1)
        self.assertEqual(self.p.metrics["out_of_order_timestamps"], 1)

    def test_pause_does_not_count_and_preserves_episode_latch_on_resume(self):
        self.fall(0, .2, .4)
        self.p.pause(True)
        self.fall(1, 2, label="NoFall Detected")
        self.p.pause(False)
        self.fall(6, 6.2, 6.4)
        self.assertEqual(len(self.events()), 1)
        self.assertEqual(self.p.metrics["fall_fresh_updates"], 6)

    def test_replay_has_new_session_and_discards_old_episode_state(self):
        self.fall(0, .2, .4)
        previous = self.p.session
        self.p.replay()
        self.assertNotEqual(previous, self.p.session)
        self.assertFalse(self.p.trackers["fall"].tracks)
        self.fall(0, .2, .4)
        self.assertNotEqual(self.events()[0]["runtime_session_id"], self.events()[1]["runtime_session_id"])

    def test_disconnect_holds_state_and_does_not_generate_recovery(self):
        self.fall(0, .2, .4)
        self.p.disconnect()
        self.fall(.6, .8, 1, label="NoFall Detected")
        self.assertEqual(len(self.events()), 1)
        self.assertEqual(self.fall_state(), "unknown")
        self.assertFalse(self.p.summary()["source_available"])

    def test_thermal_sampling_gap_reports_degraded_and_holds_event(self):
        for timestamp in (0, .67, 1.34, 2.01):
            self.p.feed("fall", timestamp, [detection()], 1.5)
        self.assertEqual(self.fall_state(), "unknown")
        self.assertEqual(self.p.metrics["fall_degraded_updates"], 4)
        self.assertFalse(self.events())
        self.fall(2.9, 3.5, 4.1)
        self.assertFalse(self.events())
        self.assertGreaterEqual(self.p.metrics["fall_large_gaps"], 3)

    def test_gait_stationary_with_high_confidence_produces_no_event(self):
        self.gait(12, step=0)
        self.assertEqual(self.gait_state(), "stationary_candidate")
        self.assertFalse(self.events())

    def test_gait_consistent_motion_and_class_yield_one_experimental_observation(self):
        self.gait(14, label="Assistive")
        event, = self.events()
        self.assertEqual(event["evidence"]["dominant_raw_class"], "Assistive")
        self.assertEqual(event["evidence"]["class_consistency"], 1)
        self.assertEqual(event["evidence"]["valid_samples"], event["evidence"]["mask_samples"])
        self.assertEqual(event["evidence"]["raw_class_counts"], {"Assistive": event["evidence"]["valid_samples"]})
        self.assertEqual(event["verification_status"], "experimental")
        self.assertGreater(self.p.processors["gait"].metrics["duplicate_observation_suppressed"], 0)

    def test_gait_insufficient_samples_and_single_normal_held(self):
        self.gait(5, step=18)
        self.assertIn(self.gait_state(), {"walking_candidate", "collecting_observation"})
        self.p.close()
        self.assertFalse(self.events())

    def test_gait_other_known_classes_require_the_same_continuous_motion(self):
        for index, label in enumerate(("Normal", "Non Assistive"), start=1):
            with self.subTest(raw=label):
                self.p.replay()
                self.gait(14, label=label)
                self.assertEqual(len(self.events()), index)
                self.assertEqual(self.events()[-1]["evidence"]["dominant_raw_class"], label)

    def test_gait_conflicting_classes_and_low_confidence_held(self):
        self.gait(12, label=("Normal", "Non Assistive"))
        self.assertFalse(self.events())
        self.assertGreater(self.p.processors["gait"].metrics["mixed_class_holds"], 0)
        self.gait(12, start=5, score=.3)
        self.assertFalse(self.events())

    def test_gait_temporary_occlusion_does_not_add_fake_samples(self):
        self.gait(5)
        self.p.feed("gait", 1.5, [], 3)
        self.assertEqual(self.gait_state(), "insufficient_evidence")
        self.p.feed("gait", 1.5, [], 3)
        self.assertEqual(self.p.metrics["duplicate_timestamps"], 1)
        self.p.feed("gait", 2.5, [detection("Normal", 65)], 3)
        self.assertFalse(self.events())
        self.assertEqual(len(self.p.processors["gait"].states["gait-track-1"].samples.samples), 1)

    def test_gait_multiple_tracks_and_crossing_stay_independent(self):
        for i in range(4):
            self.p.feed("gait", i / 3, [detection("Normal", 20+10*i), detection("Assistive", 120-10*i)], 3)
        self.p.feed("gait", 4 / 3, [detection("Normal", 68), detection("Assistive", 72)], 3)
        self.assertEqual(self.gait_state(), "insufficient_evidence")
        self.assertEqual(self.gait_state("gait-track-2"), "insufficient_evidence")
        self.assertFalse(self.events())
        self.assertGreater(self.p.metrics["gait_ambiguous_tracks"], 0)

    def test_gait_expiration_and_no_detection_never_emits(self):
        self.gait(5)
        self.p.feed("gait", 4, [], 3)
        self.assertFalse(self.p.trackers["gait"].tracks)
        self.assertFalse(self.events())

    def test_coherent_camera_jump_invalidates_movement(self):
        self.p.feed("gait", 0., [detection("Normal", 20), detection("Normal", 180)], 3)
        self.p.feed("gait", .33, [detection("Normal", 64), detection("Normal", 224)], 3)
        self.assertEqual(self.p.metrics["geometry_discontinuities"], 1)
        self.assertEqual(self.gait_state(), "insufficient_evidence")
        self.assertFalse(self.events())

    def test_vertical_or_erratic_movement_is_not_a_walking_candidate(self):
        items = [Sample(i / 3, (20, 20 + 10*i, 65, 120 + 10*i), "Normal", .9, True) for i in range(8)]
        self.assertEqual(movement(items, .6).state, "movement_candidate")


class EventAndRuntimeTest(unittest.TestCase):
    def test_event_schema_and_sink_keep_one_stable_id_without_media(self):
        event = make_event("local-fixture", uuid4(), "fall-track-1", .5, FallEvidence(3, 1, .1, .4, .8, .7), episode=uuid4())
        stream = io.StringIO()
        sink = LocalEventSink(stream, display=lambda _: None)
        self.assertTrue(sink.emit(event))
        self.assertFalse(sink.emit(event))
        record = json.loads(stream.getvalue())
        self.assertEqual(record["event_id"], str(event.event_id))
        self.assertNotIn("bbox", json.dumps(record))
        with self.assertRaises(ValueError):
            replace(event, source_timestamp_seconds=float("nan")).payload()
        with self.assertRaises(ValueError):
            replace(event, anonymous_track_id="patient-1").payload()
        with self.assertRaises(ValueError):
            GaitEvidence(2, 6, "walking_normal", 1, {"walking_normal": 6}, {"walking_normal": 1},
                         {"walking_normal": .8}, "walking_candidate", .7, .8, 6, True)

    def test_events_are_opt_in_and_configuration_is_independent(self):
        for flag in ([], ["--save-events"]):
            with (tempfile.TemporaryDirectory() as directory, ExitStack() as stack):
                args = cli.parse_args(["--webcam", "--fall-confidence", "0.60", "--gait-window", "2", *flag])
                pipeline = cli.temporal_session(args, Path(directory), stack)
                self.assertEqual(pipeline.fall_rules.confidence, .60)
                self.assertEqual(pipeline.gait_rules.window, 2)
                self.assertEqual((Path(directory) / "events.jsonl").exists(), bool(flag))
                self.assertFalse(args.save_jsonl)
                self.assertFalse(args.save_video)

    def test_combined_scheduler_feeds_only_fresh_real_dispatches_and_closes_capture(self):
        args = cli.parse_args(["--source", "authorized.mp4"])
        frame = SimpleNamespace(shape=(120, 160, 3), size=1)
        capture = Mock()
        cv2_stub = Mock(CAP_PROP_FPS=1, CAP_PROP_POS_MSEC=2)
        capture.get.side_effect = lambda kind: 30 if kind == 1 else 0
        capture.grab.side_effect = [True] * 31 + [False]
        capture.retrieve.return_value = True, frame
        scheduler = combined.SequentialScheduler(5, 3)
        detectors = {
            "fall": Mock(predict=Mock(return_value=([detection()], {"frame_total_ms": 1.0}))),
            "gait": Mock(predict=Mock(return_value=([], {"frame_total_ms": 1.0}))),
        }
        backends = {name: Mock(last_prediction=None) for name in detectors}
        monitor = SimpleNamespace(next_at=1000, limit=8, stopped=False)
        clock = [0.0]
        sink = LocalEventSink(display=lambda _: None)
        pipeline = TemporalPipeline("local-fixture", sink)
        with (tempfile.TemporaryDirectory() as directory, ExitStack() as stack,
              patch.object(combined, "perf_counter", side_effect=lambda: 100 + clock[0]),
              patch.object(combined, "sleep", side_effect=lambda interval: clock.__setitem__(0, clock[0] + interval + .0001))):
            stack.callback(capture.release)
            summary = {}
            combined.run_frames(cv2_stub, args, Path(directory), capture, None, scheduler, detectors, backends,
                                monitor, summary, stack, temporal=pipeline)
        capture.release.assert_called_once()
        self.assertEqual(summary["stop_reason"], "end_of_video")
        self.assertEqual(pipeline.metrics["fall_fresh_updates"], detectors["fall"].predict.call_count)
        self.assertEqual(pipeline.metrics["gait_fresh_updates"], detectors["gait"].predict.call_count)
        self.assertEqual(sink.counts, {"fall_episode_candidate": 1, "gait_observation_candidate": 0})
