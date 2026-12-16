#!/usr/bin/env bash
set -euo pipefail
umask 077

repo=https://github.com/RizkyFerdiansyah28/ManPro.git
root=/srv/silansia-demo/ai-cpu
service_user=silansia-ai-cpu
commit=${1:?Gunakan SHA commit CPU yang aktif.}
input=${2:-"$HOME/silansia-cpu-input"}
[[ $commit =~ ^[a-f0-9]{40}$ ]] || { echo 'SHA commit tidak sah.' >&2; exit 1; }
[[ $(sudo cat /srv/silansia-demo/app/RELEASE_SHA) == "$commit" ]] || { echo 'Rilis CPU belum aktif.' >&2; exit 1; }
[[ $(uname -m) == x86_64 && $(nproc) -ge 2 ]] || { echo 'Profil ini memerlukan x86_64 dan minimal 2 vCPU.' >&2; exit 1; }
awk '/^MemAvailable:/ { ok = $2 >= 1228800 } END { exit !ok }' /proc/meminfo ||
    { echo 'RAM tersedia di bawah 1.200 MiB.' >&2; exit 1; }
df -Pk /srv/silansia-demo | awk 'NR == 2 { exit !($4 >= 4194304) }' ||
    { echo 'Ruang untuk runtime CPU di bawah 4 GiB.' >&2; exit 1; }
if systemctl is-active --quiet silansia-demo-ai.service; then
    echo 'Worker CPU sudah aktif. Siapkan rilis di direktori lain.' >&2
    exit 1
fi
for unit in nginx php8.4-fpm silansia-demo-video.service silansia-demo-scanner.service; do
    systemctl is-active --quiet "$unit"
done
(
    cd "$input"
    sha256sum --check --strict <<'HASHES'
a51bbd64f9c8b0eaf5efdbc6cace3680576d491b9da6f2e672f58047b614a8c8  fall detection.pt.zip
c194e9108f399c39c7baa2a27b788abc3d5b57b4d63dba6fec94fd9e1f378c55  gait.pt.zip
da60604f056a47a8b9f65233689415f7117b6a4cdbe6dea5ace5b1ba5b51b912  fall-01-h264.mp4
94f4461e926aa7c4e6aca00113f23faf0e831399fb3b7950b3cbf96e57b77d4e  nonfall-01-h264.mp4
HASHES
)
work=$(mktemp -d)
git -C "$work" init -q
git -C "$work" fetch --depth=1 "$repo" "$commit"
[[ $(git -C "$work" rev-parse FETCH_HEAD) == "$commit" ]]
if ! id "$service_user" >/dev/null 2>&1; then
    sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin "$service_user"
fi
[[ $(id -gn "$service_user") == "$service_user" && $(getent passwd "$service_user" | cut -d: -f7) == /usr/sbin/nologin ]]
sudo install -d -m 0750 -o root -g "$service_user" "$root" "$root/tools" "$root/artifacts"
if sudo test -e "$root/SOURCE_SHA"; then
    [[ $(sudo cat "$root/SOURCE_SHA") == "$commit" ]] || { echo 'Root CPU memuat SHA yang berbeda.' >&2; exit 1; }
else
    printf '%s\n' "$commit" | sudo tee "$root/SOURCE_SHA" >/dev/null
fi
git -C "$work" archive "$commit:services/ai-service" | sudo tar --no-same-owner -xf - -C "$root"
sudo install -d -m 0750 -o "$service_user" -g "$service_user" \
    "$root/artifacts/state" "$root/artifacts/state/vps-cpu-monitoring" "$root/artifacts/outputs" \
    "$root/artifacts/samples" "$root/artifacts/samples/benchmark"
sudo install -d -m 0750 -o root -g "$service_user" "$root/artifacts/weights"
sudo install -m 0440 -o root -g "$service_user" "$input/fall detection.pt.zip" "$input/gait.pt.zip" "$root/artifacts/weights/"
sudo install -m 0440 -o root -g "$service_user" "$input/fall-01-h264.mp4" "$input/nonfall-01-h264.mp4" "$root/artifacts/samples/benchmark/"

