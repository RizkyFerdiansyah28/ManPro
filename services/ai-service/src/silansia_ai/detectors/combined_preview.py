"""Tampilan gabungan dengan freshness dan identitas visual tiap model."""

from .gait_preview import PALETTE, paint_instance_mask

FALL_COLORS = ((54, 65, 234), (68, 202, 88))


def draw_combined(cv2, frame, scheduler, timestamp, now, elapsed, capture_fps, temperature, args, notice=None,
                  *, temporal_lines=()):
    canvas = frame.copy()
    height, width = canvas.shape[:2]
    font = cv2.FONT_HERSHEY_SIMPLEX
    scale = min(.55, max(.25, width / 1200))
    step = max(12, round(scale * 34))
    capture = "n/a" if capture_fps is None else f"{capture_fps:.1f}"
    thermal = "n/a" if temperature is None else f"{temperature:.0f} C"
    lines = [f"{args.profile} | {args.device} {args.precision} | {elapsed:.2f}s | Kamera/video {capture} FPS | GPU {thermal}"]
    visible = []
    for name, hidden in (("fall", args.no_fall_overlay), ("gait", args.no_gait_overlay)):
        state = scheduler.states[name]
        result = state.prediction
        age = result.age(timestamp, now, state.sampler.rate) if result is not None else None
        if hidden:
            status = "overlay disembunyikan"
        elif age is None:
            status = "No Detection | n/a"
        else:
            status = f"{result.latency_ms:.1f}ms | umur {age:.2f}s"
            if not result.detections:
                status = f"No Detection | {status}"
            visible.extend((name, d) for d in result.detections)
        count = 0 if scheduler.paused else state.observed_fps
        lines.append(f"{name.upper()} {count:.1f}/{state.sampler.rate:g} FPS | {status}")
    lines.extend(temporal_lines)
    if notice:
        lines.append(notice)
    top = min(height, len(lines) * step + 4)
    if not args.no_mask_overlay:
        for name, detection in visible:
            if name == "gait":
                paint_instance_mask(canvas, detection, PALETTE[detection["class_id"]])
    for name, detection in visible:
        palette = FALL_COLORS if name == "fall" else PALETTE
        color = palette[detection["class_id"]]
        x1, y1, x2, y2 = map(int, detection["bbox_xyxy"])
        cv2.rectangle(canvas, (x1, y1), (x2, y2), color, 2 if name == "fall" else 1)
        label = f'{name.upper()} | {detection["class_name"]} {detection["confidence"]:.2f}'
        (label_width, _), _ = cv2.getTextSize(label, font, scale, 1)
        x = max(3, min(x1, width - label_width - 3))
        anchor = y1 - 4 if name == "fall" else y2 + step
        y = min(height - 3, max(top + step, anchor))
        cv2.putText(canvas, label, (x, y), font, scale, (25, 25, 25), 3, cv2.LINE_AA)
        cv2.putText(canvas, label, (x, y), font, scale, color, 1, cv2.LINE_AA)
    cv2.rectangle(canvas, (0, 0), (width, top), (25, 25, 25), -1)
    for i, line in enumerate(lines, 1):
        cv2.putText(canvas, line, (4, i * step), font, scale, (220, 220, 220), 1, cv2.LINE_AA)
    return canvas
