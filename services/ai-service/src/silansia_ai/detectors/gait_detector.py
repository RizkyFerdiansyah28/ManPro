"""Kontrak konfigurasi dan preprocess frame-level Gait."""

from hashlib import sha256
from time import perf_counter

from .fall_detector import FallConfig, ModelBlocked, preprocess

GAIT_CHECKSUM = "c194e9108f399c39c7baa2a27b788abc3d5b57b4d63dba6fec94fd9e1f378c55"
GAIT_BYTES = 6_784_436
LABELS = ("Assistive", "Non Assistive", "Normal")
PROFILES = {"eco": (416, 2), "balanced": (640, 3), "performance": (640, 5)}


def read_gait_checkpoint(path):
    with path.open("rb") as source:
        payload = source.read(GAIT_BYTES + 1)
    if len(payload) != GAIT_BYTES or sha256(payload).hexdigest() != GAIT_CHECKSUM:
        raise ModelBlocked("Ukuran atau SHA-256 checkpoint Gait tidak cocok.")
    return payload


class GaitConfig(FallConfig):
    @classmethod
    def from_profile(cls, profile, **overrides):
        imgsz, fps = PROFILES[profile]
        settings = {"imgsz": imgsz, "target_fps": fps, "precision": "fp32" if overrides.get("device") == "cpu" else "fp16"}
        settings.update({key: value for key, value in overrides.items() if value is not None})
        return cls(**settings)


class GaitDetector:
    def __init__(self, config, backend):
        self.config = config
        self.backend = backend

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.backend.close()

    def predict(self, frame):
        start = perf_counter()
        if frame is not None and getattr(frame, "ndim", 0) == 3 and frame.shape[0] * frame.shape[1] > 8_294_400:
            raise ValueError("Frame Gait melebihi batas 8.294.400 piksel.")
        image, transform = preprocess(frame, self.config.imgsz)
        prepared = perf_counter()
        detections = self.backend.predict(image, self.config, transform)
        return detections, {
            "preprocess_ms": (prepared - start) * 1000,
            "frame_total_ms": (perf_counter() - start) * 1000,
        }
