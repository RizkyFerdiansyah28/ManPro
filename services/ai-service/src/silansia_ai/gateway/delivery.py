"""Worker jaringan terpisah dan handler untuk kandidat Fall runtime."""

import json
import random
import sqlite3
from datetime import datetime, timezone
from threading import Event, Lock, Thread
from time import time

from .client import DeliveryError, GatewayClient, validate_event
from . import contract
from .contract import fall_event, gait_event, parse_utc, uuid_text
from .outbox import STATES, Outbox, OutboxError


class Delivery:
    def __init__(self, root, config, log, *, clock=time, jitter=random.uniform, client=None, client_factory=GatewayClient):
        self.config, self.log, self.clock, self.jitter = config, log, clock, jitter
        self.outbox = Outbox(root, config)
        if self.outbox.multi_source and client is not None:
            raise ValueError("Gunakan factory client per scope untuk Gateway multi-kamera.")
        self.clients = {scope: client if client is not None else client_factory(route, clock=clock)
                        for scope, route in self.outbox.routes.items()}
        self.scopes = {route.mapping.local_source_id: scope for scope, route in self.outbox.routes.items()}
        self.stop, self.wake, self.lock = Event(), Event(), Lock()
        self.thread = None
        self.state, self.failure = "starting", None
        self.counts = dict.fromkeys(STATES, 0)
        self.last_success = self.last_error = self.last_http = None
        self.capacity_full = False
        self.suppressed = 0
        self.source_receipts = {}
        self.source_failures = {}

    def start(self):
        try:
            if self.outbox.multi_source:
                now = datetime.fromtimestamp(self.clock(), timezone.utc)
                if any(parse_utc(route.mapping.opened_at) > now or (
                    route.video_test_anchor_utc is not None and parse_utc(route.video_test_anchor_utc) > now
                ) for route in self.outbox.routes.values()):
                    self.fail("source_period_not_active")
                    return
            self.outbox.open(self.clock())
            self.refresh()
            self.thread = Thread(target=self.run, name="silansia-gateway-delivery", daemon=True)
            self.thread.start()
        except (sqlite3.Error, OSError, OutboxError) as error:
            self.fail("outbox_already_owned" if str(error) == "outbox_already_owned" else "outbox_unavailable")

    def run(self):
        with self.lock:
            self.state = "running"
        try:
            while not self.stop.is_set():
                self.wake.clear()
                processed = self.step()
                self.refresh()
                if not processed:
                    self.wake.wait(.25)
        except (sqlite3.Error, OutboxError, OSError):
            self.fail("outbox_worker_failed")
        finally:
            with self.lock:
                if self.failure is None:
                    self.state = "stopped"

    def step(self):
        if self.stop.is_set():
            return False
        job = self.outbox.claim(self.clock())
        if job is None:
            return False
        self.refresh()
        if self.stop.is_set():
            # No HTTP attempt was made. Release the claim without consuming an attempt.
            self.outbox.release(job, self.clock())
            return False
        if self.clock() >= job.expires_at:
            self.outbox.finish(job, "expired", self.clock(), error="event_expired")
            return True
        if job.event.kind == "gait" and not contract.actual_gait_enabled(self.outbox.routes[job.scope]):
            self.outbox.finish(job, "blocked", self.clock(), error="actual_gait_disabled")
            return True
        try:
            ack, http = self.clients[job.scope].send(job.event)
        except DeliveryError as error:
            http = error.http
            self.record_error(job, error)
        else:
            self.outbox.finish(job, "delivered", self.clock(), acknowledgment=ack, http=http)
        self.refresh()
        with self.lock:
            self.last_http = http
        return True

    def record_error(self, job, error):
        now = self.clock()
        state, delay = ("blocked" if error.blocked else "dead_letter"), None
        if error.retry and job.attempts < self.config.max_attempts:
            scaled = self.config.retry_base_seconds * 2 ** (job.attempts - 1)
            delay = min(self.config.retry_max_seconds, scaled * self.jitter(.8, 1.2))
            if error.retry_after is not None and 0 <= error.retry_after <= self.config.retry_max_seconds:
                delay = max(delay, error.retry_after)
            state = "retry_scheduled" if now + delay < job.expires_at else "expired"
        code = "attempts_exhausted" if error.retry and job.attempts >= self.config.max_attempts else error.code
        self.outbox.finish(job, state, now, error=code, next_at=now + delay if delay is not None else None,
                           http=error.http)
        self.log("gateway_delivery_attempt_failed", level="WARNING", reason=code,
                 delivery_state=state, attempts=job.attempts, http=error.http)

    def enqueue(self, event, *, source_id=None, session_id=None, episode_id=None, raw_class=None):
        scope = None
        if event.kind == "gait":
            route = self.outbox.routes.get(self.scopes.get(source_id))
            if not self.outbox.multi_source or not contract.actual_gait_enabled(route):
                raise DeliveryError("actual_gait_disabled", blocked=True)
            validate_event(event, route.mapping)
            if (raw_class not in contract.VALIDATED_GAIT_CLASSES
                    or json.loads(event.body)["category"] != contract.GAIT_CATEGORY_BY_RAW[raw_class]):
                raise DeliveryError("unvalidated_gait_class", blocked=True)
        if self.outbox.multi_source:
            scope = self.scopes.get(source_id)
            if scope is None:
                raise DeliveryError("source_mapping_missing", blocked=True)
            uuid_text(session_id)
            uuid_text(episode_id)
            validate_event(event, self.outbox.routes[scope].mapping)
        try:
            result = self.outbox.enqueue(event, self.clock(), scope=scope, session_id=session_id, episode_id=episode_id)
        except (sqlite3.Error, OSError, OutboxError) as error:
            code = str(error) if type(error) is OutboxError and str(error) in {
                "outbox_full", "outbox_event_conflict", "outbox_not_owned",
            } else "outbox_write_failed"
            self.fail(code, stop_worker=False)
            raise OutboxError(code) from error
        self.wake.set()
        return result

    def suppress_gait(self):
        with self.lock:
            self.suppressed += 1

    def fail(self, reason, *, stop_worker=True):
        with self.lock:
            self.failure = reason
            if stop_worker:
                self.state = "failed"
        self.log("gateway_outbox_failure", level="ERROR", reason=reason)

    def refresh(self):
        counts, success, error, full = self.outbox.snapshot()
        sources = self.outbox.source_statuses() if self.outbox.multi_source else {}
        with self.lock:
            self.counts, self.last_success, self.last_error, self.capacity_full = counts, success, error, full
            self.source_receipts = sources

    def reject_source(self, source_id, reason):
        if source_id in self.scopes:
            with self.lock:
                self.source_failures[source_id] = reason
        self.log("gateway_source_event_rejected", level="WARNING", reason=reason)

    def source_snapshots(self):
        with self.lock:
            now = self.clock()
            sources = []
            for source_id in self.scopes:
                counts, success, attempts, retries, error, gait_count, gait_success = self.source_receipts.get(
                    source_id, (dict.fromkeys(STATES, 0), None, 0, 0, None, 0, None),
                )
                reason = self.source_failures.get(source_id) or error
                mapping_ready = self.state == "running" and self.failure is None
                acknowledged = mapping_ready and success is not None and reason is None and not any(
                    counts[name] for name in ("pending", "in_flight", "retry_scheduled", "blocked", "dead_letter", "expired")
                )
                sources.append({"source_id": source_id, "mapping_ready": mapping_ready, "counts": dict(counts),
                                "attempts": attempts, "retries": retries, "last_error": reason or self.failure,
                                "last_success_age_seconds": None if success is None else max(0, now - success),
                                "gait_delivered": gait_count,
                                "last_gait_delivery_age_seconds": None if gait_success is None else max(0, now - gait_success),
                                "acknowledged": acknowledged})
            return tuple(sources)

    def snapshot(self):
        with self.lock:
            degraded = self.failure is not None or self.capacity_full or any(
                self.counts[name] for name in ("retry_scheduled", "blocked", "dead_letter", "expired")
            ) or bool(self.source_failures)
            waiting = self.counts["pending"] or self.counts["in_flight"] or self.last_success is None
            if self.outbox.multi_source:
                waiting |= len(self.source_receipts) != len(self.scopes) or any(
                    receipt[1] is None for receipt in self.source_receipts.values()
                )
            health = "degraded" if degraded else "awaiting_ack" if waiting else "healthy"
            if self.state != "running" and not degraded:
                health = "unavailable"
            return {"enabled": True, "mode": "gateway", "worker_state": self.state, "health": health,
                    "counts": dict(self.counts), "capacity_full": self.capacity_full or self.failure == "outbox_full",
                    "last_error": self.failure or self.last_error, "last_http_status": self.last_http,
                    "last_success_age_seconds": None if self.last_success is None else max(0, self.clock() - self.last_success),
                    "actual_gait_enabled": contract.actual_gait_enabled(self.config), "gait_suppressed_count": self.suppressed}

    def shutdown(self, timeout, *, close_owner=True):
        self.stop.set()
        self.wake.set()
        if self.thread is not None:
            self.thread.join(timeout)
            if self.thread.is_alive():
                with self.lock:
                    self.state = "stopping"
                    self.failure = "delivery_shutdown_timeout"
                return False
        if close_owner:
            self.outbox.close()
        with self.lock:
            if self.state != "failed":
                self.state = "stopped"
        return True


