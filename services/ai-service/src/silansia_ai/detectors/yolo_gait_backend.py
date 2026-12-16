"""Restricted YOLOv8n-seg admission and per-frame instance segmentation."""

import os
from time import perf_counter

from .fall_detector import FrameTransform, ModelBlocked
from .gait_detector import GAIT_CHECKSUM, LABELS, read_gait_checkpoint
from .yolo_fall_backend import configure_ultralytics, restricted_load, reviewed_torch_version

BACKEND = "yolov8n_seg_restricted_checkpoint"
MASK_DIM = 32
CLASS_DIM = len(LABELS)
STRIDES = (8, 16, 32)
MAX_DETECTIONS = 12


def validate_gait_model(checkpoint, segmentation_type, segment_type, proto_type):
    if type(checkpoint) is not dict or checkpoint.get("ema") is not None or checkpoint.get("version") != "8.4.142":
        raise ModelBlocked("Struktur atau versi training checkpoint Gait tidak sesuai.")
    model = checkpoint.get("model")
    if type(model) is not segmentation_type:
        raise ModelBlocked("Tipe root checkpoint Gait harus SegmentationModel.")
    training = checkpoint.get("train_args")
    names = model.names
    head = model.model[-1]
    if (type(training) is not dict or training.get("task") != "segment" or training.get("imgsz") != 640
            or type(names) is not dict or set(names) != {0, 1, 2} or tuple(names[i] for i in range(3)) != LABELS
            or type(head) is not segment_type or head.nc != CLASS_DIM or head.nm != MASK_DIM or head.npr != 64
            or type(head.proto) is not proto_type or head.proto.cv1.conv.out_channels != 64
            or head.proto.cv3.conv.out_channels != MASK_DIM or head.end2end or head.export
            or tuple(head.stride.tolist()) != STRIDES
            or sum(parameter.numel() for parameter in model.parameters()) != 3_264_201):
        raise ModelBlocked("Arsitektur, head Segment, stride, atau label checkpoint Gait tidak sesuai.")
    for module in model.modules():
        if any(getattr(module, name, None) for name in (
            "_forward_pre_hooks", "_forward_hooks", "_backward_pre_hooks", "_backward_hooks",
        )):
            raise ModelBlocked("Checkpoint Gait memiliki execution hook.")
    return model


