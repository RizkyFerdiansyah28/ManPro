import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from scripts import run_fall_inference, run_gait_inference
from silansia_ai.detectors.fall_detector import FrameTransform, ModelBlocked
from silansia_ai.detectors.fall_preview import PredictionOverlay
from silansia_ai.detectors.gait_detector import LABELS, GaitConfig, read_gait_checkpoint
from silansia_ai.detectors.gait_preview import PALETTE, draw_gait_overlay
from silansia_ai.detectors.yolo_gait_backend import reconstruct_instances, restore_box, restore_mask, validate_gait_model, validate_output

try:
    import torch
except ImportError:  # The metadata CI runs without the Windows inference dependencies.
    torch = None

try:
    import cv2
    import numpy as np
except ImportError:
    cv2 = np = None


class AdmissionTest(unittest.TestCase):
    def test_checkpoint_bytes_must_match_pin(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "gait.pt.zip"
            path.write_bytes(b"unreviewed data")
            with self.assertRaisesRegex(ModelBlocked, "SHA-256"):
                read_gait_checkpoint(path)

    def test_model_metadata_and_hooks_are_verified(self):
        class Proto:
            cv1 = SimpleNamespace(conv=SimpleNamespace(out_channels=64))
            cv3 = SimpleNamespace(conv=SimpleNamespace(out_channels=32))

        class Segment:
            nc, nm, npr = 3, 32, 64
            stride = SimpleNamespace(tolist=lambda: [8, 16, 32])
            end2end = export = False
            proto = Proto()

        class SegmentationModel:
            names = dict(enumerate(LABELS))
            model = [Segment()]
            _forward_hooks = {}

            def parameters(self):
                return [SimpleNamespace(numel=lambda: 3_264_201)]

            def modules(self):
                return [self, *self.model]

        model = SegmentationModel()
        checkpoint = {"version": "8.4.142", "model": model, "train_args": {"task": "segment", "imgsz": 640}}
        admitted = validate_gait_model(checkpoint, SegmentationModel, Segment, Proto)
        self.assertIs(admitted, model)
        with patch.object(model, "names", {0: "Normal", 1: "Non Assistive", 2: "Assistive"}):
            with self.assertRaises(ModelBlocked):
                validate_gait_model(checkpoint, SegmentationModel, Segment, Proto)
        with patch.object(model, "_forward_hooks", {1: object()}):
            with self.assertRaises(ModelBlocked):
                validate_gait_model(checkpoint, SegmentationModel, Segment, Proto)


@unittest.skipUnless(torch is not None and np is not None, "Tes tensor CPU memerlukan dependency runtime yang terpin.")
class SegmentationTest(unittest.TestCase):
    def test_output_shape_scores_and_precision_are_validated(self):
        size = 128
        count = 16**2 + 8**2 + 4**2
        scores = torch.ones((1, 39, count))
        proto = torch.zeros((1, 32, 32, 32))
        _, _, maxima = validate_output(torch, ((scores, proto), {}), size, scores.device, scores.dtype)
        self.assertEqual(maxima, [1., 1., 1.])
        cases = [
            ((scores, proto.half()), {}),
            ((scores, proto[:, :31]), {}),
            ((scores, torch.full_like(proto, float("inf"))), {}),
            ((scores[:, :38], proto), {}),
            ((scores * 2, proto), {}),
            ((torch.zeros_like(scores), proto), {}),
            (scores, proto),
        ]
        for value in cases:
            with self.subTest(shape=type(value)), self.assertRaises(RuntimeError):
                validate_output(torch, value, size, scores.device, scores.dtype)

    def test_exact_letterbox_crop_and_source_box(self):
        transform = FrameTransform(8, 4, 2., 2., 0, 4)
        self.assertEqual(restore_box((4, 6, 12, 10), transform), (2., 1., 6., 3.))
        proto = torch.ones((4, 4))
        proto[[0, 3]] = -1
        mask = restore_mask(torch, proto, transform, 16, (2, 1, 6, 3))
        expected = np.zeros((4, 8), dtype=bool)
        expected[1:3, 2:6] = True
        np.testing.assert_array_equal(mask, expected)
        portrait = FrameTransform(4, 8, 2., 2., 4, 0)
        mask = restore_mask(torch, proto.T, portrait, 16, (1, 2, 3, 6))
        np.testing.assert_array_equal(mask, expected.T)

    def test_empty_detections_skip_mask_and_rows_keep_raw_label(self):
        transform = FrameTransform(8, 4, 2., 2., 0, 4)
        proto = torch.ones((32, 4, 4))
        self.assertEqual(reconstruct_instances(torch, torch.empty((0, 38)), proto, transform, 16, 0.5), [])
        rows = torch.tensor([
            [4, 6, 12, 10, .9, 1, 1, *[0] * 31],
            [0, 0, 4, 3, .8, 0, 1, *[0] * 31],  # Padding only.
            [4, 6, 12, 10, .7, 2, -1, *[0] * 31],  # Valid box, empty mask.
        ])
        detections = reconstruct_instances(torch, rows, proto, transform, 16, 0.5)
        self.assertEqual([row["class_name"] for row in detections], ["Non Assistive", "Normal"])
        self.assertEqual(detections[0]["mask"].sum(), 8)
        self.assertFalse(detections[1]["mask_available"])
        metadata = run_fall_inference.prediction_metadata(detections)
        self.assertNotIn('"mask":', json.dumps(metadata))
        self.assertTrue(metadata[0]["mask_available"])
        self.assertIn("mask", detections[0])

    def test_bad_rows_and_mask_overflow_are_rejected(self):
        transform = FrameTransform(8, 4, 2., 2., 0, 4)
        raw = torch.tensor([[4, 6, 12, 10, .9, 3, 1, *[0] * 31]])
        with self.assertRaisesRegex(RuntimeError, "Class ID"):
            reconstruct_instances(torch, raw, torch.ones((32, 4, 4)), transform, 16, 0.5)
        raw[0, 5] = 0
        raw[0, 6] = torch.finfo(torch.float32).max
        with self.assertRaisesRegex(RuntimeError, "non-finite"):
            reconstruct_instances(torch, raw, torch.full((32, 4, 4), 2.), transform, 16, 0.5)


class GaitPreviewAndCliTest(unittest.TestCase):
    @unittest.skipUnless(cv2 is not None and np is not None, "Tes overlay sintetis memerlukan OpenCV dan NumPy.")
    def test_mask_overlay_is_optional_and_expires_with_the_box(self):
        frame = np.zeros((120, 160, 3), dtype=np.uint8)
        mask = np.zeros((120, 160), dtype=bool)
        mask[75:85, 75:85] = True
        detection = {"class_id": 0, "class_name": LABELS[0], "confidence": .9,
                     "bbox_xyxy": (65, 65, 95, 95), "mask_available": True, "mask": mask}
        options = SimpleNamespace(synthetic=False, profile="balanced", device="cpu", precision="fp32")
        prediction = PredictionOverlay(1, 10, [detection], 2)
        visible = draw_gait_overlay(cv2, frame, prediction, 1.1, 10.1, options, 3, 3, None)
        boxes_only = draw_gait_overlay(cv2, frame, prediction, 1.1, 10.1, options, 3, 3, None, show_masks=False)
        expired = draw_gait_overlay(cv2, frame, prediction, 2.0, 11, options, 3, 3, None)
        np.testing.assert_array_equal(visible[80, 80], np.asarray(PALETTE[0]) * 35 // 100)
        np.testing.assert_array_equal(boxes_only[80, 80], [0, 0, 0])
        np.testing.assert_array_equal(expired[65, 65], [0, 0, 0])
        self.assertTrue(detection["mask_available"])
        self.assertFalse(frame.any())

    def test_webcam_uses_shared_driver_and_correct_gait_profile(self):
        with patch.object(run_gait_inference, "run_local_inference", return_value=0) as runner:
            status = run_gait_inference.main(["--webcam", "--camera-backend", "msmf", "--preview"])
        args, config = runner.call_args.args
        self.assertEqual(status, 0)
        self.assertEqual(config.target_fps, 3)
        self.assertEqual((args.webcam, args.camera["backend"], args.max_duration), (0, "msmf", 30))
        self.assertFalse(args.save_video)
        self.assertFalse(args.save_jsonl)
        self.assertEqual(runner.call_args.kwargs["checkpoint_name"], "gait.pt.zip")
        cpu = GaitConfig.from_profile("eco", device="cpu")
        self.assertEqual((cpu.imgsz, cpu.target_fps, cpu.precision), (416, 2, "fp32"))

    def test_mp4_limit_is_gait_specific_and_webcam_requires_exclusive_source(self):
        _, config = run_gait_inference.parse_gait_args(["--source", "allowed.mp4", "--max-duration", "15"])
        self.assertEqual(config.max_duration, 15)
        with patch("sys.stderr"):
            with self.assertRaises(SystemExit):
                run_gait_inference.parse_gait_args(["--source", "allowed.mp4", "--webcam"])
            with self.assertRaises(SystemExit):
                run_gait_inference.parse_gait_args(["--source", "allowed.mp4", "--profile", "performance"])
            with self.assertRaises(SystemExit):
                run_fall_inference.parse_args(["--source", "allowed.mp4", "--max-duration", "15"])

    def test_gait_uses_shared_sampling_limits(self):
        sampler = run_fall_inference.FrameSampler(3)
        self.assertEqual([sampler.select(t) for t in (0., .2, .34, .5, .67)], [True, False, True, False, True])
        sampler.throttle(1.5)
        self.assertFalse(sampler.select(1.2))
        self.assertTrue(sampler.select(1.35))
