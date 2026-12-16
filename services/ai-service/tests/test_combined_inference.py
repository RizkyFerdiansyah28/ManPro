import io
import json
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch

from scripts import analyze_ai3_evaluation as evaluation
from scripts import run_combined_inference as cli
from silansia_ai.detectors.fall_detector import FallConfig, ModelBlocked
from silansia_ai.detectors.fall_preview import PredictionOverlay
from silansia_ai.detectors.fall_webcam import WebcamFrame

try:
    import cv2
    import numpy as np
except ImportError:
    cv2 = np = None


class SchedulerTest(unittest.TestCase):
    def setUp(self):
        self.scheduler = cli.SequentialScheduler(5, 3)
        self.clock = 0.0
        self.events = []
        self.backends = {name: Mock(last_prediction=None) for name in ("fall", "gait")}

        def predict(name):
            self.events.append((name, "start"))
            self.clock += .01
            self.events.append((name, "finish"))
            return [], {"frame_total_ms": 10.0}

        self.detectors = {name: Mock(predict=Mock(side_effect=lambda _, n=name: predict(n)))
                          for name in self.backends}
        self.emit = Mock()

    def submit(self, timestamp, *, late=0):
        self.clock = timestamp + late
        self.scheduler.dispatch("latest", timestamp, 0, self.detectors, self.backends, 9, self.emit,
                                now=lambda: self.clock)

    def test_simultaneous_due_fall_finishes_first_and_both_share_the_frame(self):
        self.submit(0)
        self.assertEqual(self.events, [("fall", "start"), ("fall", "finish"), ("gait", "start"), ("gait", "finish")])
        self.detectors["fall"].predict.assert_called_once_with("latest")
        self.detectors["gait"].predict.assert_called_once_with("latest")
        self.assertGreaterEqual(self.emit.call_args_list[1].args[2], self.emit.call_args_list[0].args[3])
        self.submit(.2)
        self.submit(.335)
        self.assertEqual(self.detectors["fall"].predict.call_count, 2)
        self.assertEqual(self.detectors["gait"].predict.call_count, 2)

    def test_gait_yields_while_fall_deadline_is_near_and_old_slots_are_not_drained(self):
        self.submit(0)
        self.submit(.199)
        self.submit(.380)
        self.assertEqual(self.scheduler.states["gait"].busy_skips, 1)
        self.submit(1.005)
        self.assertGreater(self.scheduler.states["fall"].missed_slots, 0)
        self.assertEqual(self.detectors["fall"].predict.call_count, 3)
        self.submit(1.2, late=.2)
        self.assertEqual(self.scheduler.states["fall"].stale_skips, 1)

    def test_pause_replay_and_independent_freshness(self):
        self.submit(0)
        self.submit(.2)
        self.assertIsNotNone(self.scheduler.states["fall"].prediction.age(.4, .405, 5))
        self.assertIsNone(self.scheduler.states["gait"].prediction.age(.6, .61, 3))
        self.scheduler.toggle_pause(.4)
        self.submit(.5)
        self.assertEqual(self.detectors["fall"].predict.call_count, 2)
        self.assertTrue(all(s.prediction is None for s in self.scheduler.states.values()))
        self.scheduler.toggle_pause(.7)
        self.submit(.71)
        self.scheduler.replay()
        self.submit(0)
        self.assertEqual(self.detectors["fall"].predict.call_count, 4)

    def test_thermal_throttles_gait_more_and_does_not_reset_on_replay(self):
        temperature = 76
        monitor = cli.runtime.RunMonitor(io.StringIO(), FallConfig(), self.scheduler,
                                         read=lambda: {"gpu_temperature_c": temperature})
        self.assertEqual(monitor.sample("during"), "throttle")
        self.scheduler.replay()
        self.assertEqual(self.scheduler.rate, 2.5)
        self.assertEqual(self.scheduler.states["gait"].sampler.rate, .75)
        temperature = 80
        self.assertEqual(monitor.sample("during"), "stop")
        self.assertTrue(monitor.stopped)

    def test_failed_fall_does_not_dispatch_gait_or_leave_a_valid_fall_prediction(self):
        self.detectors["fall"].predict.side_effect = RuntimeError("kernel")
        with self.assertRaisesRegex(RuntimeError, "Inferensi FALL gagal"):
            self.submit(0)
        self.detectors["gait"].predict.assert_not_called()
        self.assertIsNone(self.scheduler.states["fall"].prediction)


