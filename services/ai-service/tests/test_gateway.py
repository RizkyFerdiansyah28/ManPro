import io
import json
import sqlite3
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

from gateway_fixture import DETECTION_ID, NOW, SYNTHETIC_IDS, config, occurrence
from silansia_ai.gateway.client import DeliveryError, GatewayClient, retry_hint
from silansia_ai.gateway.contract import ENDPOINTS, fall_event, make_event, signed_headers
from silansia_ai.gateway.delivery import Delivery, GatewayHandler
from silansia_ai.gateway.outbox import Outbox, OutboxError


def fall(conf, event_id=None, when=None, confidence=.85):
    return make_event(conf.mapping, event_id or str(uuid4()), "fall", when or occurrence(), confidence=confidence)


class WireTest(unittest.TestCase):
    def test_maps_fall_only_allowlisted_fields_and_keeps_uuid(self):
        conf = config()
        candidate = {"source_id": "local-fixture-1", "event_id": SYNTHETIC_IDS[5], "verification_status": "unverified",
                     "event_type": "fall_episode_candidate", "source_timestamp_seconds": .125, "episode_id": "internal",
                     "anonymous_track_id": "fall-track-2", "evidence": {"maximum_confidence": .857251}}
        event = fall_event(candidate, conf.mapping, occurrence())
        self.assertEqual(json.loads(event.body), {
            "contract_version": "1", "external_event_id": SYNTHETIC_IDS[5], "event_type": "fall",
            "camera_id": SYNTHETIC_IDS[2], "camera_period_id": SYNTHETIC_IDS[3],
            "occurred_at": occurrence(NOW - 4.875).isoformat(timespec="microseconds").replace("+00:00", "Z"),
            "confidence": "0.85725",
        })
        with self.assertRaises(ValueError):
            fall_event(candidate | {"source_id": "local-video-9"}, conf.mapping, occurrence())

    def test_timestamp_uses_half_open_camera_period(self):
        conf = config()
        mapping = replace(conf.mapping, closed_at=occurrence().isoformat().replace("+00:00", "Z"))
        with self.assertRaises(ValueError):
            make_event(mapping, SYNTHETIC_IDS[5], "fall", occurrence())
        with self.assertRaises(ValueError):
            make_event(replace(conf.mapping, enabled=False), SYNTHETIC_IDS[5], "fall", occurrence())
        self.assertEqual(json.loads(fall(conf, confidence=-0.0).body)["confidence"], "0.00000")

    def test_gait_fixture_requires_explicit_supported_domain_category(self):
        conf = config()
        for category in ("walking_normal", "walking_abnormal", "no_walking_detected"):
            row = make_event(conf.mapping, SYNTHETIC_IDS[5], "gait", occurrence(), category=category)
            self.assertEqual(json.loads(row.body)["category"], category)
        for category in ("Normal", "Assistive", "Non Assistive", None):
            with self.assertRaises(ValueError):
                make_event(conf.mapping, SYNTHETIC_IDS[5], "gait", occurrence(), category=category)

    def test_signs_exact_bytes_path_nonce_and_timestamp(self):
        conf = config()
        event = fall(conf, SYNTHETIC_IDS[5])
        path, timestamp, nonce = ENDPOINTS["fall"], str(int(NOW)), "0" * 64
        signed = signed_headers(conf, path, event.body, timestamp, nonce)
        self.assertEqual(signed, signed_headers(conf, path, event.body, timestamp, nonce))
        for other in ((path, event.body + b" ", timestamp, nonce), (ENDPOINTS["gait"], event.body, timestamp, nonce),
                      (path, event.body, str(int(NOW) + 1), nonce), (path, event.body, timestamp, "1" * 64)):
            self.assertNotEqual(signed["Authorization"], signed_headers(conf, *other)["Authorization"])

    def client(self, status=201, payload=None, fields=None):
        conf = config()
        raw = json.dumps(payload if payload is not None else {
            "accepted": True, "duplicate": status == 200, "detection_id": DETECTION_ID,
        }).encode()
        response = io.BytesIO(raw)
        response.status = status
        response.getheader = lambda name: (fields or {}).get(name)
        connection = Mock()
        connection.getresponse.return_value = response
        return conf, GatewayClient(conf, clock=lambda: NOW, nonce=lambda: "0" * 64, connection=Mock(return_value=connection)), connection

    def test_transport_sends_signed_bytes_with_both_timeouts(self):
        conf, client, connection = self.client()
        event = fall(conf)
        self.assertEqual(client.send(event), (DETECTION_ID, 201))
        method, path = connection.request.call_args.args
        sent = connection.request.call_args.kwargs
        self.assertEqual((method, path, sent["body"]), ("POST", ENDPOINTS["fall"], event.body))
        self.assertEqual(sent["headers"], signed_headers(conf, path, event.body, str(int(NOW)), "0" * 64))
        connection.sock.settimeout.assert_called_once_with(conf.read_timeout_seconds)
        client.connection.assert_called_once_with("127.0.0.1", 18090, timeout=conf.connect_timeout_seconds)
        connection.close.assert_called_once()

    def test_duplicate_acknowledgment_must_use_200_and_correct_types(self):
        conf, client, _ = self.client(200)
        self.assertEqual(client.send(fall(conf)), (DETECTION_ID, 200))
        for status, payload in ((201, {"accepted": True, "duplicate": True, "detection_id": DETECTION_ID}),
                                (200, {"accepted": 1, "duplicate": True, "detection_id": DETECTION_ID}),
                                (201, {"accepted": True, "duplicate": False, "detection_id": "wrong"})):
            conf, client, _ = self.client(status, payload)
            with self.assertRaisesRegex(DeliveryError, "invalid_acknowledgment"):
                client.send(fall(conf))

    def test_http_failures_by_contract(self):
        outcomes = [(302, "redirect_rejected", False, True), (401, "unauthenticated_source", False, True),
                    (403, "source_scope_denied", False, True), (409, "event_conflict", False, False),
                    (422, "invalid_event", False, False), (429, "rate_limited", True, False),
                    (503, "gateway_unavailable", True, False)]
        for status, reason, retry, blocked in outcomes:
            with self.subTest(status=status):
                conf, client, connection = self.client(status, fields={"Retry-After": "2"})
                with self.assertRaises(DeliveryError) as caught:
                    client.send(fall(conf))
                self.assertEqual((caught.exception.code, caught.exception.retry, caught.exception.blocked),
                                 (reason, retry, blocked))
                self.assertEqual(caught.exception.retry_after, 2 if retry else None)
                self.assertEqual(connection.request.call_count, 1)
        conf, client, _ = self.client(409, {"error": {"code": "camera_state_changed"}})
        with self.assertRaises(DeliveryError) as caught:
            client.send(fall(conf))
        self.assertTrue(caught.exception.blocked)

    def test_connect_failure_read_timeout_and_mutated_body(self):
        for method, error, code in (("connect", ConnectionRefusedError("private"), "network_failure"),
                                    ("getresponse", TimeoutError("private"), "network_timeout")):
            conf, client, connection = self.client()
            getattr(connection, method).side_effect = error
            with self.assertRaisesRegex(DeliveryError, code):
                client.send(fall(conf))
            connection.close.assert_called_once()
        conf, client, connection = self.client()
        event = fall(conf)
        with self.assertRaisesRegex(DeliveryError, "invalid_local_payload"):
            client.send(replace(event, body=event.body + b" "))
        connection.connect.assert_not_called()

    def test_retry_after_date_and_malformed_hint(self):
        self.assertIsNone(retry_hint("bad value", NOW))
        self.assertGreater(retry_hint("Thu, 31 Dec 2026 00:00:00 GMT", NOW), 0)


