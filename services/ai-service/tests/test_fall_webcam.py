import json
import tempfile
import unittest
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, call, patch

from scripts import run_fall_inference as cli
from silansia_ai.detectors.fall_webcam import WebcamCapture, WebcamError, WebcamFrame


def frame(width=640, height=480):
    return SimpleNamespace(ndim=3, shape=(height, width, 3), size=width * height * 3,
                           dtype=SimpleNamespace(name="uint8"))


class CameraCaptureTest(unittest.TestCase):
    def setUp(self):
        self.cv2 = Mock(error=RuntimeError, CAP_ANY=0, CAP_DSHOW=700, CAP_MSMF=1400,
                        CAP_PROP_FRAME_WIDTH=3, CAP_PROP_FRAME_HEIGHT=4, CAP_PROP_FPS=5)
        self.capture = self.cv2.VideoCapture.return_value
        self.capture.get.return_value = 24
        self.capture.getBackendName.return_value = "DSHOW"
        self.camera = WebcamCapture(self.cv2, 1, 640, 480, 30, "dshow")

    def test_capture_owns_open_and_release_and_keeps_only_latest_frame(self):
        pictures = (frame(), frame(width=320, height=240))
        received = Event()
        stop_reads = Event()
        reads = iter((True, picture) for picture in pictures)

        def read():
            sample = next(reads, None)
            if sample is not None:
                return sample
            received.set()
            stop_reads.wait(timeout=1)
            return False, None

        self.capture.set.return_value = False
        self.capture.read.side_effect = read
        with self.camera as camera:
            try:
                self.assertTrue(received.wait(timeout=1))
                latest = camera.latest()
                self.assertIs(latest.image, pictures[1])
                self.assertEqual(latest.number, 2)
                self.assertEqual(camera.reported_fps, 24)
                self.assertEqual(camera.active_backend, "DSHOW")
            finally:
                stop_reads.set()
        self.cv2.VideoCapture.assert_called_once_with(1, 700)
        self.assertEqual(self.capture.set.call_args_list, [call(3, 640), call(4, 480), call(5, 30)])
        self.capture.release.assert_called_once()

    def test_camera_unavailable_includes_permission_and_busy_guidance(self):
        self.capture.isOpened.return_value = False
        self.camera._capture()
        with self.assertRaises(WebcamError) as failure:
            self.camera.latest()
        self.assertEqual(failure.exception.code, "webcam_unavailable")
        self.assertIn("izin kamera", str(failure.exception))
        self.assertIn("aplikasi lain", str(failure.exception))
        self.capture.read.assert_not_called()
        self.capture.release.assert_called_once()

    def test_invalid_frame_fails_and_releases(self):
        self.capture.read.return_value = True, None
        self.camera._capture()
        with self.assertRaises(WebcamError) as failure:
            self.camera.latest()
        self.assertEqual(failure.exception.code, "webcam_invalid_frame")
        self.capture.release.assert_called_once()

    def test_disconnect_has_a_bounded_number_of_failed_reads(self):
        self.capture.read.side_effect = [(True, frame()), *[(False, None)] * 3]
        self.camera._capture()
        with self.assertRaises(WebcamError) as failure:
            self.camera.latest()
        self.assertEqual(failure.exception.code, "webcam_frame_read_failed")
        self.assertEqual(self.capture.read.call_count, 4)
        self.capture.release.assert_called_once()

    def test_msmf_passes_an_explicit_backend(self):
        self.capture.isOpened.return_value = False
        WebcamCapture(self.cv2, 0, 640, 480, 30, "msmf")._capture()
        self.cv2.VideoCapture.assert_called_once_with(0, 1400)

    def test_cleanup_timeout_does_not_release_capture_from_the_main_thread(self):
        with patch.object(self.camera, "_thread", Mock()) as worker:
            worker.is_alive.return_value = True
            with self.assertRaises(WebcamError) as failure:
                self.camera.__exit__()
        self.assertEqual(failure.exception.code, "webcam_cleanup_timeout")
        self.assertTrue(self.camera._stop.is_set())
        self.capture.release.assert_not_called()


