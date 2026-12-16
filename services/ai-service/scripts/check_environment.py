"""Periksa runtime AI dengan tensor dan media sintetis."""

import json
import math
import os
import platform
import sys
import tempfile
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXIT_CODES = {"PASS": 0, "FAIL": 1, "BLOCKED": 2}


class Blocked(RuntimeError):
    """Prasyarat runtime belum tersedia."""


def check(name, action):
    try:
        print(f"{name} PASS {json.dumps(action(), ensure_ascii=False)}", flush=True)
        return "PASS"
    except (Blocked, ModuleNotFoundError, PackageNotFoundError) as error:
        print(f"{name} BLOCKED {error}", flush=True)
        return "BLOCKED"
    except Exception as error:
        print(f"{name} FAIL {type(error).__name__}: {error}", flush=True)
        return "FAIL"


def overall_status(results):
    if "FAIL" in results:
        return "FAIL"
    if "BLOCKED" in results:
        return "BLOCKED"
    return "PASS"


def python_environment(prefix, base_prefix, python_version, pin, expected_prefix):
    if python_version != pin:
        raise Blocked(f"Python {pin} diperlukan. Python aktif {python_version}.")
    if prefix == base_prefix or prefix != expected_prefix:
        raise Blocked("Jalankan dengan .venv lokal AI Service melalui uv run.")


def check_python():
    python_environment(
        Path(sys.prefix).resolve(),
        Path(sys.base_prefix).resolve(),
        platform.python_version(),
        (ROOT / ".python-version").read_text(encoding="utf-8").strip(),
        (ROOT / ".venv").resolve(),
    )
    return {"version": platform.python_version(), "executable": sys.executable}


def check_tensor(torch, device, dtype):
    matrix = torch.tensor([[1, 2], [3, 4]], dtype=dtype).to(device)
    kernel = torch.ones((1, 1, 2, 2), dtype=dtype, device=device)
    product = matrix @ matrix
    convolution = torch.nn.functional.conv2d(matrix.reshape(1, 1, 2, 2), kernel)
    if product.device.type != device or convolution.device.type != device:
        raise RuntimeError(f"Operator tidak menghasilkan tensor pada perangkat {device}.")
    if product.dtype != dtype or convolution.dtype != dtype:
        raise RuntimeError(f"Dtype keluaran tidak sesuai {dtype}.")
    if device == "cuda":
        torch.cuda.synchronize()
    torch.testing.assert_close(product.cpu(), torch.tensor([[7, 10], [15, 22]], dtype=dtype))
    torch.testing.assert_close(convolution.cpu(), torch.full((1, 1, 1, 1), 10, dtype=dtype))
    return {"dtype": str(dtype), "matmul": product.cpu().tolist(), "conv2d": convolution.item()}


def check_nms(device):
    import torch
    import torchvision

    if device == "cuda" and not torch.cuda.is_available():
        raise Blocked("CUDA belum tersedia untuk NMS.")
    boxes = torch.tensor([[0, 0, 10, 10], [1, 1, 9, 9], [30, 30, 40, 40]], dtype=torch.float32, device=device)
    scores = torch.tensor([0.9, 0.8, 0.7], dtype=torch.float32, device=device)
    keep = torchvision.ops.nms(boxes, scores, 0.5)
    if device == "cuda":
        torch.cuda.synchronize()
    indices = keep.cpu().tolist()
    if keep.device.type != device or indices != [0, 2]:
        raise RuntimeError(f"Hasil NMS {device} tidak sesuai: {indices}")
    return {"torchvision": torchvision.__version__, "indices": indices}


def check_cpu():
    import torch

    return {"torch": torch.__version__, **check_tensor(torch, "cpu", torch.float32)}


def cuda_build_version(torch):
    if torch.version.cuda is None:
        raise RuntimeError("Wheel PyTorch CPU-only terpasang.")
    return torch.version.cuda


def check_cuda():
    import torch

    runtime = cuda_build_version(torch)
    available = torch.cuda.is_available()
    count = torch.cuda.device_count()
    print(f"CUDA runtime {runtime}, available={available}, devices={count}", flush=True)
    if not available:
        raise Blocked("PyTorch CUDA terpasang, tetapi perangkat CUDA belum dapat diinisialisasi.")

    device = torch.cuda.current_device()
    major, minor = torch.cuda.get_device_capability(device)
    arch = torch.cuda.get_arch_list()
    free, total = torch.cuda.mem_get_info(device)
    cudnn = torch.backends.cudnn
    details = {
        "device": torch.cuda.get_device_name(device),
        "compute_capability": f"{major}.{minor}",
        "architectures": arch,
        "total_mib": round(total / 2**20),
        "free_mib": round(free / 2**20),
        "cudnn_available": cudnn.is_available(),
        "cudnn_version": cudnn.version(),
    }
    print(f"CUDA device {json.dumps(details)}", flush=True)
    if f"sm_{major}{minor}" not in arch or not cudnn.is_available():
        raise RuntimeError("Arsitektur GPU atau cuDNN tidak tersedia pada build ini.")
    return {
        "fp32": check_tensor(torch, "cuda", torch.float32),
        "fp16": check_tensor(torch, "cuda", torch.float16),
    }


