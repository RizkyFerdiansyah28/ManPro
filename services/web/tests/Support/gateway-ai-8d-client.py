"""Bounded validation client invoked only by the owned AI-8D test workload."""

import hashlib
import json
import os
import re
import socket
import sqlite3
import sys
from contextlib import closing
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
from threading import Thread
from time import monotonic, sleep
from urllib.error import HTTPError
from urllib.request import ProxyHandler, build_opener
from uuid import uuid4

from silansia_ai.gateway.client import DeliveryError, GatewayClient
from silansia_ai.gateway.configuration import GatewaySettings, gateway_values
from silansia_ai.gateway.contract import make_event, parse_utc
from silansia_ai.gateway.delivery import Delivery, GatewayHandler
from silansia_ai.service.event_dispatcher import LocalEventHandler


def require(condition, code):
    if not condition:
        raise RuntimeError(code)


def gateway(fixture, mode):
    values = {"enabled": True, "base_url": fixture["base_url"], "audience": fixture["audience"],
              "outbox_path": f"artifacts/state/dual-{mode}.sqlite3", "sources": fixture["routes"]}
    return GatewaySettings.model_validate(gateway_values(values, os.environ, "SILANSIA_AI_"))


def records(path):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        return [dict(row) for row in db.execute("""SELECT id AS event_id, local_source_id, camera_id, period_id,
            session_id, episode_id, occurred_at, state, attempts, acknowledgment AS detection_id, response_status AS http,
            round((updated_at-created_at)*1000,1) AS outbox_ack_ms, error FROM events ORDER BY local_source_id, id""")]


def synthetic(root, config):
    delivery = Delivery(root, config, lambda *_a, **_k: None)
    handler = GatewayHandler(delivery, LocalEventHandler())
    delivery.start()
    subjects = []
    try:
        for route, _ in config.routes():
            local = route.mapping.local_source_id
            session, episode, event_id = str(uuid4()), str(uuid4()), str(uuid4())
            handler.bind_session(local, session)
            handler.handle({"source_id": local, "runtime_session_id": session, "episode_id": episode, "event_id": event_id,
                            "event_type": "fall_episode_candidate", "verification_status": "unverified",
                            "source_timestamp_seconds": 0, "evidence": {"maximum_confidence": .85}})
            subjects.append((route, event_id))
        deadline = monotonic() + 12
        while monotonic() < deadline and delivery.snapshot()["counts"]["delivered"] != 2:
            require(not delivery.snapshot()["last_error"], "gateway_dual_synthetic_delivery_failed")
            sleep(.05)
        require(delivery.snapshot()["counts"]["delivered"] == 2, "gateway_dual_synthetic_incomplete")
    finally:
        require(delivery.shutdown(5), "gateway_dual_synthetic_cleanup_failed")
        handler.close()
    rows = records(delivery.outbox.path)
    require(len(rows) == 2 and all(row["http"] == 201 for row in rows), "gateway_dual_synthetic_ack_invalid")
    duplicate = []
    for route, event_id in subjects:
        event = make_event(route.mapping, event_id, "fall", parse_utc(route.video_test_anchor_utc), confidence=.85)
        acknowledgment, status = GatewayClient(route).send(event)
        stored = next(row for row in rows if row["event_id"] == event_id)
        require(status == 200 and acknowledgment == stored["detection_id"], "gateway_dual_duplicate_invalid")
        duplicate.append({"source": route.mapping.local_source_id, "http": status, "detection_id": acknowledgment})
    denied = []
    for (own, _), (other, _) in (subjects, subjects[::-1]):
        crossed = own.model_copy(update={"mapping": other.mapping})
        event = make_event(other.mapping, str(uuid4()), "fall", parse_utc(other.video_test_anchor_utc), confidence=.85)
        try:
            GatewayClient(crossed).send(event)
        except DeliveryError as error:
            require(error.http == 403, "gateway_cross_camera_scope_status_invalid")
            denied.append({"source": own.mapping.local_source_id, "http": error.http})
        else:
            raise RuntimeError("gateway_cross_camera_scope_not_denied")
    return {"kind": "synthetic", "events": rows, "duplicates": duplicate, "cross_camera_denied": denied, "outbox_closed": True}


