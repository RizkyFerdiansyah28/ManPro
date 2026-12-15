"""Mask transparan untuk tampilan Gait dengan freshness dari preview bersama."""

from .fall_preview import draw_overlay

PALETTE = ((60, 155, 240), (245, 152, 64), (68, 202, 88))  # BGR


def paint_instance_mask(canvas, detection, color):
    import numpy as np

    mask = detection.get("mask")
    if detection.get("mask_available") and mask is not None and mask.shape == canvas.shape[:2]:
        canvas[mask] = 0.65 * canvas[mask] + 0.35 * np.asarray(color, dtype=np.float32)


def draw_gait_overlay(*args, show_masks=True, **kwargs):
    return draw_overlay(
        *args, **kwargs, model_title="YOLOv8n-seg", palette=PALETTE,
        paint_mask=paint_instance_mask if show_masks else None,
    )
