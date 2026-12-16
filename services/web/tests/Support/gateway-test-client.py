"""Disposable Gateway integration driver. It only speaks HTTP and local SQLite."""

import hashlib
import json
import re
import socket
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Thread
from time import monotonic, sleep
from urllib.error import HTTPError
from urllib.request import ProxyHandler, build_opener
from uuid import uuid4

from silansia_ai.gateway.client import DeliveryError, GatewayClient
from silansia_ai.gateway.configuration import GatewaySettings
from silansia_ai.gateway.contract import make_event, parse_utc, utc_text
from silansia_ai.gateway.delivery import Delivery


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def settings(fixture, camera, database, **overrides):
    row = fixture["cameras"][camera]
    return GatewaySettings(
        enabled=True,
        base_url=fixture["base_url"],
        source_id=fixture["source_id"],
        key_id=fixture["key_id"],
        audience=fixture["audience"],
        secret=fixture["secret"],
        mapping={
            "source_id": fixture["source_id"], "local_source_id": "local-video-1",
            "source_type": "video", "enabled": True,
            **{key: row[key] for key in ("camera_id", "camera_period_id", "opened_at", "closed_at")},
        },
        outbox_path=database,
        **overrides,
    )


def enqueue_fall(root, config, event):
    delivery = Delivery(root, config, lambda *_args, **_fields: None)
    delivery.start()
    try:
        require(delivery.enqueue(event), "gateway_synthetic_enqueue_failed")
        deadline = monotonic() + 10
        while monotonic() < deadline:
            snapshot = delivery.snapshot()
            if snapshot["counts"]["delivered"] == 1:
                break
            require(not snapshot["last_error"], "gateway_synthetic_delivery_failed")
            sleep(.03)
        else:
            raise RuntimeError("gateway_synthetic_timeout")
        row = outbox_row(delivery.outbox.path)
        require(row["attempts"] == 1, "gateway_synthetic_attempt_mismatch")
        return row
    finally:
        require(delivery.shutdown(5), "gateway_synthetic_shutdown_unverified")


def outbox_row(path):
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)
    try:
        rows = db.execute("SELECT id,state,attempts,acknowledgment,response_status,occurred_at FROM events").fetchall()
    finally:
        db.close()
    require(len(rows) == 1, "gateway_outbox_expected_one_event")
    names = ("event_id", "state", "attempts", "detection_id", "http", "occurred_at")
    return dict(zip(names, rows[0]))


def synthetic(mode, root, fixture, config):
    occurred = parse_utc(fixture["occurred_at"])
    event_id = fixture["synthetic_id"]
    event = make_event(config.mapping, event_id, "fall", occurred, confidence=.85)
    if mode == "fall":
        row = enqueue_fall(root, config, event)
        require(row["state"] == "delivered" and row["http"] == 201, "gateway_fall_response_invalid")
        return row
    if mode == "duplicate":
        client = GatewayClient(config)
        detection, status = client.send(event)
        require(status == 200, "gateway_duplicate_response_invalid")
        conflict = make_event(config.mapping, event_id, "fall", occurred, confidence=.65)
        try:
            client.send(conflict)
        except DeliveryError as error:
            require(error.http == 409 and error.code == "event_conflict", "gateway_conflict_response_invalid")
        else:
            raise RuntimeError("gateway_conflict_was_accepted")
        return {"http": status, "conflict_http": 409, "detection_id": detection, "event_id": event_id}
    rows = []
    for camera, category in (("vip", "walking_normal"), ("shared", "walking_abnormal"), ("shared", "no_walking_detected")):
        conf = settings(fixture, camera, "artifacts/state/unused.sqlite3")
        event = make_event(conf.mapping, str(uuid4()), "gait", occurred, confidence=.85, category=category)
        client = GatewayClient(conf)
        detection, status = client.send(event)
        duplicate, duplicate_status = client.send(event)
        require(status == 201 and detection == duplicate and duplicate_status == 200, "gateway_gait_response_invalid")
        rows.append({"category": category, "camera": camera, "http": status, "duplicate_http": duplicate_status,
                     "detection_id": detection, "event_id": event.event_id})
    return rows


