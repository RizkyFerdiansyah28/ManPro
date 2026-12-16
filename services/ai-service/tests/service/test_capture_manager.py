"""Regresi capture-only dengan driver sintetis dan sinkronisasi eksplisit."""

import gc
import json
import sys
import tempfile
import unittest
import weakref
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from queue import Queue
from threading import Barrier, Condition, Event, get_ident
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient
from pydantic import ValidationError

from silansia_ai.service.api import create_app
from silansia_ai.service.application import Service
from silansia_ai.service.capture_manager import CaptureManager
from silansia_ai.service.configuration import Settings, configure
from silansia_ai.service.model_manager import RuntimeIssue
from silansia_ai.service.source_manager import Frame, open_worker_capture


FIRST = "local-webcam-1"
SECOND = "local-webcam-2"
VIDEO = "local-video-1"
CLIP = "artifacts/samples/test.mp4"


def webcam(source_id=FIRST, index=0, **fields):
    return {"source_id": source_id, "source_type": "webcam", "webcam_index": index, **fields}


def video(**fields):
    return {"source_id": VIDEO, "source_type": "video", "source_path": CLIP} | fields


def config(*sources):
    return Settings(runtime_mode="capture_only", sources=sources)


class CaptureConfigTest(unittest.TestCase):
    def test_single_dual_and_disabled(self):
        single = config(video())
        dual = config(video(), webcam(), webcam(SECOND, enabled=False))
        self.assertEqual(len(single.sources), 1)
        self.assertEqual([source.source_id for source in dual.sources if source.enabled], [VIDEO, FIRST])

    def test_rejects_invalid_configuration(self):
        cases = [
            (),
            (webcam(enabled=False),),
            (webcam(), webcam(index=1)),
            (webcam(), webcam(SECOND)),
            (webcam(), webcam(SECOND, 1), video()),
            tuple(webcam(f"local-webcam-{i}", 0, enabled=i == 1) for i in range(1, 10)),
            (video(source_type="rtsp"),),
            (video(source_path="https://example.invalid/private.mp4"),),
            (video(source_path="artifacts/samples/../private.mp4"),),
            (video(source_path="C:/private/file.mp4"),),
            (video(source_path="artifacts/samples/file.avi"),),
            (video(capture_width=320),),
            (webcam(camera_backend="invalid"),),
            (webcam(index=-1),),
            (webcam(max_duration=float("nan")),),
            (webcam(password="never-log-this"),),
        ]
        for index, sources in enumerate(cases):
            with self.subTest(case=index), self.assertRaises(ValidationError) as caught:
                config(*sources)
            self.assertNotIn("never-log-this", str(caught.exception))

    def test_inference_rejects_source_list_and_capture_rejects_other_work(self):
        for fields in (
            {"event_mode": "gateway"}, {"save_events": True}, {"save_video": True},
            {"save_predictions": True}, {"source_path": CLIP}, {"source_enabled": True, "source_path": CLIP},
        ):
            with self.subTest(fields=fields), self.assertRaises(ValidationError):
                Settings(runtime_mode="capture_only", sources=[video()], **fields)
        with self.assertRaises(ValidationError) as caught:
            Settings(sources=[video()])
        self.assertEqual(caught.exception.errors()[0]["type"], "multi_source_inference_unsupported")

    def test_toml_and_legacy_selection(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            path = root / "capture.toml"
            path.write_text(
                'runtime_mode = "capture_only"\n[[sources]]\nsource_id = "local-webcam-1"\n'
                'source_type = "webcam"\nwebcam_index = 0\n[[sources]]\nsource_id = "local-video-1"\n'
                'source_type = "video"\nsource_path = "artifacts/samples/test.mp4"\n',
                encoding="utf-8",
            )
            settings = configure(["--config", str(path)], environ={}, root=root)
            self.assertEqual(len(settings.sources), 2)
            with self.assertRaises(ValueError):
                configure(["--config", str(path), "--idle"], environ={}, root=root)
            legacy = configure(["--source", CLIP], environ={}, root=root)
            self.assertTrue(legacy.source_enabled)
            self.assertEqual(legacy.runtime_mode, "inference")
            self.assertIsNone(legacy.sources)


class ScriptedCapture:
    fps = 30

    def __init__(self, *, open_error=None, close_error=None):
        self.requests = Queue()
        self.progress = Condition()
        self.calls = 0
        self.owner = self.released_by = None
        self.open_error, self.close_error = open_error, close_error
        self.opened = Event()

    def next_frame(self, _deadline):
        if get_ident() != self.owner:
            raise AssertionError("read must happen in the capture owner")
        with self.progress:
            self.calls += 1
            self.progress.notify_all()
        result = self.requests.get(timeout=3)
        if isinstance(result, Exception):
            raise result
        return result

    def reached_read(self, count):
        with self.progress:
            return self.progress.wait_for(lambda: self.calls >= count, timeout=2)


class CaptureManagerTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.now = 100.0
        self.captures = {FIRST: Queue(), SECOND: Queue(), VIDEO: Queue()}

    @contextmanager
    def driver(self, settings, *_):
        capture = self.captures[settings.source_id].get_nowait()
        capture.owner = get_ident()
        capture.opened.set()
        try:
            if capture.open_error:
                raise capture.open_error
            yield capture
        finally:
            capture.released_by = get_ident()
            if capture.close_error:
                raise capture.close_error

    def manager(self, *sources):
        manager = CaptureManager(config(*sources), self.root, clock=lambda: self.now, capture_factory=self.driver)
        self.addCleanup(manager.shutdown, timeout=4)
        return manager

    def add_capture(self, source=FIRST, **fields):
        capture = ScriptedCapture(**fields)
        self.captures[source].put(capture)
        self.addCleanup(capture.requests.put, None)
        return capture

    def send(self, capture, value, next_read):
        capture.requests.put(value)
        self.assertTrue(capture.reached_read(next_read))

    def test_independent_sequences_timestamps_and_bounded_replacement(self):
        class Payload:
            pass

        manager = self.manager(webcam(), webcam(SECOND, 1))
        first, second = self.add_capture(), self.add_capture(SECOND)
        self.assertEqual([item.state for item in manager.snapshots()], ["configured", "configured"])
        sessions = manager.start_all()
        self.assertNotEqual(sessions[FIRST], sessions[SECOND])
        payload = Payload()
        retired = weakref.ref(payload)
        self.send(first, Frame(payload, 1, .125), 2)
        del payload
        self.send(second, Frame("B", 10, .75), 2)
        self.now += .2
        self.send(first, Frame("A", 2, .325), 3)
        gc.collect()
        self.assertIsNone(retired())
        a, b = (manager.latest_frame(source, session_id=sessions[source]) for source in (FIRST, SECOND))
        self.assertEqual((a.source_id, a.sequence, a.source_timestamp, a.image), (FIRST, 2, .325, "A"))
        self.assertEqual((b.source_id, b.sequence, b.source_timestamp, b.image), (SECOND, 10, .75, "B"))
        self.assertEqual((manager.snapshot(FIRST).replaced_frames, manager.snapshot(SECOND).replaced_frames), (1, 0))
        self.assertEqual(len(manager.active_sources()), 2)
        self.assertAlmostEqual(manager.snapshot(FIRST).observed_fps, 5)
        self.assertNotEqual(first.owner, second.owner)
        self.now += 3
        self.assertIsNone(manager.latest_frame(FIRST))
        self.assertIs(manager.latest_frame(FIRST, fresh_only=False), a)
        self.assertFalse(manager.snapshot(FIRST).latest_frame_fresh)

    def test_slow_capture_does_not_block_healthy_source_or_global_stop(self):
        manager = self.manager(webcam(), webcam(SECOND, 1))
        first, second = self.add_capture(), self.add_capture(SECOND)
        manager.start_all()
        self.assertTrue(second.reached_read(1))
        self.send(first, Frame("healthy", 1, 0), 2)
        self.assertEqual(manager.snapshot(SECOND).state, "starting")
        self.assertFalse(manager.shutdown(timeout=0))
        self.assertEqual([item.state for item in manager.snapshots()], ["stopping", "stopping"])
        self.assertIsNone(manager.latest_frame(FIRST, fresh_only=False))
        self.assertIsNone(manager.start(SECOND))
        first.requests.put(None)
        second.requests.put(None)
        self.assertTrue(manager.shutdown(timeout=2))
        self.assertTrue(manager.shutdown(timeout=0))
        self.assertEqual([item.cleanup for item in manager.snapshots()], ["released", "released"])
        self.assertEqual(first.released_by, first.owner)
        self.assertEqual(second.released_by, second.owner)

    def test_stop_restart_and_disabled_source(self):
        manager = self.manager(webcam(), webcam(SECOND, enabled=False))
        first, replacement = self.add_capture(), self.add_capture()
        self.assertIsNone(manager.start(SECOND))
        self.assertEqual(manager.snapshot(SECOND).state, "disabled")
        session = manager.start(FIRST)
        self.send(first, Frame("old", 1, 0), 2)
        self.assertEqual(manager.start(FIRST), session)
        self.assertFalse(manager.stop(FIRST, timeout=0))
        self.assertIsNone(manager.latest_frame(FIRST, fresh_only=False))
        self.assertIsNone(manager.start(FIRST))
        first.requests.put(None)
        self.assertTrue(manager.stop(FIRST, timeout=2))
        self.assertTrue(manager.stop(FIRST, timeout=0))
        self.assertEqual((manager.snapshot(FIRST).state, manager.snapshot(FIRST).reason), ("stopped", "stop_requested"))
        next_session = manager.start(FIRST)
        self.assertNotEqual(next_session, session)
        self.send(replacement, Frame("new", 1, 0), 2)
        self.assertIsNone(manager.latest_frame(FIRST, session_id=session))
        self.assertEqual(manager.latest_frame(FIRST, session_id=next_session).image, "new")

    def test_stop_one_source_leaves_peer_running(self):
        manager = self.manager(webcam(), webcam(SECOND, 1))
        first, second = self.add_capture(), self.add_capture(SECOND)
        sessions = manager.start_all()
        self.send(first, Frame(image=object(), number=1, timestamp=0.0), 2)
        self.send(second, Frame(image=object(), number=1, timestamp=0.0), 2)
        self.assertFalse(manager.stop(SECOND, timeout=0))
        second.requests.put(None)
        self.assertTrue(manager.stop(SECOND, timeout=2))
        self.assertEqual(manager.snapshot(SECOND).state, "stopped")
        self.assertIsNone(manager.latest_frame(SECOND))
        self.assertEqual(second.owner, second.released_by)
        self.send(first, Frame(image=object(), number=2, timestamp=0.1), 3)
        self.assertEqual(manager.latest_frame(FIRST, session_id=sessions[FIRST]).sequence, 2)
        self.assertEqual([source.source_id for source in manager.active_sources()], [FIRST])

    def test_duration_limit_releases_capture_and_clears_frame(self):
        manager = self.manager(webcam(max_duration=1))
        capture = self.add_capture()
        manager.start(FIRST)
        self.send(capture, Frame(image=object(), number=1, timestamp=0.0), 2)
        self.now = 101.0
        capture.read_failures = 1
        capture.requests.put(None)
        self.assertTrue(manager.wait(FIRST, timeout=2))
        snapshot = manager.snapshot(FIRST)
        self.assertEqual((snapshot.state, snapshot.reason, snapshot.read_failures), ("completed", "duration_limit", 1))
        self.assertEqual(snapshot.cleanup, "released")
        self.assertFalse(snapshot.latest_frame_available)

    def test_open_failure_keeps_peer_running_and_sanitizes_error(self):
        manager = self.manager(webcam(), webcam(SECOND, 1))
        healthy = self.add_capture()
        failed = self.add_capture(SECOND, open_error=OSError("C:\\fixture-private\\token"))
        manager.start_all()
        self.assertTrue(manager.wait(SECOND, timeout=2))
        self.send(healthy, Frame("ok", 1, 0), 2)
        status = manager.snapshot(SECOND)
        self.assertEqual((status.state, status.reason, status.last_error), ("unavailable", "open_failed", "capture_open_failed"))
        self.assertNotIn("fixture-private", repr(status))
        self.assertEqual(failed.released_by, failed.owner)
        self.assertEqual(manager.snapshot(FIRST).state, "running")

    def test_read_failure_and_worker_exception_are_isolated(self):
        for failure, code in ((RuntimeIssue("webcam_frame_read_failed"), "webcam_frame_read_failed"),
                              (RuntimeIssue("private-driver-detail"), "capture_read_failed"),
                              (ZeroDivisionError("private-worker-message"), "capture_read_failed")):
            with self.subTest(code=code):
                manager = self.manager(webcam(), webcam(SECOND, 1))
                healthy, failing = self.add_capture(), self.add_capture(SECOND)
                manager.start_all()
                self.send(failing, Frame("B", 1, 0), 2)
                failing.requests.put(failure)
                self.assertTrue(manager.wait(SECOND, timeout=2))
                self.send(healthy, Frame("A", 1, 0), 2)
                status = manager.snapshot(SECOND)
                self.assertEqual((status.state, status.last_error, status.read_failures), ("failed", code, 1))
                self.assertEqual(failing.released_by, failing.owner)
                self.assertIsNone(manager.latest_frame(SECOND))
                self.assertEqual(manager.latest_frame(FIRST).image, "A")
                healthy.requests.put(None)
                self.assertTrue(manager.wait(FIRST, timeout=2))

    def test_video_eof_and_stop_peer_are_distinguishable(self):
        manager = self.manager(video(), webcam())
        clip, live = self.add_capture(VIDEO), self.add_capture()
        manager.start_all()
        self.send(clip, Frame("clip", 1, 0), 2)
        self.send(live, Frame("camera", 1, .5), 2)
        clip.requests.put(None)
        self.assertTrue(manager.wait(VIDEO, timeout=2))
        self.assertEqual((manager.snapshot(VIDEO).state, manager.snapshot(VIDEO).reason), ("completed", "eof"))
        self.assertIsNone(manager.latest_frame(VIDEO))
        self.assertEqual(manager.snapshot(FIRST).state, "running")
        self.assertFalse(manager.stop(FIRST, timeout=0))
        live.requests.put(None)
        self.assertTrue(manager.wait(FIRST, timeout=2))
        self.assertEqual(manager.snapshot(FIRST).state, "stopped")
        self.assertEqual(manager.snapshot(VIDEO).reason, "eof")

    def test_close_failure_quarantines_source(self):
        manager = self.manager(video())
        self.add_capture(VIDEO, close_error=RuntimeIssue("video_cleanup_failed")).requests.put(None)
        manager.start(VIDEO)
        self.assertFalse(manager.wait(VIDEO, timeout=2))
        status = manager.snapshot(VIDEO)
        self.assertEqual((status.cleanup, status.last_error), ("failed", "video_cleanup_failed"))
        self.assertIsNone(manager.start(VIDEO))
        self.assertFalse(manager.shutdown(timeout=0))

    def test_parallel_starts_and_reads_share_session_not_capture_ownership(self):
        manager = self.manager(webcam())
        capture = self.add_capture()
        ready = Barrier(4)

        def start(_):
            ready.wait(timeout=2)
            return manager.start(FIRST)

        with ThreadPoolExecutor(max_workers=4) as pool:
            sessions = list(pool.map(start, range(4)))
            self.assertEqual(len(set(sessions)), 1)
            for sequence in range(1, 16):
                self.send(capture, Frame(sequence, sequence, sequence / 30), sequence + 1)
                views = list(pool.map(lambda _: manager.latest_frame(FIRST, session_id=sessions[0]), range(4)))
                self.assertTrue(all(item.sequence == sequence and item.image == sequence for item in views))
        self.assertEqual(manager.snapshot(FIRST).captured_frames, 15)


class WorkerAdapterTest(unittest.TestCase):
    def test_webcam_driver_is_opened_read_and_released_in_owner(self):
        calls = []
        image = SimpleNamespace(ndim=3, shape=(240, 320, 3), size=230400, dtype=SimpleNamespace(name="uint8"))

        class NativeCamera:
            def __init__(self, index, api):
                calls.append(("open", get_ident(), index, api))
                self.reads = 0

            def isOpened(self):
                return True

            def set(self, *_):
                pass

            def get(self, _):
                return 30.0

            def read(self):
                self.reads += 1
                calls.append(("read", get_ident()))
                return (False, None) if self.reads == 1 else (True, image)

            def release(self):
                calls.append(("release", get_ident()))

        cv2 = SimpleNamespace(VideoCapture=NativeCamera, CAP_ANY=0, CAP_PROP_FRAME_WIDTH=3, CAP_PROP_FRAME_HEIGHT=4,
                              CAP_PROP_FPS=5, error=OSError)
        settings = config(webcam()).sources[0]
        from time import perf_counter
        with patch.dict(sys.modules, {"cv2": cv2}):
            with open_worker_capture(settings, Path("."), perf_counter, Event()) as source:
                frame = source.next_frame(perf_counter() + 1)
                self.assertEqual(source.read_failures, 1)
        self.assertIs(frame.image, image)
        self.assertEqual([call[0] for call in calls], ["open", "read", "read", "release"])
        self.assertEqual({call[1] for call in calls}, {get_ident()})


class CaptureEndpointTest(unittest.TestCase):
    def test_capture_endpoint_preserves_inference_routes_and_skips_models(self):
        @contextmanager
        def denied(*_):
            raise RuntimeIssue("video_file_missing")
            yield

        def forbidden(*_, **__):
            raise AssertionError("capture-only must not initialize the inference source or Gateway")

        def manager(settings, root, *, clock):
            return CaptureManager(settings, root, clock=clock, capture_factory=denied)

        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        service = Service(config(video()), root=root, source_factory=forbidden, delivery_factory=forbidden,
                          capture_manager_factory=manager, resources_reader=forbidden)
        with TestClient(create_app(service)) as client:
            self.assertIsNone(service.models)
            self.assertIsNone(service.worker)
            self.assertTrue(service.capture_manager.wait(VIDEO, timeout=2))
            self.assertEqual(client.get("/health/live").json(), {"live": True})
            readiness = client.get("/health/ready")
            self.assertEqual((readiness.status_code, readiness.json()["reason"]), (503, "capture_only"))
            self.assertEqual(client.get("/api/v1/sources").json()["state"], "inactive")
            self.assertEqual(client.get("/api/v1/models").json(), {"fall": "not_loaded", "gait": "not_loaded"})
            sources = client.get("/api/v1/capture-sources").json()
            self.assertEqual(sources["mode"], "capture_only")
            self.assertEqual(sources["sources"][0]["last_error"], "video_file_missing")
            self.assertEqual(client.post("/api/v1/capture-sources").status_code, 405)
            self.assertNotIn(CLIP, json.dumps(sources))
            self.assertNotIn("image", json.dumps(sources))
        self.assertEqual(service.resource_result, "released")
        report = json.loads((service.run_dir / "service-summary.json").read_text(encoding="utf-8"))
        self.assertFalse(report["capture_sources"][0]["worker_alive"])
