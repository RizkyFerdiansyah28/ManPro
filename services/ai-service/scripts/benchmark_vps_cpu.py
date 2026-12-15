"""Measure real CPU inference with an admitted clip, without a Gateway."""

import argparse
import hashlib
import json
from pathlib import Path
from time import perf_counter

import cv2
import psutil
import torch

from silansia_ai.detectors.gait_detector import GaitDetector
from silansia_ai.detectors.yolo_gait_backend import YoloGaitBackend
from silansia_ai.service.application import Service
from silansia_ai.service.configuration import CPU_DEMO_STATE, ROOT, Settings, confined


CLIPS = {
    "fall-01-h264.mp4": "da60604f056a47a8b9f65233689415f7117b6a4cdbe6dea5ace5b1ba5b51b912",
    "nonfall-01-h264.mp4": "94f4461e926aa7c4e6aca00113f23faf0e831399fb3b7950b3cbf96e57b77d4e",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--clip", choices=CLIPS, default="fall-01-h264.mp4")
    parser.add_argument("--mode", choices=["combined", "fall-only", "gait-only"], default="combined")
    args = parser.parse_args()
    root = args.root.resolve(strict=True)
    clip = confined(Path("artifacts/samples/benchmark") / args.clip, root, "samples")
    with clip.open("rb") as handle:
        if hashlib.file_digest(handle, "sha256").hexdigest() != CLIPS[args.clip]:
            raise SystemExit("Checksum klip benchmark berbeda.")
    if psutil.virtual_memory().available < 1200 * 2**20:
        raise SystemExit("RAM tersedia di bawah 1.200 MiB.")

    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    cv2.setNumThreads(1)
    settings = Settings(env="vps_cpu", device="cpu", precision="fp32", profile="eco",
                        runtime_mode="multi_inference", max_duration=10, shared_startup_timeout=40,
                        gait_inference=args.mode != "fall-only", sources=[{
                            "source_id": "local-video-1", "source_type": "video", "source_path": clip.relative_to(root), "max_duration": 10,
                        }])
    if args.mode == "gait-only":
        directory = confined(CPU_DEMO_STATE, root, "state")
        config = settings.detector_configs()["gait"]
        backend = YoloGaitBackend(confined(settings.gait_weights, root, "weights"), config, directory)
        source = cv2.VideoCapture(str(clip))
        try:
            success, frame = source.read()
            if not success:
                raise RuntimeError("Frame uji Gait tidak dapat dibaca.")
            detector = GaitDetector(config, backend)
            detector.predict(frame)
            start = perf_counter()
            for _ in range(8):
                detector.predict(frame)
            elapsed = perf_counter() - start
            print(json.dumps({"mode": args.mode, "device": "cpu", "frames": 8,
                              "mean_ms": elapsed * 1000 / 8, "capacity_fps": 8 / elapsed}))
        finally:
            source.release()
            backend.close()
        return

    service = Service(settings, root=root)
    start = perf_counter()
    service.start()
    try:
        service.thread.join(55)
    finally:
        released = service.shutdown()
    resources = [json.loads(line) for line in (service.run_dir / "resource-metrics.jsonl").read_text().splitlines()]
    result = service.shared_snapshot()
    if not result or not result.sources:
        raise SystemExit("Runtime tidak menghasilkan bukti sumber.")
    models = result.sources[0].models
    metrics = {name: {"fps": item.effective_fps, "frames": item.inference_count,
                      "mean_ms": item.mean_inference_latency_ms, "candidates": item.candidate_count}
               for name, item in models.items()}
    try:
        swap_used = psutil.swap_memory().used / 2**20
    except (OSError, RuntimeError):
        swap_used = None
    print(json.dumps({"clip": args.clip, "mode": args.mode, "torch": str(torch.__version__), "device": "cpu",
                      "wall_seconds": perf_counter() - start, "released": released, "failure": service.worker.failure,
                      "models": metrics, "rss_peak_mib": max((a["process_rss_mib"] or 0 for a in resources), default=0),
                      "host_cpu_peak_pct": max((a["host_cpu_pct"] or 0 for a in resources), default=0),
                      "swap_used_mib": swap_used}))
    if not released or service.worker.failure or not metrics.get("fall", {}).get("frames"):
        raise SystemExit("Benchmark CPU belum memenuhi preflight.")


if __name__ == "__main__":
    main()
