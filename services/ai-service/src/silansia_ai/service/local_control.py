"""Loopback control for one explicitly configured development runtime."""

import hashlib
import hmac
import os
import subprocess
from decimal import Decimal, InvalidOperation
from datetime import datetime, timezone
from pathlib import Path
from threading import Event, Lock, Thread
from time import monotonic, time
from typing import Literal
from uuid import UUID

import psutil
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import Field, ValidationError

from silansia_ai.gateway import contract
from silansia_ai.gateway.configuration import Config, SourceMapping, gateway_values
from silansia_ai.runtime.common import read_resources

from .application import Service
from .configuration import MAX_EXHIBITION_SECONDS, ROOT, Settings, confined


class Artifact(Config):
    reference: str = Field(pattern=r"^videos/family-simulation/[a-f0-9-]{36}\.mp4$")
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    size: int = Field(ge=32, le=100 * 1024 * 1024)


class CameraSource(Config):
    artifact: Artifact
    mapping: SourceMapping
    credential_ref: Literal["SILANSIA_AI_GATEWAY_SOURCE_LOCAL_A_SECRET", "SILANSIA_AI_GATEWAY_SOURCE_LOCAL_B_SECRET",
                            "SILANSIA_AI_GATEWAY_SOURCE_REMOTE_SECRET"]
    key_id: UUID
    gait_authorized: bool = False


class RuntimeRequest(Config):
    runtime_id: UUID
    expires_at: int
    profile: Literal["balanced", "eco"]
    max_duration: Literal[15]
    replay_policy: Literal["manual"]
    event_scope: tuple[Literal["fall"]]
    sources: tuple[CameraSource, ...] = Field(min_length=1, max_length=2)


BUSY = {"downloading", "starting", "loading_models", "warming_up", "running", "stopping"}


