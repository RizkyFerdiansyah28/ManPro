"""Satu decoder MP4 atau satu slot terbaru dari WebcamCapture."""

from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from math import isfinite
from threading import Lock

from silansia_ai.detectors.fall_webcam import (
    BACKENDS, FRAME_TIMEOUT_SECONDS, MAX_FAILED_READS, STARTUP_TIMEOUT_SECONDS, WebcamCapture, WebcamError,
)
from silansia_ai.runtime.common import timestamp_for

from .configuration import confined
from .model_manager import RuntimeIssue


@dataclass(frozen=True)
class Frame:
    image: object
    number: int
    timestamp: float


class VideoSource:
    def __init__(self, cv2, capture):
        self.cv2, self.capture = cv2, capture
        self.fps = capture.get(cv2.CAP_PROP_FPS)
        if not isfinite(self.fps) or not 0 < self.fps <= 240:
            raise RuntimeIssue("video_invalid_fps")
        frame_count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
        self.frame_count = int(frame_count) if isfinite(frame_count) and frame_count > 0 else None
        self.previous, self.number = -1.0, 0

    def next_frame(self, deadline):
        frame_read, image = self.capture.read()
        if not frame_read or image is None or not image.size:
            if self.number == 0:
                raise RuntimeIssue("video_unavailable")
            if self.frame_count is not None and self.number < self.frame_count:
                raise RuntimeIssue("video_capture_failed")
            return None
        stamp = timestamp_for(self.number, self.fps, self.capture.get(self.cv2.CAP_PROP_POS_MSEC), self.previous)
        self.previous, self.number = stamp, self.number + 1
        if image.shape[0] * image.shape[1] > 3840 * 2160:
            raise RuntimeIssue("video_resolution_limit")
        return Frame(image, self.number, stamp)


class CameraSource:
    def __init__(self, camera, clock, stop):
        self.camera, self.clock, self.stop = camera, clock, stop
        self.origin = clock()
        self.utc_anchor = datetime.now(timezone.utc)
        self.previous = 0

    @property
    def fps(self):
        return self.camera.reported_fps

    def next_frame(self, deadline):
        timeout = FRAME_TIMEOUT_SECONDS if self.previous else STARTUP_TIMEOUT_SECONDS
        available_until = min(deadline, self.clock() + timeout)
        while not self.stop.is_set() and self.clock() < available_until:
            try:
                frame = self.camera.latest()
            except WebcamError as error:
                raise RuntimeIssue(error.code) from error
            if frame is not None and frame.number > self.previous:
                self.previous = frame.number
                return Frame(frame.image, frame.number, max(0, frame.captured_at - self.origin))
            self.stop.wait(.01)
        if self.stop.is_set() or self.clock() >= deadline:
            return None
        raise RuntimeIssue("webcam_frame_timeout" if self.previous else "webcam_startup_timeout")


class SourceManager:
    def __init__(self, settings, root, clock, stop):
        self.settings, self.root, self.clock, self.stop = settings, root, clock, stop
        self.active = Lock()

    @contextmanager
    def open(self):
        if not self.active.acquire(blocking=False):
            raise RuntimeIssue("source_already_active")
        try:
            with self.open_capture() as capture:
                yield capture
        finally:
            self.active.release()

    @contextmanager
    def open_capture(self):
        import cv2

        config = self.settings
        if config.source_type == "webcam":
            try:
                with WebcamCapture(cv2, config.webcam_index, config.capture_width, config.capture_height,
                                   config.capture_fps, config.camera_backend) as camera:
                    yield CameraSource(camera, self.clock, self.stop)
            except WebcamError as error:
                raise RuntimeIssue(error.code) from error
            return
        path = confined(config.source_path, self.root, "samples")
        if not path.is_file():
            raise RuntimeIssue("video_file_missing")
        capture = cv2.VideoCapture(str(path))
        try:
            if not capture.isOpened():
                raise RuntimeIssue("video_unavailable")
            yield VideoSource(cv2, capture)
        finally:
            try:
                capture.release()
            except (cv2.error, OSError) as error:
                raise RuntimeIssue("video_cleanup_failed") from error


class WorkerCameraSource:
    """Webcam dibaca langsung oleh worker capture, termasuk operasi driver dan release."""

    def __init__(self, capture, cv2, clock, stop, fps):
        self.capture, self.cv2, self.clock, self.stop = capture, cv2, clock, stop
        self.origin, self.fps = clock(), fps
        self.utc_anchor = datetime.now(timezone.utc)
        self.number = self.read_failures = 0

    def next_frame(self, deadline):
        for _ in range(MAX_FAILED_READS):
            if self.stop.is_set() or self.clock() >= deadline:
                return None
            try:
                ok, image = self.capture.read()
            except (self.cv2.error, OSError) as error:
                self.read_failures += 1
                raise RuntimeIssue("webcam_driver_error") from error
            stamp = self.clock()
            if ok:
                if (getattr(image, "ndim", None) != 3 or image.shape[2] != 3 or not image.size
                        or image.dtype.name != "uint8" or image.shape[0] * image.shape[1] > 3840 * 2160):
                    self.read_failures += 1
                    raise RuntimeIssue("webcam_invalid_frame")
                self.number += 1
                return Frame(image, self.number, max(0, stamp - self.origin))
            self.read_failures += 1
            self.stop.wait(min(.025, max(0, deadline - self.clock())))
        if self.stop.is_set() or self.clock() >= deadline:
            return None
        raise RuntimeIssue("webcam_frame_read_failed")


@contextmanager
def open_worker_capture(settings, root, clock, stop):
    if settings.source_type == "video":
        with SourceManager(settings, root, clock, stop).open() as video:
            yield video
        return

    import cv2

    api = getattr(cv2, BACKENDS[settings.camera_backend], None)
    if api is None:
        raise RuntimeIssue("webcam_backend_unavailable")
    try:
        capture = cv2.VideoCapture(settings.webcam_index, api)
    except (cv2.error, OSError) as error:
        raise RuntimeIssue("webcam_unavailable") from error
    try:
        if not capture.isOpened():
            raise RuntimeIssue("webcam_unavailable")
        for prop, value in ((cv2.CAP_PROP_FRAME_WIDTH, settings.capture_width),
                            (cv2.CAP_PROP_FRAME_HEIGHT, settings.capture_height),
                            (cv2.CAP_PROP_FPS, settings.capture_fps)):
            try:
                capture.set(prop, value)
            except cv2.error:
                pass  # Driver dapat memilih mode selain nilai yang diminta.
        try:
            reported = capture.get(cv2.CAP_PROP_FPS)
        except cv2.error:
            reported = None
        fps = reported if reported is not None and isfinite(reported) and 0 < reported <= 240 else None
        yield WorkerCameraSource(capture, cv2, clock, stop, fps)
    finally:
        try:
            capture.release()
        except (cv2.error, OSError) as error:
            raise RuntimeIssue("webcam_cleanup_failed") from error
