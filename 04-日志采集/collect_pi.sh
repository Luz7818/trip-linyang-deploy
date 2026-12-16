#!/bin/sh
set -eu
python3 - "$@" <<'PY'
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
import json
import os
import re
import subprocess
import sys
import tempfile

root = Path(sys.argv[1] if len(sys.argv) > 1 else "/home/HwHiAiUser/deploy")
pattern = re.compile(r"^(TRIPTEST_(?:FLOWV[12]_)?(\d{8}_\d{6})_[a-f0-9]+)_frame_(\d+)", re.I)
fd, report_name = tempfile.mkstemp(prefix="TRIP_PI_", suffix=".txt")
os.close(fd)
report = Path(report_name)
lines = []

def add(value=""):
    text = re.sub(r"(?i)\b(?:https?|s?ftp|scp)://[^\s\"<>]+", "[URL]", str(value))
    text = re.sub(r"\b(?:\d{1,3}\.){3}\d{1,3}\b", "[IP]", text)
    text = re.sub(r"(?i)\b(?:password|passwd|token|secret|authorization|hostkey)\s*[:=].*$",
                  "[credential omitted]", text)
    lines.append(text[:520])

def run(*args):
    try:
        p = subprocess.run(args, text=True, encoding="utf-8", errors="replace",
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)
        return (p.stdout or "").splitlines()
    except (OSError, subprocess.TimeoutExpired) as exc:
        return [str(exc)]

def read(path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as exc:
        add(f"Cannot read {path.name}: {exc}")
        return {}

def stamp(epoch):
    if not isinstance(epoch, (int, float)):
        return "-"
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="milliseconds")

def files(folder, mask):
    return [p for p in folder.rglob(mask) if p.is_file()]

add(f"TRIP Orange Pi report | {datetime.now().astimezone().isoformat(timespec='seconds')}")
for service in ("trip-detect", "trip-sumo", "trip-cleanup.timer"):
    add(service)
    for line in run("systemctl", "show", service, "-p", "LoadState", "-p", "ActiveState",
                    "-p", "SubState", "-p", "MainPID", "-p", "ActiveEnterTimestamp", "-p", "Result"):
        add("  " + line)

screenshot = root / "screenshot"
output = root / "yolo_output"
incoming = set(files(screenshot, "TRIPTEST_*"))
results = files(output, "*.json")
grouped = defaultdict(lambda: defaultdict(lambda: {"raw": [], "observations": [], "partial": []}))
batches = {}
for file in [*incoming, *results]:
    match = pattern.match(file.name)
    if not match:
        continue
    batch, date, index = match.groups()
    batches[batch] = date
    camera = grouped[batch][file.parent.name]
    if file in incoming:
        if file.suffix.lower() in (".png", ".jpg", ".jpeg"):
            camera["raw"].append((int(index), file))
        elif file.suffix.lower() in (".part", ".filepart"):
            camera["partial"].append((int(index), file))
    elif file.name.endswith("_交通状态.json"):
        camera["observations"].append((int(index), file))

latest = sorted(batches, key=batches.get, reverse=True)[:3]
add("=== Recent test batches (UTC file/capture times) ===")
if not latest:
    add("No TRIPTEST images or observations found")
for batch in latest:
    add(batch)
    for camera, data in sorted(grouped[batch].items()):
        raw = sorted(data["raw"])
        seen = {i for i, _ in raw}
        missing = [i for i in range(1,13) if i not in seen]
        add(f"{camera}: raw={len(raw)} missing={missing} YOLO={len(data['observations'])} partial={len(data['partial'])}")
        for i, file in raw + sorted(data["partial"]):
            try:
                ss = file.stat()
                add(f"  {file.name} bytes={ss.st_size} mtime={stamp(ss.st_mtime)}")
            except OSError:
                add(f"  {file.name} disappeared during collection")
        for i, file in sorted(data["observations"]):
            doc = read(file)
            times = [stamp(m.get("captured_at_epoch")) for m in doc.get("frame_metrics", [])]
            add(f"  {file.name} camera={doc.get('camera', {}).get('camera_id')} frames={' / '.join(times)}")

add("=== Recent candidate, validation and final files ===")
suffixes = ("_ToT候选.json", "_ToT验证.json", "_ToT修订.json", "_ToT最终.json")
recent = sorted((p for p in results if p.name.endswith(suffixes)), key=lambda p: p.stat().st_mtime, reverse=True)
for file in recent[:20]:
    doc = read(file)
    traffic = doc.get("traffic_context") or {}
    flow = traffic.get("flow_prediction") or {}
    add(f"{file.name} {doc.get('generated_at')} status={doc.get('status')} candidates={len(doc.get('candidates') or [])} flow={flow.get('status')} reason={flow.get('reason')}")

for service, keywords in [
    ("trip-detect", ("交通观测失败", "致命", "Traceback", "拥堵观测守护启动", "Permission denied", "Error")),
    ("trip-sumo", ("[ToT", "[SUMO", "失败", "停止SUMO", "Traceback", "Error")),
]:
    add(f"=== {service} journal: relevant lines ===")
    journal = run("journalctl", "-u", service, "-n", "15000", "--no-pager", "-o", "short-iso")
    selected = [line for line in journal if any(k in line for k in keywords) or any(b in line for b in latest)]
    for line in (selected or journal[-12:])[-200:]:
        add(line)
report.write_text("\n".join(lines) + "\n", encoding="utf-8")
print(report)
PY
