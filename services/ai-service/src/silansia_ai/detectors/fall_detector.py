"""Validasi frame dan deteksi mentah Fall, tanpa loader checkpoint implisit."""

from dataclasses import dataclass
from hashlib import sha256
from math import isfinite
from re import fullmatch
from time import perf_counter

FALL_CHECKSUM = "a51bbd64f9c8b0eaf5efdbc6cace3680576d491b9da6f2e672f58047b614a8c8"
FALL_BYTES = 22_526_826
LABELS = ("Fall Detected", "NoFall Detected")
PROFILES = {"eco": (416, 3, "fp16"), "balanced": (640, 5, "fp16"), "performance": (640, 10, "fp16")}


class ModelBlocked(RuntimeError):
    """Artefak atau runtime tidak memenuhi syarat pemuatan terbatas."""


def read_pinned_checkpoint(path):
    with path.open("rb") as checkpoint:
        payload = checkpoint.read(FALL_BYTES + 1)
    if len(payload) != FALL_BYTES or sha256(payload).hexdigest() != FALL_CHECKSUM:
        raise ModelBlocked("Ukuran atau SHA-256 checkpoint Fall tidak cocok.")
    return payload


@dataclass(frozen=True)
class FallConfig:
    device: str = "cuda:0"
    precision: str = "fp16"
    imgsz: int = 640
    confidence: float = 0.50
    iou: float = 0.45
    target_fps: float = 5
    max_duration: float = 15

    def __post_init__(self):
        if not fullmatch(r"cpu|cuda:[0-9]+", self.device):
            raise ValueError("Device harus cpu atau cuda:N.")
        if self.precision not in {"fp32", "fp16"} or (self.device == "cpu" and self.precision != "fp32"):
            raise ValueError("CPU harus memakai FP32. Pilih FP32 atau FP16 untuk CUDA.")
        if not 128 <= self.imgsz <= 640 or self.imgsz % 32:
            raise ValueError("Ukuran input harus kelipatan 32 pada rentang 128–640.")
        if not 0 < self.confidence <= 1 or not 0 < self.iou <= 1:
            raise ValueError("Confidence dan IoU harus lebih dari 0 sampai 1.")
        if not 0 < self.target_fps <= 10 or not 0 < self.max_duration <= 15:
            raise ValueError("Target harus lebih dari 0 hingga 10 FPS dan durasi hingga 15 detik.")

    @classmethod
    def from_profile(cls, profile, **overrides):
        imgsz, fps, precision = PROFILES[profile]
        values = {"imgsz": imgsz, "target_fps": fps, "precision": precision}
        if overrides.get("device") == "cpu":
            values["precision"] = "fp32"
        values.update({key: value for key, value in overrides.items() if value is not None})
        return cls(**values)


@dataclass(frozen=True)
class FrameTransform:
    width: int
    height: int
    scale_x: float
    scale_y: float
    left: int
    top: int


def normalize(rows, transform, confidence):
    """Ubah xyxy/confidence/class dari input model menjadi koordinat frame sumber."""
    detections = []
    for row in rows:
        x1, y1, x2, y2, score, label = map(float, row)
        if not all(map(isfinite, (x1, y1, x2, y2, score, label))):
            raise ValueError("Deteksi mengandung nilai non-finite.")
        if not label.is_integer() or not 0 <= label < len(LABELS) or not 0 <= score <= 1:
            raise ValueError("Class ID atau confidence deteksi tidak valid.")
        box = (
            max(0.0, (x1 - transform.left) / transform.scale_x),
            max(0.0, (y1 - transform.top) / transform.scale_y),
            min(float(transform.width), (x2 - transform.left) / transform.scale_x),
            min(float(transform.height), (y2 - transform.top) / transform.scale_y),
        )
        if box[0] >= box[2] or box[1] >= box[3]:
            raise ValueError("Bounding box kosong, terbalik, atau di luar frame.")
        if score >= confidence:
            detections.append({
                "class_id": int(label), "class_name": LABELS[int(label)], "confidence": score, "bbox_xyxy": box,
            })
    return detections


def preprocess(frame, imgsz):
    import cv2
    import numpy as np

    if frame is None or frame.ndim != 3 or frame.shape[2] != 3 or not frame.size or frame.dtype != np.uint8:
        raise ValueError("Frame harus berupa gambar BGR uint8 tiga kanal yang tidak kosong.")
    height, width = frame.shape[:2]
    ratio = imgsz / max(height, width)
    scaled_width, scaled_height = max(1, round(width * ratio)), max(1, round(height * ratio))
    left, top = (imgsz - scaled_width) // 2, (imgsz - scaled_height) // 2
    canvas = np.full((imgsz, imgsz, 3), 114, dtype=np.uint8)
    resized = cv2.resize(frame, (scaled_width, scaled_height))
    canvas[top:top + scaled_height, left:left + scaled_width] = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
    image = np.ascontiguousarray(canvas.transpose(2, 0, 1)[None], dtype=np.float32)
    image /= 255
    return image, FrameTransform(width, height, scaled_width / width, scaled_height / height, left, top)


class FallDetector:
    """Pakai satu backend yang disediakan pemanggil untuk seluruh run.

    Backend menerima batch satu pada host dan konfigurasi perangkat/precision/IoU.
    Keluaran berupa nilai host N×6 setelah NMS. Resource perangkat milik backend.
    """

    def __init__(self, config, backend):
        self.config = config
        self.backend = backend

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.backend.close()

    def predict(self, frame):
        start = perf_counter()
        image, transform = preprocess(frame, self.config.imgsz)
        prepared = perf_counter()
        rows = self.backend.predict(image, self.config, transform)
        predicted = perf_counter()
        detections = normalize(rows, transform, self.config.confidence)
        finished = perf_counter()
        return detections, {
            "preprocess_ms": (prepared - start) * 1000,
            "mock_or_backend_ms": (predicted - prepared) * 1000,
            "postprocess_ms": (finished - predicted) * 1000,
            "frame_total_ms": (finished - start) * 1000,
        }


class SyntheticBackend:
    """Usulkan satu kotak fixture di tengah frame. Hanya untuk video yang dibuat CLI."""

    def predict(self, image, config, transform):
        if image.shape != (1, 3, config.imgsz, config.imgsz):
            raise ValueError("Dimensi input fixture tidak sesuai.")
        width, height = transform.width * transform.scale_x, transform.height * transform.scale_y
        x, y = transform.left, transform.top
        return [(x + width * 0.25, y + height * 0.25, x + width * 0.75, y + height * 0.75, 0.85, 0)]

    def close(self):
        pass
