"""Konfigurasi tervalidasi sebelum lifecycle mengakses perangkat."""

import argparse
import os
import tomllib
from ipaddress import ip_address
from pathlib import Path, PureWindowsPath
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic_core import PydanticCustomError

from silansia_ai.detectors.fall_detector import FallConfig
from silansia_ai.detectors.gait_detector import GaitConfig
from silansia_ai.gateway.configuration import GatewaySettings, gateway_values
from silansia_ai.runtime.scheduler import PROFILES
from silansia_ai.temporal.processors import FallRules, GaitRules

ROOT = Path(__file__).resolve().parents[3]
PREFIX = "SILANSIA_AI_"
REMOTE_DEMO_STATE = Path("artifacts/state/remote-monitoring")
CPU_DEMO_STATE = Path("artifacts/state/vps-cpu-monitoring")
MAX_CAPTURE_SOURCES = 2
MAX_SOURCE_DESCRIPTORS = 8
MAX_EXHIBITION_SECONDS = 180
LOCAL_SOURCE_ID = r"^local-(video|webcam|fixture)(-[0-9]{1,4})?$"


def confined(path, root, folder):
    base = root / "artifacts" / folder
    path = root / path
    if ".." in path.parts or not path.is_relative_to(base) or path.resolve() != path:
        raise ValueError(f"Lokasi harus berada di artifacts/{folder} tanpa alias.")
    return path


class CaptureSourceSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False, hide_input_in_errors=True)

    source_id: str = Field(pattern=LOCAL_SOURCE_ID)
    source_type: Literal["video", "webcam"]
    enabled: bool = True
    source_path: Path | None = None
    webcam_index: int | None = Field(None, ge=0, le=15)
    capture_width: int = Field(640, ge=160, le=1920)
    capture_height: int = Field(480, ge=120, le=1080)
    capture_fps: int = Field(30, ge=5, le=60)
    camera_backend: Literal["auto", "dshow", "msmf"] = "auto"
    max_duration: float = Field(15, gt=0, le=MAX_EXHIBITION_SECONDS)

    @model_validator(mode="after")
    def validate_reference(self):
        if self.source_type == "video":
            path = self.source_path
            if (self.webcam_index is not None or path is None or path.suffix.lower() != ".mp4"
                    or path.is_absolute() or PureWindowsPath(path).anchor or ".." in path.parts
                    or path.parts[:2] != ("artifacts", "samples")
                    or any(":" in part for part in path.parts)):
                raise ValueError("Sumber video memerlukan path MP4 relatif di artifacts/samples.")
            if self.model_fields_set & {"capture_width", "capture_height", "capture_fps", "camera_backend"}:
                raise ValueError("Pengaturan driver kamera hanya berlaku pada webcam.")
        elif self.source_path is not None or self.webcam_index is None:
            raise ValueError("Sumber webcam memerlukan satu indeks lokal.")
        if self.source_type != "video" and self.max_duration > 60:
            raise ValueError("Batas webcam tetap 60 detik.")
        return self


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False, hide_input_in_errors=True)

    env: Literal["development", "test", "remote_demo", "vps_cpu"] = "development"
    host: str = "127.0.0.1"
    port: int = Field(8090, ge=1, le=65535)
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    device: Literal["cpu", "cuda:0"] = "cuda:0"
    precision: Literal["fp16", "fp32"] | None = None
    profile: Literal["balanced", "eco"] = "balanced"
    runtime_mode: Literal["inference", "capture_only", "multi_inference"] = "inference"
    sources: tuple[CaptureSourceSettings, ...] | None = Field(None, max_length=MAX_SOURCE_DESCRIPTORS)
    fall_weights: Path = Path("artifacts/weights/fall detection.pt.zip")
    gait_weights: Path = Path("artifacts/weights/gait.pt.zip")
    gait_inference: bool = True
    fall_confidence: float = Field(.50, gt=0, le=1)
    fall_iou: float = Field(.45, gt=0, le=1)
    gait_confidence: float = Field(.50, gt=0, le=1)
    gait_iou: float = Field(.45, gt=0, le=1)
    fall_window: float = 1.0
    fall_minimum_samples: int = 3
    fall_minimum_duration: float = .4
    fall_maximum_gap: float = .5
    fall_recovery_window: float = 2.0
    fall_recovery_samples: int = 3
    gait_window: float = 3.0
    gait_minimum_samples: int = 6
    gait_consistency: float = .70
    gait_maximum_gap: float = .75
    gait_motion_threshold: float = .60
    track_expiration: float = Field(1.25, gt=0, le=5)
    source_enabled: bool = False
    source_type: Literal["video", "webcam"] = "video"
    source_id: str | None = Field(None, pattern=LOCAL_SOURCE_ID)
    source_path: Path | None = None
    webcam_index: int | None = Field(None, ge=0, le=15)
    capture_width: int = Field(640, ge=160, le=1920)
    capture_height: int = Field(480, ge=120, le=1080)
    capture_fps: int = Field(30, ge=5, le=60)
    camera_backend: Literal["auto", "dshow", "msmf"] = "auto"
    max_duration: float = Field(30, gt=0, le=MAX_EXHIBITION_SECONDS)
    exhibition_playback: bool = False
    shared_startup_timeout: float = Field(30, ge=1, le=40)
    thermal_sample_seconds: float = Field(5, ge=1, le=5)
    frame_freshness_seconds: float = Field(2, gt=0, le=5)
    inference_freshness_seconds: float = Field(3, gt=0, le=5)
    shutdown_timeout: float = Field(5, gt=0, le=20)
    event_mode: Literal["local", "gateway"] = "local"
    gateway: GatewaySettings = GatewaySettings()
    save_events: bool = False
    save_video: bool = False
    save_predictions: bool = False
    save_service_log: bool = False

    @model_validator(mode="after")
    def validate_runtime(self):
        if not ip_address(self.host).is_loopback or "%" in self.host:
            raise ValueError("Host harus berupa alamat loopback.")
        if self.device == "cpu" and self.precision == "fp16":
            raise ValueError("CPU memerlukan FP32.")
        if self.env == "vps_cpu" and (self.device != "cpu" or self.effective_precision != "fp32" or self.profile != "eco"
                                      or self.runtime_mode != "multi_inference" or len(self.sources or ()) != 1):
            raise ValueError("Profil VPS memerlukan CPU FP32, Eco, dan satu sumber.")
        if not self.gait_inference and self.env != "vps_cpu":
            raise ValueError("Mode Fall saja hanya tersedia pada CPU VPS.")
        if self.source_type == "video":
            if self.webcam_index is not None or (self.source_enabled and self.source_path is None):
                raise ValueError("Sumber video aktif memerlukan satu path MP4.")
            if self.source_path is not None and self.source_path.suffix.lower() != ".mp4":
                raise ValueError("Sumber video harus berformat MP4.")
        elif self.source_path is not None or (self.source_enabled and self.webcam_index is None):
            raise ValueError("Sumber webcam aktif memerlukan satu indeks lokal.")
        self.validate_capture_mode()
        if self.exhibition_playback:
            if (self.runtime_mode != "multi_inference" or not self.sources
                    or any(row.source_type != "video" for row in self.sources)
                    or self.max_duration != max(row.max_duration for row in self.sources if row.enabled)):
                raise ValueError("Playback pameran memerlukan budget berdasarkan durasi video setiap sumber.")
        elif self.max_duration > 60 or any(row.max_duration > 60 for row in self.sources or ()):
            raise ValueError("Budget lebih dari 60 detik hanya berlaku untuk playback pameran.")
        if self.event_mode == "gateway":
            expected_environment = {"local_development": "development", "isolated_test": "test",
                                    "remote_demo": "remote_demo", "vps_cpu": "vps_cpu"}[self.gateway.profile]
            if self.env != expected_environment or not self.gateway.enabled:
                raise ValueError("Mode Gateway memerlukan environment yang cocok dan pengaktifan eksplisit.")
            mapping = self.gateway.mapping
            if self.runtime_mode == "multi_inference":
                enabled = {row.source_id: row.source_type for row in self.sources if row.enabled}
                routes = {row.mapping.local_source_id: row.mapping.source_type for row in self.gateway.sources}
                if not routes or routes != enabled:
                    raise ValueError("Mapping Gateway wajib cocok dengan seluruh sumber yang diaktifkan.")
            elif self.gateway.sources:
                raise ValueError("Daftar Gateway memerlukan mode multi_inference.")
            if self.source_enabled and (mapping.local_source_id != self.effective_source_id
                                        or mapping.source_type != self.source_type):
                raise ValueError("Mapping Gateway tidak cocok dengan sumber capture.")
            if self.source_enabled and self.source_type == "video" and self.gateway.video_test_anchor_utc is None:
                raise ValueError("Klip Gateway memerlukan timeline sintetis eksplisit.")
        elif self.env == "remote_demo":
            raise ValueError("Worker remote memerlukan profil Gateway demo.")
        elif self.gateway.sources:
            raise ValueError("Daftar Gateway memerlukan event_mode gateway.")
        self.temporal_rules()
        return self

    def validate_capture_mode(self):
        if self.runtime_mode == "inference":
            if self.sources is not None:
                raise PydanticCustomError(
                    "multi_source_inference_unsupported",
                    "Daftar sumber memerlukan mode capture_only atau multi_inference secara eksplisit.",
                )
            return
        if (self.source_enabled or self.source_type != "video" or self.source_path is not None
                or self.source_id is not None or self.webcam_index is not None):
            raise ValueError("Mode daftar sumber tidak menerima konfigurasi sumber tunggal.")
        if self.runtime_mode == "capture_only" and (self.event_mode != "local" or self.gateway.enabled):
            raise PydanticCustomError("source_list_gateway_unsupported", "Capture-only hanya mendukung mode lokal.")
        if self.runtime_mode == "multi_inference" and self.event_mode == "gateway" and not self.gateway.sources:
            raise PydanticCustomError("source_list_gateway_unsupported", "Gateway multi_inference memerlukan daftar mapping.")
        if self.save_video or self.save_predictions or (self.runtime_mode == "capture_only" and self.save_events):
            raise ValueError("Opsi penyimpanan tidak didukung pada mode sumber tersebut.")
        sources = self.sources or ()
        if len({source.source_id for source in sources}) != len(sources):
            raise ValueError("Source ID harus unik.")
        enabled = tuple(source for source in sources if source.enabled)
        if not 1 <= len(enabled) <= MAX_CAPTURE_SOURCES:
            raise ValueError("Mode daftar sumber memerlukan satu atau dua sumber aktif.")
        webcams = [source.webcam_index for source in enabled if source.source_type == "webcam"]
        if len(webcams) != len(set(webcams)):
            raise ValueError("Indeks webcam aktif tidak boleh dipakai lebih dari satu sumber.")

    @property
    def effective_precision(self):
        return self.precision or ("fp32" if self.device == "cpu" else "fp16")

    @property
    def effective_source_id(self):
        return self.source_id or f"local-{self.source_type}-1"

    def validate_paths(self, root):
        if self.sources is not None:
            for source in self.sources:
                if source.source_path is not None:
                    confined(source.source_path, root, "samples")
        if self.runtime_mode == "capture_only":
            return
        confined(self.fall_weights, root, "weights")
        confined(self.gait_weights, root, "weights")
        if self.source_path is not None:
            confined(self.source_path, root, "samples")

    def detector_configs(self):
        size, fall_rate, gait_rate = PROFILES[self.profile]
        if self.env == "vps_cpu":
            gait_rate = 1
        common = {"device": self.device, "precision": self.effective_precision, "imgsz": size}
        return {
            "fall": FallConfig(**common, target_fps=fall_rate, confidence=self.fall_confidence, iou=self.fall_iou),
            "gait": GaitConfig(**common, target_fps=gait_rate, confidence=self.gait_confidence, iou=self.gait_iou),
        }

    def temporal_rules(self):
        return {
            "fall_rules": FallRules(confidence=self.fall_confidence, window=self.fall_window,
                                   minimum_samples=self.fall_minimum_samples, minimum_duration=self.fall_minimum_duration,
                                   maximum_gap=self.fall_maximum_gap, recovery_window=self.fall_recovery_window,
                                   recovery_samples=self.fall_recovery_samples),
            "gait_rules": GaitRules(confidence=self.gait_confidence, window=self.gait_window,
                                   minimum_samples=self.gait_minimum_samples, consistency=self.gait_consistency,
                                   maximum_gap=self.gait_maximum_gap, motion_threshold=self.gait_motion_threshold),
            "track_expiration": self.track_expiration,
        }


