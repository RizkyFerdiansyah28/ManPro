"""Konfigurasi Gateway terpisah dari capture dan HTTP diagnostik."""

import json
from ipaddress import ip_address
from pathlib import Path
from re import fullmatch
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator

from .contract import parse_utc, uuid_text

CREDENTIAL_REF_PATTERN = r"^SILANSIA_AI_GATEWAY_SOURCE_[A-Z0-9_]{1,32}_SECRET$"
LOCAL_DEVELOPMENT_AUDIENCE = "silansia-local-development"
LOCAL_DEVELOPMENT_ORIGIN = "http://127.0.0.1:8000"
REMOTE_DEMO_ORIGIN = "https://silansia.web.id"
REMOTE_DEMO_AUDIENCE = "silansia-remote-demo"
REMOTE_CONTROL_AUDIENCE = "silansia-remote-demo-control"
CPU_DEMO_AUDIENCE = "silansia-vps-cpu"


class Config(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True, allow_inf_nan=False)


class SourceMapping(Config):
    local_source_id: str = Field(pattern=r"^local-(video|webcam|fixture)(-[0-9]{1,4})?$")
    source_type: Literal["video", "webcam"]
    source_id: str
    camera_id: str
    camera_period_id: str
    opened_at: str
    closed_at: str | None = None
    enabled: bool = False

    @field_validator("source_id", "camera_id", "camera_period_id")
    @classmethod
    def canonical_uuid(cls, value):
        return uuid_text(value)

    @model_validator(mode="after")
    def period(self):
        opened = parse_utc(self.opened_at)
        if self.closed_at is not None and parse_utc(self.closed_at) <= opened:
            raise ValueError("Interval periode tidak valid.")
        return self


def validate_credential(source_id, key_id, secret, mapping):
    if secret is None or source_id is None or key_id is None:
        raise ValueError("Credential Gateway uji belum lengkap.")
    uuid_text(source_id)
    uuid_text(key_id)
    key = secret.get_secret_value().encode("utf-8")
    if not 32 <= len(key) <= 256 or any(byte < 33 or byte == 127 for byte in key):
        raise ValueError("Format secret Gateway tidak valid.")
    if not mapping or not mapping.enabled or mapping.source_id != source_id:
        raise ValueError("Mapping kamera aktif untuk scope sumber diperlukan.")


class GatewaySource(Config):
    mapping: SourceMapping
    key_id: str
    credential_ref: str = Field(pattern=CREDENTIAL_REF_PATTERN)
    secret: SecretStr = Field(exclude=True, repr=False)
    allowed_event_types: tuple[Literal["fall", "gait"], ...] = ("fall",)
    video_test_anchor_utc: str | None = None

    @model_validator(mode="after")
    def validate_source(self):
        validate_credential(self.mapping.source_id, self.key_id, self.secret, self.mapping)
        if self.allowed_event_types not in (("fall",), ("fall", "gait")):
            raise ValueError("Scope sumber harus Fall atau Fall bersama Gait.")
        if "gait" in self.allowed_event_types and self.mapping.source_type != "video":
            raise ValueError("Scope Gait pameran hanya berlaku untuk klip video.")
        if self.mapping.closed_at is not None:
            raise ValueError("Periode Gateway multi-kamera harus terbuka.")
        if self.mapping.source_type == "video":
            if self.video_test_anchor_utc is None or parse_utc(self.video_test_anchor_utc) < parse_utc(self.mapping.opened_at):
                raise ValueError("Klip Gateway memerlukan anchor UTC pada periode aktif.")
        elif self.video_test_anchor_utc is not None:
            raise ValueError("Anchor video hanya berlaku untuk klip.")
        return self


