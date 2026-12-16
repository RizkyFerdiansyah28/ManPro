import unittest
from contextlib import contextmanager
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from types import SimpleNamespace
from uuid import uuid4

import numpy as np
from pydantic import ValidationError

from fixtures import Fixture, telemetry
from silansia_ai.runtime.common import RunMonitor
from silansia_ai.service.application import Service
from silansia_ai.service.capture_manager import CaptureManager, CaptureSnapshot, FrameEnvelope
from silansia_ai.service.configuration import Settings
from silansia_ai.service.event_dispatcher import EventDispatcher
from silansia_ai.service.model_manager import RuntimeIssue
from silansia_ai.service.shared_scheduler import Work
from silansia_ai.service.shared_worker import FrameRejected, SharedInferenceWorker
from silansia_ai.service.source_manager import Frame


A, B = "local-video-1", "local-video-2"
SOURCES = tuple({"source_id": key, "source_type": "video", "source_path": f"artifacts/samples/{key}.mp4"}
                for key in (A, B))
IMAGE = np.zeros((8, 8, 3), dtype=np.uint8)


def detection(label="Fall Detected", x=20):
    return {"class_name": label, "confidence": .85, "bbox_xyxy": (x, 20, x + 45, 120), "mask_available": True}


class SharedConfigurationTest(unittest.TestCase):
    def test_exhibition_deadline_is_separate_from_warmup_and_source_budgets(self):
        sources = [SOURCES[0] | {"max_duration": 5}, SOURCES[1] | {"max_duration": 180}]
        values = {"runtime_mode": "multi_inference", "sources": sources, "max_duration": 180}
        with self.assertRaises(ValidationError):
            Settings(**values)
        settings = Settings(**values, exhibition_playback=True, shared_startup_timeout=40)
        with self.assertRaises(ValidationError):
            Settings(**(values | {"max_duration": 179}), exhibition_playback=True)
        with TemporaryDirectory() as directory:
            service = Service(settings, root=Path(directory).resolve(), clock=lambda: 16.0)
            worker = SharedInferenceWorker(service)
            worker.monitor = SimpleNamespace(stopped=False, unavailable=False, limit=180)
            worker.startup_started_at, worker.capture_started_at = 10, 25
            self.assertEqual(worker.startup_deadline(), 50)
            self.assertEqual(worker.runtime_deadline(), 205)
            self.assertEqual([source.max_duration for source in settings.sources], [5, 180])
            worker.monitor.unavailable = True
            with self.assertRaisesRegex(RuntimeIssue, "thermal_sensor_unavailable"):
                worker.check_runtime()

    def test_explicit_mode_local_only_and_legacy_rejection_preserved(self):
        settings = Settings(runtime_mode="multi_inference", sources=SOURCES, save_events=True)
        self.assertEqual(len(settings.sources), 2)
        with self.assertRaises(ValidationError) as caught:
            Settings(runtime_mode="multi_inference", sources=SOURCES, event_mode="gateway")
        self.assertEqual(caught.exception.errors()[0]["type"], "source_list_gateway_unsupported")
        for fields in ({"source_id": A}, {"save_video": True}, {"save_predictions": True}, {"sources": ()}):
            with self.subTest(fields=fields), self.assertRaises(ValidationError):
                Settings(**({"runtime_mode": "multi_inference", "sources": SOURCES} | fields))


