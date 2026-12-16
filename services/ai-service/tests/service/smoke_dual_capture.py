"""Smoke capture dua MP4 tervalidasi melalui Service dan OpenCV, CPU saja."""

import hashlib
import json
import shutil
import sys
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import get_ident
from time import monotonic, sleep

from fastapi.testclient import TestClient

from silansia_ai.runtime.common import read_resources
from silansia_ai.service.api import create_app
from silansia_ai.service.application import Service
from silansia_ai.service.capture_manager import CaptureManager
from silansia_ai.service.configuration import ROOT, Settings
from silansia_ai.service.source_manager import open_worker_capture


INPUTS = {
    "local-video-1": ("fall-01-h264.mp4", 160, "da60604f056a47a8b9f65233689415f7117b6a4cdbe6dea5ace5b1ba5b51b912"),
    "local-video-2": ("nonfall-01.mp4", 150, "5061e0f0a2e1ab91e234f25ed9c08d8001853e95ba7551b3a1529673b4817248"),
}
SAMPLES = Path("artifacts/samples")


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def checked_inputs(root):
    (root / SAMPLES).mkdir(parents=True)
    rows = []
    for key, (name, _, expected) in INPUTS.items():
        source = ROOT / SAMPLES / "fall/public" / name
        if checksum(source) != expected:
            raise RuntimeError("Checksum fixture publik tidak cocok.")
        target = SAMPLES / name
        shutil.copyfile(source, root / target)
        if checksum(root / target) != expected:
            raise RuntimeError("Salinan fixture tidak cocok.")
        rows.append({"source_id": key, "source_type": "video", "source_path": target, "max_duration": 10})
    return rows


def observe(service):
    manager = service.capture_manager
    deadline = monotonic() + 12
    seen = {source: set() for source in INPUTS}
    last = {}
    finish = {}
    sampled = []
    overlap = False
    peer_running_at_eof = False
    began = monotonic()
    while monotonic() < deadline:
        frames = [manager.latest_frame(source) for source in INPUTS]
        overlap |= all(frame is not None for frame in frames)
        for key, frame in zip(INPUTS, frames):
            if frame is None:
                continue
            assert frame.source_id == key and frame.session_id == manager.snapshot(key).session_id
            if key in last:
                previous_sequence, previous_stamp = last[key]
                assert frame.sequence >= previous_sequence and frame.source_timestamp >= previous_stamp
            last[key] = (frame.sequence, frame.source_timestamp)
            seen[key].add(frame.sequence)
        states = manager.snapshots()
        peer_running_at_eof |= {source.state for source in states} == {"completed", "running"}
        for source in states:
            if source.state == "completed":
                finish.setdefault(source.source_id, round(monotonic() - began, 4))
        sampled.append(read_resources(gpu=False))
        if len(finish) == len(INPUTS):
            return overlap, peer_running_at_eof, seen, finish, sampled
        sleep(.05)
    raise RuntimeError("Capture smoke melewati batas waktu.")


def main():
    owners = {}

    @contextmanager
    def observed_capture(settings, root, clock, stop):
        with open_worker_capture(settings, root, clock, stop) as source:
            key = settings.source_id
            owners[key] = {"opened_by": get_ident(), "capture_object": id(source.capture)}
            yield source
        owners[key]["released_by"] = get_ident()

    def manager_factory(settings, root, *, clock):
        return CaptureManager(settings, root, clock=clock, capture_factory=observed_capture)

    with TemporaryDirectory(prefix="silansia-dual-capture-") as directory:
        root = Path(directory).resolve()
        settings = Settings(runtime_mode="capture_only", device="cpu", sources=checked_inputs(root), shutdown_timeout=2)
        service = Service(settings, root=root, capture_manager_factory=manager_factory)
        with TestClient(create_app(service)) as client:
            assert client.get("/health/live").status_code == 200
            assert client.get("/health/ready").status_code == 503
            assert client.get("/api/v1/delivery").json()["enabled"] is False
            overlap, peer_running_at_eof, seen, finish, samples = observe(service)
            assert client.get("/api/v1/capture-sources").json()["mode"] == "capture_only"
        result = service.capture_manager.snapshots()
        assert service.models is None and service.worker is None and service.delivery is None
        assert not ({"torch", "ultralytics"} & sys.modules.keys())
        assert overlap and peer_running_at_eof and all(seen.values())
        assert len({row.session_id for row in result}) == 2
        assert len({row["capture_object"] for row in owners.values()}) == 2
        for row in result:
            assert row.captured_frames == INPUTS[row.source_id][1]
            assert row.reason == "eof" and row.replaced_frames == row.captured_frames - 1
            assert row.cleanup == "released" and not row.worker_alive and not row.latest_frame_available
        assert all(row["opened_by"] == row["released_by"] for row in owners.values())
        assert service.resource_result == "released" and not service.shutdown_timed_out
    assert not root.exists()
    print(json.dumps({
        "mode": settings.runtime_mode, "gpu_inference": False, "capture_overlap": overlap,
        "peer_running_at_eof": peer_running_at_eof,
        "observed_distinct_frames": {key: len(values) for key, values in seen.items()},
        "seconds_to_eof": finish, "source_snapshots": [asdict(row) for row in result],
        "source_sha256": {key: expected for key, (_, _, expected) in INPUTS.items()},
        "capture_owners_released": True, "service_shutdown": service.resource_result, "workspace_removed": True,
        "peak_sampled_host_cpu_pct": max((row["host_cpu_pct"] for row in samples if row["host_cpu_pct"] is not None), default=None),
        "peak_sampled_process_rss_mib": max((row["process_rss_mib"] for row in samples if row["process_rss_mib"] is not None), default=None),
    }))


if __name__ == "__main__":
    main()