def video(root, fixture, *, demo=False):
    from uvicorn import Server

    from silansia_ai.runtime.common import read_resources
    from silansia_ai.service.api import server_config
    from silansia_ai.service.application import Service
    from silansia_ai.service.configuration import Settings

    temperature = read_resources()["gpu_temperature_c"]
    require(temperature is not None and temperature < 70, "gateway_video_thermal_preflight_blocked")
    if "video_anchor" in fixture:
        require(fixture["cameras"]["vip"]["source_type"] == "uploaded_video"
                and fixture["cameras"]["vip"]["closed_at"] is None, "gateway_video_mapping_denied")
    start = fixture.get("video_anchor") or utc_text(datetime.now(timezone.utc) - timedelta(seconds=45))
    source_path = fixture.get("video_path", "artifacts/samples/fall/public/fall-01.mp4")
    if "video_path" in fixture:
        require(source_path == "artifacts/samples/fall/public/fall-01-h264.mp4", "gateway_video_path_denied")
        camera = fixture["cameras"]["vip"]
        actual_hash = hashlib.sha256((root / source_path).read_bytes()).hexdigest()
        require(actual_hash == camera["ai_sha256"] == camera["cctv_sha256"], "gateway_video_source_hash_mismatch")
    else:
        actual_hash = None
    if demo:
        start = utc_text(max(parse_utc(start), datetime.now(timezone.utc) - timedelta(seconds=30)))
    config = settings(fixture, "vip", "artifacts/state/video.sqlite3", video_test_anchor_utc=start)
    service = Service(Settings(env="test", event_mode="gateway", gateway=config, source_enabled=True,
                               source_path=source_path, profile="balanced", device="cuda:0", precision="fp16",
                               max_duration=15), root=root)
    opener = build_opener(ProxyHandler({}))
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        server = Server(server_config(service, port=port))
        thread = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()

        def get(path):
            try:
                response = opener.open(f"http://127.0.0.1:{port}{path}", timeout=1)
            except HTTPError as error:
                response = error
            with response:
                return response.status, json.load(response)

        ready_seen = available_seen = live_seen = False
        try:
            deadline = monotonic() + 48
            while monotonic() < deadline:
                try:
                    _, source = get("/api/v1/sources")
                    live, _ = get("/health/live")
                    ready, _ = get("/health/ready")
                    _, status = get("/api/v1/status")
                    _, delivery = get("/api/v1/delivery")
                    _, metrics = get("/api/v1/metrics")
                except OSError:
                    sleep(.05)
                    continue
                ready_seen |= ready == 200
                live_seen |= live == 200
                available_seen |= delivery["end_to_end_available"]
                sampled_at = datetime.now(timezone.utc).timestamp()
                require(source["state"] not in ("failed", "unavailable"), "gateway_video_source_failed")
                require(not delivery["last_error"], "gateway_video_delivery_failed")
                if source["state"] == "completed" and (delivery["counts"]["delivered"] or not metrics["fall_candidate_count"]):
                    break
                sleep(.05)
            else:
                raise RuntimeError("gateway_video_timeout")
        finally:
            server.should_exit = True
            thread.join(8)
        require(not thread.is_alive() and service.health.status().state == "stopped"
                and service.delivery.outbox.owner is None and service.resource_result == "released",
                "gateway_video_cleanup_unconfirmed")
    require(metrics["fall_inference_count"] > 0 and metrics["gait_inference_count"] > 0 and ready_seen,
            "gateway_video_inference_unverified")
    candidate = outbox_row(service.delivery.outbox.path) if metrics["fall_candidate_count"] else None
    if candidate:
        require(candidate["http"] == 201 and candidate["state"] == "delivered", "gateway_video_acknowledgment_invalid")
        if delivery["last_success_age_seconds"] is not None:
            candidate["acknowledged_at_epoch_ms"] = round((sampled_at - delivery["last_success_age_seconds"]) * 1000)
    return {
        "session_id": source["session_id"], "candidate": candidate, "delivery": delivery, "metrics": metrics,
        "readiness_observed": ready_seen, "end_to_end_observed": available_seen, "liveness_observed": live_seen,
        "service_status": status["state"], "cleanup": True,
        "preflight_temperature_c": temperature, "diagnostic_port": port, "synthetic_anchor": start,
        "source_sha256": actual_hash,
    }


def main(mode, path):
    invocation = Path(path).resolve(strict=True)
    require(re.fullmatch(r"silansia-p94e1-[0-9a-f]{16}", invocation.name), "gateway_python_root_invalid")
    fixture = json.loads((invocation / "gateway-client.json").read_text(encoding="utf-8"))
    require(re.fullmatch(r"http://127\.0\.0\.1:[0-9]{4,5}", fixture["base_url"]), "gateway_python_origin_invalid")
    root = invocation / "ai"
    root.mkdir(exist_ok=True)
    if mode in ("video", "demo-video"):
        return video(root, fixture, demo=mode == "demo-video")
    if mode == "browser-fall":
        config = settings(fixture, "vip", "artifacts/state/browser-fall.sqlite3")
        event = make_event(config.mapping, str(uuid4()), "fall", parse_utc(fixture["occurred_at"]), confidence=.85)
        return enqueue_fall(root, config, event)
    require(mode in ("fall", "duplicate", "gait"), "gateway_python_mode_invalid")
    return synthetic(mode, root, fixture, settings(fixture, "vip", "artifacts/state/synthetic.sqlite3"))


if __name__ == "__main__":
    try:
        print("SILANSIA_RESULT " + json.dumps({"ok": True, "result": main(*sys.argv[1:])}), flush=True)
    except Exception as error:
        reason = str(error) if type(error) is RuntimeError and re.fullmatch(r"gateway_[a-z0-9_]+", str(error)) else "gateway_python_failed"
        print("SILANSIA_RESULT " + json.dumps({"ok": False, "reason": reason, "failure_class": type(error).__name__}), flush=True)
        sys.exit(1)