class TempOutboxCase(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.root = Path(temporary.name).resolve()
        self.addCleanup(temporary.cleanup)

    def open(self, conf):
        box = Outbox(self.root, conf)
        box.open(NOW)
        self.addCleanup(box.close)
        return box


class OutboxTest(TempOutboxCase):
    def test_durable_duplicate_conflict_and_exclusive_owner(self):
        conf = config()
        box = self.open(conf)
        event = fall(conf)
        self.assertTrue(box.enqueue(event, NOW))
        self.assertFalse(box.enqueue(event, NOW))
        with self.assertRaisesRegex(OutboxError, "event_conflict"):
            box.enqueue(fall(conf, event.event_id, confidence=.5), NOW)
        with self.assertRaisesRegex(OutboxError, "already_owned"):
            self.open(conf)
        box.close()
        restored = self.open(conf)
        self.assertEqual(restored.claim(NOW).event, event)

    def test_in_flight_recovered_with_original_attempt_count_and_bytes(self):
        conf = config()
        box = self.open(conf)
        event = fall(conf)
        box.enqueue(event, NOW)
        self.assertEqual(box.claim(NOW).attempts, 1)
        box.close()
        restored = self.open(conf)
        retry = restored.claim(NOW)
        self.assertEqual((retry.event, retry.attempts), (event, 2))
        restored.finish(retry, "delivered", NOW, acknowledgment=DETECTION_ID, http=200)
        self.assertEqual(restored.snapshot()[0]["delivered"], 1)

    def test_capacity_scope_change_and_expiration_fail_closed(self):
        conf = config(outbox_capacity=1)
        box = self.open(conf)
        event = fall(conf)
        box.enqueue(event, NOW)
        with self.assertRaisesRegex(OutboxError, "outbox_full"):
            box.enqueue(fall(conf), NOW)
        box.close()
        changed = self.open(config(port=18091, event_expiration_seconds=1))
        self.assertIsNone(changed.claim(NOW))
        self.assertEqual(changed.snapshot()[0]["blocked"], 1)
        self.assertEqual(changed.snapshot()[2], "destination_scope_mismatch")
        changed.enqueue(fall(conf), NOW)
        self.assertEqual(changed.snapshot()[0]["expired"], 1)

    def test_database_failure_rolls_back_or_leaves_existing_event_unchanged(self):
        conf = config()
        box = self.open(conf)
        with patch("silansia_ai.gateway.outbox.sqlite3.connect", side_effect=sqlite3.OperationalError("private path")):
            with self.assertRaises(sqlite3.OperationalError):
                box.enqueue(fall(conf), NOW)
        self.assertEqual(sum(box.snapshot()[0].values()), 0)
        event = fall(conf)
        self.assertTrue(box.enqueue(event, NOW))
        with self.assertRaises(ValueError):
            with box.transaction() as db:
                db.execute("UPDATE events SET state='delivered' WHERE id=?", (event.event_id,))
                raise ValueError("fixture rollback")
        self.assertEqual(box.snapshot()[0]["pending"], 1)

    def test_failed_job_expires_without_refreshing_occurrence(self):
        conf = config(event_expiration_seconds=10)
        box = self.open(conf)
        box.enqueue(fall(conf), NOW)
        job = box.claim(NOW)
        box.finish(job, "retry_scheduled", NOW, next_at=NOW + 10)
        self.assertIsNone(box.claim(NOW + 10))
        self.assertEqual(box.snapshot()[0]["expired"], 1)


class DeliveryTest(TempOutboxCase):
    def test_bounded_shutdown_preserves_pending_events(self):
        conf = config()
        entered, release = Event(), Event()

        def slow(_event):
            entered.set()
            if not release.wait(2):
                raise DeliveryError("network_timeout", retry=True)
            return DETECTION_ID, 201

        delivery = Delivery(self.root, conf, lambda *_a, **_k: None, clock=lambda: NOW,
                            client=SimpleNamespace(send=slow))
        delivery.start()
        try:
            delivery.enqueue(fall(conf))
            delivery.enqueue(fall(conf))
            self.assertTrue(entered.wait(2))
            self.assertFalse(delivery.shutdown(.01))
            self.assertEqual(delivery.snapshot()["last_error"], "delivery_shutdown_timeout")
            recorded = delivery.outbox.snapshot()[0]
            self.assertEqual((recorded["in_flight"], recorded["pending"]), (1, 1))
        finally:
            release.set()
            self.assertTrue(delivery.shutdown(2))
        restored = self.open(conf)
        self.assertEqual(restored.snapshot()[0]["delivered"], 1)
        self.assertEqual(restored.claim(NOW).attempts, 1)

    def test_bounded_backoff_and_attempt_exhaustion_use_fake_clock(self):
        conf = config(max_attempts=3)
        time = [NOW]
        calls, logs = [], []

        def failure(event):
            calls.append(event)
            raise DeliveryError("gateway_unavailable", retry=True, retry_after=4, http=503)

        delivery = Delivery(self.root, conf, lambda *a, **k: logs.append((a,k)), clock=lambda: time[0],
                            jitter=lambda *_: 1, client=SimpleNamespace(send=failure))
        delivery.outbox.open(NOW)
        self.addCleanup(delivery.outbox.close)
        event = fall(conf)
        delivery.enqueue(event)
        self.assertTrue(delivery.step())
        time[0] += 3
        self.assertFalse(delivery.step())
        time[0] += 1
        self.assertTrue(delivery.step())
        time[0] += 4
        self.assertTrue(delivery.step())
        self.assertFalse(delivery.step())
        self.assertEqual(calls, [event, event, event])
        delivery.refresh()
        status = delivery.snapshot()
        self.assertEqual((status["counts"]["dead_letter"], status["last_error"]), (1, "attempts_exhausted"))
        self.assertNotIn(conf.secret.get_secret_value(), repr(logs))

    def test_handler_suppresses_raw_gait_and_worker_blocks_inserted_gait(self):
        conf = config()
        client = Mock()
        delivery = Delivery(self.root, conf, lambda *_a, **_k: None, clock=lambda: NOW, client=client)
        delivery.outbox.open(NOW)
        self.addCleanup(delivery.outbox.close)
        local = Mock()
        handler = GatewayHandler(delivery, local)
        handler.handle({"event_type": "gait_observation_candidate", "label": "Normal"})
        local.handle.assert_called_once()
        self.assertEqual(delivery.snapshot()["gait_suppressed_count"], 1)
        event = make_event(conf.mapping, SYNTHETIC_IDS[5], "gait", occurrence(), category="walking_normal")
        delivery.outbox.enqueue(event, NOW)
        self.assertTrue(delivery.step())
        delivery.refresh()
        self.assertEqual(delivery.snapshot()["counts"]["blocked"], 1)
        client.send.assert_not_called()