class GatewayHandler:
    def __init__(self, delivery, local):
        self.delivery, self.local = delivery, local
        self.anchor = None
        self.sessions = {}

    def set_anchor(self, value):
        self.anchor = value

    def bind_session(self, source_id, session_id, webcam_anchor=None):
        route = self.delivery.outbox.routes[self.delivery.scopes[source_id]]
        anchor = parse_utc(route.video_test_anchor_utc) if route.mapping.source_type == "video" else webcam_anchor
        self.sessions[source_id] = (uuid_text(session_id), anchor)

    def handle(self, payload):
        gait = payload["event_type"] == "gait_observation_candidate"
        if self.delivery.outbox.multi_source:
            self.handle_scoped(payload, gait=gait)
            return
        if gait:
            self.local.handle(payload)
            self.delivery.suppress_gait()
            return
        try:
            if self.anchor is None:
                raise ValueError("Timeline sumber belum tersedia.")
            mapped = fall_event(payload, self.delivery.config.mapping, self.anchor)
            now = datetime.fromtimestamp(self.delivery.clock(), timezone.utc)
            if parse_utc(mapped.occurred_at) > now:
                raise ValueError("Waktu event berada di masa depan.")
        except (ValueError, OverflowError):
            self.delivery.fail("event_mapping_failed", stop_worker=False)
            raise
        self.delivery.enqueue(mapped)
        self.local.handle(payload)

    def handle_scoped(self, payload, *, gait):
        source = payload["source_id"]
        session, anchor = self.sessions.get(source, (None, None))
        raw = payload["evidence"]["dominant_raw_class"] if gait else None
        route = self.delivery.outbox.routes.get(self.delivery.scopes.get(source))
        if gait and (not contract.actual_gait_enabled(route) or raw not in contract.VALIDATED_GAIT_CLASSES):
            self.local.handle(payload)
            self.delivery.suppress_gait()
            return
        try:
            if route is None or anchor is None or session != payload["runtime_session_id"]:
                raise ValueError("Kandidat tidak berasal dari sesi sumber aktif.")
            event = (gait_event if gait else fall_event)(payload, route.mapping, anchor)
            if parse_utc(event.occurred_at) > datetime.fromtimestamp(self.delivery.clock(), timezone.utc):
                raise ValueError("Waktu event berada di masa depan.")
            self.delivery.enqueue(event, source_id=source, session_id=session,
                                  episode_id=event.event_id if gait else payload["episode_id"], raw_class=raw)
        except (ValueError, OverflowError, DeliveryError):
            self.delivery.reject_source(source, "event_mapping_failed")
        self.local.handle(payload)

    def close(self):
        self.local.close()
