"""Validasi kandidat v1, deduplikasi terbatas dan satu handler lokal."""

from collections import deque
from typing import Protocol

from silansia_ai.runtime.common import write_jsonl


class EventHandler(Protocol):
    def handle(self, payload: dict) -> None: ...

    def close(self) -> None: ...


class LocalEventHandler:
    def __init__(self, stream=None, *, limit=None):
        self.stream = stream
        self.remaining = limit

    def handle(self, payload):
        if self.stream is not None:
            if self.remaining is not None:
                if self.remaining == 0:
                    raise RuntimeError("local_event_capacity_exceeded")
                self.remaining -= 1
            write_jsonl(self.stream, payload)

    def close(self):
        if self.stream is not None:
            self.stream.close()


class EventDispatchError(RuntimeError):
    def __init__(self, event_id):
        super().__init__("local_event_failure")
        self.event_id = event_id


class EventDispatcher:
    def __init__(self, handler: EventHandler):
        self.handler = handler
        self.recent = deque(maxlen=256)
        self.counts = {"fall_episode_candidate": 0, "gait_observation_candidate": 0}
        self.failures = 0

    def emit(self, event):
        payload = event.payload()
        if event.event_id in self.recent:
            return False
        try:
            self.handler.handle(payload)
        except Exception as error:
            self.failures += 1
            raise EventDispatchError(event.event_id) from error
        self.recent.append(event.event_id)
        self.counts[payload["event_type"]] += 1
        return True

    def close(self):
        self.handler.close()
