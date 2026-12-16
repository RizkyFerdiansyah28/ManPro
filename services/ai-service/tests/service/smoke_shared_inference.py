"""Dua MP4 asli, dengan model dan event sink sintetis terbatas."""

import json
import sys
from tempfile import TemporaryDirectory
from pathlib import Path
from time import monotonic, sleep

from fastapi.testclient import TestClient

from fixtures import Fixture, telemetry
from smoke_dual_capture import INPUTS, checked_inputs
from silansia_ai.service.api import create_app
from silansia_ai.service.application import Service
from silansia_ai.service.configuration import Settings


class BoundedFixture(Fixture):
    def handle(self, payload):
        if len(self.events) >= 32:
            raise RuntimeError("Batas event fixture tercapai.")
        super().handle(payload)


def observe(client):
    deadline = monotonic() + 12
    ready = partial = independent_eof = False
    while monotonic() < deadline:
        captures = client.get("/api/v1/capture-sources").json()["sources"]
        health = client.get("/health/ready")
        ready |= health.status_code == 200 and health.json()["reason"] == "all_sources_ready"
        partial |= health.status_code == 503 and health.json()["reason"] == "partial_sources_ready"
        states = {row["state"] for row in captures}
        independent_eof |= states == {"completed", "running"}
        if states == {"completed"}:
            shared = client.get("/api/v1/shared-inference").json()
            if shared["scheduler_state"] == "idle" and shared["temporal_context_count"] == 0:
                return ready, partial, independent_eof, captures, shared
        sleep(.025)
    raise AssertionError("Dua klip belum selesai dalam batas smoke test.")


def main():
    started = monotonic()
    fake = BoundedFixture()
    with TemporaryDirectory(prefix="silansia-shared-smoke-") as directory:
        root = Path(directory).resolve()
        settings = Settings(runtime_mode="multi_inference", device="cpu", sources=checked_inputs(root),
                            max_duration=10, shutdown_timeout=2)
        service = Service(settings, root=root, model_factories=fake.factories(), resources_reader=telemetry,
                          handler_factory=lambda: fake)
        with TestClient(create_app(service)) as client:
            assert client.get("/health/live").status_code == 200
            assert client.get("/api/v1/delivery").json()["enabled"] is False
            ready, partial, independent_eof, captures, metrics = observe(client)
            assert client.get("/health/ready").json()["reason"] == "sources_completed"
        assert service.delivery is None and not ({"torch", "ultralytics"} & sys.modules.keys())
        assert service.resource_result == "released" and not service.thread.is_alive()
        assert not service.worker.contexts
        assert ready and partial and independent_eof
        assert all(row["captured_frames"] == INPUTS[row["source_id"]][1] and row["cleanup"] == "released"
                   and not row["worker_alive"] for row in captures)
        assert metrics["model_load_counts"] == metrics["model_warmup_counts"] == {"fall": 1, "gait": 1}
        assert service.models.release_counts == {"fall": 1, "gait": 1}
        assert metrics["runtime_failure_count"] == 0
        sessions = {row["source_id"]: row["session_id"] for row in captures}
        assert all(model["inference_count"] > 0 for row in metrics["sources"] for model in row["models"].values())
        assert len(fake.events) == len(sessions) == len({event["source_id"] for event in fake.events})
        assert len({event["anonymous_track_id"] for event in fake.events}) == 1
        assert len({event["episode_id"] for event in fake.events}) == len({event["event_id"] for event in fake.events}) == 2
        for event in fake.events:
            assert event["runtime_session_id"] == sessions[event["source_id"]]
            assert event["event_type"] == "fall_episode_candidate" and "elderly_id" not in event
            assert 0 < event["source_timestamp_seconds"] < 6
    assert not root.exists() and monotonic() - started < 15
    print(json.dumps({"mock_inference": True, "elapsed_seconds": monotonic() - started,
                      "all_ready_observed": ready, "partial_observed": partial, "independent_eof": independent_eof,
                      "metrics": metrics, "captures": captures, "synthetic_candidates": fake.events,
                      "model_release_counts": service.models.release_counts, "cleanup": service.resource_result,
                      "temporal_contexts_after_shutdown": len(service.worker.contexts), "workspace_removed": True}))


if __name__ == "__main__":
    main()
