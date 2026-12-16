"""Lifecycle HTTP dengan shutdown kooperatif dan bukti pelepasan resource."""

import json
import logging
from dataclasses import asdict
from datetime import datetime, timezone
from functools import partial
from tempfile import mkdtemp
from threading import Event, Lock, Thread
from time import perf_counter
from uuid import uuid4

from silansia_ai.gateway.delivery import Delivery, GatewayHandler
from silansia_ai.runtime.common import read_resources

from .capture_manager import CaptureManager
from .configuration import ROOT, confined
from .event_dispatcher import EventDispatcher, LocalEventHandler
from .health import DeliveryStatus, HealthRegistry, Source
from .inference_worker import InferenceWorker
from .model_manager import ModelManager
from .source_manager import SourceManager
from .shared_worker import SharedInferenceWorker


class Service:
    def __init__(self, settings, *, root=ROOT, clock=perf_counter, source_factory=SourceManager,
                 model_factories=None, resources_reader=None, handler_factory=None, delivery_factory=Delivery,
                 capture_manager_factory=CaptureManager):
        self.settings, self.clock, self.root = settings, clock, root.resolve()
        settings.validate_paths(self.root)
        self.health = HealthRegistry(settings, clock=clock)
        capture_only = settings.runtime_mode == "capture_only"
        self.read_resources = resources_reader if resources_reader is not None else partial(
            read_resources, gpu=not capture_only and settings.device != "cpu",
        )
        self.stop_signal = Event()
        self.capture_manager = capture_manager_factory(settings, self.root, clock=clock) if settings.sources is not None else None
        self.models = None if capture_only else ModelManager(settings, self.root, self.model_status, factories=model_factories)
        self.source_manager = None if self.capture_manager is not None else source_factory(settings, self.root, clock, self.stop_signal)
        self.handler_factory = handler_factory
        self.worker = self.thread = self.run_dir = None
        self.resource_result = "not_allocated"
        self.shutdown_timed_out = False
        self.report_lock = Lock()
        self.logger = logging.Logger("silansia-ai", level=settings.log_level)
        self.add_log_handler(logging.StreamHandler())
        self.delivery = delivery_factory(self.root, settings.gateway, self.log) if settings.event_mode == "gateway" else None
        self.delivery_shutdown_timed_out = False

    def add_log_handler(self, handler):
        handler.setFormatter(logging.Formatter("%(message)s"))
        self.logger.addHandler(handler)

    def log(self, event, *, level="INFO", **fields):
        self.logger.log(getattr(logging, level), json.dumps({
            "timestamp": datetime.now(timezone.utc).isoformat(), "event": event, "level": level, **fields,
        }, allow_nan=False))

    def model_status(self, name, state):
        self.health.transition(model=(name, state))
        self.log("model_state_changed", model=name, state=state, level="ERROR" if state == "failed" else "INFO")

    def make_dispatcher(self, directory):
        if self.handler_factory is not None:
            local = self.handler_factory()
        else:
            stream = (directory / "events.jsonl").open("x", encoding="utf-8") if self.settings.save_events else None
            local = LocalEventHandler(stream, limit=4096 if self.settings.runtime_mode == "multi_inference" else None)
        return EventDispatcher(GatewayHandler(self.delivery, local) if self.delivery is not None else local)

    def delivery_status(self):
        if self.delivery is None:
            return DeliveryStatus()
        fields = self.delivery.snapshot()
        if self.settings.gateway.sources:
            shared = self.shared_snapshot()
            ready_sources = {row.source_id for row in shared.sources if row.ready} if shared else set()
            sources = tuple({**row, "end_to_end_available": row["acknowledged"] and row["source_id"] in ready_sources}
                            for row in self.delivery.source_snapshots())
            return DeliveryStatus(**fields, sources=sources,
                                  end_to_end_available=bool(sources) and all(row["end_to_end_available"] for row in sources))
        return DeliveryStatus(**fields, end_to_end_available=fields["health"] == "healthy" and self.health.readiness().ready)

    def readiness(self):
        if isinstance(self.worker, SharedInferenceWorker):
            return self.worker.readiness()
        return self.health.readiness()

    def shared_snapshot(self):
        if isinstance(self.worker, SharedInferenceWorker):
            return self.worker.snapshot()
        return None

    def start(self):
        if self.run_dir is not None:
            raise RuntimeError("Lifecycle hanya dapat dimulai satu kali.")
        output = confined("artifacts/outputs/service", self.root, "outputs")
        output.mkdir(parents=True, exist_ok=True)
        self.run_dir = type(output)(mkdtemp(prefix="run-", dir=output))
        if self.settings.save_service_log:
            self.add_log_handler(logging.FileHandler(self.run_dir / "service.jsonl", encoding="utf-8"))
        self.log("configuration_validated", profile=self.settings.profile, environment=self.settings.env)
        self.log("service_startup", run_id=self.run_dir.name, runtime_mode=self.settings.runtime_mode,
                 source_enabled=self.capture_manager is not None or self.settings.source_enabled)
        if self.delivery is not None:
            self.delivery.start()
            status = self.delivery.snapshot()
            if self.settings.gateway.sources and status["worker_state"] == "failed":
                self.health.transition("failed", reason=status["last_error"])
                self.write_summary()
                return
        if self.settings.runtime_mode == "multi_inference":
            self.worker = SharedInferenceWorker(self)
            self.thread = Thread(target=self.worker.run, name="silansia-shared-inference", daemon=True)
            self.resource_result = "pending"
            self.thread.start()
            return
        if self.capture_manager is not None:
            self.resource_result = "pending"
            self.capture_manager.start_all()
            self.health.transition("idle", reason="capture_only")
            self.write_summary()
            return
        if self.settings.source_enabled:
            self.health.transition("starting", source=Source(id=self.settings.effective_source_id,
                                                              type=self.settings.source_type, state="starting"))
            self.worker = InferenceWorker(self)
            self.thread = Thread(target=self.worker.run, name="silansia-inference", daemon=True)
            self.resource_result = "pending"
            self.thread.start()
        else:
            (self.run_dir / "resource-metrics.jsonl").touch(exist_ok=False)
            self.health.transition("idle")
            self.write_summary()

    def shutdown(self):
        self.health.begin_shutdown()
        self.stop_signal.set()
        self.log("service_shutdown_started")
        if isinstance(self.worker, SharedInferenceWorker):
            self.capture_manager.request_shutdown()
        elif self.capture_manager is not None:
            self.capture_manager.shutdown()
            captures = self.capture_manager.snapshots()
            self.shutdown_timed_out = any(source.worker_alive for source in captures)
            if self.shutdown_timed_out:
                self.resource_result = "pending"
            else:
                self.resource_result = "cleanup_failed" if any(source.cleanup == "failed" for source in captures) else "released"
        if self.thread is not None:
            self.thread.join(timeout=self.settings.shutdown_timeout)
            self.shutdown_timed_out = self.thread.is_alive() or (
                self.capture_manager is not None and any(row.worker_alive for row in self.capture_manager.snapshots())
            )
        if self.delivery is not None:
            self.delivery_shutdown_timed_out = not self.delivery.shutdown(
                self.settings.shutdown_timeout, close_owner=not self.shutdown_timed_out,
            )
        if self.shutdown_timed_out:
            self.health.transition("failed", reason="shutdown_timeout")
            self.log("service_shutdown_timeout", level="ERROR")
        elif self.delivery_shutdown_timed_out:
            self.health.transition("failed", reason="delivery_shutdown_timeout")
            self.log("delivery_shutdown_timeout", level="ERROR")
        elif self.resource_result == "cleanup_failed":
            self.health.transition("failed", reason="worker_cleanup_failed")
        else:
            self.health.transition("stopped")
            self.log("service_stopped", cleanup=self.resource_result)
        # A timed out worker can still be inside native code. Keep its logging
        # handler until that worker exits, and report no verified cleanup yet.
        self.write_summary()
        if not self.shutdown_timed_out and not self.delivery_shutdown_timed_out:
            for handler in self.logger.handlers[:]:
                self.logger.removeHandler(handler)
                handler.close()
        return not (self.shutdown_timed_out or self.delivery_shutdown_timed_out or self.resource_result == "cleanup_failed")

    def write_summary(self, worker_summary=None):
        with self.report_lock:
            if worker_summary is not None:
                self.worker_summary = worker_summary
            if self.run_dir is None:
                return
            status = self.health.status().model_dump(mode="json")
            data = {
                "status": status, "metrics": self.health.metrics_snapshot().model_dump(mode="json"),
                "cleanup": "unverified_timeout" if self.shutdown_timed_out and (
                    status["worker_alive"] or self.capture_manager is not None
                )
                else self.resource_result,
                "shutdown_timed_out": self.shutdown_timed_out,
                "delivery_shutdown_timed_out": self.delivery_shutdown_timed_out,
                "delivery": self.delivery_status().model_dump(mode="json"),
                "worker": getattr(self, "worker_summary", {}),
            }
            if self.capture_manager is not None:
                data["capture_sources"] = [asdict(source) for source in self.capture_manager.snapshots()]
            if shared := self.shared_snapshot():
                data["shared_inference"] = asdict(shared)
            temporary = self.run_dir / f"summary-{uuid4().hex}.tmp"
            try:
                temporary.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8")
                temporary.replace(self.run_dir / "service-summary.json")
            except (OSError, ValueError):
                self.log("summary_write_failure", level="ERROR")
