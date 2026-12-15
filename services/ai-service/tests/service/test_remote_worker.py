import hashlib
import tempfile
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from threading import Event
from time import time
from types import SimpleNamespace
from uuid import uuid4

from silansia_ai.gateway.configuration import GatewaySettings, REMOTE_DEMO_AUDIENCE, REMOTE_DEMO_ORIGIN
from silansia_ai.service.remote_worker import Command, WorkerControl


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


if __name__ == "__main__":
    unittest.main()