class WebcamCliTest(unittest.TestCase):
    def test_default_camera_and_privacy(self):
        args, config = cli.parse_args(["--webcam"])
        self.assertEqual(args.webcam, 0)
        self.assertEqual(args.camera, {"width": 640, "height": 480, "fps": 30, "backend": "auto"})
        self.assertEqual(args.max_duration, 30)
        self.assertEqual((config.device, config.precision, config.imgsz, config.target_fps), ("cuda:0", "fp16", 640, 5))
        self.assertFalse(args.save_video)
        self.assertFalse(args.save_jsonl)
        args, config = cli.parse_args(["--webcam", "1", "--profile", "eco", "--max-duration", "60"])
        self.assertEqual(args.webcam, 1)
        self.assertEqual(args.max_duration, 60)
        self.assertEqual((config.imgsz, config.target_fps), (416, 3))

    def test_invalid_webcam_options(self):
        cases = (
            ["--webcam", "-1"], ["--webcam", "2147483648"],
            ["--webcam", "x"], ["--webcam", "0", "--source", "test.mp4"],
            ["--webcam", "0", "--synthetic"], ["--webcam", "--synthetic-input"],
            ["--webcam", "--single-frame"], ["--webcam", "--mode", "offline"],
            ["--webcam", "--profile", "performance"],
            ["--webcam", "--camera-width", "0"], ["--webcam", "--camera-height", "1081"],
            ["--webcam", "--camera-fps", "61"], ["--webcam", "--camera-backend", "ffmpeg"],
            ["--webcam", "--max-duration", "61"], ["--webcam", "--max-duration", "nan"],
            ["--source", "test.mp4", "--camera-fps", "30"],
            ["--source", "test.mp4", "--max-duration", "11"],
        )
        with patch("sys.stderr"):
            for arguments in cases:
                with self.subTest(arguments=arguments), self.assertRaises(SystemExit) as failure:
                    cli.parse_args(arguments)
                self.assertEqual(failure.exception.code, 2)


