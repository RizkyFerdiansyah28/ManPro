"""Worker demo HTTPS dengan polling outbound dan satu kamera yang diprovisi."""

import argparse
import hashlib
import hmac
import http.client
import json
import os
import secrets
import signal
import ssl
import sys
from contextlib import contextmanager
from pathlib import Path
from re import fullmatch
from threading import Event
from time import monotonic, time
from uuid import uuid4

import psutil
from pydantic import Field, SecretStr

from silansia_ai.detectors.fall_detector import read_pinned_checkpoint
from silansia_ai.detectors.gait_detector import read_gait_checkpoint
from silansia_ai.gateway.client import LoopbackHTTPSConnection
from silansia_ai.gateway.configuration import (CPU_DEMO_AUDIENCE, Config, REMOTE_CONTROL_AUDIENCE, REMOTE_DEMO_AUDIENCE,
                                              REMOTE_DEMO_ORIGIN, gateway_values)
from silansia_ai.gateway.contract import parse_utc, signed_headers, uuid_text

from .configuration import CPU_DEMO_STATE, REMOTE_DEMO_STATE, ROOT, Settings, confined
from .local_control import LocalMonitoring, RuntimeRequest

CONTROL_PREFIX = "/api/ai/remote/v1"
EVENT_REF = "SILANSIA_AI_GATEWAY_SOURCE_REMOTE_SECRET"
MEDIA_DIRECTORY = Path("artifacts/samples/remote-monitoring")
LEASE_SECONDS = 12
COUNTERS = ("frames", "fall", "fall_candidates", "gait", "gait_raw_detections", "gait_candidates", "delivered")
CAPTURE_STATES = {"idle", "starting", "running", "stopped", "completed", "failed"}
RUNTIME_FIELDS = ("state", "busy", "gpu_available", "temperature", "error", "fall_inference_active",
                  "gait_inference_enabled", "gait_inference_active")


class ControlError(OSError):
    def __init__(self, status):
        super().__init__(f"control_http_{status}")
        self.status = status


class ControlAuth(Config):
    audience: str = REMOTE_CONTROL_AUDIENCE
    source_id: str
    key_id: str
    secret: SecretStr


class Command(Config):
    id: str
    expires: int
    camera_id: str
    period_id: str
    source_id: str
    opened_at: str
    anchor: str
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    size: int = Field(ge=32, le=100 * 1024 * 1024)

    def plan(self, source, camera, event_key, *, profile="balanced"):
        if self.source_id != source or self.camera_id != camera or not time() < self.expires <= time() + 25:
            raise ValueError("Sumber, kamera, atau masa berlaku command berbeda.")
        anchor = parse_utc(self.anchor)
        if not parse_utc(self.opened_at) <= anchor or abs(anchor.timestamp() - time()) > 25:
            raise ValueError("Timeline simulasi belum sah.")
        return RuntimeRequest(runtime_id=uuid_text(self.id), expires_at=self.expires, profile=profile,
                              max_duration=15, replay_policy="manual", event_scope=["fall"], sources=[{
                                  "artifact": {"reference": f"videos/family-simulation/{self.id}.mp4",
                                               "sha256": self.sha256, "size": self.size},
                                  "credential_ref": EVENT_REF, "key_id": event_key,
                                  "mapping": {"local_source_id": "local-video-1", "source_type": "video",
                                              "source_id": source, "camera_id": camera,
                                              "camera_period_id": uuid_text(self.period_id),
                                              "opened_at": self.opened_at, "enabled": True},
                              }])


class WorkerControl:
    def __init__(self, auth, *, connection=http.client.HTTPSConnection):
        self.auth, self.connection = auth, connection

    @contextmanager
    def request(self, action, data):
        path = CONTROL_PREFIX + action
        body = json.dumps(data, separators=(",", ":"), allow_nan=False).encode("utf-8")
        headers = signed_headers(self.auth, path, body, str(int(time())), secrets.token_hex(32))
        connection = self.connection("silansia.web.id", 443, timeout=4, context=ssl.create_default_context())
        try:
            connection.request("POST", path, body, headers)
            with connection.getresponse() as response:
                if response.status != 200:
                    raise ControlError(response.status)
                if response.getheader("Content-Encoding") is not None:
                    raise OSError("Encoding respons tidak didukung.")
                yield response
        finally:
            connection.close()

    def exchange(self, data):
        with self.request("/exchange", data) as response:
            raw = response.read(4097)
        if len(raw) > 4096:
            raise OSError("Respons worker melebihi batas.")
        decoded = json.loads(raw)
        if not isinstance(decoded, dict) or set(decoded) != {"command", "continue"} or type(decoded["continue"]) is not bool:
            raise ValueError("Respons worker tidak sesuai kontrak.")
        return decoded

    def download(self, instance, session, artifact, target, cancel):
        deadline = monotonic() + 45
        sha, remaining = hashlib.sha256(), artifact.size
        with self.request("/artifact", {"instance": instance, "session": session}) as response:
            if response.getheader("Content-Type") != "video/mp4" or response.getheader("Content-Length") != str(remaining):
                raise OSError("Metadata artefak berbeda.")
            with target.open("xb") as output:
                while remaining:
                    if cancel.is_set() or monotonic() >= deadline:
                        raise OSError("Unduhan artefak dibatalkan.")
                    chunk = response.read1(min(remaining, 256 * 1024))
                    if not chunk:
                        raise OSError("Unduhan terpotong.")
                    remaining -= len(chunk)
                    sha.update(chunk)
                    output.write(chunk)
        if not hmac.compare_digest(artifact.sha256, sha.hexdigest()):
            raise OSError("Checksum artefak berbeda.")


