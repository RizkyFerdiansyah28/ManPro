import hashlib
import tempfile
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from threading import Event
from time import time
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from silansia_ai.gateway.client import LoopbackHTTPSConnection
from silansia_ai.gateway.configuration import CPU_DEMO_AUDIENCE, GatewaySettings, REMOTE_DEMO_AUDIENCE, REMOTE_DEMO_ORIGIN
from silansia_ai.service.configuration import Settings
from silansia_ai.service.remote_worker import Command, WorkerControl
from silansia_ai.service.shared_worker import SharedInferenceWorker


class RemoteWorkerTest(unittest.TestCase):
    def setUp(self):
        self.source, self.camera, self.period, self.key = (str(uuid4()) for _ in range(4))
        self.command = Command(id=str(uuid4()), expires=int(time()) + 18, camera_id=self.camera,
                               period_id=self.period, source_id=self.source, opened_at="2026-01-01T00:00:00Z",
                               anchor=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                               sha256="a" * 64, size=64)

    def test_command_binds_camera_source_and_expiration(self):
        plan = self.command.plan(self.source, self.camera, self.key)
        self.assertEqual(plan.sources[0].mapping.camera_period_id, self.period)
        self.assertEqual(plan.max_duration, 15)
        for command, source, camera in [
            (self.command, str(uuid4()), self.camera),
            (self.command, self.source, str(uuid4())),
            (self.command.model_copy(update={"expires": int(time()) - 1}), self.source, self.camera),
        ]:
            with self.subTest(command=command.id, camera=camera), self.assertRaises(ValueError):
                command.plan(source, camera, self.key)
        with self.assertRaises(ValueError):
            Command.model_validate({**self.command.model_dump(), "url": "https://other.example"})

    def test_remote_gateway_pins_https_origin_and_allows_only_fall(self):
        line = self.command.plan(self.source, self.camera, self.key).sources[0]
        values = dict(enabled=True, profile="remote_demo", audience=REMOTE_DEMO_AUDIENCE, base_url=REMOTE_DEMO_ORIGIN,
                      sources=[dict(mapping=line.mapping, key_id=self.key, credential_ref=line.credential_ref,
                                    secret="remote_event_" + "b" * 64, video_test_anchor_utc=self.command.anchor)])
        self.assertFalse(GatewaySettings(**values).gait_enabled)
        for changes in [{"base_url": "https://other.example"}, {"base_url": "http://silansia.web.id"}, {"gait_enabled": True}]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                GatewaySettings(**(values | changes))

    def test_download_rejects_mismatch_short_response_and_cancellation(self):
        payload = b"x" * 64
        artifact = SimpleNamespace(sha256=hashlib.sha256(payload).hexdigest(), size=64)
        for content, cancelled, valid in [(payload, False, True), (b"z" * 64, False, False),
                                           (b"x" * 32, False, False), (payload, True, False)]:
            with self.subTest(length=len(content), cancelled=cancelled), tempfile.TemporaryDirectory() as directory:
                control = WorkerControl(None)
                headers = {"Content-Type": "video/mp4", "Content-Length": "64"}

                @contextmanager
                def respond(action, data):
                    self.assertEqual(action, "/artifact")
                    self.assertEqual(set(data), {"instance", "session"})
                    chunks = iter((content, b""))
                    yield SimpleNamespace(getheader=headers.get, read1=lambda _: next(chunks))

                control.request = respond
                target, cancel = Path(directory) / "local-video-1.mp4", Event()
                if cancelled:
                    cancel.set()
                if valid:
                    control.download("instance", "session", artifact, target, cancel)
                    self.assertEqual(target.read_bytes(), payload)
                else:
                    with self.assertRaises(OSError):
                        control.download("instance", "session", artifact, target, cancel)

    def test_vps_cpu_only_connects_to_loopback_with_original_tls_name(self):
        connection = LoopbackHTTPSConnection("silansia.web.id", 443, timeout=2)
        self.assertEqual(connection.host, "silansia.web.id")
        self.assertTrue(connection._context.check_hostname)
        with patch("silansia_ai.gateway.client.socket.create_connection") as tcp:
            connection._create_connection((connection.host, connection.port), 2, None)
            tcp.assert_called_once_with(("127.0.0.1", 443), 2, None)
        with self.assertRaises(ValueError):
            LoopbackHTTPSConnection("example.com")

    def test_cpu_schedule_and_result_budget_preserve_temporal_rules(self):
        options = {"env": "vps_cpu", "device": "cpu", "profile": "eco", "runtime_mode": "multi_inference",
                   "sources": [{"source_id": "local-video-1", "source_type": "video",
                                "source_path": "artifacts/samples/test.mp4"}]}
        settings = Settings(**options)
        self.assertEqual(settings.detector_configs()["fall"].target_fps, 3)
        self.assertEqual(settings.detector_configs()["gait"].target_fps, 1)
        self.assertEqual(settings.fall_minimum_samples, 3)
        self.assertEqual(settings.fall_maximum_gap, .5)
        worker = SimpleNamespace(clock=lambda: 9, settings=settings, scheduler=SimpleNamespace(freshness=.15),
                                 stop=Event(), monitor=SimpleNamespace(stopped=False), runtime_deadline=lambda: 10,
                                 capture=SimpleNamespace(is_current=lambda *_: True))
        frame = SimpleNamespace(evidence_age=lambda _: .35, source_id="a", session_id="b")
        self.assertFalse(SharedInferenceWorker.valid(worker, frame))
        self.assertTrue(SharedInferenceWorker.valid(worker, frame, result=True))
        frame.evidence_age = lambda _: .51
        self.assertFalse(SharedInferenceWorker.valid(worker, frame, result=True))
        line = self.command.plan(self.source, self.camera, self.key, profile="eco").sources[0]
        with self.assertRaises(ValueError):
            GatewaySettings(profile="vps_cpu", enabled=True, base_url=REMOTE_DEMO_ORIGIN,
                            audience=CPU_DEMO_AUDIENCE, gait_enabled=True, sources=[{
                                "mapping": line.mapping, "key_id": self.key, "credential_ref": line.credential_ref,
                                "secret": "remote_event_" + "b" * 64, "video_test_anchor_utc": self.command.anchor,
                            }])


if __name__ == "__main__":
    unittest.main()
