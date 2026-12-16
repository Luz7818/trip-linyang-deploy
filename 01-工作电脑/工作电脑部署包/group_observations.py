"""将同期三台或四台同向球机的 YOLO 观测合成一个事件。"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime
from pathlib import Path, PureWindowsPath
sys.path.insert(0, str(Path(__file__).resolve().parent))
from traffic_flow_estimator import estimate_crossing_flow


def stake_number(stake: str) -> int:
    kilometre, metre = stake.upper().removeprefix("K").split("+")
    return int(kilometre) * 1000 + int(metre)


def minute_window(rows: list[tuple[Path, dict, float]], latest: float) -> dict | None:
    """四组三帧、共12张，约55秒；每个球机只给大模型最新一张。"""
    recent = sorted((row for row in rows if latest - 65 <= row[2] <= latest), key=lambda row: row[2])[-4:]
    if len(recent) != 4 or recent[-1][2] - recent[0][2] < 40:
        return None
    raw_frames = [frame for row in recent for frame in row[1]["frame_metrics"]]
    stamps = [float(frame.get("captured_at_epoch") or 0) for frame in raw_frames]
    frames = [{key: frame[key] for key in (
        "vehicle_count", "box_occupancy", "captured_at_epoch", "class_counts", "detections"
    ) if key in frame} for frame in raw_frames]
    if len(frames) != 12 or min(stamps) <= 0 or not 50 <= max(stamps) - min(stamps) <= 65:
        return None
    if any(b - a < 3 or b - a > 7 for a, b in zip(stamps, stamps[1:])):
        return None
    latest_value = recent[-1][1]
    aggregates = [row[1]["aggregate"] for row in recent]
    aggregate = dict(latest_value["aggregate"])
    for field in ("mean_vehicle_count", "mean_box_occupancy", "stationary_ratio"):
        aggregate[field] = round(sum(float(a.get(field) or 0) for a in aggregates) / 4, 6)
    return {
        "camera": latest_value["camera"], "camera_folder": latest_value["camera_folder"],
        "case_ids": [row[1]["case_id"] for row in recent],
        "source_images": latest_value["source_images"], "frame_metrics": frames,
        "first_frame_vehicle_count": frames[0]["vehicle_count"],
        "aggregate": aggregate, "capture_span_s": round(max(stamps) - min(stamps), 3),
    }


def group_observations(records: list[tuple[Path, dict]], max_skew_s: int = 6,
                       calibrations: dict | None = None,
                       active_channels: dict[tuple[str, str], set[str]] | None = None) -> list[dict]:
    calibrations = calibrations or {}
    grouped: dict[tuple[str, str], list[tuple[Path, dict, float]]] = {}
    for path, value in records:
        if value.get("schema_version") != "traffic-observation-v1":
            continue
        camera = value.get("camera") or {}
        try:
            frames = value["frame_metrics"]
            stamp = float(frames[-1].get("captured_at_epoch") or
                          datetime.strptime(value["generated_at"], "%Y-%m-%d %H:%M:%S").timestamp())
            stake_number(camera["stake"])
            key = (camera["carriageway"], camera["travel_direction"])
            if not camera.get("camera_id") or not value.get("frame_metrics"):
                continue
            if active_channels and value["camera_folder"].casefold() not in active_channels.get(key, set()):
                continue
        except (KeyError, TypeError, ValueError):
            continue
        grouped.setdefault(key, []).append((path, value, stamp))
    events = []
    for (carriageway, direction), items in grouped.items():
        expected = len(active_channels[(carriageway, direction)]) if active_channels else None
        items.sort(key=lambda row: row[2], reverse=True)
        for anchor in items:
            nearby = [row for row in items if abs(row[2] - anchor[2]) <= max_skew_s]
            unique = {}
            for row in nearby:
                unique.setdefault(row[1]["camera"]["camera_id"], row)
            if len(unique) not in (3, 4) or (expected is not None and len(unique) != expected):
                continue
            ordered = sorted(unique.values(), key=lambda row: stake_number(row[1]["camera"]["stake"]),
                             reverse=direction == "杭州方向")
            positions = [stake_number(row[1]["camera"]["stake"]) for row in ordered]
            if len(set(positions)) != len(positions):
                continue
            stamps = [row[2] for row in ordered]
            if max(stamps) - min(stamps) > max_skew_s:
                continue
            windows = []
            for row in ordered:
                camera_rows = [item for item in items if item[1]["camera"]["camera_id"] == row[1]["camera"]["camera_id"]]
                window = minute_window(camera_rows, row[2])
                if window is None:
                    break
                windows.append(window)
            if len(windows) != len(ordered):
                continue
            cameras = [window["camera"] for window in windows]
            for window in windows:
                calibration = calibrations.get(window["camera"]["camera_id"], {})
                window["flow_estimate"] = estimate_crossing_flow(window["frame_metrics"], calibration)
            incident_index = max(range(len(windows)), key=lambda i: (
                float(windows[i]["aggregate"].get("stationary_ratio") or 0),
                float(windows[i]["aggregate"].get("mean_box_occupancy") or 0),
            ))
            if not 0 < incident_index < len(windows) - 1:
                continue  # 事件点须有上游与下游两个观测点。
            incident = windows[incident_index]
            roles = (
                ["upstream"] * incident_index + ["incident"]
                + ["downstream"] * (len(windows) - incident_index - 1)
            )
            flow_measurements = {
                "upstream": windows[0]["flow_estimate"],
                "incident": incident["flow_estimate"],
                "downstream": windows[-1]["flow_estimate"],
            }
            capture_minute = int(max(row[2] for row in ordered) // 60)
            identity = json.dumps({
                "cameras": [camera["camera_id"] for camera in cameras],
                "capture_minute": capture_minute,
                "flow_version": "flow-v2",
                "calibrations": {camera["camera_id"]: calibrations.get(camera["camera_id"], {})
                                 for camera in cameras},
            }, sort_keys=True, ensure_ascii=False)
            event_id = "group_" + hashlib.sha256(identity.encode("utf-8")).hexdigest()[:16]
            events.append({
                "schema_version": "traffic-observation-group-v1", "case_id": event_id,
                "flow_schema_version": "flow-v2", "capture_minute_epoch": capture_minute,
                "generated_at": datetime.fromtimestamp(max(row[2] for row in ordered)).strftime("%Y-%m-%d %H:%M:%S"),
                "carriageway": carriageway, "travel_direction": direction,
                "camera": incident["camera"], "camera_folder": incident["camera_folder"],
                "output_directory": str(ordered[incident_index][0].parent),
                "source_images": incident["source_images"],
                "frame_metrics": incident["frame_metrics"],
                "aggregate": incident["aggregate"],
                "capture_span_s": incident["capture_span_s"],
                "flow_prediction": windows[0]["flow_estimate"],
                "flow_measurements": flow_measurements,
                "spatial_observations": [
                    {"role": role, **window}
                    for role, window in zip(roles, windows)
                ],
            })
            break
    return events


def load_active_channels(root: Path) -> dict[tuple[str, str], set[str]]:
    capture_path = root / "截图工具" / "autoscreenshot_pro_config.json"
    if not capture_path.is_file():
        return {}
    capture = json.loads(capture_path.read_text(encoding="utf-8-sig"))
    folders = {
        PureWindowsPath(region["dir"]).name.casefold()
        for region in capture.get("regions", []) if region.get("enabled") and region.get("dir")
    }
    if not folders:
        return {}
    registry = json.loads((root / "camera_channels.json").read_text(encoding="utf-8-sig"))
    active = {}
    for channel in registry["channels"]:
        folder = channel["folder"].casefold()
        if folder in folders:
            key = (channel["camera_side"], channel["travel_direction"])
            active.setdefault(key, set()).add(folder)
    if set().union(*active.values()) != folders:
        raise ValueError("启用的截图区域包含未登记的球机目录")
    return active


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--max-skew-s", type=int, default=6)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    calibration_path = root / "flow_calibration.json"
    calibrations = json.loads(calibration_path.read_text(encoding="utf-8")) if calibration_path.is_file() else {}
    records = []
    for path in args.output_dir.rglob("*_交通状态.json"):
        try:
            records.append((path, json.loads(path.read_text(encoding="utf-8-sig"))))
        except (OSError, ValueError):
            continue
    for event in group_observations(records, args.max_skew_s, calibrations, load_active_channels(root)):
        target = Path(event.pop("output_directory"))
        path = target / (event["case_id"] + "_交通状态.json")
        if not path.exists():
            path.write_text(json.dumps(event, ensure_ascii=False, indent=2), encoding="utf-8")
            print(path)


if __name__ == "__main__":
    main()