class RemoteMonitoring(LocalMonitoring):
    environment = "remote_demo"
    media_directory = MEDIA_DIRECTORY
    initial_state = "downloading"
    runtime_state = REMOTE_DEMO_STATE
    audience = REMOTE_DEMO_AUDIENCE
    profile = "balanced"

    def __init__(self, directory, control, instance, event_secret, *, root=ROOT):
        super().__init__(directory, root=root, environ={})
        self.control, self.instance, self.event_secret = control, instance, event_secret
        self.anchor = None

    def gateway_settings(self, plan):
        return gateway_values({"enabled": True, "profile": self.environment, "base_url": REMOTE_DEMO_ORIGIN,
                               "audience": self.audience, "sources": self.gateway_sources(plan, self.anchor),
                               "outbox_path": self.runtime_state / "outbox.sqlite3"},
                              {EVENT_REF: self.event_secret}, "SILANSIA_AI_")

    def copy_artifact(self, artifact, target):
        self.control.download(self.instance, str(self.plan.runtime_id), artifact, target, self.cancel)


class VpsCpuMonitoring(RemoteMonitoring):
    environment = "vps_cpu"
    runtime_state = CPU_DEMO_STATE
    media_directory = Path("artifacts/samples/vps-cpu-monitoring")
    audience = CPU_DEMO_AUDIENCE
    profile = "eco"
    device = "cpu"
    precision = "fp32"

    def resource_ready(self):
        return psutil.virtual_memory().available >= 1200 * 2**20


def report(snapshot, session):
    status = {key: snapshot[key] for key in RUNTIME_FIELDS}
    status["sources"] = []
    if session and snapshot["sources"]:
        source = snapshot["sources"][0]
        status["sources"].append({**{name: source[name] for name in COUNTERS},
                                  "capture": source["capture"] if source["capture"] in CAPTURE_STATES else "idle",
                                  "last_delivery_age": source["last_delivery_age"], "delivery_error": source["delivery_error"]})
    elif not session and not status["busy"]:
        status.update(state="idle", error=None)
    return status


def run(monitor, control, instance, source, camera, event_key, shutdown):
    session, last_contact = None, monotonic()
    previous = None
    while not shutdown.is_set():
        try:
            if session and monotonic() - last_contact >= LEASE_SECONDS:
                monitor.stop()
            snapshot = monitor.snapshot()
            status = report(snapshot, session)
            reply = control.exchange({"instance": instance, "event_key": event_key, "session": session, "status": status})
            last_contact = monotonic()
            message = status["error"] or status["state"]
            if message != previous:
                print(f"Worker online · {message}", flush=True)
                previous = message
            if session:
                if not reply["continue"]:
                    monitor.stop()
                    if not snapshot["busy"] and not monitor.thread.is_alive():
                        session = None
            elif reply["command"] is not None and reply["continue"]:
                command = Command.model_validate(reply["command"])
                plan = command.plan(source, camera, event_key, profile=monitor.profile)
                monitor.anchor = command.anchor
                monitor.start(plan)
                session = command.id
        except (OSError, http.client.HTTPException, ValueError) as error:
            if (isinstance(error, ControlError) and error.status in {401, 403, 404}
                    or monotonic() - last_contact >= LEASE_SECONDS):
                monitor.stop()
            message = f"Worker belum dikonfirmasi · HTTP {error.status}" if isinstance(error, ControlError) else "Worker belum dikonfirmasi"
            if message != previous:
                print(message, flush=True)
                previous = message
        shutdown.wait(3)
    monitor.stop()
    if monitor.thread:
        monitor.thread.join()
        if session:
            try:
                control.exchange({"instance": instance, "event_key": event_key, "session": session,
                                  "status": report(monitor.snapshot(), session)})
            except (OSError, http.client.HTTPException, ValueError):
                pass


