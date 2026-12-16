import io
import json
import tempfile
import unittest
from contextlib import contextmanager, redirect_stderr
from hashlib import sha256
from pathlib import Path
from pickle import UnpicklingError
from types import SimpleNamespace
from unittest.mock import Mock, patch

from scripts import run_fall_inference as cli
from silansia_ai.detectors import fall_detector as fall
from silansia_ai.detectors import yolo_fall_backend as yolo


class FallDetectorTest(unittest.TestCase):
    def test_profiles_overrides_and_cpu_precision(self):
        self.assertEqual(fall.FallConfig.from_profile("balanced"), fall.FallConfig())
        eco = fall.FallConfig.from_profile("eco", device="cpu", confidence=0.6)
        self.assertEqual((eco.imgsz, eco.target_fps, eco.precision, eco.confidence), (416, 3, "fp32", 0.6))
        self.assertEqual(fall.FallConfig.from_profile("performance").target_fps, 10)

    def test_rejects_invalid_configuration(self):
        for kwargs in (
            {"device": "mps"}, {"device": "cpu"}, {"imgsz": 641}, {"confidence": float("nan")},
            {"iou": 1.1}, {"target_fps": float("inf")}, {"max_duration": 16},
        ):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                fall.FallConfig(**kwargs)

    def test_empty_detection_remains_empty(self):
        transform = fall.FrameTransform(100, 60, 2, 2, 0, 40)
        self.assertEqual(fall.normalize([], transform, 0.5), [])

    def test_maps_box_to_source_and_uses_canonical_labels(self):
        transform = fall.FrameTransform(100, 60, 2, 2, 0, 40)
        detections = fall.normalize([(10, 20, 150, 130, 0.5, 1), (10, 40, 20, 50, 0.2, 0)], transform, 0.5)
        self.assertEqual(detections, [{"class_id": 1, "class_name": "NoFall Detected",
                                       "confidence": 0.5, "bbox_xyxy": (5, 0, 75, 45)}])

    def test_invalid_detector_output_is_rejected(self):
        transform = fall.FrameTransform(160, 120, 1, 1, 0, 0)
        for row in (
            (0, 0, 20, 20, float("nan"), 0), (0, 0, 20, 20, 1.1, 0),
            (0, 0, 20, 20, 0.7, 2), (0, 0, 20, 20, 0.7, 0.5), (20, 1, 10, 20, 0.7, 0),
            (0, 0, 20, -1, 0.7, 0), (0, 0, 20, 20, 0.7),
        ):
            with self.subTest(row=row), self.assertRaises(ValueError):
                fall.normalize([row], transform, 0.5)

    def test_detector_closes_backend_on_error(self):
        backend = Mock()
        backend.predict.side_effect = RuntimeError("backend")
        with patch.object(fall, "preprocess", return_value=(None, None)):
            with self.assertRaisesRegex(RuntimeError, "backend"), fall.FallDetector(fall.FallConfig(), backend) as detector:
                detector.predict(None)
        backend.close.assert_called_once()

    def test_matching_checksum_is_not_model_admission(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "checkpoint.pt.zip"
            content = b"fixture"
            path.write_bytes(content)
            with patch.object(fall, "FALL_BYTES", len(content)):
                with self.assertRaisesRegex(fall.ModelBlocked, "tidak cocok"):
                    fall.read_pinned_checkpoint(path)
                with patch.object(fall, "FALL_CHECKSUM", sha256(content).hexdigest()):
                    self.assertEqual(fall.read_pinned_checkpoint(path), content)
                    path.write_bytes(content + b"x")
                    with self.assertRaisesRegex(fall.ModelBlocked, "Ukuran"):
                        fall.read_pinned_checkpoint(path)


class RestrictedAdmissionTest(unittest.TestCase):
    class ReviewedSymbol:
        pass

    def fake_torch(self, needed):
        active = set()

        @contextmanager
        def safe_globals(symbols):
            active.update(symbols)
            try:
                yield
            finally:
                active.difference_update(symbols)

        serialization = SimpleNamespace(
            get_safe_globals=lambda: list(active),
            get_unsafe_globals_in_checkpoint=lambda _stream: needed,
            safe_globals=safe_globals,
        )
        return SimpleNamespace(serialization=serialization, load=Mock()), active

    def test_restricted_load_opens_only_reviewed_scope_and_restores_it(self):
        review = self.ReviewedSymbol
        torch, active = self.fake_torch([yolo.qualified_name(review)])

        def load(stream, **kwargs):
            self.assertEqual(stream.read(), b"pinned")
            self.assertEqual(kwargs, {"map_location": "cpu", "weights_only": True})
            self.assertEqual(active, {review})
            return {"model": None}

        torch.load.side_effect = load
        self.assertEqual(yolo.restricted_load(torch, b"pinned", [review]), {"model": None})
        self.assertFalse(active)

    def test_symbol_mismatch_or_extra_registry_stops_before_load(self):
        torch, active = self.fake_torch(["unexpected.Symbol"])
        with self.assertRaisesRegex(fall.ModelBlocked, "Daftar simbol"):
            yolo.restricted_load(torch, b"x", [self.ReviewedSymbol])
        active.add(self.ReviewedSymbol)
        with self.assertRaisesRegex(fall.ModelBlocked, "Registry awal"):
            yolo.restricted_load(torch, b"x", [self.ReviewedSymbol])
        torch.load.assert_not_called()

    def test_restricted_error_cleans_scope_without_using_fallback(self):
        review = self.ReviewedSymbol
        torch, active = self.fake_torch([yolo.qualified_name(review)])
        torch.load.side_effect = UnpicklingError("rejected")
        with self.assertRaisesRegex(fall.ModelBlocked, "pemuatan terbatas"):
            yolo.restricted_load(torch, b"x", [review])
        self.assertFalse(active)
        self.assertEqual(torch.load.call_count, 1)


class VideoTest(unittest.TestCase):
    def test_sampling_works_at_non_integer_source_fps(self):
        sampler = cli.FrameSampler(5)
        selected = [index for index in range(60) if sampler.select(index / 29.97)]
        self.assertEqual(len(selected), 10)
        self.assertEqual(selected, list(range(0, 60, 6)))

    def test_source_timestamp_fallback(self):
        self.assertEqual(cli.timestamp_for(1, 25, 0, 0), 0.04)
        self.assertAlmostEqual(cli.timestamp_for(2, 25, 0, 0.07), 0.11)
        self.assertEqual(cli.timestamp_for(3, 25, 150, 0.11), 0.15)

    def test_thermal_thresholds_and_throttle(self):
        for temperature, action in (
            (None, "unavailable"), (69.9, "normal"), (70, "monitor"),
            (74.9, "monitor"), (75, "throttle"), (79.9, "throttle"), (80, "stop"),
        ):
            self.assertEqual(cli.thermal_action(temperature), action)
        config = fall.FallConfig()
        sampler = cli.FrameSampler(config.target_fps)
        sampler.select(0.4)
        data = iter([75, None, 80])
        stream = io.StringIO()
        monitor = cli.RunMonitor(stream, config, sampler, lambda: {"gpu_temperature_c": next(data)})
        monitor.sample("before", 0.4)
        self.assertEqual(sampler.rate, 2.5)
        self.assertFalse(sampler.select(0.6))
        self.assertTrue(sampler.select(0.8))
        monitor.sample("during")
        self.assertEqual(monitor.limit, 5)
        monitor.sample("during")
        self.assertTrue(monitor.stopped)
        self.assertEqual(monitor.maximum, 80)
        self.assertEqual([json.loads(row)["thermal_action"] for row in stream.getvalue().splitlines()],
                         ["throttle", "unavailable", "stop"])

    def test_blocks_invalid_paths_and_cli_arguments(self):
        with self.assertRaises(ValueError):
            cli.local_path(cli.OUTPUTS / ".." / "escape", cli.OUTPUTS)
        self.assertEqual(cli.local_path(cli.OUTPUTS / "review", cli.OUTPUTS), cli.OUTPUTS / "review")
        for arguments in ([], ["--synthetic", "--weights", "fake.pt"], ["--synthetic", "--device", "cuda:0"],
                          ["--synthetic", "--precision", "fp16"], ["--synthetic", "--max-duration", "inf"]):
            with self.subTest(arguments=arguments), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                cli.parse_args(arguments)

    def test_hot_preflight_does_not_open_video(self):
        cv2 = Mock()
        summary = {"processed_frames": 0, "skipped_frames": 0}
        args, config = cli.parse_args(["--synthetic"])
        with tempfile.TemporaryDirectory() as tmp:
            cli.run_video(cv2, Path("sample.mp4"), Path(tmp), config, args, Mock(), summary,
                          read=lambda: {"gpu_temperature_c": 80})
        cv2.VideoCapture.assert_not_called()
        self.assertEqual(summary["stop_reason"], "temperature_limit")

    def test_cuda_throttle_temperature_defers_before_checkpoint_init(self):
        args, config = cli.parse_args(["--source", "sample.mp4", "--device", "cuda:0"])
        cv2 = Mock()
        factory = Mock()
        summary = {"processed_frames": 0, "skipped_frames": 0}
        with tempfile.TemporaryDirectory() as tmp:
            cli.run_video(cv2, Path("sample.mp4"), Path(tmp), config, args, None, summary,
                          read=lambda: {"gpu_temperature_c": 75}, start_backend=factory)
        cv2.VideoCapture.assert_not_called()
        factory.assert_not_called()
        self.assertEqual(summary["stop_reason"], "initial_temperature_throttle")

    def test_real_backend_initializes_once_and_marks_synthetic_input_without_marking_predictions_mock(self):
        args, config = cli.parse_args(["--source", "sample.mp4", "--synthetic-input", "--single-frame",
                                       "--device", "cpu", "--save-jsonl"])
        cv2 = Mock(CAP_PROP_FPS=1, CAP_PROP_POS_MSEC=2)
        capture = cv2.VideoCapture.return_value
        capture.get.side_effect = lambda key: {1: 30, 2: 0}[key]
        capture.retrieve.return_value = (True, SimpleNamespace(size=1))
        backend = Mock(model_sha256=fall.FALL_CHECKSUM, initialization_ms=25.0)
        backend.memory.return_value = {}
        backend.predict.return_value = []
        backend.last_prediction = {"forward_ms": 2.0, "nms_and_validation_ms": 0.5}
        factory = Mock(return_value=backend)
        summary = {"backend": yolo.BACKEND, "input_type": "synthetic_mp4", "processed_frames": 0, "skipped_frames": 0}
        with tempfile.TemporaryDirectory() as tmp, patch.object(
                fall, "preprocess", return_value=(None, fall.FrameTransform(100, 80, 1, 1, 0, 0))):
            cli.run_video(cv2, Path("sample.mp4"), Path(tmp), config, args, None, summary,
                          read=lambda: {"gpu_temperature_c": 49}, start_backend=factory)
            prediction = json.loads((Path(tmp) / "predictions.jsonl").read_text())
        self.assertEqual(summary["stop_reason"], "single_frame_complete")
        self.assertTrue(prediction["synthetic_input"])
        self.assertFalse(prediction["synthetic"])
        self.assertEqual(prediction["backend"], yolo.BACKEND)
        self.assertEqual(prediction["model_sha256"], fall.FALL_CHECKSUM)
        self.assertEqual(prediction["detections"], [])
        factory.assert_called_once()
        backend.close.assert_called_once()

    def test_cuda_video_warms_once_before_reset_and_measured_frame(self):
        args, config = cli.parse_args(["--source", "sample.mp4", "--device", "cuda:0", "--save-jsonl"])
        cv2 = Mock(CAP_PROP_FPS=1, CAP_PROP_POS_MSEC=2, CAP_PROP_POS_FRAMES=3)
        capture = cv2.VideoCapture.return_value
        capture.get.side_effect = lambda key: {1: 30, 2: 0}[key]
        frame = SimpleNamespace(size=1)
        capture.read.return_value = capture.retrieve.return_value = (True, frame)
        capture.grab.side_effect = (True, False)
        backend = Mock(model_sha256=fall.FALL_CHECKSUM, initialization_ms=5.0)
        backend.predict.return_value = []
        backend.last_prediction = {"forward_ms": 2.0, "nms_and_validation_ms": 0.5}
        backend.memory.return_value = {}
        summary = {"processed_frames": 0, "skipped_frames": 0}
        with tempfile.TemporaryDirectory() as tmp, patch.object(
                fall, "preprocess", return_value=(None, fall.FrameTransform(100, 80, 1, 1, 0, 0))):
            cli.run_video(cv2, Path("sample.mp4"), Path(tmp), config, args, None, summary,
                          read=lambda: {"gpu_temperature_c": 49}, start_backend=lambda: backend)
        self.assertEqual(summary["warmup_frames"], 1)
        self.assertEqual(summary["processed_frames"], 1)
        capture.set.assert_called_once_with(3, 0)
        self.assertEqual(
            [name for name, _, _ in backend.method_calls if name in {"warmup_nms", "predict", "reset_peak"}],
            ["warmup_nms", "predict", "reset_peak", "predict"],
        )

    def test_invalid_source_fps_releases_capture(self):
        cv2 = Mock()
        capture = cv2.VideoCapture.return_value
        capture.get.return_value = float("nan")
        summary = {"processed_frames": 0, "skipped_frames": 0}
        args, config = cli.parse_args(["--synthetic"])
        with tempfile.TemporaryDirectory() as tmp, self.assertRaisesRegex(RuntimeError, "FPS"):
            cli.run_video(cv2, Path("sample.mp4"), Path(tmp), config, args, Mock(), summary,
                          read=lambda: {"gpu_temperature_c": 49})
        capture.release.assert_called_once()

    def test_empty_frame_stops_and_releases_capture(self):
        cv2 = Mock()
        capture = cv2.VideoCapture.return_value
        capture.get.return_value = 30
        capture.retrieve.return_value = (False, None)
        args, config = cli.parse_args(["--synthetic", "--mode", "offline"])
        summary = {"processed_frames": 0, "skipped_frames": 0}
        with tempfile.TemporaryDirectory() as tmp, self.assertRaisesRegex(RuntimeError, "Frame"):
            cli.run_video(cv2, Path("sample.mp4"), Path(tmp), config, args, Mock(), summary,
                          read=lambda: {"gpu_temperature_c": 49})
        capture.release.assert_called_once()

    def test_writer_and_capture_release_on_interruption(self):
        cv2 = Mock(CAP_PROP_FPS=1, CAP_PROP_POS_MSEC=2)
        capture = cv2.VideoCapture.return_value
        capture.get.side_effect = lambda key: {1: 30, 2: 0}[key]
        frame = SimpleNamespace(size=10, shape=(120, 160, 3))
        capture.retrieve.return_value = (True, frame)
        detector = Mock()
        detector.predict.return_value = ([], {"frame_total_ms": 1.0})
        writer = cv2.VideoWriter.return_value
        writer.write.side_effect = KeyboardInterrupt
        args, config = cli.parse_args(["--synthetic", "--mode", "offline", "--save-video"])
        summary = {"processed_frames": 0, "skipped_frames": 0}
        with tempfile.TemporaryDirectory() as tmp, patch.object(cli, "draw_overlay", return_value=frame), self.assertRaises(KeyboardInterrupt):
            cli.run_video(cv2, Path("sample.mp4"), Path(tmp), config, args, detector, summary,
                          read=lambda: {"gpu_temperature_c": 49})
        writer.release.assert_called_once()
        capture.release.assert_called_once()
