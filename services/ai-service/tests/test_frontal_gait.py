"""Fixture sintetis untuk geometri kamera dan fase siluet, tanpa klaim validasi model."""

from math import exp
from unittest import TestCase
from unittest.mock import patch

import cv2
import numpy as np

from silansia_ai.temporal.events import LocalEventSink
from silansia_ai.temporal.pipeline import TemporalPipeline


HEIGHT, WIDTH = 320, 400
BACKGROUND = cv2.GaussianBlur(
    np.random.default_rng(17).integers(0, 230, (HEIGHT, WIDTH), dtype=np.uint8), (3, 3), 0,
)


def fixture_frame(index, *, depth=0, zoom=0, pan=0, phase=True, jitter=0, blank_scene=False, wide_pose=False):
    camera_scale = exp(zoom * index)
    transform = cv2.getRotationMatrix2D((WIDTH / 2, HEIGHT / 2), 0, camera_scale)
    transform[0, 2] += pan * index
    gray = cv2.warpAffine(BACKGROUND if not blank_scene else np.zeros_like(BACKGROUND), transform, (WIDTH, HEIGHT))
    image = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    h = round(115 * camera_scale * exp(depth * index))
    w = round(h * (.95 if wide_pose else .51))
    x1, y1 = round(WIDTH / 2 + pan * index - w / 2), round(HEIGHT / 2 - h / 2)
    mask = np.zeros(gray.shape, dtype=np.uint8)
    silhouette = mask[y1:y1 + h, x1:x1 + w]

    def rectangle(left, top, right, bottom):
        silhouette[round(h * top):round(h * bottom), round(w * left):round(w * right)] = 1

    rectangle(.41, .03, .59, .20)
    rectangle(.23, .20, .77, .58)
    # Outer sticks model the effects of crutches in the mask.
    rectangle(.02, .42, .07, .99)
    rectangle(.93, .42, .98, .99)
    side = 1 if (index // 2) % 2 == 0 else -1
    left_tip, right_tip = ((.98, .82) if side == 1 else (.82, .98)) if phase else (.96 + side * jitter, .96 - side * jitter)
    rectangle(.28, .53, .46, left_tip)
    rectangle(.54, .53, .72, right_tip)
    mask = mask.astype(bool)
    image[mask] = (80, 110, 155)
    return image, {"bbox_xyxy": (x1, y1, x1 + w, y1 + h), "class_name": "Assistive",
                   "confidence": .93, "mask_available": True, "mask": mask}


class FrontalGaitTest(TestCase):
    def pipeline(self, source="local-fixture-1"):
        return TemporalPipeline(source, LocalEventSink(display=lambda _: None))

    def feed(self, pipeline, index, **conditions):
        image, detection = fixture_frame(index, **conditions)
        pipeline.feed("gait", index / 3, [detection], 3, frame=image)

    def test_approach_and_retreat_need_leg_phase_with_compensated_depth(self):
        for depth in (.035, -.035):
            with self.subTest(depth=depth):
                pipeline = self.pipeline()
                for index in range(12):
                    self.feed(pipeline, index, depth=depth)
                self.assertEqual(pipeline.sink.counts["gait_observation_candidate"], 1)
                self.assertEqual(pipeline.processors["gait"].metrics["frontal_candidates"], 1)
                self.assertGreater(pipeline.processors["gait"].metrics["duplicate_observation_suppressed"], 0)

    def test_pose_without_alternation_and_panning_zoom_or_static_subject_rejected(self):
        for conditions in ({"phase": False}, {"phase": False, "depth": .035},
                           {"phase": False, "jitter": .025, "depth": .035},
                           {"phase": False, "pan": 3}, {"phase": False, "zoom": .035},
                           {"pan": 3}, {"zoom": .035}, {"depth": .035, "wide_pose": True},
                           {"depth": .035, "blank_scene": True}):
            with self.subTest(conditions=conditions):
                pipeline = self.pipeline()
                for index in range(12):
                    self.feed(pipeline, index, **conditions)
                self.assertEqual(pipeline.sink.counts["gait_observation_candidate"], 0)

    def test_scene_zoom_estimate_really_removes_camera_scale(self):
        pipeline = self.pipeline()
        for index in range(9):
            self.feed(pipeline, index, zoom=.035)
        self.assertEqual(pipeline.frontal.reason, "scene_tracked")
        self.assertAlmostEqual(pipeline.frontal.camera[0], exp(.035), delta=.012)
        state = pipeline.processors["gait"].states["gait-track-1"]
        self.assertEqual(state.frontal_reason, "depth_inconsistent")

    def test_mask_dropout_eof_and_duplicate_frame_cannot_complete_a_bout(self):
        pipeline = self.pipeline()
        for index in range(6):
            self.feed(pipeline, index, depth=.035)
            self.feed(pipeline, index, depth=.035)
        pipeline.feed("gait", 2, [], 3)
        pipeline.close()
        self.assertEqual(pipeline.metrics["duplicate_timestamps"], 6)
        self.assertEqual(pipeline.sink.counts["gait_observation_candidate"], 0)

    def test_source_context_isolates_approach_from_still_and_cv_error_is_local(self):
        first, second = self.pipeline(), self.pipeline("local-fixture-2")
        for index in range(10):
            self.feed(first, index, depth=.035)
            self.feed(second, index, phase=False)
        self.assertEqual(first.sink.counts["gait_observation_candidate"], 1)
        self.assertEqual(second.sink.counts["gait_observation_candidate"], 0)
        with patch("silansia_ai.temporal.gait_motion.scene_transform", side_effect=cv2.error()):
            self.feed(first, 10, depth=.035)
        self.assertEqual(first.frontal.reason, "scene_processing_failed")
        self.assertEqual(first.sink.counts["gait_observation_candidate"], 1)
