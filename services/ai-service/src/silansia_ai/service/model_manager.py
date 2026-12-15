"""Kedua model terpin dimuat dan dilepas oleh worker yang sama."""

from contextlib import ExitStack
from threading import Lock
from typing import NamedTuple

from silansia_ai.detectors.fall_detector import FallDetector, ModelBlocked
from silansia_ai.detectors.gait_detector import GaitDetector
from silansia_ai.detectors.yolo_fall_backend import YoloFallBackend
from silansia_ai.detectors.yolo_gait_backend import YoloGaitBackend
from silansia_ai.runtime.common import warmup_cuda

from .configuration import CPU_DEMO_STATE, REMOTE_DEMO_STATE, confined


class RuntimeIssue(RuntimeError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class ModelPair(NamedTuple):
    detectors: dict
    backends: dict


class ModelManager:
    def __init__(self, settings, root, update, *, factories=None):
        self.settings, self.root, self.update = settings, root, update
        self.configs = settings.detector_configs()
        self.factories = factories if factories is not None else {
            "fall": (YoloFallBackend, FallDetector), "gait": (YoloGaitBackend, GaitDetector),
        }
        if not settings.gait_inference:
            self.factories = {name: factory for name, factory in self.factories.items() if name == "fall"}
        self.lock = Lock()
        self.called = False
        self.load_counts = dict.fromkeys(self.factories, 0)
        self.warmup_counts = dict.fromkeys(self.factories, 0)
        self.release_counts = dict.fromkeys(self.factories, 0)

    def load(self, resources: ExitStack, run_dir, check_runtime):
        with self.lock:
            if self.called:
                raise RuntimeIssue("model_initialization_already_attempted")
            self.called = True

        detectors, backends = {}, {}
        # Ultralytics keeps one configuration singleton while the remote poller runs.
        persistent = {"remote_demo": REMOTE_DEMO_STATE, "vps_cpu": CPU_DEMO_STATE}.get(self.settings.env)
        model_directory = confined(persistent, self.root, "state") if persistent else run_dir
        for name, (backend_factory, detector_factory) in self.factories.items():
            check_runtime()
            self.update(name, "loading")
            try:
                config = self.configs[name]
                path = confined(getattr(self.settings, f"{name}_weights"), self.root, "weights")
                backend = backend_factory(path, config, model_directory)
                resources.callback(self.release, name, backend)
                self.load_counts[name] += 1
                backends[name] = backend
                detectors[name] = detector_factory(config, backend)
            except Exception as error:
                self.update(name, "failed")
                code = "model_initialization_failed"
                if isinstance(error, FileNotFoundError):
                    code = "model_file_missing"
                elif isinstance(error, ModelBlocked):
                    message = str(error)
                    if "SHA-256" in message:
                        code = "checkpoint_identity_mismatch"
                    elif "perangkat lokal" in message:
                        code = "cuda_unavailable"
                    else:
                        code = "model_admission_rejected"
                raise RuntimeIssue(code) from error
        return ModelPair(detectors, backends)

    def warm(self, pair, monitor, frame, evidence, check_runtime, *, session_started=None, cancelled=None):
        for name, detector in pair.detectors.items():
            check_runtime()
            backend = pair.backends[name]
            try:
                ready = warmup_cuda(detector, backend, monitor, evidence.setdefault(name, {}), frame,
                                    session_started=session_started, cancelled=cancelled)
            except Exception as error:
                self.update(name, "failed")
                raise RuntimeIssue("model_warmup_failed") from error
            if not ready:
                check_runtime()
                raise RuntimeIssue("warmup_budget_exceeded")
            self.warmup_counts[name] += 1
            self.update(name, "ready")

    def release(self, name, backend):
        try:
            backend.close()
        except Exception as error:
            self.update(name, "failed")
            raise RuntimeIssue("model_cleanup_failed") from error
        self.update(name, "released")
        self.release_counts[name] += 1
