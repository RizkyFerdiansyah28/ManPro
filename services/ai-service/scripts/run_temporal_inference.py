"""Runner Fall/Gait temporal, kandidat lokal dengan penyimpanan opt-in."""

import argparse

if __package__:
    from . import run_combined_inference as combined
else:
    import run_combined_inference as combined

from silansia_ai.temporal.events import LocalEventSink
from silansia_ai.temporal.pipeline import TemporalPipeline
from silansia_ai.temporal.processors import FallRules, GaitRules

OUTPUTS = combined.runtime.ROOT / "artifacts" / "outputs" / "temporal"


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--save-events", action="store_true", help="Tulis kandidat event lokal ke events.jsonl.")
    parser.add_argument("--fall-confidence", type=float, default=.50)
    parser.add_argument("--fall-window", type=float, default=1)
    parser.add_argument("--fall-min-samples", type=int, default=3)
    parser.add_argument("--fall-min-duration", type=float, default=.4)
    parser.add_argument("--fall-max-gap", type=float, default=.5)
    parser.add_argument("--fall-recovery-window", type=float, default=2)
    parser.add_argument("--fall-recovery-samples", type=int, default=3)
    parser.add_argument("--gait-confidence", type=float, default=.50)
    parser.add_argument("--gait-window", type=float, default=3)
    parser.add_argument("--gait-min-samples", type=int, default=6)
    parser.add_argument("--gait-class-consistency", type=float, default=.70)
    parser.add_argument("--gait-max-gap", type=float, default=.75)
    parser.add_argument("--gait-motion-threshold", type=float, default=.60)
    parser.add_argument("--track-expiration", type=float, default=1.25)
    args = combined.parse_args(argv, parser=parser, output_root=OUTPUTS)
    try:
        args.fall_rules = FallRules(args.fall_confidence, args.fall_window, args.fall_min_samples,
                                    args.fall_min_duration, args.fall_max_gap, args.fall_recovery_window,
                                    args.fall_recovery_samples)
        args.gait_rules = GaitRules(args.gait_confidence, args.gait_window, args.gait_min_samples,
                                    args.gait_class_consistency, args.gait_max_gap, args.gait_motion_threshold)
        if not max(args.fall_max_gap, args.gait_max_gap) <= args.track_expiration < args.fall_rules.relink_grace:
            raise ValueError("Expiration track harus mencakup gap evidence dan lebih pendek dari batas relink Fall.")
        if min(args.fall_confidence, args.gait_confidence) < .50:
            raise ValueError("Ambang temporal live tidak boleh lebih rendah dari ambang detector combined 0,50.")
    except ValueError as error:
        parser.error(str(error))
    return args


def temporal_session(args, root, resources):
    stream = (resources.enter_context((root / "events.jsonl").open("x", encoding="utf-8")) if args.save_events else None)
    return TemporalPipeline(
        "local-webcam" if args.webcam is not None else "local-video", LocalEventSink(stream),
        fall_rules=args.fall_rules, gait_rules=args.gait_rules, track_expiration=args.track_expiration,
    )


def main(argv=None):
    args = parse_args(argv)
    return combined.main(args=args, output_root=OUTPUTS, temporal_factory=temporal_session)


if __name__ == "__main__":
    raise SystemExit(main())
