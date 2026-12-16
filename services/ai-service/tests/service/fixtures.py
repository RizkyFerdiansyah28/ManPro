"""Sumber dan model sintetis untuk API dan lifecycle, tanpa driver atau bobot."""

from contextlib import contextmanager
from threading import Event, get_ident

from silansia_ai.service.model_manager import RuntimeIssue
from silansia_ai.service.source_manager import Frame


def telemetry(temperature=None):
    return {"gpu_temperature_c": temperature, "gpu_memory_used_mib": None, "process_rss_mib": None}


class Fixture:
    def __init__(self, *, frame_count=24, model_failure=None, source_failure=False, block=False,
                 decision_failure=False, inference_failure=False):
        self.frame_count = frame_count
        self.model_failure = model_failure
        self.source_failure = source_failure
        self.block = block
        self.decision_failure = decision_failure
        self.inference_failure = inference_failure
        self.calls = []
        self.events = []
        self.entered = Event()
        self.resume = Event()
        self.owner = None
        self.frame_number = 0
        self.fps = 20

    def source_factory(self, *_):
        return self

    @contextmanager
    def open(self):
        self.calls.append("capture_open")
        if self.source_failure:
            raise RuntimeIssue("video_unavailable")
        try:
            yield self
        finally:
            self.calls.append("capture_close")

    def next_frame(self, _deadline):
        if self.frame_number == self.frame_count:
            return None
        self.frame_number += 1
        return Frame(object(), self.frame_number, (self.frame_number - 1) / self.fps)

    def handle(self, payload):
        if self.decision_failure:
            raise OSError("fixture private path")
        self.events.append(payload)

    def close(self):
        self.calls.append("handler_close")

    def factories(self):
        def create(name):
            def factory(*_):
                self.calls.append(f"{name}_load")
                if self.model_failure == name:
                    raise FileNotFoundError("fixture secret model path")
                self.owner = get_ident()
                return Backend(self, name)

            return factory, lambda _config, backend: backend

        return {name: create(name) for name in ("fall", "gait")}

    def service_kwargs(self):
        return {
            "source_factory": self.source_factory,
            "model_factories": self.factories(),
            "resources_reader": telemetry,
            "handler_factory": lambda: self,
        }


class Backend:
    initialization_ms = 0.5
    model_sha256 = None
    last_prediction = None

    def __init__(self, fixture, name):
        self.fixture, self.name = fixture, name
        self.calls = 0

    def warmup_nms(self):
        self.fixture.calls.append(f"{self.name}_warmup")

    def memory(self):
        return {}

    def reset_peak(self):
        pass

    def predict(self, _frame):
        if get_ident() != self.fixture.owner:
            raise RuntimeError("Mode test memerlukan worker pemilik model.")
        self.calls += 1
        self.fixture.calls.append(f"{self.name}_predict")
        if self.name == "fall" and self.calls == 2 and self.fixture.inference_failure:
            raise RuntimeError("fixture private inference detail")
        if self.name == "fall" and self.calls == 2 and self.fixture.block:
            self.fixture.entered.set()
            if not self.fixture.resume.wait(4):
                raise RuntimeError("Batas tunggu fixture tercapai.")
        rows = ([{"class_name": "Fall Detected", "confidence": .85, "bbox_xyxy": (20, 20, 65, 120)}]
                if self.name == "fall" else [])
        return rows, {"frame_total_ms": 1.0}

    def close(self):
        if get_ident() != self.fixture.owner:
            raise RuntimeError("Backend dilepas di thread lain.")
        self.fixture.calls.append(f"{self.name}_close")