def synthetic_gait(fixture):
    row = fixture["synthetic_gait"]
    config = GatewaySettings.model_validate(gateway_values({
        "enabled": True, "audience": fixture["audience"], "base_url": fixture["base_url"],
        "source_id": row["mapping"]["source_id"], "key_id": row["key_id"], "mapping": row["mapping"],
    }, os.environ, "SILANSIA_AI_"))
    event = make_event(config.mapping, str(uuid4()), "gait", parse_utc(row["occurred_at"]), category="walking_normal")
    client = GatewayClient(config)
    detection_id, status = client.send(event)
    duplicate_id, duplicate_status = client.send(event)
    require(status == 201 and duplicate_status == 200 and detection_id == duplicate_id, "gateway_dual_gait_fixture_ack_invalid")
    return {"kind": "synthetic_gait_fixture", "category": "walking_normal", "event_id": event.event_id,
            "http": status, "duplicate_http": duplicate_status, "detection_id": detection_id}


def actual(root, fixture, config):
    import psutil
    from uvicorn import Server

    from silansia_ai.runtime.common import read_resources
    from silansia_ai.service.api import server_config
    from silansia_ai.service.application import Service
    from silansia_ai.service.configuration import Settings

    started = monotonic()
    admission = read_resources()
    admission["available_ram_mib"] = psutil.virtual_memory().available / 2**20
    require(admission["gpu_temperature_c"] is not None and admission["gpu_temperature_c"] < 70,
            "gateway_dual_thermal_preflight_blocked")
    require((admission["gpu_memory_total_mib"] or 0) - (admission["gpu_memory_used_mib"] or 0) >= 2048
            and admission["available_ram_mib"] >= 2350, "gateway_dual_resource_preflight_blocked")
    inputs = []
    for clip in fixture["clips"]:
        path = root / clip["path"]
        with path.open("rb") as stream:
            sha = hashlib.file_digest(stream, "sha256").hexdigest()
        require(sha == clip["sha256"], "gateway_dual_clip_hash_mismatch")
        inputs.append({"source_id": clip["source_id"], "source_type": "video", "source_path": clip["path"], "max_duration": 10})
    settings = Settings(env="test", runtime_mode="multi_inference", event_mode="gateway", gateway=config,
                        device="cuda:0", precision="fp16", profile="balanced", max_duration=15,
                        shared_startup_timeout=40,
                        thermal_sample_seconds=2, shutdown_timeout=5, save_events=True, sources=inputs)
    service = Service(settings, root=root)
    opener = build_opener(ProxyHandler({}))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        server = Server(server_config(service, port=port))
        thread = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()

        def get(path):
            try:
                response = opener.open(f"http://127.0.0.1:{port}{path}", timeout=.5)
            except HTTPError as error:
                response = error
            with response:
                return response.status, json.load(response)

        seen_ready = seen_partial = False
        observed_delivery = {}
        try:
            deadline = monotonic() + 64
            while monotonic() < deadline:
                try:
                    ready, health = get("/health/ready")
                    _, state = get("/api/v1/shared-inference")
                    _, observed_delivery = get("/api/v1/delivery")
                    _, capture = get("/api/v1/capture-sources")
                except OSError:
                    sleep(.05)
                    continue
                seen_ready |= ready == 200
                seen_partial |= health["reason"] == "partial_sources_ready"
                if state and state["scheduler_state"] == "failed":
                    break
                if (all(row["state"] == "completed" for row in capture["sources"]) and state
                        and state["temporal_context_count"] == 0
                        and not any(observed_delivery["counts"][name] for name in ("pending", "in_flight", "retry_scheduled"))):
                    break
                sleep(.05)
            else:
                raise RuntimeError("gateway_dual_video_timeout")
        finally:
            server.should_exit = True
            thread.join(9)
    with socket.socket() as probe:
        port_closed = probe.connect_ex(("127.0.0.1", port)) != 0
    shared = service.shared_snapshot()
    captures = service.capture_manager.snapshots()
    cleanup = (not thread.is_alive() and service.thread is not None and not service.thread.is_alive() and port_closed
               and service.resource_result == "released" and not service.shutdown_timed_out
               and not service.delivery_shutdown_timed_out and service.delivery.outbox.owner is None
               and shared is not None and shared.temporal_context_count == 0
               and all(row.cleanup == "released" and not row.worker_alive and not row.latest_frame_available for row in captures))
    output = service.run_dir / "events.jsonl"
    candidates = [json.loads(line) for line in output.read_text(encoding="utf-8").splitlines()] if output.exists() else []
    resource_data = [json.loads(line) for line in (service.run_dir / "resource-metrics.jsonl").read_text(encoding="utf-8").splitlines()]
    rows = records(service.delivery.outbox.path)
    worker = service.worker
    warmup_complete = shared is not None and shared.model_warmup_counts == {"fall": 1, "gait": 1}
    evidence = {"kind": "actual_model", "readiness_observed": seen_ready, "partial_readiness_observed": seen_partial,
                "candidate_events": candidates, "events": rows, "delivery": observed_delivery,
                "inference": asdict(shared) if shared else None, "capture": [asdict(row) for row in captures],
                "admission": admission, "resource_samples": resource_data, "elapsed_seconds": monotonic() - started,
                "startup_timeout_seconds": settings.shared_startup_timeout,
                "active_budget_seconds": settings.max_duration,
                "warmup": worker.warmup if worker else {},
                "warmup_gate_elapsed_seconds": worker.capture_started_at - worker.startup_started_at if warmup_complete else None,
                "runtime_failure": worker.failure if worker else None,
                "cleanup": cleanup, "diagnostic_port_closed": port_closed}
    evidence["passed"] = bool(cleanup and seen_ready and shared and shared.runtime_failure_count == 0
                              and shared.model_load_counts == shared.model_release_counts == {"fall": 1, "gait": 1}
                              and {row.source_id: row.captured_frames for row in captures} == {"local-video-1": 160, "local-video-2": 150}
                              and all(row.reason == "eof" for row in captures)
                              and all(row.models["fall"].effective_fps >= 4.5 and row.models["gait"].effective_fps >= 2.4
                                      for row in shared.sources)
                              and any(row["local_source_id"] == "local-video-1" and row["http"] == 201 for row in rows))
    return evidence