def verified_duration(path, ffprobe):
    executable = Path(ffprobe)
    if not executable.is_absolute() or not executable.is_file():
        raise ValueError("FFprobe privat belum tersedia.")
    try:
        result = subprocess.run([str(executable), "-v", "error", "-protocol_whitelist", "file", "-f", "mov",
                                 "-select_streams", "v:0", "-show_entries", "stream=duration",
                                 "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
                                capture_output=True, stdin=subprocess.DEVNULL, check=True, timeout=5,
                                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
        duration = Decimal(result.stdout.decode("ascii").strip())
    except (subprocess.SubprocessError, OSError, UnicodeError, InvalidOperation) as error:
        raise ValueError("Durasi klip tidak dapat diverifikasi.") from error
    if not duration.is_finite() or not 0 < duration <= MAX_EXHIBITION_SECONDS:
        raise ValueError("Durasi klip di luar batas operasional.")
    return float(duration)


class LocalMonitoring:
    environment = "development"
    media_directory = Path("artifacts/samples/local-monitoring")
    initial_state = "starting"
    device = "cuda:0"
    precision = "fp16"
    gait_inference = True
    def __init__(self, private_root, *, root=ROOT, environ=None, service_factory=Service, read=read_resources):
        self.private_root = Path(private_root).resolve(strict=True)
        if not self.private_root.is_dir():
            raise ValueError("Penyimpanan privat lokal tidak tersedia.")
        self.root, self.environ, self.service_factory, self.read = root.resolve(), os.environ if environ is None else environ, service_factory, read
        self.lock, self.cancel = Lock(), Event()
        self.plan = self.service = self.thread = None
        self.state, self.error, self.released = "idle", None, True
        self.gpu, self.thermal, self.gpu_sampled = None, None, 0
        self.closing = False
        self.exhibition_playback = self.environ.get("SILANSIA_AI_EXHIBITION_PLAYBACK") == "1"
        self.gait_enabled = self.environ.get("SILANSIA_AI_GATEWAY_GAIT_ENABLED", "").lower() in {"true", "1"}
        self.durations = {}

    def sample_gpu(self):
        resources = self.read()
        self.thermal = resources["gpu_temperature_c"]
        total, used = resources["gpu_memory_total_mib"], resources["gpu_memory_used_mib"]
        self.gpu = total is not None and used is not None
        self.gpu_sampled = monotonic()
        return self.gpu and self.thermal is not None and self.thermal < 70 and total - used >= 2048

    def start(self, plan):
        with self.lock:
            if self.closing or (self.thread is not None and self.thread.is_alive()) or not self.released:
                return
            if not time() < plan.expires_at <= time() + 35:
                raise ValueError("Konfigurasi monitoring kedaluwarsa.")
            if ((self.environment == "vps_cpu" and plan.profile != "eco")
                    or (self.environment == "remote_demo" and plan.profile != "balanced")):
                raise ValueError("Profil command tidak sesuai dengan deployment.")
            if self.environment == "development" and any(row.credential_ref.endswith("_REMOTE_SECRET") for row in plan.sources):
                raise ValueError("Gunakan profil worker HTTPS terpisah.")
            gateway = self.gateway_settings(plan)
            directory = self.media_directory / str(plan.runtime_id)
            sources = [{"source_id": row.mapping.local_source_id, "source_type": "video",
                        "source_path": directory / f"{row.mapping.local_source_id}.mp4", "max_duration": 15}
                       for row in plan.sources]
            settings = Settings(env=self.environment, runtime_mode="multi_inference", event_mode="gateway",
                                gateway=gateway, sources=sources, profile=plan.profile, device=self.device, precision=self.precision,
                                max_duration=plan.max_duration, shared_startup_timeout=40, thermal_sample_seconds=2,
                                gait_inference=self.gait_inference)
            self.plan, self.service, self.error, self.released = plan, None, None, False
            self.durations = {}
            self.cancel.clear()
            self.state = self.initial_state
            self.thread = Thread(target=self.run, args=(plan, settings, directory), daemon=True, name="silansia-monitoring")
            self.thread.start()

    def gateway_settings(self, plan):
        anchor = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
        return gateway_values({"enabled": True, "profile": "local_development",
                               "audience": "silansia-local-development",
                               "sources": self.gateway_sources(plan, anchor),
                               "gait_enabled": self.gait_enabled and any(row.gait_authorized for row in plan.sources),
                               "outbox_path": "artifacts/state/local-development-outbox.sqlite3"},
                              {row.credential_ref: self.environ[row.credential_ref] for row in plan.sources}, "SILANSIA_AI_")

    @staticmethod
    def gateway_sources(plan, anchor):
        return [{"mapping": row.mapping.model_dump(), "key_id": str(row.key_id),
                 "credential_ref": row.credential_ref, "video_test_anchor_utc": anchor,
                 "allowed_event_types": ("fall", "gait") if row.gait_authorized else ("fall",)}
                for row in plan.sources]

    def copy_artifact(self, artifact, target):
        path = self.private_root / artifact.reference
        if path.resolve(strict=True) != path or not path.is_file() or path.stat().st_size != artifact.size:
            raise OSError("Klip privat tidak tersedia.")
        sha = hashlib.sha256()
        size = 0
        with path.open("rb") as source, target.open("xb") as output:
            info = os.fstat(source.fileno())
            if info.st_nlink != 1 or not os.path.samestat(info, path.stat()):
                raise OSError("Identitas klip berubah.")
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                size += len(chunk)
                if size > artifact.size or self.cancel.is_set():
                    raise OSError("Penyalinan klip dihentikan.")
                sha.update(chunk)
                output.write(chunk)
        if size != artifact.size or not hmac.compare_digest(sha.hexdigest(), artifact.sha256):
            raise OSError("Checksum klip berubah.")

    def resource_ready(self):
        return self.sample_gpu() and psutil.virtual_memory().available >= 2350 * 2**20

    def run(self, plan, settings, directory):
        runtime, media, created = None, None, False
        error, released = None, True
        try:
            if not self.resource_ready():
                error = "resource_preflight"
                return
            media = confined(directory, self.root, "samples")
            media.mkdir(parents=True, exist_ok=False)
            created = True
            durations = {}
            for row in plan.sources:
                source_id = row.mapping.local_source_id
                clip = media / f"{source_id}.mp4"
                self.copy_artifact(row.artifact, clip)
                if self.exhibition_playback:
                    try:
                        durations[source_id] = verified_duration(clip, self.environ.get("SILANSIA_FFPROBE", ""))
                    except ValueError:
                        error = "artifact_duration_unverified"
                        return
            if durations:
                sources = [source.model_dump(exclude_unset=True) | {"max_duration": durations[source.source_id]}
                           for source in settings.sources]
                settings = Settings(**(dict(settings) | {"sources": sources, "max_duration": max(durations.values()),
                                                        "exhibition_playback": True}))
            with self.lock:
                if self.cancel.is_set():
                    return
                self.durations = durations
                self.service = runtime = self.service_factory(settings, root=self.root)
                self.state = "loading_models"
                runtime.start()
            if runtime.thread is None:
                error = "runtime_start_failed"
                return
            deadline = monotonic() + 2 * settings.shared_startup_timeout + settings.max_duration + 5
            while runtime.thread.is_alive() and not self.cancel.wait(.1):
                if monotonic() >= deadline:
                    error = "runtime_deadline"
                    return
            if not self.cancel.is_set():
                error = runtime.worker.failure
                # Give already-enqueued delivery time to settle after EOF. Stop can interrupt this wait.
                deadline = monotonic() + 6
                while monotonic() < deadline and not self.cancel.wait(.1):
                    counts = runtime.delivery.snapshot()["counts"]
                    if not (counts["pending"] or counts["in_flight"] or counts["retry_scheduled"]):
                        break
        except OSError:
            error = None if self.cancel.is_set() else "artifact_unavailable"
        except Exception:
            error = "runtime_start_failed"
        finally:
            if runtime is not None:
                try:
                    released = runtime.shutdown()
                except Exception:
                    released = False
            if created and released:
                try:
                    location = confined(directory, self.root, "samples")
                    for row in plan.sources:
                        (location / f"{row.mapping.local_source_id}.mp4").unlink(missing_ok=True)
                    location.rmdir()
                except (OSError, ValueError):
                    error = "artifact_cleanup_failed"
            with self.lock:
                self.released = released
                self.error = error if released else "shutdown_unverified"
                self.state = "error" if self.error else "completed"

    def stop(self):
        with self.lock:
            if self.state in BUSY:
                self.state = "stopping"
                self.cancel.set()
                if self.service:
                    self.service.stop_signal.set()

    def snapshot(self):
        with self.lock:
            state, service = self.state, self.service
            shared = service.shared_snapshot() if service else None
            captures = {source.source_id: source for source in service.capture_manager.snapshots()} if service else {}
            inference = {source.source_id: source for source in shared.sources} if shared else {}
            delivery = {item["source_id"]: item for item in service.delivery.source_snapshots()} if service else {}
            if state == "loading_models" and shared:
                if shared.scheduler_state == "warming":
                    state = "warming_up"
                if service.readiness().ready:
                    state = "running"
            sources = []
            for row in self.plan.sources if self.plan else ():
                source_id = row.mapping.local_source_id
                capture, measured, delivered = captures.get(source_id), inference.get(source_id), delivery.get(source_id, {})
                fall = measured.models.get("fall") if measured else None
                gait = measured.models.get("gait") if measured else None
                sources.append({"camera_id": row.mapping.camera_id, "capture": capture.state if capture else "idle",
                                "duration_seconds": self.durations.get(source_id),
                                "frames": capture.captured_frames if capture else 0,
                                "fall": fall.inference_count if fall else 0,
                                "fall_candidates": fall.candidate_count if fall else 0,
                                "gait": gait.inference_count if gait else 0,
                                "gait_raw_detections": gait.raw_detection_count if gait else 0,
                                "gait_candidates": gait.candidate_count if gait else 0,
                                "gait_delivered": delivered.get("gait_delivered", 0),
                                "last_gait_delivery_age": delivered.get("last_gait_delivery_age_seconds"),
                                "gait_authorized": self.gait_enabled and row.gait_authorized and bool(contract.VALIDATED_GAIT_CLASSES),
                                "last_inference_age": fall.last_successful_inference_age_seconds if fall else None,
                                "last_delivery_age": delivered.get("last_success_age_seconds"), "delivered": delivered.get("counts", {}).get("delivered", 0),
                                "delivery_error": delivered.get("last_error")})
            gait_delivery = any(source["gait_authorized"] for source in sources)
            gait_reason = ("gait_validation_pending" if not contract.VALIDATED_GAIT_CLASSES else
                           "gait_source_not_authorized" if self.gait_enabled else "gait_disabled")
            return {"state": state, "busy": not self.released, "sources": sources, "gpu_available": self.gpu,
                    "temperature": self.thermal, "error": self.error, "gait_delivery": gait_delivery,
                    "gait_delivery_reason": None if gait_delivery else gait_reason,
                    "fall_inference_active": state == "running" and bool(shared and shared.models_ready),
                    "gait_inference_enabled": self.gait_inference,
                    "gait_inference_active": self.gait_inference and state == "running" and bool(shared and shared.models_ready),
                    "playback_limit_seconds": MAX_EXHIBITION_SECONDS if self.exhibition_playback else 15}


def control_app(monitor, token, on_shutdown, stack_status=None):
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def local_only(request, call_next):
        if (request.client is None or request.client.host != "127.0.0.1"
                or request.headers.getlist("host") != ["127.0.0.1:8090"]
                or any(key.startswith("x-forwarded-") or key in {"forwarded", "origin", "referer", "via", "x-real-ip"}
                       for key in request.headers)
                or not hmac.compare_digest(request.headers.get("authorization", "").encode(), f"Bearer {token}".encode())):
            return JSONResponse({"error": "control_forbidden"}, status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/monitoring")
    def status():
        if not monitor.snapshot()["busy"] and monotonic() - monitor.gpu_sampled > 12:
            monitor.sample_gpu()
        return {**monitor.snapshot(), **({"stack": stack_status()} if stack_status else {})}

    @app.post("/monitoring/start")
    async def start(request: Request):
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > 8192:
                return JSONResponse({"error": "request_too_large"}, status_code=413)
            data.extend(chunk)
        try:
            monitor.start(RuntimeRequest.model_validate_json(data))
        except (ValidationError, ValueError, KeyError):
            return JSONResponse({**monitor.snapshot(), "error": "runtime_config_invalid"}, status_code=409)
        return monitor.snapshot()

    @app.post("/monitoring/stop")
    def stop():
        monitor.stop()
        return monitor.snapshot()

    @app.post("/shutdown")
    def shutdown():
        with monitor.lock:
            if not monitor.released:
                return JSONResponse({"error": "monitoring_still_owns_resources"}, status_code=409)
            monitor.closing = True
        on_shutdown()
        return {"closing": True}

    return app
