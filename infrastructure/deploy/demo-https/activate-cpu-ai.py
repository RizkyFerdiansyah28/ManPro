"""Switch the approved SILANSIA demo pool to its loopback CPU worker."""

import fcntl
import json
import os
import re
import secrets
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path


APP = Path("/srv/silansia-demo/app")
POOL = Path("/etc/php/8.4/fpm/pool.d/silansia-demo.conf")
CREDENTIAL = Path("/etc/silansia-demo/ai-cpu-worker.json")
UNIT = "silansia-demo-ai.service"
ORIGIN = "https://silansia.web.id"


def run(*args, timeout=15):
    result = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"Pemeriksaan {Path(args[0]).name} gagal.")
    return result.stdout.strip()


def http(path, *, loopback=True, post=False):
    options = ["--resolve", "silansia.web.id:443:127.0.0.1"] if loopback else []
    if post:
        options += ["-H", "Content-Type: application/json", "--data", "{}"]
    return run("curl", "--silent", "--show-error", "--max-time", "6",
               "--output", "/dev/null", "--write-out", "%{http_code}", *options, ORIGIN + path)


def replace(path, data, mode, owner=(0, 0)):
    fd, temporary = tempfile.mkstemp(prefix=".silansia-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as output:
            os.fchown(output.fileno(), *owner)
            os.fchmod(output.fileno(), mode)
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def validate_release(expected):
    directory = APP.resolve(strict=True)
    if (not re.fullmatch(r"[0-9a-f]{40}", expected)
            or directory.parent != APP.parent / "releases"
            or not re.fullmatch(expected + r"-[a-f0-9]{12}", directory.name)
            or (directory / "RELEASE_SHA").read_text().strip() != expected):
        raise RuntimeError("Marker rilis aktif berbeda dari kandidat CPU.")
    marker = (APP.parent / "ai-cpu/BENCHMARK_APPROVED").read_text().split()
    if marker not in ([expected, "0"], [expected, "1"]):
        raise RuntimeError("Benchmark VPS belum mengizinkan cutover.")
    run("sudo", "-u", "silansia-demo", "env", "LARAVEL_STORAGE_PATH=/srv/silansia-demo/legacy/storage",
        "/usr/bin/php8.4", str(APP / "artisan"), "silansia:check-camera-video-staging", "--schema-only")
    run("systemctl", "is-active", "nginx", "php8.4-fpm", "silansia-demo-video.service", "silansia-demo-scanner.service")


def pool_value(text, key):
    matches = re.findall(rf"(?m)^[ \t]*env\[{key}\][ \t]*=[ \t]*([^\r\n]+)$", text)
    if len(matches) != 1:
        raise RuntimeError("Registry hybrid demo belum tersedia atau ambigu.")
    value = matches[0].strip()
    return json.loads(value) if value.startswith('"') else value


def prepared_configuration(text):
    if pool_value(text, "SILANSIA_REMOTE_AI_DEMO") != "true" or re.search(r"env\[SILANSIA_VPS_CPU_AI\]", text):
        raise RuntimeError("Pool bukan konfigurasi hybrid yang diharapkan untuk cutover pertama.")
    source = pool_value(text, "SILANSIA_REMOTE_AI_SOURCE_ID")
    [mapping] = json.loads(pool_value(text, "SILANSIA_REMOTE_AI_SOURCES_JSON"))
    [camera] = mapping["camera_ids"]
    if source != mapping["id"] or mapping["enabled"] is not True or mapping["event_types"] != ["fall"]:
        raise RuntimeError("Mapping demo Fall tidak cocok.")
    for value in (source, camera, mapping["demo_perawat_id"], mapping["demo_family_id"]):
        if str(uuid.UUID(value)) != value:
            raise RuntimeError("UUID mapping demo tidak sah.")
    issue = lambda prefix: prefix + secrets.token_hex(32)
    control_key, event_key = str(uuid.uuid4()), str(uuid.uuid4())
    control_secret, event_secret = issue("remote_control_"), issue("remote_event_")
    mapping["keys"] = [{"id": event_key, "secret": event_secret, "enabled": True}]
    compact = lambda value: json.dumps(value, separators=(",", ":"))
    updates = {
        "SILANSIA_REMOTE_AI_DEMO": "false",
        "SILANSIA_REMOTE_AI_CONTROL_KEYS_JSON": compact({control_key: control_secret}),
        "SILANSIA_REMOTE_AI_SOURCES_JSON": compact([mapping]),
    }
    for key, value in updates.items():
        text, count = re.subn(rf"(?m)^[ \t]*env\[{key}\][ \t]*=[^\r\n]+",
                              lambda _: f"env[{key}] = {json.dumps(value)}", text)
        if count != 1:
            raise RuntimeError("Perubahan konfigurasi melampaui pool demo.")
    credential = {"source": source, "camera": camera, "control_key": control_key, "event_key": event_key,
                  "control_secret": control_secret, "event_secret": event_secret}
    return (text.rstrip() + '\nenv[SILANSIA_VPS_CPU_AI] = "true"\n').encode(), compact(credential).encode()


def heartbeat():
    invocation = run("systemctl", "show", UNIT, "-p", "InvocationID", "--value")
    if not re.fullmatch(r"[a-f0-9]{32}", invocation):
        raise RuntimeError("Invocation worker belum tersedia.")
    for _ in range(15):
        output = run("journalctl", "_SYSTEMD_INVOCATION_ID=" + invocation, "-o", "cat", "-n", "20", "--no-pager")
        if "Worker online · idle" in output:
            return
        time.sleep(2)
    raise RuntimeError("Heartbeat CPU VPS tidak terkonfirmasi.")


def activate(expected):
    validate_release(expected)
    info = POOL.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or CREDENTIAL.exists():
        raise RuntimeError("Identitas pool atau credential CPU berbeda dari preflight.")
    baseline = POOL.read_bytes()
    revised, credential = prepared_configuration(baseline.decode("utf-8"))
    backup_dir = Path(tempfile.mkdtemp(prefix="silansia-cpu-", dir="/root"))
    (backup_dir / "silansia-demo.conf").write_bytes(baseline)
    original_mode = stat.S_IMODE(info.st_mode)
    (backup_dir / "mode").write_text(oct(original_mode))
    CREDENTIAL.parent.mkdir(mode=0o700, exist_ok=True)
    if not CREDENTIAL.parent.is_dir() or CREDENTIAL.parent.is_symlink() or CREDENTIAL.parent.stat().st_uid != 0:
        raise RuntimeError("Direktori credential CPU belum aman.")
    try:
        replace(CREDENTIAL, credential, 0o600)
        replace(POOL, revised, 0o600)
        run("/usr/sbin/php-fpm8.4", "-t")
        run("systemctl", "reload", "php8.4-fpm")
        if http("/up") != "200" or http("/login") != "200" or http("/api/ai/remote/v1/exchange", post=True) != "401":
            raise RuntimeError("Health atau proteksi loopback berbeda dari ekspektasi.")
        run("systemctl", "start", UNIT)
        heartbeat()
        run("systemctl", "enable", UNIT)
    except (OSError, RuntimeError, subprocess.SubprocessError):
        try:
            run("systemctl", "stop", UNIT)
            replace(POOL, baseline, original_mode, (info.st_uid, info.st_gid))
            run("/usr/sbin/php-fpm8.4", "-t")
            run("systemctl", "reload", "php8.4-fpm")
            CREDENTIAL.unlink(missing_ok=True)
        except (OSError, RuntimeError, subprocess.SubprocessError):
            raise RuntimeError(f"Rollback pool perlu operator. Backup privat {backup_dir}.") from None
        raise RuntimeError(f"CPU belum aktif. Pool baseline dipulihkan. Backup privat {backup_dir}.") from None
    print("CPU_VPS=AKTIF HEARTBEAT=ONLINE HEALTH=200 UNSIGNED_LOOPBACK=401")
    print(f"BACKUP={backup_dir}")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        if os.geteuid() != 0 or len(sys.argv) != 2:
            raise RuntimeError("Jalankan sebagai root dengan satu argumen SHA commit CPU.")
        with open("/run/lock/silansia-demo-deploy.lock", "a+b") as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            activate(sys.argv[1])
    except RuntimeError as error:
        raise SystemExit(str(error)) from None
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        raise SystemExit("Cutover ditolak. Periksa preflight di terminal VPS.") from None