class SessionTest(unittest.TestCase):
    def setUp(self):
        self.args = cli.parse_args(["--webcam", "0", "--preview"])
        self.frame = SimpleNamespace(shape=(120, 160, 3), size=1)
        self.camera = MagicMock()
        self.camera.__enter__.return_value.latest.return_value = WebcamFrame(1, 0, self.frame)
        self.fall = Mock(model_sha256="fall", initialization_ms=5)
        self.gait = Mock(model_sha256="gait", initialization_ms=6)
        for model in (self.fall, self.gait):
            model.memory.return_value = {}
        self.cv2 = Mock()

    def run_session(self, *, temp=54, initialization_failure=None, inference_failure=None):
        with (tempfile.TemporaryDirectory() as directory,
              patch.object(cli, "WebcamCapture", return_value=self.camera) as camera,
              patch.object(cli, "YoloFallBackend", return_value=self.fall) as fall,
              patch.object(cli, "YoloGaitBackend", return_value=self.gait, side_effect=initialization_failure) as gait,
              patch.object(cli.runtime, "warmup_cuda", return_value=True),
              patch.object(cli, "run_frames", side_effect=inference_failure) as frames):
            summary = {}
            cli.run_session(self.cv2, self.args, Path(directory), None, summary,
                            read=lambda: {"gpu_temperature_c": temp})
        return summary, camera, fall, gait, frames

    def test_hot_preflight_does_not_initialize_or_open_camera(self):
        summary, camera, fall, gait, frames = self.run_session(temp=76)
        self.assertEqual(summary["stop_reason"], "initial_temperature_throttle")
        for operation in (camera, fall, gait, frames):
            operation.assert_not_called()

    def test_second_checkpoint_failure_closes_first_without_enabling_camera(self):
        with self.assertRaises(ModelBlocked):
            self.run_session(initialization_failure=ModelBlocked("synthetic failure"))
        self.fall.close.assert_called_once()
        self.camera.__enter__.assert_not_called()

    def test_runtime_failure_closes_one_camera_and_both_models(self):
        with self.assertRaisesRegex(RuntimeError, "pipeline"):
            self.run_session(inference_failure=RuntimeError("pipeline"))
        self.camera.__enter__.assert_called_once()
        self.camera.__exit__.assert_called_once()
        self.fall.close.assert_called_once()
        self.gait.close.assert_called_once()

    def test_webcam_default_and_single_shared_capture(self):
        summary, camera, fall, gait, frames = self.run_session()
        camera.assert_called_once()
        self.assertEqual(camera.call_args.args[1], 0)
        self.assertFalse(self.args.save_video)
        self.assertFalse(self.args.save_jsonl)
        self.assertEqual(fall.call_args.args[2], gait.call_args.args[2])
        self.assertEqual(summary["cleanup"], "released")
        frames.assert_called_once()