def check_opencv(output):
    import cv2
    import numpy as np

    width, height, fps, frame_count = 64, 48, 10, 5
    frame = np.full((height, width, 3), (11, 40, 200), dtype=np.uint8)
    image_path = str(output / "synthetic.png")
    if not cv2.imwrite(image_path, frame):
        raise RuntimeError("OpenCV gagal menulis PNG sintetis.")
    np.testing.assert_array_equal(cv2.imread(image_path), frame)
    resized = cv2.resize(frame, (32, 24))
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
    np.testing.assert_array_equal(rgb, np.full((24, 32, 3), (200, 40, 11), dtype=np.uint8))

    video_path = str(output / "synthetic.mp4")
    writer = cv2.VideoWriter(video_path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    try:
        if not writer.isOpened():
            raise Blocked("Backend OpenCV tidak dapat membuka encoder MP4 (mp4v).")
        for index in range(frame_count):
            writer.write(frame + index)
    finally:
        writer.release()

    capture = cv2.VideoCapture(video_path)
    try:
        if not capture.isOpened():
            raise Blocked("Backend OpenCV tidak dapat membuka MP4 sintetis.")
        metadata = (
            capture.get(cv2.CAP_PROP_FRAME_WIDTH),
            capture.get(cv2.CAP_PROP_FRAME_HEIGHT),
            capture.get(cv2.CAP_PROP_FPS),
        )
        backend = capture.getBackendName()
        decoded = 0
        while decoded < frame_count:
            ok, image = capture.read()
            if not ok:
                break
            if image.shape != frame.shape:
                raise RuntimeError("Dimensi frame yang didekode tidak sesuai.")
            np.testing.assert_allclose(image, frame + decoded, rtol=0, atol=12)
            decoded += 1
        if metadata[:2] != (width, height) or not math.isclose(metadata[2], fps) or decoded != frame_count:
            raise RuntimeError(f"Metadata atau jumlah frame tidak sesuai: {metadata}, {decoded} frame.")
    finally:
        capture.release()

    return {"backend": backend, "resolution": [width, height], "fps": metadata[2], "frames": decoded}


def check_ultralytics(output):
    config = output / "ultralytics" / "Ultralytics"
    config.mkdir(parents=True)
    os.environ["YOLO_CONFIG_DIR"] = str(config.parent)
    os.environ["YOLO_OFFLINE"] = "true"
    os.environ["YOLO_AUTOINSTALL"] = "false"

    from ultralytics import YOLO, __version__
    from ultralytics.models.yolo.detect import DetectionPredictor
    from ultralytics.models.yolo.segment import SegmentationPredictor
    from ultralytics.utils import ONLINE, SETTINGS

    if ONLINE or Path(SETTINGS.file).resolve().parent != config.resolve():
        raise RuntimeError("Impor Ultralytics tidak mengikuti konfigurasi lokal offline.")
    return {"version": __version__, "components": [YOLO.__name__, DetectionPredictor.__name__, SegmentationPredictor.__name__], "offline": True}


def check_dependencies():
    return {name: version(name) for name in ("torch", "torchvision", "ultralytics", "opencv-python", "numpy")}


def main():
    python = check("Python", check_python)
    if python != "PASS":
        print(f"Verdict {python}")
        return EXIT_CODES[python]

    outputs = ROOT / "artifacts" / "outputs"
    try:
        if outputs.resolve() != outputs:
            raise OSError("Path output harus berada di direktori artefak lokal.")
        outputs.mkdir(parents=True, exist_ok=True)
        output = Path(tempfile.mkdtemp(prefix="environment-", dir=outputs))
    except OSError as error:
        print(f"Output BLOCKED {error}\nVerdict BLOCKED")
        return EXIT_CODES["BLOCKED"]
    print(f"Output lokal {output.relative_to(ROOT)}", flush=True)
    results = [
        check("Dependensi", check_dependencies),
        check("CPU FP32", check_cpu),
        check("Torchvision NMS CPU", lambda: check_nms("cpu")),
        check("GPU FP32 dan FP16", check_cuda),
        check("Torchvision NMS GPU", lambda: check_nms("cuda")),
        check("OpenCV", lambda: check_opencv(output)),
        check("Ultralytics", lambda: check_ultralytics(output)),
    ]
    verdict = overall_status(results)
    print(f"Verdict {verdict}", flush=True)
    return EXIT_CODES[verdict]


if __name__ == "__main__":
    sys.exit(main())
