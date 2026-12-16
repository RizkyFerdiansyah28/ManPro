"""Outbox SQLite dengan transaksi pendek, payload tetap, dan satu pemilik."""

import hashlib
import json
import os
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from . import contract
from .contract import Event, parse_utc

STATES = ("pending", "in_flight", "retry_scheduled", "delivered", "dead_letter", "expired", "blocked")
UNRESOLVED = "('pending','in_flight','retry_scheduled')"


class OutboxError(RuntimeError):
    pass


def scope_identity(config, credential_ref=None):
    parts = (config.base_url, config.audience, config.source_id, config.key_id,
             config.mapping.model_dump(mode="json"))
    if credential_ref is not None:
        parts = (*parts, credential_ref, config.video_test_anchor_utc)
    if contract.actual_gait_enabled(config):
        parts = (*parts, sorted((label, contract.GAIT_CATEGORY_BY_RAW[label]) for label in contract.VALIDATED_GAIT_CLASSES))
    return hashlib.sha256(json.dumps(parts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def lock_owner(file, *, release=False):
    if os.name == "nt":
        import msvcrt

        file.seek(0)
        msvcrt.locking(file.fileno(), msvcrt.LK_UNLCK if release else msvcrt.LK_NBLCK, 1)
    else:
        import fcntl

        fcntl.flock(file, fcntl.LOCK_UN if release else fcntl.LOCK_EX | fcntl.LOCK_NB)


@dataclass(frozen=True)
class Job:
    event: Event
    attempts: int
    expires_at: float
    scope: str


class Outbox:
    def __init__(self, root, config):
        base = root / "artifacts" / "state"
        path = root / config.outbox_path
        self.owner_path = Path(f"{path}.owner")
        associated = [path, self.owner_path, Path(f"{path}-wal"), Path(f"{path}-shm"), Path(f"{path}-journal")]
        if (path.suffix != ".sqlite3" or ".." in path.parts or not path.is_relative_to(base)
                or any(item.resolve() != item or (item.exists() and item.stat().st_nlink > 1) for item in associated)):
            raise ValueError("Outbox memerlukan path SQLite kanonis di artifacts/state.")
        self.path, self.config = path, config
        self.multi_source = bool(getattr(config, "sources", ()))
        routes = config.routes() if self.multi_source else ((config, None),)
        self.routes = {scope_identity(route, ref): route for route, ref in routes}
        self.scope = next(iter(self.routes)) if len(self.routes) == 1 else None
        self.scope_slots = ",".join("?" for _ in self.routes)
        self.last_claimed = None
        self.owner = None

    def open(self, now):
        if self.owner is not None:
            raise OutboxError("outbox_already_owned")
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        # The lock file is retained. OS releases the lock if a process stops.
        file = os.fdopen(os.open(self.owner_path, os.O_CREAT | os.O_RDWR, 0o600), "r+b")
        try:
            lock_owner(file)
        except OSError as error:
            file.close()
            raise OutboxError("outbox_already_owned") from error
        self.owner = file
        try:
            # Create before SQLite opens to preserve restrictive permissions on POSIX.
            os.close(os.open(self.path, os.O_CREAT | os.O_RDWR, 0o600))
            with self.transaction() as db:
                db.execute("""CREATE TABLE IF NOT EXISTS events (
                    id TEXT PRIMARY KEY, type TEXT NOT NULL, version TEXT NOT NULL,
                    scope TEXT NOT NULL, destination TEXT NOT NULL, source_id TEXT NOT NULL,
                    local_source_id TEXT NOT NULL, camera_id TEXT NOT NULL, period_id TEXT NOT NULL,
                    body BLOB NOT NULL, occurred_at TEXT NOT NULL, expires_at REAL NOT NULL,
                    created_at REAL NOT NULL, updated_at REAL NOT NULL, state TEXT NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0, next_at REAL NOT NULL,
                    error TEXT, acknowledgment TEXT, response_status INTEGER,
                    session_id TEXT, episode_id TEXT
                )""")
                columns = {row[1] for row in db.execute("PRAGMA table_info(events)")}
                for name in ("session_id", "episode_id"):
                    if name not in columns:
                        db.execute(f"ALTER TABLE events ADD COLUMN {name} TEXT")
                db.execute("CREATE INDEX IF NOT EXISTS delivery_due ON events(state, next_at, created_at)")
                db.execute("""UPDATE events SET state='retry_scheduled', error='interrupted_attempt',
                    next_at=?, updated_at=? WHERE state='in_flight'""", (now, now))
                self.sweep(db, now)
        except BaseException:
            self.close()
            raise

    def close(self):
        if self.owner is not None:
            try:
                lock_owner(self.owner, release=True)
            finally:
                self.owner.close()
                self.owner = None

    @contextmanager
    def transaction(self):
        if self.owner is None:
            raise OutboxError("outbox_not_owned")
        db = sqlite3.connect(self.path, timeout=.05, isolation_level=None)
        try:
            db.execute("PRAGMA synchronous=FULL")
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def sweep(self, db, now):
        db.execute("DELETE FROM events WHERE state='delivered' AND updated_at < ?", (now - 7 * 86400,))
        db.execute(f"""UPDATE events SET state='blocked', error='destination_scope_mismatch', updated_at=?
            WHERE state IN ('pending','retry_scheduled') AND scope NOT IN ({self.scope_slots})""", (now, *self.routes))
        db.execute("""UPDATE events SET state='expired', error='event_expired', updated_at=?
            WHERE state IN ('pending','retry_scheduled') AND expires_at<=?""", (now, now))
        db.execute("""UPDATE events SET state='dead_letter', error='attempts_exhausted', updated_at=?
            WHERE state IN ('pending','retry_scheduled') AND attempts>=?""", (now, self.config.max_attempts))

    def enqueue(self, event, now, *, scope=None, session_id=None, episode_id=None):
        scope = self.scope if scope is None and not self.multi_source else scope
        route = self.routes.get(scope)
        if route is None:
            raise OutboxError("outbox_scope_required")
        expires = parse_utc(event.occurred_at).timestamp() + self.config.event_expiration_seconds
        with self.transaction() as db:
            self.sweep(db, now)
            old = db.execute("SELECT body, scope, type, session_id, episode_id FROM events WHERE id=?", (event.event_id,)).fetchone()
            if old is not None:
                if old == (event.body, scope, event.kind, session_id, episode_id):
                    return False
                raise OutboxError("outbox_event_conflict")
            active, total = self.capacity(db)
            if active >= self.config.outbox_capacity or total >= self.config.outbox_capacity * 10:
                raise OutboxError("outbox_full")
            state, error = ("expired", "event_expired") if expires <= now else ("pending", None)
            mapping = route.mapping
            db.execute("""INSERT INTO events (id,type,version,scope,destination,source_id,local_source_id,
                camera_id,period_id,body,occurred_at,expires_at,created_at,updated_at,state,next_at,error,session_id,episode_id)
                VALUES (?,?,'1',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                       (event.event_id, event.kind, scope, route.base_url, mapping.source_id,
                        mapping.local_source_id, mapping.camera_id, mapping.camera_period_id, event.body,
                        event.occurred_at, expires, now, now, state, now, error, session_id, episode_id))
            return True

    def claim(self, now):
        with self.transaction() as db:
            self.sweep(db, now)
            row = db.execute(f"""SELECT id,type,occurred_at,body,attempts,expires_at,scope FROM events
                WHERE scope IN ({self.scope_slots}) AND state IN ('pending','retry_scheduled') AND next_at<=?
                ORDER BY CASE WHEN scope=? THEN 1 ELSE 0 END, next_at, created_at, id LIMIT 1""",
                             (*self.routes, now, self.last_claimed)).fetchone()
            if row is None:
                return None
            event_id, kind, occurrence, body, attempts, expires_at, scope = row
            db.execute("UPDATE events SET state='in_flight', attempts=attempts+1, updated_at=? WHERE id=?",
                       (now, event_id))
            self.last_claimed = scope
            return Job(Event(event_id, kind, occurrence, body), attempts + 1, expires_at, scope)

    def finish(self, job, state, now, *, error=None, next_at=None, acknowledgment=None, http=None):
        with self.transaction() as db:
            updated = db.execute("""UPDATE events SET state=?, updated_at=?, next_at=?, error=?,
                acknowledgment=?, response_status=? WHERE id=? AND scope=? AND state='in_flight' AND attempts=?""",
                                 (state, now, next_at or now, error, acknowledgment, http, job.event.event_id,
                                  job.scope, job.attempts))
            if updated.rowcount != 1:
                raise OutboxError("outbox_claim_lost")

    def release(self, job, now):
        with self.transaction() as db:
            updated = db.execute("""UPDATE events SET state='retry_scheduled', attempts=attempts-1,
                updated_at=? WHERE id=? AND scope=? AND state='in_flight' AND attempts=?""",
                                 (now, job.event.event_id, job.scope, job.attempts))
            if updated.rowcount != 1:
                raise OutboxError("outbox_claim_lost")

    def capacity(self, db):
        return db.execute(f"SELECT COUNT(CASE WHEN state IN {UNRESOLVED} THEN 1 END), COUNT(*) FROM events").fetchone()

    def snapshot(self):
        with self.transaction() as db:
            counts = dict.fromkeys(STATES, 0)
            counts.update(dict(db.execute("SELECT state,count(*) FROM events GROUP BY state")))
            active, total = self.capacity(db)
            success = db.execute(f"SELECT max(updated_at) FROM events WHERE state='delivered' AND scope IN ({self.scope_slots})",
                                 tuple(self.routes)).fetchone()[0]
            error = db.execute("SELECT error FROM events WHERE error IS NOT NULL ORDER BY updated_at DESC, id LIMIT 1").fetchone()
            full = active >= self.config.outbox_capacity or total >= self.config.outbox_capacity * 10
            return counts, success, error[0] if error else None, full

    def source_statuses(self):
        with self.transaction() as db:
            result = {}
            for scope, route in self.routes.items():
                local_source = route.mapping.local_source_id
                counts = dict.fromkeys(STATES, 0)
                counts.update(dict(db.execute("""SELECT state,count(*) FROM events
                    WHERE scope=? OR (local_source_id=? AND state='blocked') GROUP BY state""", (scope, local_source))))
                success = db.execute("SELECT max(updated_at) FROM events WHERE state='delivered' AND scope=?",
                                     (scope,)).fetchone()[0]
                attempts, retries = db.execute("""SELECT coalesce(sum(attempts),0), coalesce(sum(max(attempts-1,0)),0)
                    FROM events WHERE scope=?""", (scope,)).fetchone()
                error = db.execute("""SELECT error FROM events WHERE error IS NOT NULL
                    AND (scope=? OR (local_source_id=? AND state='blocked')) ORDER BY updated_at DESC, id LIMIT 1""",
                                   (scope, local_source)).fetchone()
                gait_count, gait_success = db.execute("""SELECT count(*),max(updated_at) FROM events
                    WHERE scope=? AND type='gait' AND state='delivered'""", (scope,)).fetchone()
                result[local_source] = (counts, success, attempts, retries, error[0] if error else None, gait_count, gait_success)
            return result