uv_bin=$(command -v uv || true)
if [[ -z $uv_bin ]]; then
    curl --fail --silent --show-error --location --proto '=https' https://astral.sh/uv/install.sh -o "$work/uv-install.sh"
    UV_INSTALL_DIR="$HOME/.local/bin" UV_NO_MODIFY_PATH=1 sh "$work/uv-install.sh"
    uv_bin="$HOME/.local/bin/uv"
fi
sudo install -m 0750 -o root -g "$service_user" "$uv_bin" "$root/tools/uv"
uv() {
    sudo env UV_CACHE_DIR="$root/cache" UV_PYTHON_INSTALL_DIR="$root/python" UV_PYTHON_PREFERENCE=only-managed "$root/tools/uv" "$@"
}
uv python install 3.12.13
python="$root/.venv/bin/python"
if ! sudo test -x "$python"; then
    uv venv --python 3.12.13 "$root/.venv"
fi
uv pip install --python "$python" --index https://download.pytorch.org/whl/cpu 'torch==2.11.0+cpu' 'torchvision==0.26.0+cpu'
uv pip install --python "$python" -r "$root/requirements-vps-cpu.txt"
uv pip install --python "$python" --no-deps 'ultralytics==8.4.171'
sudo chgrp -R "$service_user" "$root/python" "$root/.venv" "$root/src" "$root/scripts"
sudo chmod -R g+rX,o-rwx "$root/python" "$root/.venv" "$root/src" "$root/scripts"

ai() {
    sudo -u "$service_user" env PYTHONPATH="$root/src" OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
        MKL_NUM_THREADS=1 YOLO_OFFLINE=true YOLO_AUTOINSTALL=false "$python" -B "$@"
}
ai -c 'import sys, torch, torchvision; assert sys.version_info[:3] == (3, 12, 13); assert torch.__version__ == "2.11.0+cpu" and torch.version.cuda is None and torchvision.__version__ == "0.26.0+cpu"; print("CPU_WHEELS=PASS")'
benchmark() {
    ai "$root/scripts/benchmark_vps_cpu.py" --mode "$1" | tee "$work/$1.jsonl"
}
admit() {
    python3 - "$work/$1.jsonl" "$2" <<'PY'
import json
import sys
from pathlib import Path
rows = Path(sys.argv[1]).read_text().splitlines()
if not rows:
    sys.exit(1)
result = json.loads(rows[-1])
fall = result["models"].get("fall", {})
gait = result["models"].get("gait", {})
ok = result["released"] and fall.get("fps", 0) >= 2 and fall.get("candidates", 0) >= 1
sys.exit(0 if ok and (sys.argv[2] == "fall" or gait.get("fps", 0) >= .8) else 1)
PY
}
if benchmark combined && admit combined both; then
    gait=1
else
    benchmark fall-only
    admit fall-only fall || { echo 'Cutover ditunda. Benchmark Fall CPU belum memenuhi 2 FPS dan satu kandidat.' >&2; exit 1; }
    benchmark gait-only
    gait=0
fi

git -C "$work" show "$commit:infrastructure/deploy/demo-https/silansia-demo-ai.service" > "$work/silansia-demo-ai.service"
sed -i "/Environment=YOLO_AUTOINSTALL=false/a Environment=SILANSIA_VPS_GAIT_INFERENCE=$gait" "$work/silansia-demo-ai.service"
git -C "$work" show "$commit:infrastructure/deploy/demo-https/activate-cpu-ai.py" > "$work/activate-cpu-ai.py"
sudo install -m 0644 -o root -g root "$work/silansia-demo-ai.service" /etc/systemd/system/silansia-demo-ai.service
sudo install -m 0750 -o root -g "$service_user" "$work/activate-cpu-ai.py" "$root/activate-cpu-ai.py"
sudo systemd-analyze verify /etc/systemd/system/silansia-demo-ai.service
sudo systemctl daemon-reload
printf '%s %s\n' "$commit" "$gait" | sudo tee "$root/BENCHMARK_APPROVED" >/dev/null
printf 'CPU_PREPARED=%s GAIT_CONCURRENT=%s\n' "$commit" "$gait"
