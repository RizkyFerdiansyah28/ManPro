"""Fixture wire sintetis tanpa dependensi HTTP pihak ketiga."""

import hashlib
from dataclasses import dataclass, asdict
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

NOW = 1_797_200_000.0
SYNTHETIC_IDS = tuple(f"11111111-1111-4111-8111-{index:012d}" for index in range(1, 7))
DETECTION_ID = SYNTHETIC_IDS[4]


@dataclass
class Mapping:
    local_source_id: str = "local-fixture-1"
    source_type: str = "video"
    source_id: str = SYNTHETIC_IDS[0]
    camera_id: str = SYNTHETIC_IDS[2]
    camera_period_id: str = SYNTHETIC_IDS[3]
    opened_at: str = "2026-12-01T00:00:00Z"
    closed_at: str | None = None
    enabled: bool = True

    def model_dump(self, **_):
        return asdict(self)


def config(port=18090, **overrides):
    values = dict(base_url=f"http://127.0.0.1:{port}", enabled=True, audience="silansia-test",
                  source_id=SYNTHETIC_IDS[0], key_id=SYNTHETIC_IDS[1], mapping=Mapping(),
                  secret=SimpleNamespace(get_secret_value=lambda: hashlib.sha256(b"AI-6 synthetic vector").hexdigest()),
                  connect_timeout_seconds=.15, read_timeout_seconds=.15, outbox_capacity=1000, max_attempts=5,
                  retry_base_seconds=1, retry_max_seconds=30, event_expiration_seconds=86400,
                  outbox_path=Path("artifacts/state/gateway-outbox.sqlite3"))
    return SimpleNamespace(**(values | overrides))


def occurrence(seconds=NOW - 5):
    return datetime.fromtimestamp(seconds, timezone.utc)
