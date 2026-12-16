"""Verifikasi HTTP nyata di socket loopback yang dimiliki invocation ini."""

import argparse
import json
import socket
import sys
from pathlib import Path
from threading import Thread
from time import monotonic, sleep
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, build_opener

from uvicorn import Server

from fixtures import Fixture
from silansia_ai.service.api import server_config
from silansia_ai.service.application import Service
from silansia_ai.service.configuration import configure

ENDPOINTS = ("/health/live", "/health/ready", "/api/v1/status", "/api/v1/models", "/api/v1/sources", "/api/v1/metrics")


def wait_for(check, limit):
    until = monotonic() + limit
    while monotonic() < until:
        if result := check():
            return result
        sleep(.025)
    raise AssertionError("Batas tunggu pengujian HTTP tercapai.")


def run(mode):
    options = ["--save-service-log"]
    fixture = None
    if mode == "mock":
        options += ["--device", "cpu", "--source", "artifacts/samples/fixture.mp4", "--source-id", "local-fixture-1"]
        fixture = Fixture(block=True)
    elif mode == "video":
        options += ["--source", "artifacts/samples/fall/public/fall-01.mp4", "--profile", "balanced", "--max-duration", "15"]
    service = Service(configure(options, environ={}), **(fixture.service_kwargs() if fixture else {}))
    evidence = {"mode": mode, "checks": {}}
    opener = build_opener(ProxyHandler({}))

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        evidence["listener"] = {"host": "127.0.0.1", "port": port}
        server = Server(server_config(service, port=port))
        thread = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()

        def http(path):
            started = monotonic()
            try:
                response = opener.open(f"http://127.0.0.1:{port}{path}", timeout=1)
            except HTTPError as error:
                response = error
            with response:
                return {"http": response.code, "body": json.load(response),
                        "elapsed_ms": round((monotonic() - started) * 1000, 3)}

        def snapshot(name):
            rows = {path: http(path) for path in ENDPOINTS}
            evidence["checks"][name] = rows
            assert rows["/health/live"]["http"] == 200
            assert all(rows[path]["http"] == 200 for path in ENDPOINTS[2:])
            return rows

        def listening():
            try:
                return http("/health/live")["http"] == 200
            except (URLError, TimeoutError, ConnectionError):
                return False

        try:
            wait_for(listening, 10)
            initial = snapshot("initial")
            assert initial["/health/ready"]["http"] == 503
            if mode == "idle":
                assert initial["/api/v1/status"]["body"]["state"] == "idle"
                assert initial["/api/v1/models"]["body"] == {"fall": "not_loaded", "gait": "not_loaded"}
                assert initial["/api/v1/sources"]["body"]["state"] == "inactive"
                assert "torch" not in sys.modules and "cv2" not in sys.modules
            else:
                if fixture:
                    assert fixture.entered.wait(2)
                    blocked = snapshot("inference_blocked")
                    assert blocked["/health/ready"]["http"] == 503
                    fixture.resume.set()

                def ready():
                    row = http("/health/ready")
                    state = http("/api/v1/status")["body"]
                    if state["state"] == "failed":
                        snapshot("diagnosis")
                        raise AssertionError(f"Worker gagal: {state['reason']}")
                    return row if row["http"] == 200 else None

                evidence["ready_observed"] = wait_for(ready, 36)
                snapshot("running")
                wait_for(lambda: http("/api/v1/sources")["body"]["state"] == "completed", 18)
                completed = snapshot("completed")
                assert completed["/health/ready"]["http"] == 503
                metrics = completed["/api/v1/metrics"]["body"]
                assert metrics["fall_inference_count"] > 0 and metrics["gait_inference_count"] > 0
                assert metrics["local_event_failure_count"] == 0
                if fixture:
                    assert len(fixture.events) == metrics["fall_candidate_count"] == 1
            evidence["checks_passed"] = True
        finally:
            if fixture:
                fixture.resume.set()
            server.should_exit = True
            thread.join(service.settings.shutdown_timeout + 3)
            evidence["shutdown"] = {
                "server_thread_finished": not thread.is_alive(), "state": service.health.status().state,
                "models": service.health.status().models.model_dump(), "resources": service.resource_result,
                "timed_out": service.shutdown_timed_out, "worker_alive": service.health.status().worker_alive,
            }
            if fixture:
                evidence["shutdown"]["fixture_cleanup_order"] = fixture.calls[-4:]
            if service.run_dir is not None:
                result = service.run_dir / "health-check-results.json"
                result.write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf-8")
                print(result.relative_to(Path.cwd()), flush=True)
        assert not thread.is_alive() and not service.shutdown_timed_out
        assert service.health.status().state == "stopped"
        if mode != "idle":
            assert service.resource_result == "released"
            assert service.health.status().models.model_dump() == {"fall": "released", "gait": "released"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["idle", "mock", "video"])
    run(parser.parse_args().mode)
