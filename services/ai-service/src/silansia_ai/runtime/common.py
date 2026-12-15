"""Sampling, telemetry dan warm-up untuk runner lokal."""

import csv
import json
import math
import os
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter

MONITOR_SECONDS = 5


def timestamp_for(index, fps, reported_ms, previous):
    if math.isfinite(reported_ms) and reported_ms >= 0 and reported_ms / 1000 > previous:
        return reported_ms / 1000
    return max(index / fps, previous + 1 / fps)


class FrameSampler:
    def __init__(self, rate):
        self.rate = rate
        self.next_due = 0.0
        self.last = None

    def replay(self):
        self.next_due = 0.0
        self.last = None

    def select(self, timestamp):
        if timestamp + 1e-9 < self.next_due:
            return False
        self.last = timestamp
        self.next_due = (math.floor((timestamp + 1e-9) * self.rate) + 1) / self.rate
        return True

    def throttle(self, rate):
        self.rate = rate
        if self.last is not None:
            self.next_due = max(self.next_due, self.last + 1 / rate)


def thermal_action(temperature):
    if temperature is None:
        return "unavailable"
    if temperature >= 80:
        return "stop"
    if temperature >= 75:
        return "throttle"
    if temperature >= 70:
        return "monitor"
    return "normal"


def read_resources(*, gpu=True):
    data = dict.fromkeys((
        "gpu_temperature_c", "gpu_utilization_pct", "gpu_memory_used_mib",
        "gpu_memory_total_mib", "gpu_power_w", "host_cpu_pct", "host_ram_used_mib",
        "process_rss_mib", "torch_allocated_mib", "torch_reserved_mib",
        "torch_peak_allocated_mib", "torch_peak_reserved_mib",
    ))
    if system_root := (os.environ.get("SystemRoot") if gpu else None):
        executable = Path(system_root) / "System32" / "nvidia-smi.exe"
        try:
            result = subprocess.run(
                [str(executable), "--id=0", "--query-gpu=temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw",
                 "--format=csv,noheader,nounits"],
                capture_output=True, text=True, encoding="ascii", errors="replace", timeout=2, check=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            row = next(csv.reader(result.stdout.splitlines()), [])
            for key, value in zip(tuple(data)[:5], row):
                try:
                    measurement = float(value.strip())
                    if math.isfinite(measurement) and measurement >= 0:
                        data[key] = measurement
                except ValueError:
                    pass
        except (OSError, subprocess.SubprocessError):
            pass
    try:
        import psutil

        data.update(
            host_cpu_pct=psutil.cpu_percent(interval=None),
            host_ram_used_mib=psutil.virtual_memory().used / 2**20,
            process_rss_mib=psutil.Process().memory_info().rss / 2**20,
        )
    except (ImportError, OSError):
        pass
    return data


class RunMonitor:
    def __init__(self, metrics, config, sampler, read=read_resources, *, limit=None,
                 gpu=True, clock=perf_counter, interval=MONITOR_SECONDS):
        self.metrics = metrics
        self.config = config
        self.sampler = sampler
        self.read = read
        self.limit = config.max_duration if limit is None else limit
        self.next_at = 0.0
        self.maximum = None
        self.latest = None
        self.unavailable = False
        self.stopped = False
        self.rate_limited = False
        self.gpu = gpu
        self.clock = clock
        self.interval = interval
        self.snapshot = {}
        self.action = "unavailable"

    def sample(self, phase, source_timestamp=None, memory=None):
        data = self.read()
        temperature = data["gpu_temperature_c"]
        self.latest = temperature
        action = thermal_action(temperature)
        if temperature is None and self.gpu:
            self.unavailable = True
            self.limit = min(self.limit, 5)
        elif temperature is not None and (self.maximum is None or temperature > self.maximum):
            self.maximum = temperature
        if action == "throttle":
            self.rate_limited = True
            self.sampler.throttle(self.config.target_fps / 2)
        if action == "stop":
            self.stopped = True
        self.action = action
        self.snapshot = {**data, **(memory or {})}
        write_jsonl(self.metrics, {
            **self.snapshot, "phase": phase, "observed_at": datetime.now(timezone.utc).isoformat(),
            "source_timestamp_s": source_timestamp, "thermal_action": action,
            "effective_target_fps": self.sampler.rate, "duration_limit_s": self.limit,
        })
        self.next_at = self.clock() + self.interval
        return action

    def finish(self, summary, totals, elapsed, timestamp, memory):
        self.sample("after", timestamp, memory)
        if self.stopped:
            summary["stop_reason"] = "temperature_limit"
        count = summary["processed_frames"]
        summary.update(
            max_temperature_c=self.maximum, temperature_coverage="limited" if self.unavailable else "sampled",
            effective_inference_fps=count / elapsed if count and elapsed > 0 else None,
            average_latency_ms={key: value / count for key, value in totals.items()} if count else {},
            effective_target_fps=self.sampler.rate, elapsed_s=elapsed, duration_limit_s=self.limit,
            **memory,
        )


def write_jsonl(stream, record):
    stream.write(json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n")
    stream.flush()


def prediction_metadata(detections):
    return [{key: value for key, value in detection.items() if key != "mask"} for detection in detections]


def record_latency(totals, latency, forward):
    if forward is not None:
        for key in ("forward_ms", "nms_and_validation_ms", "output_validation_ms", "nms_ms", "mask_reconstruction_ms"):
            if key in forward:
                latency[key] = forward[key]
    for key, value in latency.items():
        totals[key] = totals.get(key, 0) + value


def video_writer(cv2, path, fps, size, resources):
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, size)
    resources.callback(writer.release)
    if not writer.isOpened():
        raise RuntimeError("Encoder MP4 mp4v tidak tersedia.")
    return writer


def warmup_cuda(detector, backend, monitor, summary, frame, *, session_started=None, cancelled=None):
    clock = monitor.clock
    start = clock()
    backend.warmup_nms()
    summary["warmup_nms_ms"] = (clock() - start) * 1000
    if clock() >= monitor.next_at:
        monitor.sample("during", memory=backend.memory())
    if ((cancelled is not None and cancelled()) or monitor.stopped
            or (session_started is not None and clock() - session_started >= monitor.limit)):
        return False
    detector.predict(frame)
    summary.update(warmup_frames=1, warmup_elapsed_s=clock() - start)
    if clock() >= monitor.next_at:
        monitor.sample("during", memory=backend.memory())
    if monitor.stopped:
        return False
    summary["warmup_memory"] = backend.memory()
    backend.reset_peak()
    return True