class GatewaySettings(Config):
    enabled: bool = False
    profile: Literal["isolated_test", "local_development", "remote_demo", "vps_cpu"] = "isolated_test"
    base_url: str = "http://127.0.0.1:8000"
    audience: str | None = Field(None, pattern=r"^[a-zA-Z0-9._:-]{1,100}$")
    source_id: str | None = None
    key_id: str | None = None
    secret: SecretStr | None = Field(None, exclude=True, repr=False)
    mapping: SourceMapping | None = None
    video_test_anchor_utc: str | None = None
    sources: tuple[GatewaySource, ...] = Field(default=(), max_length=2, exclude=True)
    gait_enabled: bool = False
    connect_timeout_seconds: float = Field(3, gt=0, le=5)
    read_timeout_seconds: float = Field(5, gt=0, le=10)
    max_attempts: int = Field(5, ge=1, le=5)
    retry_base_seconds: float = Field(1, gt=0, le=30)
    retry_max_seconds: float = Field(30, gt=0, le=60)
    outbox_path: Path = Path("artifacts/state/gateway-outbox.sqlite3")
    outbox_capacity: int = Field(1000, ge=1, le=1000)
    event_expiration_seconds: int = Field(86400, ge=1, le=86400)

    @model_validator(mode="after")
    def validate_settings(self):
        destination = urlsplit(self.base_url)
        if self.profile in ("remote_demo", "vps_cpu"):
            audience = CPU_DEMO_AUDIENCE if self.profile == "vps_cpu" else REMOTE_DEMO_AUDIENCE
            if (self.base_url != REMOTE_DEMO_ORIGIN or self.audience != audience or not self.enabled
                    or self.gait_enabled or len(self.sources) != 1
                    or any(row.mapping.source_type != "video" or row.allowed_event_types != ("fall",)
                           or row.credential_ref != "SILANSIA_AI_GATEWAY_SOURCE_REMOTE_SECRET"
                           or not fullmatch(r"remote_event_[a-f0-9]{64}", row.secret.get_secret_value())
                           for row in self.sources)):
                raise ValueError("Gateway demo memerlukan origin publik tetap dan satu sumber video Fall yang dipetakan.")
        elif (destination.scheme != "http" or not destination.hostname or "%" in destination.hostname
                or not ip_address(destination.hostname).is_loopback or destination.port is None
                or destination.port == 0 or destination.netloc != self.base_url.removeprefix("http://")
                or destination.username is not None or not fullmatch(r"(?:[0-9.]+|\[[0-9a-fA-F:]+\]):[0-9]+",
                                                                       destination.netloc)):
            raise ValueError("Gateway memerlukan HTTP dengan IP loopback dan port eksplisit.")
        if self.retry_base_seconds > self.retry_max_seconds:
            raise ValueError("Batas retry tidak valid.")
        if self.video_test_anchor_utc is not None:
            parse_utc(self.video_test_anchor_utc)
        if self.gait_enabled and (not self.enabled or not any("gait" in row.allowed_event_types for row in self.sources)):
            raise ValueError("Pengiriman Gait memerlukan Gateway dan scope Gait sumber yang eksplisit.")
        if self.sources:
            if not self.enabled or any(value is not None for value in (
                self.source_id, self.key_id, self.secret, self.mapping, self.video_test_anchor_utc,
            )):
                raise ValueError("Daftar Gateway tidak boleh dicampur dengan credential sumber tunggal.")
            for group in (
                (row.mapping.local_source_id for row in self.sources), (row.mapping.source_id for row in self.sources),
                (row.mapping.camera_id for row in self.sources), (row.mapping.camera_period_id for row in self.sources),
                (row.key_id for row in self.sources), (row.credential_ref for row in self.sources),
                (row.secret.get_secret_value() for row in self.sources),
            ):
                if len(set(group)) != len(self.sources):
                    raise ValueError("Identitas, mapping kamera, dan credential harus independen per sumber.")
        if self.enabled:
            if self.profile == "local_development":
                if (self.base_url != LOCAL_DEVELOPMENT_ORIGIN or self.audience != LOCAL_DEVELOPMENT_AUDIENCE
                        or not self.sources or any(
                            row.mapping.source_type != "video"
                            or not fullmatch(r"SILANSIA_AI_GATEWAY_SOURCE_LOCAL_[AB]_SECRET", row.credential_ref)
                            or not fullmatch(r"dev_[a-f0-9]{64}", row.secret.get_secret_value()) for row in self.sources
                        )):
                    raise ValueError("Gateway development memerlukan origin, audience, dan credential development khusus.")
            elif self.profile == "isolated_test" and (destination.port == 8000 or not self.audience or not re_test_audience(self.audience)):
                raise ValueError("Gateway AI-6 memerlukan audience uji dan port terpisah dari development.")
            if not self.sources:
                validate_credential(self.source_id, self.key_id, self.secret, self.mapping)
        return self

    def routes(self):
        if not self.sources:
            return ((self, None),)
        return tuple((self.model_copy(update={"sources": (), "mapping": row.mapping, "source_id": row.mapping.source_id,
                                              "key_id": row.key_id, "secret": row.secret,
                                              "gait_enabled": self.gait_enabled and "gait" in row.allowed_event_types,
                                              "video_test_anchor_utc": row.video_test_anchor_utc}), row.credential_ref)
                     for row in self.sources)


def re_test_audience(audience):
    return fullmatch(r"silansia-test(?:[.:-][A-Za-z0-9_-]+)?", audience) is not None


def gateway_values(file_values, environment, prefix):
    if not isinstance(file_values, dict):
        raise ValueError("Konfigurasi Gateway harus berupa tabel TOML.")
    values = dict(file_values)
    if "secret" in values:
        raise ValueError("Secret Gateway hanya diterima dari environment proses.")
    for name in GatewaySettings.model_fields:
        key = f"{prefix}GATEWAY_{name.upper()}"
        if name != "sources" and key in environment:
            value = environment[key]
            values[name] = json.loads(value) if name == "mapping" else (
                False if name == "gait_enabled" and value.lower() in {"false", "0"} else value)
    if "sources" in values:
        rows = values["sources"]
        if not isinstance(rows, list) or len(rows) > 2:
            raise ValueError("Daftar Gateway harus berupa array TOML dengan maksimal dua sumber.")
        configured = []
        for row in rows:
            if not isinstance(row, dict) or "secret" in row:
                raise ValueError("Secret Gateway hanya diterima dari environment proses.")
            ref = row.get("credential_ref")
            if not isinstance(ref, str) or fullmatch(CREDENTIAL_REF_PATTERN, ref) is None or ref not in environment:
                raise ValueError("Environment credential Gateway sumber belum lengkap.")
            configured.append(GatewaySource.model_validate({**row, "secret": environment[ref]}))
        values["sources"] = configured
    return values