class WebcamRunTest(unittest.TestCase):
    def setUp(self):
        self.backend = Mock(model_sha256="test-model", initialization_ms=1, last_prediction=None)
        self.backend.memory.return_value = {}
        self.factory = Mock(return_value=self.backend)
        self.camera = Mock(active_backend="DSHOW", reported_fps=24)
        self.camera_factory = MagicMock()
        context = self.camera_factory.return_value
        context.__enter__.return_value = self.camera
        context.__exit__.return_value = False
        self.window = Mock()
        self.window_context = MagicMock()
        self.window_context.__enter__.return_value = self.window
        self.writer = Mock()
        self.writer.isOpened.return_value = True
        self.detector = Mock()
        self.detector.predict.return_value = ([], {"frame_total_ms": 2.0})
        self.detector_context = MagicMock()
        self.detector_context.__enter__.return_value = self.detector
        self.cv2 = Mock()
        self.cv2.VideoWriter.return_value = self.writer
        self.summary = {"backend": "test", "processed_frames": 0, "skipped_frames": 0,
                        "stop_reason": "initializing"}
        self.clock = 100.0
        self.temperature = 49
        self.picture = frame(width=320, height=240)

    def sleep(self, seconds):
        self.clock += seconds

    def capture(self, number, advance=0.05, delay=0):
        self.clock += advance
        return WebcamFrame(number, self.clock - delay, self.picture)

    def run_pipeline(self, directory, options):
        args, config = cli.parse_args(["--webcam", *options])
        with (patch.object(cli, "perf_counter", side_effect=lambda: self.clock),
              patch.object(cli, "sleep", side_effect=self.sleep),
              patch.object(cli, "WebcamCapture", self.camera_factory),
              patch.object(cli, "PreviewWindow", return_value=self.window_context),
              patch.object(cli, "FallDetector", return_value=self.detector_context),
              patch.object(cli, "draw_overlay", return_value=self.picture) as overlay,
              patch.object(cli, "video_writer", wraps=cli.video_writer) as writer):
            cli.run_webcam(self.cv2, directory, config, args, self.summary, self.factory,
                           read=lambda: {"gpu_temperature_c": self.temperature})
        return overlay, writer

    def test_latest_frame_is_sampled_and_no_video_or_predictions_are_saved(self):
        numbers = iter([1, 2, 5, 6, 7, 8, 9, 10, 11])
        self.camera.latest.side_effect = lambda: self.capture(next(numbers), advance=0.07)
        with tempfile.TemporaryDirectory() as tmp:
            overlay, writer = self.run_pipeline(Path(tmp), ["--max-duration", "0.49"])
            self.assertFalse((Path(tmp) / "predictions.jsonl").exists())
            self.assertFalse((Path(tmp) / "annotated.mp4").exists())
        self.assertEqual(self.summary["stop_reason"], "wall_duration_limit")
        self.assertEqual(self.summary["camera_resolution"], [320, 240])
        self.assertEqual(self.summary["camera_reported_fps"], 24)
        self.assertEqual(self.summary["camera_overwritten_frames"], 2)
        self.assertEqual(self.summary["processed_frames"], 2)
        self.assertEqual(self.detector.predict.call_count, 3)  # One warm-up, two live predictions.
        self.backend.warmup_nms.assert_called_once()
        self.factory.assert_called_once()
        overlay.assert_not_called()
        writer.assert_not_called()
        self.camera_factory.return_value.__exit__.assert_called_once()

    def test_pause_resume_uses_fresh_frame_and_window_closure_cleans_up(self):
        samples = iter([(1, 0.05, 0), (2, 0.05, 0), (3, 0.1, 0), (4, 0.25, 0),
                        (5, 0.25, 0), (6, 0.02, 0.1), (7, 0.25, 0)])
        self.camera.latest.side_effect = lambda: self.capture(*next(samples))
        self.window.poll.side_effect = ["pause", None, "replay", "pause", None, "closed"]
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp)
            overlay, writer = self.run_pipeline(report, ["--preview", "--save-jsonl"])
            rows = [json.loads(line) for line in (report / "predictions.jsonl").read_text().splitlines()]
        self.assertEqual(self.summary["stop_reason"], "preview_closed")
        self.assertEqual([row["frame_index"] for row in rows], [1, 6])
        self.assertTrue(all(row["input_type"] == "local_webcam" for row in rows))
        self.assertTrue(all(event.args[2] is None for event in overlay.call_args_list if event.args[9]))
        prediction = overlay.call_args_list[-1].args[2]
        self.assertIsNone(prediction.age(prediction.source_timestamp, prediction.observed_at + 0.5, 5))
        self.window.show.assert_called()
        writer.assert_not_called()
        self.camera_factory.return_value.__exit__.assert_called_once()
        self.window_context.__exit__.assert_called_once()
        self.detector_context.__exit__.assert_called_once()

    def test_explicit_save_video_uses_the_negotiated_frame_size(self):
        numbers = iter(range(1, 10))
        self.camera.latest.side_effect = lambda: self.capture(next(numbers))
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            _, writer = self.run_pipeline(directory, ["--save-video", "--max-duration", "0.24"])
        self.assertEqual(writer.call_args.args[1:4], (directory / "annotated.mp4", 15, (320, 240)))
        self.assertEqual(self.summary["annotated_frames"], self.writer.write.call_count)
        self.assertGreater(self.writer.write.call_count, 0)
        self.writer.release.assert_called_once()

    def test_hot_preflight_never_opens_camera(self):
        self.temperature = 80
        with tempfile.TemporaryDirectory() as tmp:
            self.run_pipeline(Path(tmp), [])
        self.assertEqual(self.summary["stop_reason"], "temperature_limit")
        self.camera_factory.assert_not_called()
        self.factory.assert_not_called()

    def test_thermal_stop_during_capture_releases_camera(self):
        def heat():
            self.temperature = 80
            return self.capture(2, advance=5.1)

        samples = iter((lambda: self.capture(1), heat))
        self.camera.latest.side_effect = lambda: next(samples)()
        with tempfile.TemporaryDirectory() as tmp:
            self.run_pipeline(Path(tmp), [])
        self.assertEqual(self.summary["stop_reason"], "temperature_limit")
        self.camera_factory.return_value.__exit__.assert_called_once()

    def test_silent_camera_times_out_and_is_released(self):
        self.camera.latest.side_effect = lambda: None
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(WebcamError) as failure:
            self.run_pipeline(Path(tmp), [])
        self.assertEqual(failure.exception.code, "webcam_startup_timeout")
        self.camera_factory.return_value.__exit__.assert_called_once()

    def test_stalled_stream_times_out_and_is_released(self):
        samples = iter((lambda: self.capture(1), lambda: self.capture(1, advance=2.1, delay=2.1)))
        self.camera.latest.side_effect = lambda: next(samples)()
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(WebcamError) as failure:
            self.run_pipeline(Path(tmp), [])
        self.assertEqual(failure.exception.code, "webcam_frame_timeout")
        self.camera_factory.return_value.__exit__.assert_called_once()
