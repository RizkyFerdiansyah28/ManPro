"""Backend YOLOv8s untuk satu checkpoint Fall yang ditinjau di AI-2B.1."""

import os
from io import BytesIO
from pickle import UnpicklingError
from time import perf_counter

from .fall_detector import FALL_CHECKSUM, LABELS, ModelBlocked, read_pinned_checkpoint

BACKEND = "yolov8s_restricted_checkpoint"
TORCH_BUILTINS = {
    "torch.nested._internal.nested_tensor._rebuild_njt",
    "torch.nested._internal.nested_tensor.NestedTensor",
    "torch.distributed._mesh_layout._MeshLayout",
}


def configure_ultralytics(run_dir):
    config = run_dir / "ultralytics" / "Ultralytics"
    # The combined runner admits both checkpoints in the same isolated process.
    config.mkdir(parents=True, exist_ok=True)
    os.environ["YOLO_CONFIG_DIR"] = str(config.parent)
    os.environ["YOLO_OFFLINE"] = "true"
    os.environ["YOLO_AUTOINSTALL"] = "false"
    return config


def qualified_name(symbol):
    return f"{symbol.__module__}.{symbol.__qualname__}"


def reviewed_torch_version(torch, device):
    return torch.__version__ == "2.11.0+cu128" or (
        device == "cpu" and torch.__version__ == "2.11.0+cpu" and torch.version.cuda is None
    )

def restricted_load(torch, payload, reviewed, *, model_name="YOLOv8s Fall"):
    serialization = torch.serialization
    existing = set(serialization.get_safe_globals())
    if any(not callable(symbol) or qualified_name(symbol) not in TORCH_BUILTINS for symbol in existing):
        raise ModelBlocked("Registry awal PyTorch berisi simbol tambahan di luar baseline.")
    stream = BytesIO(payload)
    required = set(serialization.get_unsafe_globals_in_checkpoint(stream))
    if required != {qualified_name(symbol) for symbol in reviewed}:
        raise ModelBlocked(f"Daftar simbol checkpoint tidak cocok dengan review {model_name}.")
    stream.seek(0)
    try:
        with serialization.safe_globals(reviewed):
            return torch.load(stream, map_location="cpu", weights_only=True)
    except (RuntimeError, UnpicklingError) as error:
        raise ModelBlocked("PyTorch menolak checkpoint pada pemuatan terbatas.") from error
    finally:
        if set(serialization.get_safe_globals()) != existing:
            raise ModelBlocked("Scope simbol PyTorch tidak kembali ke baseline.")


def validate_model(model, detection_type, head_type):
    if type(model) is not detection_type:
        raise ModelBlocked("Tipe root checkpoint harus DetectionModel.")
    names = model.names
    label_order = tuple(names[index] for index in range(len(LABELS))) if isinstance(names, dict) and set(names) == {0, 1} else ()
    head = model.model[-1]
    if (label_order != LABELS or type(head) is not head_type or head.nc != 2 or head.end2end
            or tuple(head.stride.tolist()) != (8, 16, 32)
            or sum(parameter.numel() for parameter in model.parameters()) != 11_136_374):
        raise ModelBlocked("Arsitektur, head detection, atau label checkpoint tidak sesuai.")
    for module in model.modules():
        if any(getattr(module, name, None) for name in ("_forward_pre_hooks", "_forward_hooks", "_backward_hooks")):
            raise ModelBlocked("Checkpoint memiliki hook eksekusi yang tidak diizinkan.")


