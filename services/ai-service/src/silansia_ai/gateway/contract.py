"""Kontrak wire v1, timeline sumber dan HMAC Laravel."""

import hashlib
import hmac
import json
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

ENDPOINTS = {"fall": "/api/ai/v1/fall-detections", "gait": "/api/ai/v1/gait-observations"}
CATEGORIES = frozenset({"walking_normal", "walking_abnormal", "no_walking_detected"})
GAIT_CATEGORY_BY_RAW = {"Normal": "walking_normal", "Assistive": "walking_abnormal", "Non Assistive": "walking_abnormal"}
# A label is admitted here only after independent clip annotation and an actual temporal candidate.
VALIDATED_GAIT_CLASSES = frozenset()


def actual_gait_enabled(config):
    return getattr(config, "gait_enabled", False) is True and bool(VALIDATED_GAIT_CLASSES)


def uuid_text(value):
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise ValueError("UUID lowercase diperlukan.")
    return value


def parse_utc(value):
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z", value):
        raise ValueError("Gunakan RFC3339 UTC dengan Z.")
    return datetime.fromisoformat(value)


def utc_text(value):
    if value.utcoffset() is None:
        raise ValueError("Waktu kejadian wajib memiliki zona.")
    return value.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


@dataclass(frozen=True)
class Event:
    event_id: str
    kind: str
    occurred_at: str
    body: bytes


def make_event(mapping, event_id, kind, occurred, *, confidence=None, category=None):
    """Serialisasi wire yang digunakan oleh event aktual dan fixture kontrak."""
    event_id = uuid_text(event_id)
    if kind not in ENDPOINTS or (kind == "gait" and category not in CATEGORIES) or (kind == "fall" and category is not None):
        raise ValueError("Jenis atau kategori event di luar kontrak.")
    if not mapping.enabled or occurred.utcoffset() is None or occurred < parse_utc(mapping.opened_at) or (
        mapping.closed_at is not None and occurred >= parse_utc(mapping.closed_at)
    ):
        raise ValueError("Waktu event di luar periode mapping.")
    occurred_at = utc_text(occurred)
    payload = {"contract_version": "1", "external_event_id": event_id, "event_type": kind,
               "camera_id": mapping.camera_id, "camera_period_id": mapping.camera_period_id, "occurred_at": occurred_at}
    if confidence is not None:
        decimal = Decimal(str(confidence))
        if not decimal.is_finite() or not 0 <= decimal <= 1:
            raise ValueError("Confidence di luar kontrak.")
        payload["confidence"] = f"{decimal if decimal else Decimal(0):.5f}"
    if kind == "gait":
        payload["category"] = category
    body = json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("ascii")
    return Event(event_id, kind, occurred_at, body)


def fall_event(candidate, mapping, anchor):
    if (candidate["source_id"] != mapping.local_source_id or not mapping.enabled
            or candidate["event_type"] != "fall_episode_candidate" or candidate["verification_status"] != "unverified"):
        raise ValueError("Kandidat Fall tidak cocok dengan mapping sumber.")
    occurrence = anchor + timedelta(seconds=candidate["source_timestamp_seconds"])
    return make_event(mapping, candidate["event_id"], "fall", occurrence,
                      confidence=candidate["evidence"]["maximum_confidence"])


def gait_event(candidate, mapping, anchor):
    from silansia_ai.temporal.events import GaitEvidence

    if (candidate["source_id"] != mapping.local_source_id or not mapping.enabled
            or candidate["event_type"] != "gait_observation_candidate" or candidate["verification_status"] != "experimental"):
        raise ValueError("Kandidat Gait tidak cocok dengan mapping sumber.")
    evidence = GaitEvidence(**candidate["evidence"])
    raw = evidence.dominant_raw_class
    if raw not in VALIDATED_GAIT_CLASSES or raw not in GAIT_CATEGORY_BY_RAW:
        raise ValueError("Kelas Gait belum tervalidasi.")
    return make_event(mapping, candidate["event_id"], "gait",
                      anchor + timedelta(seconds=candidate["source_timestamp_seconds"]),
                      confidence=evidence.mean_confidence_by_class[raw], category=GAIT_CATEGORY_BY_RAW[raw])


def signed_headers(config, path, body, timestamp, nonce):
    message = "\n".join(("SILANSIA-AI-V1", config.audience, "POST", path, config.source_id,
                         config.key_id, timestamp, nonce, hashlib.sha256(body).hexdigest()))
    key = config.secret.get_secret_value().encode("utf-8")
    signature = hmac.new(key, message.encode("ascii"), hashlib.sha256).hexdigest()
    return {"Content-Type": "application/json", "Accept": "application/json", "X-Silansia-Source": config.source_id,
            "X-Silansia-Key": config.key_id, "X-Silansia-Timestamp": timestamp, "X-Silansia-Nonce": nonce,
            "Authorization": f"Silansia-HMAC-SHA256 {signature}"}
