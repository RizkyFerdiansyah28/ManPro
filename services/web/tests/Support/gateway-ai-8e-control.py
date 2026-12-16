"""Run the real local controller using artifacts owned by one isolated test."""

import json
import os
import re
import runpy
import sys
from pathlib import Path


root = Path(sys.argv[1]).resolve(strict=True)
owner = json.loads((root / "owner.json").read_text(encoding="utf-8"))
if (not re.fullmatch(r"silansia-p94e1-[a-f0-9]{16}", root.name) or Path(owner["root"]) != root
        or not re.fullmatch(r"[a-f0-9]{64}", owner["token"]) or owner["token"] != os.environ.get("SILANSIA_RUNTIME_OWNER")):
    raise SystemExit("Runtime isolasi tidak terverifikasi.")
runner = Path(__file__).resolve().parents[3] / "ai-service/scripts/run_local_control.py"
runpy.run_path(str(runner))["main"](root / "ai")
