import unittest
from types import SimpleNamespace
from uuid import uuid4

from silansia_ai.service.capture_manager import FrameEnvelope
from silansia_ai.service.shared_scheduler import SharedScheduler


class SharedSchedulerTest(unittest.TestCase):
    def setUp(self):
        self.scheduler = SharedScheduler(5, 3, 2)
        self.sessions = {name: str(uuid4()) for name in ("a", "b")}

    def select(self, now, *, keys=("a", "b"), number=1, frames=None):
        captures = [SimpleNamespace(source_id=name, session_id=session, state="running" if name in keys else "completed")
                    for name, session in self.sessions.items()]
        actives = self.scheduler.synchronize(captures, now)
        if frames is None:
            frames = {name: self.frame(name, number, now) for name in keys}
        return self.scheduler.select(actives, frames, now, now + 10)

    def frame(self, name, number, now, *, evidence_at=None):
        return FrameEnvelope(name, self.sessions[name], number, number * .025, now, object(), evidence_at)

    def test_fall_priority_then_gait_and_duplicate_is_per_model(self):
        work = [self.select(0) for _ in range(4)]
        self.assertEqual([(job.name, job.frame.source_id) for job in work],
                         [("fall", "a"), ("fall", "b"), ("gait", "a"), ("gait", "b")])
        self.assertIsNone(self.select(0))
        self.assertIsNone(self.select(.35))
        self.assertEqual(self.scheduler.sources["a"].models["fall"].duplicates, 1)
        self.assertEqual(self.scheduler.sources["a"].models["gait"].duplicates, 1)

    def test_round_robin_and_no_catchup_under_overload(self):
        work = [self.select(i * .43, number=i + 1) for i in range(12)]
        self.assertEqual([job.frame.source_id for job in work], ["a", "b"] * 6)
        self.assertTrue(all(job.name == "fall" for job in work))
        self.assertGreater(self.scheduler.total_missed, 12)
        self.assertEqual(len(self.scheduler.sources), 2)

    def test_independent_cadence_late_join_and_slow_peer(self):
        self.assertEqual(self.select(0, keys=("a",)).frame.source_id, "a")
        self.assertEqual(self.select(.07).frame.source_id, "b")
        self.assertEqual(self.select(.20, frames={"a": self.frame("a", 2, .20)}).frame.source_id, "a")
        self.assertEqual(self.scheduler.sources["b"].models["fall"].due, .27)
        self.assertEqual(self.select(.43, frames={"a": self.frame("a", 3, .43)}).frame.source_id, "a")
        self.assertGreater(self.scheduler.sources["b"].models["fall"].missed, 0)

    def test_late_media_and_stale_publication_are_both_rejected(self):
        frames = {"a": self.frame("a", 4, 2.1, evidence_at=1.9), "b": self.frame("b", 6, 1.8)}
        self.assertIsNone(self.select(2.1, frames=frames))
        for source in self.scheduler.sources.values():
            self.assertEqual(source.models["fall"].stale, 1)

    def test_restarted_session_accepts_repeated_sequence_and_rejects_old_envelope(self):
        old = self.select(0, keys=("a",), number=9).frame
        self.select(.1, keys=())
        self.assertEqual(self.scheduler.sources["a"].ended, .1)
        self.sessions["a"] = str(uuid4())
        self.assertIsNone(self.select(.2, keys=("a",), frames={"a": old}))
        self.assertEqual(self.select(.4, keys=("a",)).frame.sequence, 1)

    def test_gait_reserve_and_thermal_throttle_preserve_fall_fairness(self):
        self.select(0)
        self.select(0)
        self.scheduler.peak_gait_seconds = .2
        self.assertIsNone(self.select(0))
        self.assertEqual(self.scheduler.sources["a"].models["gait"].busy, 1)
        self.scheduler.throttle(2.5)
        self.assertEqual(self.scheduler.rates, {"fall": 2.5, "gait": .75})
        self.assertIsNone(self.select(.2, number=2))
        self.assertEqual([self.select(.4, number=2).frame.source_id for _ in range(2)], ["a", "b"])