def configure(argv=None, *, environ=None, root=ROOT):
    parser = argparse.ArgumentParser(description="Layanan inferensi lokal SILANSIA.", argument_default=argparse.SUPPRESS)
    parser.add_argument("--config", type=Path)
    for flag in ("host", "port", "profile", "device", "precision", "max-duration", "source-id",
                 "log-level", "event-mode", "runtime-mode"):
        parser.add_argument(f"--{flag}")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--source", dest="source_path")
    source.add_argument("--webcam", dest="webcam_index")
    source.add_argument("--idle", action="store_true")
    for flag in ("save-events", "save-predictions", "save-video", "save-service-log"):
        parser.add_argument(f"--{flag}", action=argparse.BooleanOptionalAction)

    cli = vars(parser.parse_args(argv))
    environment = os.environ if environ is None else environ
    config_path = cli.pop("config", environment.get(f"{PREFIX}CONFIG"))
    values = {}
    if config_path is not None:
        with Path(config_path).open("rb") as config:
            content = config.read(65537)
        if len(content) > 65536:
            raise ValueError("Konfigurasi TOML melebihi 64 KiB.")
        values.update(tomllib.loads(content.decode("utf-8")))
    values.update({name: environment[f"{PREFIX}{name.upper()}"] for name in Settings.model_fields
                   if name not in {"gateway", "sources"} and f"{PREFIX}{name.upper()}" in environment})
    values["gateway"] = gateway_values(values.get("gateway", {}), environment, PREFIX)
    if values.get("sources") is not None and cli.keys() & {"source_path", "webcam_index", "idle"}:
        raise ValueError("Gunakan daftar sumber TOML tanpa opsi sumber tunggal.")
    if "source_path" in cli:
        cli.update(source_type="video", source_enabled=True, webcam_index=None)
    elif "webcam_index" in cli:
        cli.update(source_type="webcam", source_enabled=True, source_path=None)
    if cli.pop("idle", False):
        cli.update(source_enabled=False, source_path=None, webcam_index=None)
    settings = Settings.model_validate({**values, **cli})
    settings.validate_paths(root)
    return settings