class CombinedFrameLoopTest(unittest.TestCase):
    def test_file_replay_and_pause_keep_models_and_write_only_first_pass(self):
        args = cli.parse_args(["--source", "test.mp4", "--preview", "--save-video"])
        frame = SimpleNamespace(shape=(120, 160, 3), size=1)
        camera = Mock()
        capture = Mock()
        capture.get.side_effect = lambda key: 30 if key == camera.CAP_PROP_FPS else 0
        capture.grab.return_value = True
        capture.retrieve.return_value = (True, frame)
        scheduler = cli.SequentialScheduler(5, 3)
        detectors = {name: Mock(predict=Mock(return_value=([], {"frame_total_ms": 1})))
                     for name in scheduler.states}
        backends = {name: Mock(last_prediction=None) for name in detectors}
        monitor = SimpleNamespace(next_at=1000, stopped=False, latest=50, limit=5)
        window = MagicMock()
        window.__enter__.return_value.poll.side_effect = ["pause", "pause", "replay", "closed"]
        tick = 100.0

        def now():
            nonlocal tick
            tick += .01
            return tick

        with (tempfile.TemporaryDirectory() as directory, ExitStack() as stack,
              patch.object(cli, "perf_counter", side_effect=now), patch.object(cli, "sleep"),
              patch.object(cli, "PreviewWindow", return_value=window),
              patch.object(cli, "draw_combined", return_value=frame),
              patch.object(cli.runtime, "video_writer", return_value=Mock()) as writer):
            summary = {}
            cli.run_frames(camera, args, Path(directory), capture, None, scheduler, detectors, backends, monitor, summary, stack)
        self.assertEqual(summary["stop_reason"], "preview_closed")
        self.assertEqual(summary["replay_count"], 1)
        self.assertGreater(summary["annotated_frames"], 0)
        self.assertGreater(summary["captured_frames"], summary["annotated_frames"])
        capture.set.assert_called_once_with(camera.CAP_PROP_POS_FRAMES, 0)
        writer.assert_called_once()
        window.__exit__.assert_called_once()

    def test_latest_frame_index_jumps_without_replaying_intermediate_frames(self):
        args = cli.parse_args(["--webcam", "--preview"])
        frame = SimpleNamespace(shape=(120, 160, 3), size=1)
        source = Mock(reported_fps=30)
        source.latest.side_effect = [WebcamFrame(2, 100.04, frame), WebcamFrame(5, 100.20, frame)]
        scheduler = cli.SequentialScheduler(5, 3)
        detectors = {name: Mock(predict=Mock(return_value=([], {"frame_total_ms": 1}))) for name in scheduler.states}
        backends = {name: Mock(last_prediction=None) for name in detectors}
        window = MagicMock()
        window.__enter__.return_value.poll.side_effect = [None, "closed"]
        monitor = SimpleNamespace(next_at=1000, stopped=False, latest=50, limit=5)
        tick = 100

        def now():
            nonlocal tick
            tick += .02
            return tick

        with (tempfile.TemporaryDirectory() as directory, ExitStack() as stack,
              patch.object(cli, "perf_counter", side_effect=now),
              patch.object(cli, "PreviewWindow", return_value=window),
              patch.object(cli, "draw_combined", return_value=frame),
              patch.object(cli.runtime, "video_writer") as writer):
            summary = {}
            cli.run_frames(Mock(), args, Path(directory), None, source, scheduler, detectors, backends, monitor, summary, stack)
            self.assertFalse(list(Path(directory).glob("*.jsonl")))
        self.assertEqual(summary["captured_frames"], 2)
        self.assertEqual(summary["overwritten_frames"], 3)
        writer.assert_not_called()


@unittest.skipUnless(cv2 is not None, "Perlu OpenCV dan NumPy untuk tes overlay CPU.")
class OverlayTest(unittest.TestCase):
    def test_gait_mask_expiry_independent_of_fall_and_mask_flag(self):
        args = cli.parse_args(["--webcam"])
        scheduler = cli.SequentialScheduler(5, 2)
        frame = np.zeros((164, 200, 3), dtype=np.uint8)
        mask = np.zeros(frame.shape[:2], dtype=bool)
        mask[95:104, 95:104] = True
        scheduler.states["gait"].prediction = PredictionOverlay(0, 0, [
            {"mask": mask, "mask_available": True, "class_id": 0, "class_name": "Assistive",
             "bbox_xyxy": (90, 90, 110, 110), "confidence": .8},
        ], 2)
        scheduler.states["fall"].prediction = PredictionOverlay(0, 0, [
            {"class_id": 0, "class_name": "Fall Detected", "bbox_xyxy": (20, 90, 50, 110), "confidence": .8},
        ], 1)
        annotated = cli.draw_combined(cv2, frame, scheduler, .4, .4, .4, 30, 54, args)
        self.assertFalse(annotated[90, 20].any())
        self.assertTrue(annotated[100, 100].any())
        args.no_mask_overlay = True
        boxes = cli.draw_combined(cv2, frame, scheduler, .4, .4, .4, 30, 54, args)
        self.assertFalse(boxes[100, 100].any())
        self.assertTrue(boxes[90, 90].any())


class EvaluationTest(unittest.TestCase):
    def test_grid_has_no_duplicates_and_threshold_distinguishes_adl_and_transition(self):
        rows = [{"source_timestamp_s": t, "forward": {"max_class_scores": [.6, 0]},
                 "detections": [{"class_name": "Fall Detected", "confidence": .6}]} for t in (0, .4, 3.4)]
        selection, slots = evaluation.approximate_grid(rows, 4, 5, 8)
        self.assertEqual(len(selection), 3)
        self.assertEqual(slots, 20)
        fall = evaluation.measurements(rows, .5, "fall-01", "fall")
        adl = evaluation.measurements(rows, .5, "adl-01", "fall")
        self.assertEqual(fall["fall_false_positive_timestamps_s"], [0, .4])
        self.assertEqual(adl["fall_false_positive_timestamps_s"], [0, .4, 3.4])
        self.assertEqual(evaluation.measurements(rows, .7, "fall-01", "fall")["transition_missed_timestamps_s"], [3.4])
