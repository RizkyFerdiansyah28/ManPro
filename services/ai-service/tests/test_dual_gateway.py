import json
import sqlite3
import unittest
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from pydantic import ValidationError

from silansia_ai.gateway.client import DeliveryError
from silansia_ai.gateway.configuration import GatewaySettings, gateway_values
from silansia_ai.gateway.contract import ENDPOINTS, gait_event, make_event, parse_utc, signed_headers
from silansia_ai.gateway.delivery import Delivery, GatewayHandler
from silansia_ai.gateway.outbox import OutboxError
from silansia_ai.service.configuration import Settings
from silansia_ai.service.event_dispatcher import LocalEventHandler


IDS = ("local-video-1", "local-video-2")
NOW = datetime(2026, 12, 14, tzinfo=timezone.utc).timestamp()
CAPTURE = [{"source_id": key, "source_type": "video", "source_path": f"artifacts/samples/{key}.mp4"} for key in IDS]


def values():
    return {"enabled": True, "base_url": "http://127.0.0.1:64210", "audience": "silansia-test.ai8d", "sources": [
        {"key_id": str(uuid4()), "credential_ref": f"SILANSIA_AI_GATEWAY_SOURCE_{i}_SECRET",
         "video_test_anchor_utc": "2026-12-13T23:59:58Z", "mapping": {
             "local_source_id": key, "source_type": "video", "source_id": str(uuid4()),
             "camera_id": str(uuid4()), "camera_period_id": str(uuid4()), "enabled": True,
             "opened_at": "2026-12-13T23:00:00Z",
         }} for i, key in enumerate(IDS)
    ]}


def configure(data):
    env = {row["credential_ref"]: f"synthetic-secret-{i:02d}-0123456789abcd" for i, row in enumerate(data["sources"])}
    return GatewaySettings.model_validate(gateway_values(data, env, "SILANSIA_AI_"))


class DualConfigTest(unittest.TestCase):
    def test_two_enabled_sources_match_explicit_mapping(self):
        gateway = configure(values())
        settings = Settings(runtime_mode="multi_inference", env="test", event_mode="gateway", sources=CAPTURE, gateway=gateway)
        self.assertEqual(tuple(route.mapping.local_source_id for route, _ in settings.gateway.routes()), IDS)

    def test_duplicate_scope_inactive_period_and_gait_rejected(self):
        for field in ("local_source_id", "camera_period_id", "camera_id", "source_id"):
            data = values()
            data["sources"][1]["mapping"][field] = data["sources"][0]["mapping"][field]
            with self.subTest(field=field), self.assertRaises(ValidationError):
                configure(data)
        data = values()
        data["sources"][0]["mapping"]["closed_at"] = "2026-12-14T00:01:00Z"
        with self.assertRaises(ValidationError):
            configure(data)
        data = values()
        data["sources"][0]["allowed_event_types"] = ["gait"]
        with self.assertRaises(ValidationError):
            configure(data)

    def test_missing_mapping_wrong_runtime_and_inline_secret_rejected(self):
        data = values()
        data["sources"].pop()
        gateway = configure(data)
        for overrides in ({}, {"env": "development"}, {"runtime_mode": "capture_only"}, {"runtime_mode": "inference", "sources": None}):
            with self.subTest(overrides=overrides), self.assertRaises(ValidationError):
                Settings(**({"runtime_mode": "multi_inference", "env": "test", "event_mode": "gateway",
                             "sources": CAPTURE, "gateway": gateway} | overrides))
        with self.assertRaisesRegex(ValueError, "belum lengkap"):
            gateway_values(values(), {}, "SILANSIA_AI_")
        data = values()
        data["sources"][0]["secret"] = "should-never-be-accepted-from-toml"
        with self.assertRaisesRegex(ValueError, "environment proses"):
            configure(data)


class DualOutboxTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.data = values()
        self.gateway = configure(self.data)
        self.clock = NOW
        self.sessions = {key: str(uuid4()) for key in IDS}
        self.calls = []
        self.failures = {}

    def delivery(self, config=None):
        fixture = self

        class Client:
            def __init__(self, route, *, clock):
                self.route = route
                self.clock = clock

            def send(self, event):
                key = self.route.mapping.local_source_id
                headers = signed_headers(self.route, ENDPOINTS[event.kind], event.body, str(int(self.clock())), "a" * 64)
                fixture.calls.append((key, event, headers))
                if key in fixture.failures:
                    raise fixture.failures[key]
                return str(uuid4()), 201

        worker = Delivery(self.root, config or self.gateway, lambda *_a, **_k: None, clock=lambda: self.clock,
                          jitter=lambda *_: 1, client_factory=Client)
        worker.outbox.open(self.clock)
        self.addCleanup(worker.shutdown, 1)
        return worker

    def event(self, index, kind="fall"):
        source = self.gateway.sources[index]
        return make_event(source.mapping, str(uuid4()), kind, datetime.fromtimestamp(NOW - 1, timezone.utc),
                          confidence=.85, category="walking_normal" if kind == "gait" else None)

    def enqueue(self, worker, index, event, episode=None):
        return worker.enqueue(event, source_id=IDS[index], session_id=self.sessions[IDS[index]], episode_id=episode or str(uuid4()))

    def test_independent_authentication_shared_storage_and_stable_duplicate(self):
        worker = self.delivery()
        events = [self.event(0), self.event(1)]
        first_episode = str(uuid4())
        self.assertTrue(self.enqueue(worker, 0, events[0], first_episode))
        self.assertFalse(self.enqueue(worker, 0, events[0], first_episode))
        with self.assertRaisesRegex(OutboxError, "outbox_event_conflict"):
            self.enqueue(worker, 0, events[0], str(uuid4()))
        self.assertTrue(self.enqueue(worker, 1, events[1]))
        self.assertTrue(worker.step())
        self.assertTrue(worker.step())
        by_source = {key: (event, headers) for key, event, headers in self.calls}
        for i, (route, _) in enumerate(self.gateway.routes()):
            event, headers = by_source[IDS[i]]
            self.assertEqual(event, events[i])
            self.assertEqual(headers["X-Silansia-Source"], route.source_id)
            self.assertEqual(headers["X-Silansia-Key"], route.key_id)
            self.assertEqual(json.loads(event.body)["camera_period_id"], route.mapping.camera_period_id)
        self.assertNotEqual(by_source[IDS[0]][1]["Authorization"], by_source[IDS[1]][1]["Authorization"])
        with closing(sqlite3.connect(worker.outbox.path)) as db:
            rows = db.execute("SELECT local_source_id,session_id,state FROM events ORDER BY local_source_id").fetchall()
        self.assertEqual(rows, [(key, self.sessions[key], "delivered") for key in IDS])

    def test_retry_and_block_only_affect_their_own_source(self):
        worker = self.delivery()
        self.failures[IDS[0]] = DeliveryError("rate_limited", retry=True, http=429)
        self.enqueue(worker, 0, self.event(0))
        self.assertTrue(worker.step())
        self.enqueue(worker, 1, self.event(1))
        self.clock += 1
        self.assertTrue(worker.step())
        self.assertEqual([key for key, *_ in self.calls], list(IDS))
        self.failures[IDS[0]] = DeliveryError("source_scope_denied", blocked=True, http=403)
        self.assertTrue(worker.step())
        a, b = worker.source_snapshots()
        self.assertEqual((a["counts"]["blocked"], a["retries"], a["last_error"]), (1, 1, "source_scope_denied"))
        self.assertEqual((b["counts"]["delivered"], b["attempts"], b["last_error"]), (1, 1, None))

    def test_restart_blocks_changed_route_and_recovers_unchanged_body(self):
        first = self.delivery()
        keep = self.event(1)
        self.enqueue(first, 0, self.event(0))
        self.enqueue(first, 1, keep)
        first.shutdown(1)
        self.data["sources"][0]["key_id"] = str(uuid4())
        second = self.delivery(configure(self.data))
        self.assertTrue(second.step())
        self.assertEqual([(key, event) for key, event, _ in self.calls], [(IDS[1], keep)])
        self.assertEqual(second.outbox.snapshot()[0]["blocked"], 1)

    def test_cross_source_payload_and_gait_denied_before_enqueue(self):
        worker = self.delivery()
        with self.assertRaisesRegex(DeliveryError, "invalid_local_payload"):
            self.enqueue(worker, 1, self.event(0))
        with self.assertRaisesRegex(DeliveryError, "actual_gait_disabled"):
            self.enqueue(worker, 0, self.event(0, "gait"))
        self.assertEqual(worker.outbox.snapshot()[0]["pending"], 0)

    def test_temporal_gait_mapping_uses_only_validated_labels_and_bout_uuid(self):
        self.data["sources"][0]["allowed_event_types"] = ["fall", "gait"]
        self.data["gait_enabled"] = True
        self.clock += 5
        with patch("silansia_ai.gateway.contract.VALIDATED_GAIT_CLASSES", frozenset({"Normal"})):
            config = configure(self.data)
            worker = self.delivery(config)
            handler = GatewayHandler(worker, LocalEventHandler())
            for key in IDS:
                handler.bind_session(key, self.sessions[key])
            candidate = {"source_id": IDS[0], "runtime_session_id": self.sessions[IDS[0]], "event_id": str(uuid4()),
                         "source_timestamp_seconds": 2.25, "event_type": "gait_observation_candidate",
                         "verification_status": "experimental",
                         "evidence": {"observation_duration_seconds": 2, "valid_samples": 7,
                                      "dominant_raw_class": "Normal", "class_consistency": 1, "raw_class_counts": {"Normal": 7},
                                      "class_proportions": {"Normal": 1}, "mean_confidence_by_class": {"Normal": .9},
                                      "movement_state": "walking_candidate", "normalized_displacement": .8,
                                      "direction_consistency": 1, "mask_samples": 7, "track_continuity": True}}
            handler.handle(candidate)
            handler.handle(candidate)
            handler.handle(candidate | {"event_id": str(uuid4()), "source_id": IDS[1], "runtime_session_id": self.sessions[IDS[1]]})
            for raw, category in (("Assistive", "walking_abnormal"), ("Non Assistive", "walking_abnormal"), ("Unknown", None)):
                other = candidate | {"event_id": str(uuid4()), "evidence": candidate["evidence"] | {
                    "dominant_raw_class": raw, "raw_class_counts": {raw: 7}, "class_proportions": {raw: 1},
                    "mean_confidence_by_class": {raw: .9},
                }}
                handler.handle(other)
                if category:
                    route = config.sources[0]
                    with patch("silansia_ai.gateway.contract.VALIDATED_GAIT_CLASSES", frozenset({raw})):
                        wire = gait_event(other, route.mapping, parse_utc(route.video_test_anchor_utc))
                    self.assertEqual(json.loads(wire.body)["category"], category)
            self.enqueue(worker, 1, self.event(1))
            self.assertTrue(worker.step())
            self.assertTrue(worker.step())
            self.assertFalse(worker.step())
            self.assertCountEqual([(key, event.kind) for key, event, _ in self.calls], [(IDS[0], "gait"), (IDS[1], "fall")])
            gait = next(event for _, event, _ in self.calls if event.kind == "gait")
            self.assertEqual(gait.event_id, candidate["event_id"])
            self.assertEqual(json.loads(gait.body)["category"], "walking_normal")
            self.assertEqual(worker.source_snapshots()[0]["gait_delivered"], 1)
            self.assertEqual(worker.snapshot()["gait_suppressed_count"], 4)

    def test_old_session_candidate_is_local_only_and_peer_can_deliver(self):
        worker = self.delivery()
        handler = GatewayHandler(worker, LocalEventHandler())
        for key in IDS:
            handler.bind_session(key, self.sessions[key])
            handler.handle({"source_id": key, "runtime_session_id": str(uuid4()) if key == IDS[0] else self.sessions[key],
                            "event_id": str(uuid4()), "episode_id": str(uuid4()), "event_type": "fall_episode_candidate",
                            "verification_status": "unverified", "source_timestamp_seconds": 1,
                            "evidence": {"maximum_confidence": .8}})
        self.assertTrue(worker.step())
        self.assertEqual([key for key, _, _ in self.calls], [IDS[1]])
        self.assertEqual(worker.source_snapshots()[0]["last_error"], "event_mapping_failed")
