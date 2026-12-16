"""Smoke test mock HTTP dan kompatibilitas PHP tanpa database."""

import argparse
import hmac
import json
import subprocess
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
from threading import Thread
from time import monotonic, sleep

from gateway_fixture import DETECTION_ID, NOW, SYNTHETIC_IDS, config, occurrence
from silansia_ai.gateway.contract import ENDPOINTS, make_event, signed_headers
from silansia_ai.gateway.delivery import Delivery


def cross_language(php):
    conf = config()
    vectors = []
    for kind, kwargs in (("fall", {}), ("gait", {"category": "walking_abnormal"})):
        event = make_event(conf.mapping, SYNTHETIC_IDS[5], kind, occurrence(), confidence=.85, **kwargs)
        path = ENDPOINTS[kind]
        vectors.append({"headers": signed_headers(conf, path, event.body, str(int(NOW)), "1" * 64),
                        "body": event.body.decode("ascii"), "path": path, "audience": conf.audience,
                        "secret": conf.secret.get_secret_value(), "external_id": f"v1:{conf.source_id}:{event.event_id}"})
    script = Path(__file__).resolve().parents[2] / "web/tests/Support/ai-python-v1-contract.php"
    result = subprocess.run([php, str(script)], input=json.dumps(vectors), text=True, capture_output=True, timeout=10)
    if result.returncode:
        row = json.loads(result.stdout) if result.stdout.startswith("{") else {"ok": False}
        raise RuntimeError(f"Vector PHP gagal: {row.get('failure_class', 'php_process_failure')}")
    output = json.loads(result.stdout)
    assert output == {"ok": True, "verified": ["fall", "gait"]}
    return output


def mock_gateway():
    received, accepted, nonces, requests = [], {}, set(), []
    clock = [NOW]

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            timestamp, nonce = self.headers["X-Silansia-Timestamp"], self.headers["X-Silansia-Nonce"]
            expected = signed_headers(conf, ENDPOINTS["fall"], body, timestamp, nonce)
            if self.path != ENDPOINTS["fall"] or nonce in nonces or not all(
                hmac.compare_digest(self.headers.get(name, ""), value) for name, value in expected.items()
            ):
                self.send_error(401)
                return
            nonces.add(nonce)
            payload = json.loads(body)
            event_id = payload["external_event_id"]
            requests.append(body)
            if event_id not in accepted:
                accepted[event_id] = DETECTION_ID
                self.close_connection = True
                received.append("response_lost")
                return
            if len(requests) == 2:
                self.send_response(429)
                self.send_header("Retry-After", "1")
                self.end_headers()
                received.append(429)
                return
            response = json.dumps({"accepted": True, "duplicate": True, "detection_id": accepted[event_id]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)
            received.append(200)

    with TemporaryDirectory() as temporary, HTTPServer(("127.0.0.1", 0), Handler) as server:
        conf = config(server.server_port, retry_base_seconds=.1)
        root = Path(temporary).resolve()
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        log = []

        def delivery():
            return Delivery(root, conf, lambda *a, **k: log.append((a,k)), clock=lambda: clock[0], jitter=lambda *_: 1)

        first = delivery()
        second = delivery()
        event = make_event(conf.mapping, SYNTHETIC_IDS[5], "fall", occurrence(), confidence=.85)
        try:
            first.outbox.open(clock[0])
            first.enqueue(event)
            assert first.step() and first.outbox.snapshot()[0]["retry_scheduled"] == 1
            first.outbox.close()
            clock[0] += 1
            second.start()
            until = monotonic() + 3
            while monotonic() < until and second.snapshot()["last_http_status"] != 429:
                sleep(.01)
            assert second.snapshot()["last_http_status"] == 429
            assert second.snapshot()["health"] == "degraded"
            clock[0] += 1
            second.wake.set()
            until = monotonic() + 3
            while monotonic() < until and second.snapshot()["counts"]["delivered"] != 1:
                sleep(.01)
            with second.outbox.transaction() as db:
                row = db.execute("SELECT state, attempts, acknowledgment FROM events WHERE id=?", (event.event_id,)).fetchone()
            assert row == ("delivered", 3, DETECTION_ID)
            assert received == ["response_lost", 429, 200]
            assert len(set(requests)) == len(accepted) == 1 and len(nonces) == 3
            assert conf.secret.get_secret_value() not in repr(log)
            result = {"test": "mock_http", "request_statuses": received, "event_id": event.event_id,
                      "payload": json.loads(event.body), "unique_nonces": len(nonces), "outbox_state": row[0],
                      "attempts": row[1], "acknowledgment": row[2], "simulated_records": len(accepted),
                      "service_restart": True}
        finally:
            first.outbox.close()
            assert second.shutdown(2)
            server.shutdown()
            thread.join(2)
        result["cleanup"] = not thread.is_alive() and second.outbox.owner is None
        assert result["cleanup"]
        return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("mock", "php-contract"))
    parser.add_argument("--php", default="php")
    args = parser.parse_args()
    result = mock_gateway() if args.mode == "mock" else cross_language(args.php)
    output = Path("artifacts/outputs/gateway")
    output.mkdir(parents=True, exist_ok=True)
    run = Path(mkdtemp(prefix="run-", dir=output))
    (run / f"{args.mode}.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(f"{args.mode} PASS {run}")


if __name__ == "__main__":
    main()