def main():
    mode, path = sys.argv[1:]
    require(mode in ("synthetic", "gait-fixture", "video"), "gateway_dual_mode_invalid")
    invocation = Path(path).resolve(strict=True)
    require(re.fullmatch(r"silansia-p94e1-[0-9a-f]{16}", invocation.name), "gateway_dual_root_invalid")
    fixture = json.loads((invocation / "gateway-client.json").read_text(encoding="utf-8"))
    require(re.fullmatch(r"http://127\.0\.0\.1:[0-9]{4,5}", fixture["base_url"]), "gateway_dual_origin_invalid")
    if mode == "gait-fixture":
        return synthetic_gait(fixture)
    root = invocation / "ai"
    require(root.resolve(strict=True) == root, "gateway_dual_artifact_root_invalid")
    config = gateway(fixture, mode)
    if mode == "synthetic":
        return synthetic(root, config)
    return actual(root, fixture, config)


if __name__ == "__main__":
    try:
        print("SILANSIA_RESULT " + json.dumps({"ok": True, "result": main()}, allow_nan=False))
    except Exception as error:
        code = str(error)
        reason = code if re.fullmatch(r"gateway_[a-z0-9_]+", code) else "gateway_dual_python_failed"
        print("SILANSIA_RESULT " + json.dumps({"ok": False, "reason": reason, "error_type": type(error).__name__}))
        sys.exit(1)
