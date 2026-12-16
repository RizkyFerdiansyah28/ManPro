"""Satu pemilik VideoCapture dan satu slot frame terbaru untuk webcam lokal."""

from dataclasses import dataclass
from math import isfinite
from threading import Event, Lock, Thread
from time import perf_counter

STARTUP_TIMEOUT_SECONDS = 5
FRAME_TIMEOUT_SECONDS = 2
MAX_FAILED_READS = 3
BACKENDS = {"auto": "CAP_ANY", "dshow": "CAP_DSHOW", "msmf": "CAP_MSMF"}


class WebcamError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class WebcamFrame:
    number: int
    captured_at: float
    image: object


class WebcamCapture:
    def __init__(self, cv2, index, width, height, fps, backend):
        self.cv2 = cv2
        self.index = index
        self.properties = ((cv2.CAP_PROP_FRAME_WIDTH, width), (cv2.CAP_PROP_FRAME_HEIGHT, height),
                           (cv2.CAP_PROP_FPS, fps))
        self.backend = backend
        self.reported_fps = None
        self.active_backend = None
        self._latest = None
        self._error = None
        self._stop = Event()
        self._lock = Lock()
        self._thread = Thread(target=self._capture, name="silansia-webcam", daemon=True)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *_):
        self._stop.set()
        self._thread.join(timeout=FRAME_TIMEOUT_SECONDS)
        if self._thread.is_alive():
            raise WebcamError(
                "webcam_cleanup_timeout",
                "Driver webcam tidak merespons saat ditutup. Proses CLI akan keluar untuk melepaskan handle.",
            )
        if self._error is not None and self._error.code == "webcam_cleanup_failed":
            raise self._error

    def latest(self):
        with self._lock:
            if self._error is not None:
                raise self._error
            return self._latest

    def _capture(self):
        cv2 = self.cv2
        capture = None
        number = failed_reads = 0
        unavailable = WebcamError(
            "webcam_unavailable",
            f"Kamera indeks {self.index} tidak dapat dibuka. Periksa indeks dan izin kamera Windows, "
            "tutup aplikasi lain yang memakai kamera, atau pilih backend lain.",
        )
        try:
            api = getattr(cv2, BACKENDS[self.backend], None)
            if api is None:
                raise WebcamError("webcam_backend_unavailable", f"Backend {self.backend} tidak tersedia di OpenCV.")
            capture = cv2.VideoCapture(self.index, api)
            if self._stop.is_set():
                return
            if not capture.isOpened():
                raise unavailable
            for prop, value in self.properties:
                try:
                    capture.set(prop, value)
                except cv2.error:
                    pass  # Real frame dimensions and the driver's report determine the negotiated mode.
            try:
                fps = capture.get(cv2.CAP_PROP_FPS)
                self.reported_fps = fps if isfinite(fps) and fps > 0 else None
                self.active_backend = capture.getBackendName()
            except cv2.error:
                pass

            while not self._stop.is_set():
                ok, frame = capture.read()
                captured_at = perf_counter()
                if self._stop.is_set():
                    break
                if not ok:
                    failed_reads += 1
                    if failed_reads >= MAX_FAILED_READS:
                        raise WebcamError(
                            "webcam_frame_read_failed",
                            "Frame webcam tidak terbaca beberapa kali. Kamera mungkin terputus, sedang dipakai, "
                            "atau tidak mendukung mode yang diminta.",
                        )
                    self._stop.wait(0.025)
                    continue
                if (getattr(frame, "ndim", None) != 3 or frame.shape[2] != 3
                        or not frame.size or frame.dtype.name != "uint8"):
                    raise WebcamError("webcam_invalid_frame", "Webcam mengirim frame yang bukan gambar BGR uint8 valid.")
                failed_reads = 0
                number += 1
                with self._lock:
                    self._latest = WebcamFrame(number, captured_at, frame)
        except (WebcamError, cv2.error, OSError) as error:
            with self._lock:
                if isinstance(error, WebcamError):
                    self._error = error
                elif capture is None:
                    self._error = unavailable
                else:
                    self._error = WebcamError("webcam_driver_error", "Driver webcam gagal saat membaca atau mengatur kamera.")
        finally:
            if capture is not None:
                try:
                    capture.release()
                except (cv2.error, OSError):
                    with self._lock:
                        self._error = WebcamError("webcam_cleanup_failed", "Driver melaporkan kegagalan saat melepas webcam.")