def validate_output(torch, output, size, device, dtype):
    if not (type(output) is tuple and len(output) == 2 and type(output[0]) is tuple and len(output[0]) == 2):
        raise RuntimeError("Layout forward Gait harus ((prediksi, prototipe), raw).")
    scores, proto = output[0]
    anchors = sum((size // stride) ** 2 for stride in STRIDES)
    expected = ((1, 4 + CLASS_DIM + MASK_DIM, anchors), (1, MASK_DIM, size // 4, size // 4))
    for tensor, shape in zip((scores, proto), expected):
        if (not isinstance(tensor, torch.Tensor) or tuple(tensor.shape) != shape
                or tensor.device != device or tensor.dtype != dtype or not torch.isfinite(tensor).all().item()):
            raise RuntimeError("Shape, device, dtype, atau nilai tensor Gait tidak valid.")
    probabilities = scores[0, 4:4 + CLASS_DIM]
    if ((probabilities < 0) | (probabilities > 1)).any().item() or (scores[0, 2:4] <= 0).any().item():
        raise RuntimeError("Skor atau ukuran kotak Gait di luar rentang.")
    return scores, proto[0], probabilities.amax(dim=1).cpu().tolist()


def restore_box(box, transform):
    x1, y1, x2, y2 = box
    return (
        max(0.0, (x1 - transform.left) / transform.scale_x),
        max(0.0, (y1 - transform.top) / transform.scale_y),
        min(float(transform.width), (x2 - transform.left) / transform.scale_x),
        min(float(transform.height), (y2 - transform.top) / transform.scale_y),
    )


def restore_mask(torch, logits, transform, size, box):
    interpolate = torch.nn.functional.interpolate
    resized_w = round(transform.width * transform.scale_x)
    resized_h = round(transform.height * transform.scale_y)
    model_space = interpolate(logits[None, None], size=(size, size), mode="bilinear", align_corners=False)
    content = model_space[:, :, transform.top:transform.top + resized_h, transform.left:transform.left + resized_w]
    source = interpolate(content, size=(transform.height, transform.width), mode="bilinear", align_corners=False)[0, 0]
    # The crop is in the same source coordinate space as the restored bounding box.
    x1, y1, x2, y2 = box
    columns = torch.arange(transform.width, device=logits.device)
    rows = torch.arange(transform.height, device=logits.device)
    mask = source > 0
    mask &= ((columns >= x1) & (columns < x2))[None, :]
    mask &= ((rows >= y1) & (rows < y2))[:, None]
    return mask.cpu().numpy()


def reconstruct_instances(torch, kept, proto, transform, size, confidence):
    if kept.ndim != 2 or kept.shape[1] != 6 + MASK_DIM or not torch.isfinite(kept).all().item():
        raise RuntimeError("Baris hasil NMS Gait tidak valid.")
    if not kept.shape[0]:
        return []
    prototypes = proto.float().flatten(1)
    boxes = kept[:, :6].cpu().tolist()
    detections = []
    for index, (x1, y1, x2, y2, score, raw_id) in enumerate(boxes):
        if not raw_id.is_integer() or not 0 <= raw_id < CLASS_DIM or not confidence <= score <= 1:
            raise RuntimeError("Class ID atau confidence hasil NMS Gait tidak valid.")
        if x1 >= x2 or y1 >= y2:
            raise RuntimeError("Bounding box hasil NMS Gait kosong atau terbalik.")
        box = restore_box((x1, y1, x2, y2), transform)
        if box[0] >= box[2] or box[1] >= box[3]:
            continue  # A valid model-space box may lie entirely in letterbox padding.
        coefficients = kept[index, 6:].float()
        logits = (coefficients @ prototypes).view(proto.shape[1:])
        if not torch.isfinite(logits).all().item():
            raise RuntimeError("Rekonstruksi mask Gait menghasilkan nilai non-finite.")
        mask = restore_mask(torch, logits, transform, size, box)
        class_id = int(raw_id)
        detections.append({
            "class_id": class_id, "class_name": LABELS[class_id], "confidence": score, "bbox_xyxy": box,
            "mask_available": bool(mask.any()), "mask": mask,
        })
    return detections


class YoloGaitBackend:
    def __init__(self, path, config, run_dir):
        start = perf_counter()
        payload = read_gait_checkpoint(path)
        config_path = configure_ultralytics(run_dir)
        import torch
        import ultralytics
        from ultralytics.nn.modules import Bottleneck, C2f, Concat, Conv, DFL, Proto, Segment, SPPF
        from ultralytics.nn.tasks import SegmentationModel
        from ultralytics.utils import ONLINE, SETTINGS
        from ultralytics.utils.nms import non_max_suppression

        if (not reviewed_torch_version(torch, config.device) or ultralytics.__version__ != "8.4.171"
                or ONLINE or SETTINGS.file.resolve().parent != config_path.resolve()):
            raise ModelBlocked("Versi runtime atau konfigurasi offline Gait berbeda dari lingkungan yang ditinjau.")
        self.torch = torch
        self.nms = non_max_suppression
        self.device = torch.device(config.device)
        self.dtype = torch.float16 if config.precision == "fp16" else torch.float32
        if self.device.type == "cuda" and (not torch.cuda.is_available() or torch.cuda.device_count() != 1
                or self.device.index != 0 or os.environ.get("CUDA_VISIBLE_DEVICES") not in (None, "0")):
            raise ModelBlocked("Pengujian termal CUDA Gait memerlukan satu perangkat lokal pada indeks 0.")
        nn = torch.nn
        checkpoint = restricted_load(torch, payload, [
            nn.SiLU, nn.BatchNorm2d, nn.ModuleList, nn.Sequential, nn.Conv2d, nn.ConvTranspose2d,
            nn.MaxPool2d, nn.Upsample, Bottleneck, C2f, DFL, Proto, SPPF, Concat, Conv, Segment, SegmentationModel,
        ], model_name="YOLOv8n-seg Gait")
        self.model = validate_gait_model(checkpoint, SegmentationModel, Segment, Proto).to(self.device, self.dtype).eval()
        self.sync()
        self.reset_peak()
        self.initialization_ms = (perf_counter() - start) * 1000
        self.model_sha256 = GAIT_CHECKSUM
        self.last_prediction = None

    def sync(self):
        if self.device.type == "cuda":
            self.torch.cuda.synchronize(self.device)

    def suppress(self, scores, confidence, iou):
        return self.nms(scores.float(), conf_thres=confidence, iou_thres=iou, nc=CLASS_DIM, max_det=MAX_DETECTIONS)[0]

    def warmup_nms(self):
        # Prime both nonempty postprocess paths even if the warm-up frame is empty.
        with self.torch.inference_mode():
            scores = self.torch.zeros((1, 4 + CLASS_DIM + MASK_DIM, 2), device=self.device, dtype=self.dtype)
            scores[:, :4, :] = self.torch.tensor([[32, 33], [32, 33], [16, 16], [16, 16]], device=self.device)
            scores[:, 4, :] = 0.9
            scores[:, 7, :] = 1
            proto = self.torch.ones((MASK_DIM, 16, 16), device=self.device, dtype=self.dtype)
            kept = self.suppress(scores, 0.5, 0.45)
            reconstruct_instances(self.torch, kept, proto, FrameTransform(64, 64, 1, 1, 0, 0), 64, 0.5)
            self.sync()

    def predict(self, image, config, transform):
        torch = self.torch
        with torch.inference_mode():
            tensor = torch.from_numpy(image).to(device=self.device, dtype=self.dtype)
            self.sync()
            start = perf_counter()
            output = self.model(tensor)
            self.sync()
            forwarded = perf_counter()
            scores, proto, maxima = validate_output(torch, output, config.imgsz, self.device, self.dtype)
            del output
            validated = perf_counter()
            kept = self.suppress(scores, config.confidence, config.iou)
            self.sync()
            suppressed = perf_counter()
            detections = reconstruct_instances(torch, kept, proto, transform, config.imgsz, config.confidence)
            self.sync()
            self.last_prediction = {
                "output_shape": list(scores.shape), "prototype_shape": [1, *proto.shape], "max_class_scores": maxima,
                "device": str(scores.device), "dtype": str(scores.dtype), "forward_ms": (forwarded - start) * 1000,
                "output_validation_ms": (validated - forwarded) * 1000, "nms_ms": (suppressed - validated) * 1000,
                "mask_reconstruction_ms": (perf_counter() - suppressed) * 1000,
            }
            return detections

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
