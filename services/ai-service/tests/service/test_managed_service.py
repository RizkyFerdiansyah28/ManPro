import io
import json
import tempfile
import unittest
from contextlib import ExitStack, contextmanager
from dataclasses import replace
from pathlib import Path
from threading import Event
from time import monotonic, sleep
from uuid import uuid4

from fastapi.testclient import TestClient

from fixtures import Fixture, telemetry
from silansia_ai.service.api import create_app
from silansia_ai.service.application import Service
from silansia_ai.service.configuration import Settings, configure
from silansia_ai.service.event_dispatcher import EventDispatcher, EventDispatchError, LocalEventHandler
from silansia_ai.service.health import HealthRegistry, Source
from silansia_ai.service.model_manager import ModelManager, RuntimeIssue
from silansia_ai.service.source_manager import SourceManager
from silansia_ai.temporal.events import FallEvidence, make_event


class EndpointCase(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()

    def running(self, fixture=None, **values):
        options = dict(device="cpu", source_enabled=True, source_path="artifacts/samples/sample.mp4", log_level="ERROR")
        settings = Settings(**{**options, **values})
        return Service(settings, root=self.root, **(fixture or Fixture()).service_kwargs())

    def wait_until(self, check, duration=3):
        deadline = monotonic() + duration
        while monotonic() < deadline:
            value = check()
            if value:
                return value
            sleep(.01)
        self.fail("Kondisi lifecycle fixture tidak tercapai.")


class ConfigTest(EndpointCase):
    def test_defaults_and_profiles(self):
        settings = configure([], environ={}, root=self.root)
        self.assertEqual((settings.host, settings.port, settings.effective_precision), ("127.0.0.1", 8090, "fp16"))
        self.assertFalse(any((settings.source_enabled, settings.save_events, settings.save_video, settings.save_predictions)))
        balanced = settings.detector_configs()
        self.assertEqual([(row.imgsz, row.target_fps) for row in balanced.values()], [(640, 5), (640, 3)])
        eco = Settings(profile="eco", device="cpu").detector_configs()
        self.assertEqual([(row.imgsz, row.target_fps, row.precision) for row in eco.values()],
                         [(416, 3, "fp32"), (416, 2, "fp32")])

    def test_rejects_unsafe_host_port_profile_device_precision_or_source(self):
        for args in (["--host", "0.0.0.0"], ["--host", "localhost"], ["--port", "0"], ["--port", "65536"],
                     ["--profile", "performance"], ["--device", "cuda:1"], ["--device", "cpu", "--precision", "fp16"],
                     ["--source", "https://example.invalid/sample.mp4"], ["--source", "artifacts/samples/../a.mp4"],
                     ["--source", "artifacts/samples/a.avi"], ["--webcam", "-1"], ["--max-duration", "61"],
                     ["--source-id", "personal-name"]):
            with self.subTest(args=args), self.assertRaises(ValueError):
                configure(args, environ={}, root=self.root)
        self.assertEqual(Settings(host="::1").host, "::1")

    def test_env_and_cli_override_config_and_source_choice(self):
        path = self.root / "local.toml"
        path.write_text('port = 8091\nprofile = "eco"\nsource_type = "webcam"\nwebcam_index = 1\nsave_events = true\n')
        environment = {"SILANSIA_AI_CONFIG": str(path), "SILANSIA_AI_PORT": "8092", "SILANSIA_AI_PROFILE": "balanced"}
        config = configure(["--port", "8093", "--source", "artifacts/samples/allowed.mp4", "--no-save-events"],
                           environ=environment, root=self.root)
        self.assertEqual((config.port, config.profile, config.source_type), (8093, "balanced", "video"))
        self.assertTrue(config.source_enabled)
        self.assertIsNone(config.webcam_index)
        self.assertFalse(config.save_events)

    def test_temporal_validation_applies_before_source_selection(self):
        with self.assertRaises(ValueError):
            Settings(gait_consistency=.2)
        with self.assertRaises(ValueError):
            Settings(source_enabled=True, source_type="webcam")

    def test_explicit_webcam_replaces_environment_video(self):
        environment = {"SILANSIA_AI_SOURCE_PATH": "artifacts/samples/sample.mp4"}
        config = configure(["--webcam", "0"], environ=environment, root=self.root)
        self.assertEqual((config.source_type, config.webcam_index, config.source_path), ("webcam", 0, None))
        self.assertTrue(config.source_enabled)


class ManagersTest(EndpointCase):
    def test_single_attempt_keeps_both_models_until_cleanup(self):
        fixture, states = Fixture(), []
        manager = ModelManager(Settings(device="cpu"), self.root, lambda *row: states.append(row),
                               factories=fixture.factories())
        self.assertEqual(fixture.calls, [])
        with ExitStack() as resources:
            manager.load(resources, self.root, lambda: None)
            with self.assertRaisesRegex(RuntimeIssue, "already_attempted"):
                manager.load(resources, self.root, lambda: None)
            self.assertEqual(fixture.calls, ["fall_load", "gait_load"])
        self.assertEqual(states, [("fall", "loading"), ("gait", "loading"), ("gait", "released"), ("fall", "released")])

    def test_single_capture_guard_and_cleanup_on_exception(self):
        manager = SourceManager(Settings(), self.root, monotonic, Event())
        calls = []

        @contextmanager
        def capture():
            calls.append("open")
            try:
                yield "capture"
            finally:
                calls.append("close")

        manager.open_capture = capture
        with manager.open():
            with self.assertRaisesRegex(RuntimeIssue, "source_already_active"):
                with manager.open():
                    self.fail("Second capture")
        with self.assertRaisesRegex(ValueError, "simulated"):
            with manager.open():
                raise ValueError("simulated")
        self.assertEqual(calls, ["open", "close", "open", "close"])


class EventTest(unittest.TestCase):
    def setUp(self):
        self.event = make_event("local-fixture-1", uuid4(), "fall-track-1", .4,
                                FallEvidence(3, 1, 0, .4, .9, .85), episode=uuid4())

    def test_preserves_schema_id_and_deduplicates(self):
        stream = io.StringIO()
        dispatcher = EventDispatcher(LocalEventHandler(stream))
        self.assertTrue(dispatcher.emit(self.event))
        self.assertFalse(dispatcher.emit(self.event))
        self.assertEqual(json.loads(stream.getvalue()), self.event.payload())
        self.assertEqual(dispatcher.counts["fall_episode_candidate"], 1)
        dispatcher.close()
        self.assertTrue(stream.closed)

    def test_invalid_event_never_reaches_handler(self):
        with io.StringIO() as stream:
            dispatcher = EventDispatcher(LocalEventHandler(stream))
            with self.assertRaises(ValueError):
                dispatcher.emit(replace(self.event, source_id="invalid"))
            self.assertEqual(stream.getvalue(), "")
            self.assertFalse(dispatcher.recent)

    def test_handler_failure_retains_event_id_without_counting_success(self):
        fixture = Fixture(decision_failure=True)
        dispatcher = EventDispatcher(fixture)
        with self.assertRaises(EventDispatchError) as caught:
            dispatcher.emit(self.event)
        self.assertEqual(caught.exception.event_id, self.event.event_id)
        self.assertEqual(dispatcher.failures, 1)
        self.assertEqual(sum(dispatcher.counts.values()), 0)
        self.assertFalse(dispatcher.recent)

    def test_deduplication_memory_is_bounded(self):
        dispatcher = EventDispatcher(LocalEventHandler())
        for _ in range(300):
            dispatcher.emit(replace(self.event, event_id=uuid4()))
        self.assertEqual(len(dispatcher.recent), 256)
        self.assertEqual(dispatcher.counts["fall_episode_candidate"], 300)


class ApiTest(EndpointCase):
    def test_idle_lives_without_models_camera_or_telemetry(self):
        fixture = Fixture()
        service = self.running(fixture, source_enabled=False)
        with TestClient(create_app(service)) as client:
            self.assertEqual(client.get("/health/live").json(), {"live": True})
            self.assertEqual(client.get("/health/ready").status_code, 503)
            self.assertEqual(client.get("/api/v1/status").json()["state"], "idle")
            self.assertEqual(client.get("/api/v1/models").json(), {"fall": "not_loaded", "gait": "not_loaded"})
            self.assertEqual(client.get("/api/v1/sources").json()["state"], "inactive")
            metrics = client.get("/api/v1/metrics").json()
            self.assertIsNone(metrics["source_fps"])
            self.assertIsNone(metrics["gpu_temperature_c"])
            self.assertEqual(fixture.calls, [])
            self.assertEqual(client.post("/api/v1/sources").status_code, 405)
            self.assertEqual(client.get("/docs").status_code, 404)
            self.assertNotIn(str(self.root), client.get("/api/v1/status").text)
        self.assertEqual(service.health.status().state, "stopped")

    def test_mock_worker_responsiveness_priority_counts_and_completion(self):
        fixture = Fixture(block=True)
        service = self.running(fixture)
        with TestClient(create_app(service)) as client:
            try:
                self.assertTrue(fixture.entered.wait(2))
                self.assertEqual(client.get("/health/live").status_code, 200)
                self.assertEqual(client.get("/health/ready").status_code, 503)
                self.assertEqual(client.get("/api/v1/models").json(), {"fall": "ready", "gait": "ready"})
            finally:
                fixture.resume.set()
            self.wait_until(lambda: client.get("/health/ready").status_code == 200)
            source = client.get("/api/v1/sources").json()
            self.assertEqual(source["state"], "running")
            self.assertIsNotNone(source["session_id"])
            self.wait_until(lambda: client.get("/api/v1/sources").json()["state"] == "completed")
            self.assertEqual(client.get("/health/ready").status_code, 503)
            self.assertEqual(client.get("/health/live").status_code, 200)
            metrics = client.get("/api/v1/metrics").json()
            self.assertGreater(metrics["fall_inference_count"], metrics["gait_inference_count"])
            self.assertGreater(metrics["gait_inference_count"], 0)
            self.assertEqual(metrics["fall_candidate_count"], 1)
            self.assertEqual(fixture.events[0]["runtime_session_id"], source["session_id"])
            self.assertEqual(fixture.calls.count("capture_open"), 1)
            real_predictions = fixture.calls[fixture.calls.index("gait_warmup") + 2:]
            self.assertEqual(real_predictions[:2], ["fall_predict", "gait_predict"])
            self.assertFalse((service.run_dir / "events.jsonl").exists())
            self.assertFalse((service.run_dir / "capture.mp4").exists())
            self.assertFalse((service.run_dir / "predictions.jsonl").exists())
        self.assertEqual(fixture.calls[-4:], ["capture_close", "handler_close", "gait_close", "fall_close"])
        self.assertEqual(service.health.status().models.fall, "released")
        self.assertEqual(service.resource_result, "released")

    def test_fall_or_gait_stale_is_not_ready_and_shutdown_is_immediate(self):
        clock = [100.]
        state = HealthRegistry(Settings(), clock=lambda: clock[0])
        state.transition("running", source=Source(state="running"), worker="started", model=("fall", "ready"))
        state.transition(model=("gait", "ready"))
        state.publish(frame=100., completed=("fall", 100.))
        self.assertEqual(state.readiness().reason, "inference_not_fresh")
        state.publish(completed=("gait", 100.))
        self.assertTrue(state.readiness().ready)
        clock[0] = 103.01
        self.assertEqual(state.readiness().reason, "frame_not_fresh")
        state.publish(frame=103.01, completed=("fall", 103.01))
        self.assertEqual(state.readiness().reason, "inference_not_fresh")
        state.begin_shutdown()
        self.assertEqual(state.readiness().reason, "shutdown")

    def test_source_unavailable_and_model_failure_are_sanitized(self):
        for fixture, reason, source_state in ((Fixture(source_failure=True), "video_unavailable", "unavailable"),
                                               (Fixture(model_failure="gait"), "model_file_missing", "failed")):
            with self.subTest(reason=reason):
                service = self.running(fixture)
                with TestClient(create_app(service)) as client:
                    self.wait_until(lambda: client.get("/api/v1/status").json()["state"] == "failed")
                    response = client.get("/health/ready")
                    self.assertEqual((response.status_code, response.json()["reason"]), (503, reason))
                    self.assertNotIn("fixture secret", response.text)
                    self.assertEqual(client.get("/api/v1/sources").json()["state"], source_state)
                self.assertIn("fall_close", fixture.calls)
                if fixture.model_failure:
                    self.assertNotIn("capture_open", fixture.calls)
                    self.assertEqual(service.health.status().models.gait, "failed")

    def test_event_handler_failure_makes_worker_not_ready(self):
        service = self.running(Fixture(decision_failure=True))
        with TestClient(create_app(service)) as client:
            self.wait_until(lambda: client.get("/api/v1/status").json()["reason"] == "local_event_failure")
            self.assertEqual(client.get("/health/ready").status_code, 503)
            metrics = client.get("/api/v1/metrics").json()
            self.assertEqual((metrics["local_event_failure_count"], metrics["fall_candidate_count"]), (1, 0))

    def test_inference_failure_is_sanitized_and_never_dispatches_gait(self):
        fixture = Fixture(inference_failure=True)
        service = self.running(fixture)
        with TestClient(create_app(service)) as client:
            self.wait_until(lambda: client.get("/api/v1/status").json()["reason"] == "inference_failure")
            response = client.get("/health/ready")
            self.assertEqual((response.status_code, response.json()["reason"]), (503, "inference_failure"))
            self.assertNotIn("fixture private", response.text)
            self.assertEqual(fixture.calls.count("gait_predict"), 1)  # Warm-up only.
        self.assertEqual(fixture.calls[-4:], ["capture_close", "handler_close", "gait_close", "fall_close"])

    def test_event_persistence_and_session_reset_when_opted_in(self):
        sessions = set()
        for _ in range(2):
            fixture = Fixture(frame_count=15)
            settings = Settings(device="cpu", source_enabled=True, source_path="artifacts/samples/sample.mp4",
                                save_events=True, save_predictions=True, log_level="ERROR")
            service = Service(settings, root=self.root, source_factory=fixture.source_factory,
                              model_factories=fixture.factories(), resources_reader=telemetry)
            with TestClient(create_app(service)) as client:
                self.wait_until(lambda: client.get("/api/v1/sources").json()["state"] == "completed")
            row = json.loads((service.run_dir / "events.jsonl").read_text())
            sessions.add(row["runtime_session_id"])
            self.assertEqual(row["verification_status"], "unverified")
            self.assertTrue((service.run_dir / "predictions.jsonl").stat().st_size)
        self.assertEqual(len(sessions), 2)

    def test_hot_start_blocks_capture_and_model_loading(self):
        fixture = Fixture()
        service = self.running(fixture, device="cuda:0")
        service.read_resources = lambda: telemetry(80)
        with TestClient(create_app(service)) as client:
            self.wait_until(lambda: client.get("/api/v1/status").json()["reason"] == "thermal_stop")
            self.assertEqual(client.get("/health/ready").status_code, 503)
            self.assertEqual(client.get("/api/v1/metrics").json()["thermal_state"], "stop")
            self.assertEqual(fixture.calls, [])

    def test_thermal_stop_during_active_source_leaves_http_live(self):
        temperatures = iter([49, 80, 80])
        service = self.running(Fixture(frame_count=100), device="cuda:0", thermal_sample_seconds=1)
        service.read_resources = lambda: telemetry(next(temperatures))
        with TestClient(create_app(service)) as client:
            self.wait_until(lambda: client.get("/health/ready").status_code == 200)
            self.wait_until(lambda: client.get("/api/v1/status").json()["reason"] == "thermal_stop")
            self.assertEqual(client.get("/health/live").status_code, 200)
            self.assertEqual(client.get("/health/ready").status_code, 503)
            self.assertEqual(client.get("/api/v1/metrics").json()["thermal_state"], "stop")
        self.assertEqual(service.resource_result, "released")

    def test_active_shutdown_cleans_in_order(self):
        fixture = Fixture(frame_count=100)
        service = self.running(fixture)
        with TestClient(create_app(service)) as client:
            self.wait_until(lambda: client.get("/health/ready").status_code == 200)
        self.assertEqual(fixture.calls[-4:], ["capture_close", "handler_close", "gait_close", "fall_close"])
        self.assertEqual(service.health.status().source.reason, "shutdown")
        self.assertEqual(service.health.status().state, "stopped")

    def test_shutdown_timeout_reports_pending_resources(self):
        fixture = Fixture(block=True)
        service = self.running(fixture, shutdown_timeout=.03)
        service.start()
        try:
            self.assertTrue(fixture.entered.wait(2))
            self.assertFalse(service.shutdown())
            self.assertEqual(service.health.readiness().reason, "shutdown_timeout")
            evidence = json.loads((service.run_dir / "service-summary.json").read_text())
            self.assertEqual(evidence["cleanup"], "unverified_timeout")
            self.assertNotIn("capture_close", fixture.calls)
        finally:
            fixture.resume.set()
            service.thread.join(2)
            self.assertFalse(service.thread.is_alive())
        self.assertIn("capture_close", fixture.calls)
