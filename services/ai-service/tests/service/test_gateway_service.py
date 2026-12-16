import hashlib
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Event
from time import monotonic, sleep, time
from types import SimpleNamespace
from uuid import uuid4

from fastapi.testclient import TestClient

from fixtures import Fixture
from silansia_ai.gateway.client import DeliveryError
from silansia_ai.gateway.configuration import GatewaySettings
from silansia_ai.gateway.contract import make_event, utc_text
from silansia_ai.gateway.delivery import Delivery
from silansia_ai.gateway.outbox import Outbox
from silansia_ai.service.api import create_app
from silansia_ai.service.application import Service
from silansia_ai.service.configuration import Settings, configure


def gateway():
    now = datetime.now(timezone.utc)
    source = str(uuid4())
    return {"enabled": True, "base_url": "http://127.0.0.1:18090", "audience": "silansia-test",
            "source_id": source, "key_id": str(uuid4()),
            "secret": hashlib.sha256(b"Synthetic AI-6 test key").hexdigest(),
            "video_test_anchor_utc": utc_text(now - timedelta(seconds=10)),
            "mapping": {"enabled": True, "local_source_id": "local-fixture-1", "source_type": "video",
                        "source_id": source, "camera_id": str(uuid4()), "camera_period_id": str(uuid4()),
                        "opened_at": utc_text(now - timedelta(minutes=1))}}


class GatewayServiceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def wait_until(self, check):
        until = monotonic() + 3
        while monotonic() < until:
            if value := check():
                return value
            sleep(.015)
        self.fail("Kondisi Gateway belum tercapai.")

    def test_configuration_requires_explicit_test_credentials_and_bound_mapping(self):
        self.assertFalse(configure([], environ={}, root=self.root).gateway.enabled)
        for patch in ({"base_url": "http://example.invalid:1234"}, {"base_url": "http://127.0.0.1:8000"},
                      {"base_url": "http://127.0.0.1:9000/path"}, {"base_url": "http://localhost:9000"},
                      {"base_url": "http://user@127.0.0.1:9000"}, {"secret": None}, {"mapping": None},
                      {"source_id": str(uuid4())}, {"gait_enabled": True}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                GatewaySettings(**(gateway() | patch))
        with self.assertRaises(ValueError):
            Settings(event_mode="gateway", gateway=gateway())
        with self.assertRaises(ValueError):
            Settings(env="test", event_mode="gateway", gateway=gateway(), source_enabled=True,
                     source_type="webcam", webcam_index=0)
        with self.assertRaises(ValueError):
            Settings(env="test", event_mode="gateway", gateway=gateway() | {"video_test_anchor_utc": None},
                     source_enabled=True, source_id="local-fixture-1", source_path="artifacts/samples/test.mp4")

    def test_configuration_cannot_read_secret_from_toml_and_hides_its_value(self):
        path = self.root / "test.toml"
        path.write_text('[gateway]\nsecret = "sensitive-fixture"\n')
        with self.assertRaisesRegex(ValueError, "hanya diterima dari environment"):
            configure(["--config", str(path)], environ={}, root=self.root)
        conf = gateway()
        environ = {"SILANSIA_AI_GATEWAY_" + k.upper(): json.dumps(v) if type(v) is dict else str(v)
                   for k, v in conf.items()}
        environ["SILANSIA_AI_ENV"] = "test"
        settings = configure(["--event-mode", "gateway"], environ=environ, root=self.root)
        self.assertIsNotNone(settings.gateway.secret)
        self.assertNotIn(conf["secret"], repr(settings))
        self.assertNotIn(conf["secret"], settings.model_dump_json())

    def test_local_mode_leaves_existing_outbox_untouched(self):
        conf = GatewaySettings(**gateway())
        outbox = Outbox(self.root, conf)
        outbox.open(time())
        try:
            outbox.enqueue(make_event(conf.mapping, str(uuid4()), "fall",
                                      datetime.now(timezone.utc) - timedelta(seconds=1)), time())
        finally:
            outbox.close()
        source = Service(Settings(device="cpu", gateway=conf), root=self.root)
        with TestClient(create_app(source)) as client:
            status = client.get("/api/v1/delivery").json()
            self.assertEqual((status["enabled"], status["worker_state"]), (False, "disabled"))
        outbox.open(time())
        try:
            self.assertEqual(outbox.claim(time()).attempts, 1)
        finally:
            outbox.close()

    def test_inference_advances_when_gateway_network_worker_is_blocked(self):
        fixture = Fixture(frame_count=60)
        entered, release = Event(), Event()
        acknowledgment = str(uuid4())

        def send(_event):
            entered.set()
            if not release.wait(4):
                raise DeliveryError("network_timeout", retry=True)
            return acknowledgment, 201

        conf = gateway()
        settings = Settings(env="test", event_mode="gateway", device="cpu", source_enabled=True, gateway=conf,
                            source_id="local-fixture-1", source_path="artifacts/samples/fixture.mp4")
        service = Service(settings, root=self.root, **fixture.service_kwargs(),
                          delivery_factory=lambda *args: Delivery(*args, client=SimpleNamespace(send=send)))
        with TestClient(create_app(service)) as client:
            try:
                self.assertTrue(entered.wait(3))
                start = client.get("/api/v1/metrics").json()["fall_inference_count"]
                count = self.wait_until(lambda: (
                    n if (n := client.get("/api/v1/metrics").json()["fall_inference_count"]) >= start + 2 else None))
                self.assertGreaterEqual(count, start + 2)
                self.assertEqual(client.get("/health/live").status_code, 200)
                self.assertEqual(client.get("/health/ready").status_code, 200)
                snapshot = client.get("/api/v1/delivery")
                self.assertFalse(snapshot.json()["end_to_end_available"])
                for credential in (conf["secret"], conf["key_id"], conf["source_id"], str(self.root)):
                    self.assertNotIn(credential, snapshot.text)
            finally:
                release.set()
            delivered = self.wait_until(lambda: client.get("/api/v1/delivery").json()["counts"]["delivered"] == 1)
            self.assertTrue(delivered)
        self.assertFalse(service.delivery_shutdown_timed_out)
        self.assertIsNone(service.delivery.outbox.owner)