@contextmanager
def worker_lock(directory):
    with (directory / "worker.lock").open("a+b") as lock:
        try:
            if sys.platform == "win32":
                import msvcrt

                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise OSError("Worker remote lain sedang berjalan.") from error
        yield


def credentials(args):
    if not args.vps_cpu:
        return (args.source, args.camera, args.control_key, args.event_key,
                os.environ["SILANSIA_REMOTE_AI_CONTROL_SECRET"], os.environ[EVENT_REF])
    if sys.platform != "linux":
        raise ValueError("CPU VPS memerlukan Linux.")
    path = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "worker.json"
    with path.open("rb") as credential:
        raw = credential.read(2049)
    if len(raw) > 2048:
        raise ValueError("Berkas kredensial terlalu besar.")
    values = json.loads(raw)
    return (*(uuid_text(values[name]) for name in ("source", "camera", "control_key", "event_key")),
            values["control_secret"], values["event_secret"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vps-cpu", action="store_true")
    for key in ("source", "camera", "control-key", "event-key"):
        parser.add_argument(f"--{key}", type=uuid_text)
    args = parser.parse_args()
    provided = (args.source, args.camera, args.control_key, args.event_key)
    if (args.vps_cpu and any(provided)) or (not args.vps_cpu and not all(provided)):
        parser.error("Gunakan kredensial systemd untuk VPS atau empat UUID untuk hybrid.")
    try:
        source, camera, control_key, event_key, control_secret, event_secret = credentials(args)
        if not fullmatch(r"remote_control_[a-f0-9]{64}", control_secret) or not fullmatch(r"remote_event_[a-f0-9]{64}", event_secret):
            raise ValueError("Credential format")
        monitor_type = VpsCpuMonitoring if args.vps_cpu else RemoteMonitoring
        directory = confined(monitor_type.runtime_state, ROOT, "state")
        confined(monitor_type.media_directory, ROOT, "samples")
        instance = str(uuid4())
        with worker_lock(directory):
            os.environ["YOLO_CONFIG_DIR"] = str(directory / "ultralytics")
            os.environ["YOLO_OFFLINE"] = "true"
            os.environ["YOLO_AUTOINSTALL"] = "false"
            import torch

            if args.vps_cpu:
                import cv2

                if torch.__version__ != "2.11.0+cpu" or torch.version.cuda is not None:
                    raise ValueError("CPU-only PyTorch diperlukan.")
                torch.set_num_threads(1)
                torch.set_num_interop_threads(1)
                cv2.setNumThreads(1)
            settings = Settings()
            read_pinned_checkpoint(confined(settings.fall_weights, ROOT, "weights"))
            read_gait_checkpoint(confined(settings.gait_weights, ROOT, "weights"))
            auth = ControlAuth(audience=monitor_type.audience + "-control", source_id=source, key_id=control_key,
                               secret=control_secret)
            control = WorkerControl(auth, connection=LoopbackHTTPSConnection) if args.vps_cpu else WorkerControl(auth)
            monitor = monitor_type(directory, control, instance, event_secret)
            if args.vps_cpu:
                monitor.gait_inference = os.environ.get("SILANSIA_VPS_GAIT_INFERENCE", "1") != "0"
            if args.vps_cpu and not monitor.resource_ready():
                raise ValueError("RAM VPS tidak mencukupi.")
            if not args.vps_cpu and (not torch.cuda.is_available() or torch.cuda.device_count() != 1 or not monitor.sample_gpu()):
                raise ValueError("GPU preflight")
            shutdown = Event()
            for sig in (signal.SIGINT, signal.SIGTERM):
                signal.signal(sig, lambda *_: shutdown.set())
            message = "Checkpoint dan CPU FP32 siap. Menunggu heartbeat HTTPS loopback." if args.vps_cpu else (
                "Checkpoint, CUDA dan sensor terverifikasi. Menunggu heartbeat HTTPS.")
            print(message, flush=True)
            run(monitor, control, instance, source, camera, event_key, shutdown)
    except (OSError, ValueError, RuntimeError, ImportError, KeyError, TypeError) as error:
        if isinstance(error, OSError) and str(error) == "Worker remote lain sedang berjalan.":
            print(str(error), flush=True)
        else:
            print("Worker gagal preflight. Periksa kredensial privat, direktori, dependency, checkpoint dan GPU.", flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