class TemporalIsolationTest(unittest.TestCase):
    def setUp(self):
        self.now = 0.0
        self.fixture = Fixture()
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        settings = Settings(runtime_mode="multi_inference", device="cpu", sources=SOURCES)
        service = Service(settings, root=root, clock=lambda: self.now)
        self.worker = SharedInferenceWorker(service)
        self.worker.startup_started_at = self.worker.capture_started_at = 0
        self.worker.monitor = SimpleNamespace(stopped=False, next_at=60, limit=30, action="normal", unavailable=False)
        self.worker.dispatcher = EventDispatcher(self.fixture)
        self.sessions = {key: str(uuid4()) for key in (A, B)}
        self.states = {A: "running", B: "running"}
        self.worker.capture = SimpleNamespace(
            is_current=lambda key, session: self.states[key] == "running" and self.sessions[key] == session,
            snapshots=self.captures,
        )

    def captures(self):
        return tuple(CaptureSnapshot(key, "video", state, self.sessions[key], latest_frame_fresh=True)
                     for key, state in self.states.items())

    def work(self, key, name, stamp):
        active = self.worker.scheduler.synchronize(self.captures(), self.now)
        frame = FrameEnvelope(key, self.sessions[key], round(stamp * 30) + 1, stamp, self.now, IMAGE)
        return Work(name, frame, active[key])

    def run_frame(self, key, name, stamp, rows):
        job = self.work(key, name, stamp)
        self.worker.infer(job, SimpleNamespace(detectors={name: SimpleNamespace(predict=lambda _: (rows, {}))}))
        return job

    def test_two_fall_episodes_and_restart_keep_ids_local(self):
        for i in range(6):
            self.now = i / 5
            self.run_frame(A, "fall", self.now, [detection()])
            self.run_frame(B, "fall", self.now, [])
        event_a, = self.fixture.events
        self.assertEqual(event_a["source_id"], A)
        for i in range(6, 12):
            self.now = i / 5
            self.run_frame(A, "fall", self.now, [detection()])
            self.run_frame(B, "fall", self.now, [detection()])
        self.assertEqual(len(self.fixture.events), 2)
        event_b = self.fixture.events[1]
        self.assertEqual(event_b["source_id"], B)
        self.assertEqual(event_a["anonymous_track_id"], event_b["anonymous_track_id"])
        self.assertNotEqual(event_a["episode_id"], event_b["episode_id"])
        self.assertNotEqual(event_a["event_id"], event_b["event_id"])
        self.assertEqual(event_b["runtime_session_id"], self.sessions[B])
        self.assertGreater(event_b["source_timestamp_seconds"], event_a["source_timestamp_seconds"])
        self.sessions[A] = str(uuid4())
        for i in range(6):
            self.now = 3 + i / 5
            self.run_frame(A, "fall", i / 5, [detection()])
        self.assertEqual(len(self.fixture.events), 3)
        restarted = self.fixture.events[-1]
        self.assertEqual(restarted["runtime_session_id"], self.sessions[A])
        self.assertNotEqual(restarted["episode_id"], event_a["episode_id"])
        self.assertFalse(any("elderly_id" in event for event in self.fixture.events))

    def test_gait_history_and_local_only_event_are_isolated(self):
        for i in range(14):
            self.now = i / 3
            self.run_frame(A, "gait", self.now, [detection("Assistive", 20 + 12 * i)])
            self.run_frame(B, "gait", self.now, [detection("Normal")])
        event, = self.fixture.events
        self.assertEqual((event["source_id"], event["verification_status"]), (A, "experimental"))
        self.assertEqual(event["evidence"]["dominant_raw_class"], "Assistive")
        context_a, context_b = (self.worker.contexts[key][1] for key in (A, B))
        self.assertIsNot(context_a.trackers["gait"], context_b.trackers["gait"])
        self.assertEqual(context_b.processors["gait"].states["gait-track-1"].dominant, "Normal")

    def test_inflight_restart_stop_eof_read_failure_and_stale_result_discard(self):
        for scenario in ("restart", "stopped", "completed", "failed", "stale"):
            self.states[A] = "running"
            self.sessions[A] = str(uuid4())
            job = self.work(A, "fall", 0)

            def predict(_):
                if scenario == "restart":
                    self.sessions[A] = str(uuid4())
                elif scenario == "stale":
                    self.now += .2
                else:
                    self.states[A] = scenario
                return [detection()], {}

            self.worker.infer(job, SimpleNamespace(detectors={"fall": SimpleNamespace(predict=predict)}))
            self.assertEqual(job.state.models["fall"].discarded, 1)
            self.assertNotIn(A, self.worker.contexts)
        self.assertFalse(self.fixture.events)
        self.run_frame(B, "fall", 0, [detection()])
        self.assertIn(B, self.worker.contexts)

    def test_explicit_frame_failure_is_local_and_unclassified_backend_failure_is_fatal(self):
        job = self.work(A, "fall", 0)
        for error in (FrameRejected(), RuntimeError("private backend detail")):
            def predict(_):
                raise error

            pair = SimpleNamespace(detectors={"fall": SimpleNamespace(predict=predict)})
            if isinstance(error, FrameRejected):
                self.worker.infer(job, pair)
                self.assertEqual(job.state.last_error, "frame_rejected")
                self.run_frame(B, "fall", 0, [detection()])
                self.assertIn(B, self.worker.contexts)
            else:
                with self.assertRaisesRegex(RuntimeIssue, "^shared_inference_failure$"):
                    self.worker.infer(job, pair)

    def test_terminal_contexts_dispose_without_recovery_event(self):
        for i in range(6):
            self.now = i / 5
            self.run_frame(A, "fall", self.now, [detection()])
            self.run_frame(B, "fall", self.now, [])
        old_context = self.worker.contexts[A][1]
        self.states[A] = "failed"
        self.worker.retire_contexts(self.worker.scheduler.synchronize(self.captures(), self.now))
        self.assertIn(B, self.worker.contexts)
        self.assertNotIn(A, self.worker.contexts)
        self.assertFalse(old_context.trackers)
        self.assertFalse(old_context.processors)
        event, = self.fixture.events
        self.assertEqual(event["event_type"], "fall_episode_candidate")

    def test_shared_sensor_throttles_both_sources_then_stops_runtime(self):
        temperatures = iter((69, 72, 76, 80))
        self.worker.monitor = RunMonitor(StringIO(), SimpleNamespace(target_fps=5), self.worker.scheduler,
                                         read=lambda: telemetry(next(temperatures)), limit=30,
                                         clock=lambda: self.now, gpu=True)
        self.assertEqual(self.worker.sample("before"), "normal")
        self.assertEqual(self.worker.sample("during"), "monitor")
        self.assertEqual(self.worker.sample("during"), "throttle")
        self.assertEqual(self.worker.scheduler.rates, {"fall": 2.5, "gait": .75})
        self.assertEqual(self.worker.sample("during"), "stop")
        with self.assertRaisesRegex(RuntimeIssue, "^thermal_stop$"):
            self.worker.check_runtime()


