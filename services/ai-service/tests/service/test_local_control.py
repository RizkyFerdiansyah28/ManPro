from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from time import time
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from silansia_ai.gateway.configuration import GatewaySettings
from silansia_ai.service.local_control import LocalMonitoring, RuntimeRequest, control_app, verified_duration


TOKEN = "a" * 64
REF = "SILANSIA_AI_GATEWAY_SOURCE_LOCAL_A_SECRET"
SECRET = "dev_" + "b" * 64


def request_plan():
    return {
        "runtime_id": str(uuid4()), "expires_at": int(time()) + 25, "profile": "balanced", "max_duration": 15,
        "event_scope": ["fall"], "replay_policy": "manual", "sources": [{
            "artifact": {"reference": f"videos/family-simulation/{uuid4()}.mp4", "sha256": "d" * 64, "size": 64},
            "credential_ref": REF, "key_id": str(uuid4()), "mapping": {
                "local_source_id": "local-video-1", "source_type": "video", "source_id": str(uuid4()),
                "camera_id": str(uuid4()), "camera_period_id": str(uuid4()), "enabled": True,
                "opened_at": (datetime.now(timezone.utc) - timedelta(seconds=2)).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
            },
        }],
    }


class LocalControlTest(TestCase):
    def test_local_accepts_eco_without_changing_remote_profile_requirements(self):
        for environment, profile in (("development", "eco"), ("remote_demo", "eco"), ("vps_cpu", "balanced")):
            with self.subTest(environment=environment), TemporaryDirectory() as directory:
                root = Path(directory).resolve()
                monitor = LocalMonitoring(root, root=root, environ={REF: SECRET})
                monitor.environment = environment
                plan = RuntimeRequest.model_validate(request_plan() | {"profile": profile})
                with patch.object(monitor, "run") as run:
                    if environment == "development":
                        monitor.start(plan)
                        monitor.thread.join(2)
                        run.assert_called_once()
                        self.assertEqual(run.call_args.args[1].profile, "eco")
                    else:
                        with self.assertRaisesRegex(ValueError, "Profil command"):
                            monitor.start(plan)
                        run.assert_not_called()

    def test_controller_uses_each_verified_duration_instead_of_request_budget(self):
        with TemporaryDirectory() as directory, patch(
            "psutil.virtual_memory", return_value=SimpleNamespace(available=4096 * 2**20),
        ):
            root = Path(directory).resolve()
            request = request_plan()
            second = request_plan()["sources"][0]
            second["credential_ref"] = REF.replace("_A_", "_B_")
            second["mapping"]["local_source_id"] = "local-video-2"
            request["sources"].append(second)
            settings_seen = []

            def service(settings, **_):
                settings_seen.append(settings)
                return SimpleNamespace(
                    start=lambda: None, shutdown=lambda: True, thread=SimpleNamespace(is_alive=lambda: False),
                    worker=SimpleNamespace(failure=None), delivery=SimpleNamespace(snapshot=lambda: {"counts": {
                        "pending": 0, "in_flight": 0, "retry_scheduled": 0,
                    }}),
                )

            monitor = LocalMonitoring(root, root=root, service_factory=service,
                                      environ={REF: SECRET, second["credential_ref"]: "dev_" + "c" * 64,
                                               "SILANSIA_AI_EXHIBITION_PLAYBACK": "1"},
                                      read=lambda: {"gpu_temperature_c": 55, "gpu_memory_total_mib": 8192,
                                                    "gpu_memory_used_mib": 512})
            with patch.object(monitor, "copy_artifact", side_effect=lambda _, clip: clip.write_bytes(b"fixture")), patch(
                "silansia_ai.service.local_control.verified_duration", side_effect=(5.0, 20.0),
            ):
                monitor.start(RuntimeRequest.model_validate(request))
                monitor.thread.join(2)
            self.assertEqual(monitor.state, "completed")
            self.assertTrue(monitor.released)
            settings, = settings_seen
            self.assertEqual([source.max_duration for source in settings.sources], [5.0, 20.0])
            self.assertEqual(settings.max_duration, 20.0)
            self.assertTrue(settings.exhibition_playback)

    def test_verified_duration_accepts_media_metadata_and_refuses_over_limit(self):
        with TemporaryDirectory() as directory:
            tool = Path(directory).resolve() / "ffprobe.exe"
            tool.touch()
            clip = tool.with_name("normalized.mp4")
            for metadata, want in [(b"5\n", 5), (b"20.125\n", 20.125), (b"180\n", 180),
                                   (b"180.001", None), (b"N/A", None), (b"NaN", None), (b"0", None)]:
                with self.subTest(metadata=metadata), patch(
                    "silansia_ai.service.local_control.subprocess.run", return_value=SimpleNamespace(stdout=metadata),
                ) as probe:
                    if want is None:
                        with self.assertRaises(ValueError):
                            verified_duration(clip, str(tool))
                    else:
                        self.assertEqual(verified_duration(clip, str(tool)), want)
                    self.assertEqual(probe.call_args.args[0][-1], str(clip))
                    self.assertEqual(probe.call_args.kwargs["timeout"], 5)
            with self.assertRaises(ValueError):
                RuntimeRequest.model_validate(request_plan() | {"max_duration": 180})

    def test_default_profile_keeps_port_8000_closed_and_local_profile_checks_scope(self):
        self.assertFalse(GatewaySettings().enabled)
        row = request_plan()["sources"][0]
        route = {"mapping": row["mapping"], "key_id": row["key_id"], "credential_ref": REF, "secret": SECRET,
                 "video_test_anchor_utc": row["mapping"]["opened_at"]}
        for invalid in ({}, {"profile": "local_development", "base_url": "http://localhost:8000"},
                        {"profile": "local_development", "base_url": "http://127.0.0.1:8001"}):
            with self.assertRaises(ValueError):
                GatewaySettings(enabled=True, audience="silansia-local-development", sources=[route], **invalid)
        with self.assertRaises(ValueError):
            GatewaySettings(enabled=True, audience="silansia-test.ai-8e", sources=[route])
        with self.assertRaises(ValueError):
            GatewaySettings(enabled=True, audience="silansia-local-development", profile="local_development",
                            sources=[{**route, "secret": "b" * 64}])
        config = GatewaySettings(enabled=True, audience="silansia-local-development", profile="local_development", sources=[route])
        self.assertEqual(config.base_url, "http://127.0.0.1:8000")

    def test_local_api_requires_loopback_token_and_refuses_forwarding(self):
        with TemporaryDirectory() as directory:
            monitor = LocalMonitoring(directory, read=lambda: {"gpu_temperature_c": 63, "gpu_memory_total_mib": 8192, "gpu_memory_used_mib": 712})
            close = Event()
            with TestClient(control_app(monitor, TOKEN, close.set), base_url="http://127.0.0.1:8090", client=("127.0.0.1", 1234)) as web:
                headers = {"Authorization": f"Bearer {TOKEN}"}
                self.assertEqual(web.get("/monitoring").status_code, 403)
                self.assertEqual(web.get("/monitoring", headers={**headers, "X-Forwarded-For": "127.0.0.1"}).status_code, 403)
                self.assertEqual(web.get("/monitoring", headers={**headers, "Host": "localhost:8090"}).status_code, 403)
                self.assertEqual(web.get("/monitoring", headers=headers).json()["state"], "idle")
                self.assertEqual(web.post("/monitoring/start", json=request_plan(), headers=headers).status_code, 409)
                self.assertEqual(web.post("/monitoring/stop", headers=headers).json()["state"], "idle")
                self.assertEqual(web.post("/shutdown", headers=headers).status_code, 200)
                self.assertTrue(close.is_set())

    def test_double_start_keeps_one_owner_and_stop_is_cooperative(self):
        with TemporaryDirectory() as directory:
            monitor = LocalMonitoring(directory, root=Path(directory), environ={REF: SECRET},
                                      read=lambda: {"gpu_temperature_c": 63, "gpu_memory_total_mib": 8192, "gpu_memory_used_mib": 712})
            plan = RuntimeRequest.model_validate(request_plan())
            entered = Event()

            def wait_for_stop(*_):
                entered.set()
                monitor.cancel.wait(2)

            with patch.object(monitor, "run", side_effect=wait_for_stop) as run:
                monitor.start(plan)
                self.assertTrue(entered.wait(2))
                monitor.start(RuntimeRequest.model_validate(request_plan()))
                monitor.stop()
                monitor.stop()
                monitor.thread.join(3)
                self.assertEqual(run.call_count, 1)
                self.assertTrue(monitor.cancel.is_set())
                self.assertEqual(monitor.plan.runtime_id, plan.runtime_id)

    def test_bad_checksum_and_thermal_fail_closed_before_inference(self):
        with TemporaryDirectory() as directory, patch("psutil.virtual_memory", return_value=SimpleNamespace(available=4096 * 2**20)):
            plan = RuntimeRequest.model_validate(request_plan())
            root = Path(directory)
            clip = root / plan.sources[0].artifact.reference
            clip.parent.mkdir(parents=True)
            clip.write_bytes(b"z" * 64)
            device = {"gpu_temperature_c": None, "gpu_memory_total_mib": 8192, "gpu_memory_used_mib": 712}
            monitor = LocalMonitoring(root, root=root, environ={REF: SECRET}, read=lambda: device)
            monitor.start(plan)
            monitor.thread.join(2)
            self.assertEqual(monitor.snapshot()["error"], "resource_preflight")
            device["gpu_temperature_c"] = 63
            monitor.start(plan)
            monitor.thread.join(2)
            self.assertEqual(monitor.snapshot()["error"], "artifact_unavailable")
            self.assertTrue(monitor.released)
            self.assertFalse((root / "artifacts/samples/local-monitoring" / str(plan.runtime_id)).exists())
