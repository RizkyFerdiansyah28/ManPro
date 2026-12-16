import json
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from scripts import run_fall_inference as cli
from silansia_ai.detectors.fall_preview import PlaybackClock, PredictionOverlay, PreviewWindow


class PreviewStateTest(unittest.TestCase):
    def test_pause_resume_and_replay(self):
        clock = PlaybackClock(10)
        clock.toggle_pause(11)
        self.assertTrue(clock.waiting)
        self.assertEqual(clock.elapsed(15), 1)
        clock.toggle_pause(15)
        self.assertEqual(clock.elapsed(16), 2)
        clock.finish(17)
        self.assertEqual(clock.idle(25), 8)
        clock.toggle_pause(25)
        self.assertEqual(clock.elapsed(25), 3)
        clock.replay(25)
        self.assertFalse(clock.waiting)
        self.assertEqual(clock.elapsed(25.25), 0.25)

    def test_prediction_expires_on_source_clock_or_wall_clock(self):
        prediction = PredictionOverlay(1, 11, [], 4)
        self.assertAlmostEqual(prediction.age(1.1, 11.15, 5), 0.15)
        self.assertIsNone(prediction.age(1.5, 11.1, 5))
        self.assertIsNone(prediction.age(1.1, 11.5, 5))
        self.assertIsNone(prediction.age(0, 11.1, 5))

    def test_window_controls_and_title_bar_closure(self):
        cv2 = Mock(error=RuntimeError)
        cv2.waitKey.side_effect = [32, ord("R"), ord("Q"), 27, -1]
        cv2.getWindowProperty.side_effect = [1, 1, 1, 1, 0]
        cv2.destroyWindow.side_effect = RuntimeError("already closed")
        with PreviewWindow(cv2) as window:
            self.assertEqual([window.poll(1) for _ in range(5)], ["pause", "replay", "quit", "quit", "closed"])
        cv2.destroyWindow.assert_called_once()

    def test_pause_does_not_read_frames_and_replay_does_not_reload(self):
        args, config = cli.parse_args(["--synthetic", "--preview", "--save-jsonl"])
        frame = SimpleNamespace(size=1, shape=(120, 160, 3))
        cv2 = Mock(CAP_PROP_FPS=1, CAP_PROP_POS_MSEC=2, CAP_PROP_POS_FRAMES=3)
        capture = cv2.VideoCapture.return_value
        capture.get.side_effect = lambda key: {1: 30, 2: 0}[key]
        capture.retrieve.return_value = (True, frame)
        detector = Mock()
        detector.predict.return_value = ([], {"frame_total_ms": 2.0})
        window = Mock()
        window.poll.side_effect = ["pause", None, "pause", "replay", "closed"]
        summary = {"processed_frames": 0, "skipped_frames": 0}
        with tempfile.TemporaryDirectory() as tmp, patch.object(
                cli, "PreviewWindow", return_value=nullcontext(window)), patch.object(cli, "draw_overlay", return_value=frame):
            cli.run_video(cv2, Path("sample.mp4"), Path(tmp), config, args, detector, summary,
                          read=lambda: {"gpu_temperature_c": 49})
            rows = [json.loads(line) for line in (Path(tmp) / "predictions.jsonl").read_text().splitlines()]
        self.assertEqual(summary["stop_reason"], "preview_closed")
        self.assertEqual([row["playback_pass"] for row in rows], [1, 2])
        self.assertEqual([row["source_timestamp_s"] for row in rows], [0, 0])
        self.assertEqual(capture.grab.call_count, 2)
        self.assertEqual(cv2.VideoCapture.call_count, 1)
        capture.release.assert_called_once()
        self.assertEqual(detector.predict.call_count, 2)

    def test_hot_preflight_does_not_create_preview(self):
        args, config = cli.parse_args(["--synthetic", "--preview"])
        summary = {"processed_frames": 0, "skipped_frames": 0}
        with tempfile.TemporaryDirectory() as tmp, patch.object(cli, "PreviewWindow") as window:
            cli.run_video(Mock(), Path("sample.mp4"), Path(tmp), config, args, Mock(), summary,
                          read=lambda: {"gpu_temperature_c": 80})
        self.assertEqual(summary["stop_reason"], "temperature_limit")
        window.assert_not_called()