class SharedLifecycleTest(unittest.TestCase):
    def test_video_holds_its_first_frame_until_shared_warmup_finishes(self):
        warming, resume = Event(), Event()
        accepted = Event()

        class SlowWarmupFixture(Fixture):
            def factories(self):
                factories = super().factories()
                factory, detector = factories["fall"]

                def fall(*args):
                    backend = factory(*args)
                    warmup, predict = backend.warmup_nms, backend.predict

                    def pause_warmup():
                        warmup()
                        warming.set()
                        if not resume.wait(3):
                            raise RuntimeError("warmup_fixture_timeout")

                    def observe_predict(frame):
                        prediction = predict(frame)
                        if backend.calls == 2:
                            accepted.set()
                        return prediction

                    backend.warmup_nms = pause_warmup
                    backend.predict = observe_predict
                    return backend

                return factories | {"fall": (fall, detector)}

        service = self.service(SlowWarmupFixture())
        service.start()
        try:
            self.assertTrue(warming.wait(2))
            self.assertEqual([row.captured_frames for row in service.capture_manager.snapshots()], [0, 0])
            snapshot = service.shared_snapshot()
            self.assertEqual(snapshot.missed_inference_slots, 0)
            self.assertEqual(snapshot.active_source_count, 0)
            resume.set()
            self.assertTrue(accepted.wait(2))
        finally:
            resume.set()
            self.assertTrue(service.shutdown())

    def test_slow_warmup_does_not_spend_active_video_budget(self):
        now = [100.0]
        infer_started = Event()

        class SkewedWarmup(Fixture):
            def factories(self):
                factories = super().factories()
                factory, detector = factories["fall"]

                def fall(*args):
                    backend = factory(*args)
                    warmup, predict = backend.warmup_nms, backend.predict

                    def advance():
                        warmup()
                        now[0] += 12

                    def first_inference(frame):
                        result = predict(frame)
                        if backend.calls == 2:
                            infer_started.set()
                        return result

                    backend.warmup_nms = advance
                    backend.predict = first_inference
                    return backend

                return factories | {"fall": (fall, detector)}

        fixture = SkewedWarmup()
        service = self.service(fixture, clock=lambda: now[0], settings_overrides={
            "max_duration": 2, "sources": tuple(row | {"max_duration": 2} for row in SOURCES),
        })
        service.start()
        try:
            self.assertTrue(infer_started.wait(3))
            self.assertEqual(service.models.warmup_counts, {"fall": 1, "gait": 1})
            self.assertEqual(service.worker.capture_started_at - service.worker.startup_started_at, 12)
            self.assertEqual(service.shared_snapshot().missed_inference_slots, 0)
        finally:
            self.assertTrue(service.shutdown())

    def service(self, fake, reader=telemetry, *, device="cpu", open_failure=False, clock=None, settings_overrides=None):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.capture_closed = Event()

        @contextmanager
        def capture(settings, _root, _clock, stop):
            if open_failure and settings.source_id == A:
                raise RuntimeIssue("video_unavailable")

            class Input:
                fps = 30
                number = 0

                def next_frame(self, _deadline):
                    if stop.is_set():
                        return None
                    self.number += 1
                    return Frame(IMAGE, self.number, (self.number - 1) / self.fps)

            try:
                yield Input()
            finally:
                self.capture_closed.set()

        settings = {"runtime_mode": "multi_inference", "sources": SOURCES, "device": device, "shutdown_timeout": 2}
        return Service(Settings(**(settings | (settings_overrides or {}))), root=root, **({"clock": clock} if clock else {}),
                       resources_reader=reader, model_factories=fake.factories(), handler_factory=lambda: fake,
                       capture_manager_factory=lambda settings, path, **kw: CaptureManager(settings, path, capture_factory=capture, **kw))

    def test_partial_model_initialization_closes_owned_backend_before_capture(self):
        fake = Fixture(model_failure="gait")
        service = self.service(fake)
        service.start()
        service.thread.join(3)
        self.assertFalse(service.thread.is_alive())
        self.assertEqual(service.readiness().reason, "model_file_missing")
        self.assertEqual(service.models.release_counts, {"fall": 1, "gait": 0})
        self.assertFalse(self.capture_closed.is_set())
        self.assertTrue(service.shutdown())

    def test_backend_fatal_error_ends_shared_worker_and_releases_both_models(self):
        fake = Fixture(inference_failure=True)
        service = self.service(fake)
        service.start()
        service.thread.join(3)
        self.assertFalse(service.thread.is_alive())
        self.assertEqual(service.readiness().reason, "shared_inference_failure")
        self.assertEqual(service.models.release_counts, {"fall": 1, "gait": 1})
        self.assertEqual(service.shared_snapshot().runtime_failure_count, 1)
        self.assertTrue(self.capture_closed.is_set())
        self.assertTrue(service.shutdown())

    def test_open_failure_keeps_peer_alive_and_shutdown_discards_inflight_result(self):
        fake = Fixture(block=True)
        service = self.service(fake, open_failure=True)
        service.start()
        try:
            self.assertTrue(fake.entered.wait(2))
            self.assertEqual(service.capture_manager.snapshot(A).state, "unavailable")
            self.assertEqual(service.capture_manager.snapshot(B).state, "running")
            self.assertEqual(service.models.load_counts, {"fall": 1, "gait": 1})
            service.stop_signal.set()
            service.capture_manager.request_shutdown()
        finally:
            fake.resume.set()
            self.assertTrue(service.shutdown())
        self.assertFalse(fake.events)
        self.assertNotIn(B, service.worker.contexts)
        self.assertEqual(service.models.release_counts, {"fall": 1, "gait": 1})

    def test_thermal_initial_throttle_and_stop_block_model_load(self):
        for temperature, expected in ((76, "initial_temperature_throttle"), (80, "thermal_stop")):
            fake = Fixture()
            service = self.service(fake, lambda: telemetry(temperature), device="cuda:0")
            service.start()
            service.thread.join(3)
            self.assertFalse(service.thread.is_alive())
            self.assertEqual(service.readiness().reason, expected)
            self.assertEqual(service.models.load_counts, {"fall": 0, "gait": 0})
            self.assertTrue(service.shutdown())

    def test_capture_restart_while_model_is_busy_does_not_reload_models(self):
        fake = Fixture(block=True)
        service = self.service(fake)
        service.start()
        manager = service.capture_manager
        try:
            self.assertTrue(fake.entered.wait(2))
            peer_session = manager.snapshot(B).session_id
            old_session = manager.snapshot(A).session_id
            self.assertTrue(manager.stop(A))
            restarted = manager.start(A)
            self.assertIsNotNone(restarted)
            self.assertNotEqual(restarted, old_session)
            self.assertEqual(manager.snapshot(B).session_id, peer_session)
            self.assertEqual(service.models.load_counts, {"fall": 1, "gait": 1})
            self.assertEqual(service.models.warmup_counts, {"fall": 1, "gait": 1})
        finally:
            fake.resume.set()
            self.assertTrue(service.shutdown())
        self.assertEqual(service.models.release_counts, {"fall": 1, "gait": 1})

    def test_missing_gpu_sensor_limits_shared_budget(self):
        from silansia_ai.service.shared_scheduler import SharedScheduler

        scheduler = SharedScheduler(5, 3, 2)
        monitor = RunMonitor(StringIO(), SimpleNamespace(target_fps=5), scheduler, read=telemetry, limit=30, gpu=True)
        self.assertEqual(monitor.sample("before"), "unavailable")
        self.assertEqual(monitor.limit, 5)
        self.assertTrue(monitor.unavailable)

    def test_eof_invalidates_session_before_slow_driver_release_finishes(self):
        class Input:
            fps = 30
            number = 0

            def next_frame(self, _deadline):
                self.number += 1
                return Frame(IMAGE, 1, 0) if self.number == 1 else None

        releasing, unblock = Event(), Event()


        @contextmanager
        def capture(*_):
            yield Input()
            releasing.set()
            unblock.wait(2)

        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        settings = Settings(runtime_mode="multi_inference", sources=SOURCES)
        manager = CaptureManager(settings, root, capture_factory=capture)
        session = manager.start(A)
        try:
            self.assertTrue(releasing.wait(2))
            self.assertFalse(manager.is_current(A, session))
            self.assertIsNone(manager.latest_frame(A))
            self.assertTrue(manager.snapshot(A).worker_alive)
        finally:
            unblock.set()
            self.assertTrue(manager.shutdown())
        self.assertEqual(manager.snapshot(A).reason, "eof")