class YoloFallBackend:
    def __init__(self, path, config, run_dir):
        start = perf_counter()
        payload = read_pinned_checkpoint(path)
        config_path = configure_ultralytics(run_dir)
        import torch
        import ultralytics
        from ultralytics.nn.modules import Bottleneck, C2f, Concat, Conv, Detect, DFL, SPPF
        from ultralytics.nn.tasks import DetectionModel
        from ultralytics.utils import ONLINE, SETTINGS
        from ultralytics.utils.nms import non_max_suppression

        if (not reviewed_torch_version(torch, config.device) or ultralytics.__version__ != "8.4.171"
                or ONLINE or SETTINGS.file.resolve().parent != config_path.resolve()):
            raise ModelBlocked("Versi runtime atau konfigurasi offline berbeda dari lingkungan yang ditinjau.")
        self.torch = torch
        self.nms = non_max_suppression
        self.device = torch.device(config.device)
        self.dtype = torch.float32 if config.precision == "fp32" else torch.float16
        if self.device.type == "cuda" and (not torch.cuda.is_available() or torch.cuda.device_count() != 1
                or self.device.index != 0 or os.environ.get("CUDA_VISIBLE_DEVICES") not in (None, "0")):
            raise ModelBlocked("Pengujian termal CUDA memerlukan satu perangkat lokal pada indeks 0.")
        nn = torch.nn
        checkpoint = restricted_load(torch, payload, [
            nn.SiLU, nn.BatchNorm2d, nn.ModuleList, nn.Sequential, nn.Conv2d, nn.MaxPool2d, nn.Upsample,
            Bottleneck, C2f, DFL, SPPF, Concat, Conv, Detect, DetectionModel,
        ])
        if type(checkpoint) is not dict or checkpoint.get("ema") is not None:
            raise ModelBlocked("Struktur checkpoint Fall tidak sesuai.")
        model = checkpoint.get("model")
        validate_model(model, DetectionModel, Detect)
        self.model = model.to(device=self.device, dtype=self.dtype).eval()
        self.sync()
        self.reset_peak()
        self.initialization_ms = (perf_counter() - start) * 1000
        self.model_sha256 = FALL_CHECKSUM
        self.last_prediction = None

    def sync(self):
        if self.device.type == "cuda":
            self.torch.cuda.synchronize(self.device)

    def warmup_nms(self):
        # Prime the nonempty NMS path even when the first video frame has no detections.
        # These fixed scores are discarded and never reach the prediction log.
        with self.torch.inference_mode():
            scores = self.torch.tensor(
                [[[32, 33], [32, 33], [16, 16], [16, 16], [0.9, 0.8], [0, 0]]],
                device=self.device, dtype=self.dtype,
            )
            self.nms(scores, conf_thres=0.5, iou_thres=0.45, nc=2)
            self.sync()

    def predict(self, image, config, _transform):
        torch = self.torch
        with torch.inference_mode():
            tensor = torch.from_numpy(image).to(device=self.device, dtype=self.dtype)
            self.sync()
            start = perf_counter()
            output = self.model(tensor)
            self.sync()
            forwarded = perf_counter()
            scores = output[0] if isinstance(output, tuple) else output
            candidates = sum((config.imgsz // stride) ** 2 for stride in (8, 16, 32))
            if (not isinstance(scores, torch.Tensor) or scores.shape != (1, 6, candidates)
                    or scores.device != self.device or scores.dtype != self.dtype
                    or not torch.isfinite(scores).all().item()):
                raise RuntimeError("Forward menghasilkan shape, device, dtype, atau nilai yang tidak valid.")
            maxima = scores[0, 4:].amax(dim=1).cpu().tolist()
            if not all(0 <= value <= 1 for value in maxima):
                raise RuntimeError("Confidence model di luar rentang.")
            rows = self.nms(scores, conf_thres=config.confidence, iou_thres=config.iou, nc=2)[0].cpu().tolist()
            self.sync()
            self.last_prediction = {
                "output_shape": list(scores.shape), "device": str(scores.device), "dtype": str(scores.dtype),
                "max_class_scores": maxima, "forward_ms": (forwarded - start) * 1000,
                "nms_and_validation_ms": (perf_counter() - forwarded) * 1000,
            }
            return rows

    def memory(self):
        if self.device.type != "cuda":
            return {}
        cuda = self.torch.cuda
        return {
            "torch_allocated_mib": cuda.memory_allocated(self.device) / 2**20,
            "torch_reserved_mib": cuda.memory_reserved(self.device) / 2**20,
            "torch_peak_allocated_mib": cuda.max_memory_allocated(self.device) / 2**20,
            "torch_peak_reserved_mib": cuda.max_memory_reserved(self.device) / 2**20,
        }

    def reset_peak(self):
        if self.device.type == "cuda":
            self.torch.cuda.reset_peak_memory_stats(self.device)

    def close(self):
        self.model = None
