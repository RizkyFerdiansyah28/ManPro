"""CLI standalone Gait Analysis. Semua hasil merupakan segmentasi per frame."""

import argparse
from functools import partial

if __package__:
    from .run_fall_inference import ROOT, parse_args, run_local_inference
else:
    from run_fall_inference import ROOT, parse_args, run_local_inference
from silansia_ai.detectors.gait_detector import GaitConfig, GaitDetector, PROFILES
from silansia_ai.detectors.gait_preview import draw_gait_overlay
from silansia_ai.detectors.yolo_gait_backend import BACKEND, YoloGaitBackend

SAMPLES = ROOT / "artifacts" / "samples" / "gait"
OUTPUTS = ROOT / "artifacts" / "outputs" / "gait"


def parse_gait_args(argv=None):
    parser = argparse.ArgumentParser(description="Uji standalone segmentasi Gait SILANSIA.")
    parser.add_argument("--no-mask-overlay", action="store_true", help="Sembunyikan mask visual tanpa mengubah inferensi.")
    parser.set_defaults(preview_title="SILANSIA - Gait Analysis")
    args, config = parse_args(
        argv, parser=parser, profiles=PROFILES, config_type=GaitConfig, output_root=OUTPUTS, video_limit=15,
        allow_mock=False,
    )
    if args.profile == "performance":
        parser.error("Profil Performance masih berupa kandidat konfigurasi Gait.")
    return args, config


def main(argv=None):
    args, config = parse_gait_args(argv)
    return run_local_inference(
        args, config, samples_root=SAMPLES, output_root=OUTPUTS, checkpoint_name="gait.pt.zip",
        backend_type=YoloGaitBackend, backend_label=BACKEND, detector_factory=GaitDetector,
        render=partial(draw_gait_overlay, show_masks=not args.no_mask_overlay),
    )


if __name__ == "__main__":
    raise SystemExit(main())
