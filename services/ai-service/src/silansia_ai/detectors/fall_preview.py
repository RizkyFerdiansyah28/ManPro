"""Jam playback, freshness hasil, dan tampilan HighGUI untuk Fall Detection."""

from dataclasses import dataclass

IDLE_LIMIT_SECONDS = 30


@dataclass
class PlaybackClock:
    started: float
    paused_at: float | None = None
    ended_at: float | None = None

    @property
    def waiting(self):
        return self.paused_at is not None or self.ended_at is not None

    def elapsed(self, now):
        frozen = self.ended_at if self.ended_at is not None else self.paused_at
        return (now if frozen is None else frozen) - self.started

    def idle(self, now):
        frozen = self.ended_at if self.ended_at is not None else self.paused_at
        return 0 if frozen is None else now - frozen

    def toggle_pause(self, now):
        if self.ended_at is not None:
            return
        if self.paused_at is None:
            self.paused_at = now
        else:
            self.started += now - self.paused_at
            self.paused_at = None

    def finish(self, now):
        self.ended_at = now

    def replay(self, now):
        self.started = now
        self.paused_at = None
        self.ended_at = None


class PreviewWindow:
    name = "SILANSIA - Fall Detection"

    def __init__(self, cv2, name=None):
        self.cv2 = cv2
        self.name = name or self.name

    def __enter__(self):
        self.cv2.namedWindow(self.name, self.cv2.WINDOW_NORMAL)
        return self

    def __exit__(self, *_):
        try:
            self.cv2.destroyWindow(self.name)
        except self.cv2.error:
            pass  # Window may have been closed through its title bar.

    def poll(self, delay_ms):
        key = self.cv2.waitKey(delay_ms) & 0xFF
        try:
            visible = self.cv2.getWindowProperty(self.name, self.cv2.WND_PROP_VISIBLE)
        except self.cv2.error:
            visible = 0
        if visible < 1:
            return "closed"
        return {32: "pause", ord("r"): "replay", ord("R"): "replay",
                ord("q"): "quit", ord("Q"): "quit", 27: "quit"}.get(key)

    def show(self, frame):
        self.cv2.imshow(self.name, frame)


@dataclass(frozen=True)
class PredictionOverlay:
    source_timestamp: float
    observed_at: float
    detections: list
    latency_ms: float

    def age(self, timestamp, now, rate):
        age = max(timestamp - self.source_timestamp, now - self.observed_at)
        limit = min(0.75, 1.5 / rate)
        return age if timestamp >= self.source_timestamp and 0 <= age <= limit else None


def draw_overlay(cv2, frame, prediction, timestamp, now, options, rate, observed_fps, temperature, notice=None,
                 *, capture_fps=None, elapsed=None, model_title="YOLOv8s", palette=None, paint_mask=None):
    canvas = frame.copy()
    height, width = canvas.shape[:2]
    font = cv2.FONT_HERSHEY_SIMPLEX
    scale = min(0.54, max(0.24, width / 1200))
    line = max(12, round(33 * scale))
    age = prediction.age(timestamp, now, rate) if prediction else None
    neutral = (220, 220, 220)
    if age is None:
        status = "No Detection | prediksi belum tersedia atau kedaluwarsa"
    elif not prediction.detections:
        status = f"No Detection | usia {age:.2f}s | latensi {prediction.latency_ms:.1f}ms"
    else:
        status = f"Deteksi terakhir | usia {age:.2f}s | latensi {prediction.latency_ms:.1f}ms"
    temp = "n/a" if temperature is None else f"{temperature:.0f}C"
    origin = "MOCK" if options.synthetic else model_title
    capture_info = ""
    header = f"{origin} | {timestamp:.2f}s | {options.profile} {options.device} {options.precision}"
    if elapsed is not None:
        capture_rate = "n/a" if capture_fps is None else f"{capture_fps:.1f}"
        header = f"Webcam {elapsed:.2f}s | {origin} {options.profile} {options.device} {options.precision}"
        capture_info = f"Tangkap {capture_rate} FPS | "
    lines = [header, f"{capture_info}Inferensi {observed_fps:.1f}/{rate:g} FPS | GPU {temp}", status]
    if notice:
        lines.append(notice)
    header_height = min(height, line * len(lines) + 4)
    if age is not None:
        if paint_mask is not None:
            for item in prediction.detections:
                paint_mask(canvas, item, palette[item["class_id"]])
        colors = palette if palette is not None else ((54, 65, 234), (68, 202, 88))
        for item in prediction.detections:
            color = colors[item["class_id"]]
            x1, y1, x2, y2 = (int(coordinate) for coordinate in item["bbox_xyxy"])
            cv2.rectangle(canvas, (x1, y1), (x2, y2), color, 2)
            label = f'{item["class_name"]} {item["confidence"]:.2f}'
            (label_width, _), _ = cv2.getTextSize(label, font, scale, 1)
            label_x = max(4, min(x1, width - label_width - 4))
            label_y = min(height - 4, max(header_height + line, y1 - 4))
            cv2.putText(canvas, label, (label_x, label_y), font, scale, (25, 25, 25), 3, cv2.LINE_AA)
            cv2.putText(canvas, label, (label_x, label_y), font, scale, color, 1, cv2.LINE_AA)
    cv2.rectangle(canvas, (0, 0), (width, header_height), (25, 25, 25), -1)
    for number, text in enumerate(lines, 1):
        cv2.putText(canvas, text, (4, number * line), font, scale, neutral, 1, cv2.LINE_AA)
    return canvas
