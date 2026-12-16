#!/usr/bin/env python3
"""TRIP 高速公路车辆密度/拥堵观测守护。

每个球机按时间读取连续三帧，使用 COCO 预训练 YOLO11n 检测车辆，再输出：
1. 最新一帧车辆标注图；2. 可供工作电脑 Qwen3.5-VL 与 SUMO 使用的交通状态 JSON。

本程序不把单个车辆框解释为事故，也不直接下结论说发生车祸。
"""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple


IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp"}
CAPTURE_TIMEZONE = timezone(timedelta(hours=8))
SCREENSHOT_STAMP = re.compile(r"^.+_([0-9]{8}_[0-9]{6}_[0-9]{3})$")
TEST_FRAME_STAMP = re.compile(
    r"^TRIPTEST_(?:FLOWV[12]_)?([0-9]{8}_[0-9]{6})_[0-9a-f]{6}_frame_(0[1-9]|1[0-2])$"
)


def log(message: str) -> None:
    print("[{0}] {1}".format(time.strftime("%Y-%m-%d %H:%M:%S"), message), flush=True)


def read_json(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError("JSON根节点必须是对象")
    return value


def write_json_atomic(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def load_config(path: Path) -> dict:
    cfg = read_json(path)
    cfg.setdefault("triplet_size", 3)
    # Work PC now captures one image every five seconds. Accept small timer
    # jitter regardless of an older deployed config's burst gap.
    cfg["burst_gap_sec"] = 7.0
    cfg.setdefault("min_age_sec", 2.0)
    cfg.setdefault("interval_sec", 10.0)
    cfg.setdefault("conf", 0.25)
    cfg.setdefault("iou", 0.45)
    cfg.setdefault("imgsz", 640)
    cfg.setdefault("device", "cpu")
    cfg.setdefault("classes", ["car", "motorcycle", "bus", "truck"])
    cfg.setdefault("stationary_displacement", 0.018)
    cfg.setdefault("medium_count", 8.0)
    cfg.setdefault("heavy_count", 16.0)
    cfg.setdefault("medium_occupancy", 0.08)
    cfg.setdefault("heavy_occupancy", 0.16)
    cfg.setdefault("medium_stationary_ratio", 0.45)
    cfg.setdefault("heavy_stationary_ratio", 0.65)
    cfg.setdefault("require_registered_camera", True)
    for field in ("weights", "inboxes", "outbox", "state_file", "cameras"):
        if field not in cfg:
            raise ValueError("config.json缺少字段: {0}".format(field))
    if int(cfg["triplet_size"]) != 3:
        raise ValueError("当前时序拥堵算法要求triplet_size=3")
    return cfg


def signature(paths: Sequence[Path]) -> str:
    parts = []
    for path in paths:
        stat = path.stat()
        parts.append("{0}|{1}|{2}".format(path.resolve(), stat.st_size, stat.st_mtime_ns))
    return "||".join(parts)


def completed_frame_ids(triplet_keys: Iterable[str]) -> set:
    # Existing state stores absolute path, size and receiver mtime per frame.
    # A retransmission can change mtime without changing the captured frame.
    return {record.rsplit("|", 1)[0]
            for triplet in triplet_keys for record in triplet.split("||")}


def load_state(path: Path) -> dict:
    if not path.is_file():
        return {"processed_triplets": {}}
    try:
        state = read_json(path)
    except Exception as exc:
        log("[警告] 状态文件损坏，将重新建立: {0}".format(exc))
        return {"processed_triplets": {}}
    state.setdefault("processed_triplets", {})
    return state


def save_state(path: Path, state: dict) -> None:
    items = state.get("processed_triplets", {})
    if len(items) > 5000:
        newest = sorted(items.items(), key=lambda item: item[1], reverse=True)[:3000]
        state["processed_triplets"] = dict(newest)
    write_json_atomic(path, state)


def capture_time(path: Path, modified_time: Optional[float] = None) -> float:
    """从已知截图命名还原拍摄时间，兼容没有时间戳的旧文件。"""
    test_frame = TEST_FRAME_STAMP.fullmatch(path.stem)
    screenshot = SCREENSHOT_STAMP.fullmatch(path.stem) if path.suffix.lower() == ".jpg" else None
    try:
        if test_frame:
            batch_start = datetime.strptime(test_frame[1], "%Y%m%d_%H%M%S").replace(tzinfo=CAPTURE_TIMEZONE)
            frame_offset = -60 + (int(test_frame[2]) - 1) * 5
            return batch_start.timestamp() + frame_offset
        if screenshot:
            return datetime.strptime(screenshot[1], "%Y%m%d_%H%M%S_%f").replace(
                tzinfo=CAPTURE_TIMEZONE
            ).timestamp()
    except ValueError:
        pass
    return path.stat().st_mtime if modified_time is None else modified_time


def stable_images(folder: Path, minimum_age: float) -> List[Path]:
    now = time.time()
    result = []
    for path in folder.iterdir():
        if not path.is_file() or path.suffix.lower() not in IMAGE_SUFFIXES:
            continue
        try:
            stat = path.stat()
            # On Linux, ctime tracks changes at the receiver even when SFTP preserves mtime.
            if stat.st_size > 0 and now - stat.st_ctime >= minimum_age:
                result.append((capture_time(path, stat.st_mtime), path))
        except OSError:
            continue
    result.sort(key=lambda item: (item[0], item[1].name.lower()))
    return [path for _, path in result]


def make_triplets(paths: Sequence[Path], burst_gap: float, completed: Optional[set] = None) -> List[List[Path]]:
    """按相邻拍摄间隔聚类；每个三连拍只进入一个任务。"""
    clusters: List[List[Path]] = []
    current: List[Path] = []
    previous_time: Optional[float] = None
    for path in paths:
        if completed:
            try:
                frame_id = signature((path,)).rsplit("|", 1)[0]
            except FileNotFoundError:
                # Cleanup removed an image from this snapshot; never join across the hole.
                frame_id = None
            if frame_id is None or frame_id in completed:
                if current:
                    clusters.append(current)
                current = []
                previous_time = None
                continue
        try:
            stamp = capture_time(path)
        except FileNotFoundError:
            if current:
                clusters.append(current)
            current = []
            previous_time = None
            continue
        if previous_time is None or stamp - previous_time <= burst_gap:
            current.append(path)
        else:
            if current:
                clusters.append(current)
            current = [path]
        previous_time = stamp
    if current:
        clusters.append(current)
    triplets = []
    for cluster in clusters:
        for start in range(0, len(cluster) - 2, 3):
            group = cluster[start:start + 3]
            if len(group) == 3:
                triplets.append(group)
    return triplets


def names_dict(names) -> Dict[int, str]:
    if isinstance(names, dict):
        return {int(key): str(value) for key, value in names.items()}
    return {index: str(value) for index, value in enumerate(names)}


def vehicle_class_ids(model, wanted: Iterable[str]) -> Tuple[List[int], Dict[int, str]]:
    names = names_dict(model.names)
    wanted_set = {str(item).strip().lower() for item in wanted}
    ids = [class_id for class_id, name in names.items() if name.lower() in wanted_set]
    if not ids:
        raise ValueError("权重中找不到车辆类别；模型类别={0}".format(names))
    return ids, names


def result_metrics(result, names: Dict[int, str]) -> dict:
    boxes = result.boxes
    height, width = result.orig_shape
    image_area = max(1.0, float(width * height))
    detections = []
    class_counts: Dict[str, int] = {}
    confidences = []
    summed_area = 0.0
    if boxes is not None and len(boxes):
        xyxy = boxes.xyxy.cpu().tolist()
        classes = boxes.cls.cpu().tolist()
        scores = boxes.conf.cpu().tolist()
        for coords, class_value, score in zip(xyxy, classes, scores):
            x1, y1, x2, y2 = [float(item) for item in coords]
            class_id = int(class_value)
            class_name = names.get(class_id, str(class_id))
            area = max(0.0, x2 - x1) * max(0.0, y2 - y1)
            summed_area += area
            confidences.append(float(score))
            class_counts[class_name] = class_counts.get(class_name, 0) + 1
            detections.append({
                "class_id": class_id,
                "class_name": class_name,
                "confidence": round(float(score), 4),
                "bbox_xyxy": [round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)],
                "center_normalized": [round(((x1 + x2) / 2) / width, 6), round(((y1 + y2) / 2) / height, 6)],
            })
    return {
        "vehicle_count": len(detections),
        "class_counts": class_counts,
        "box_occupancy": round(min(1.0, summed_area / image_area), 6),
        "mean_detection_confidence": round(statistics.mean(confidences), 4) if confidences else 0.0,
        "detections": detections,
    }


def match_displacements(first: dict, second: dict) -> List[float]:
    candidates = []
    for left_index, left in enumerate(first["detections"]):
        for right_index, right in enumerate(second["detections"]):
            if left["class_name"] != right["class_name"]:
                continue
            dx = left["center_normalized"][0] - right["center_normalized"][0]
            dy = left["center_normalized"][1] - right["center_normalized"][1]
            distance = math.sqrt(dx * dx + dy * dy)
            if distance <= 0.30:
                candidates.append((distance, left_index, right_index))
    used_left = set()
    used_right = set()
    result = []
    for distance, left_index, right_index in sorted(candidates):
        if left_index in used_left or right_index in used_right:
            continue
        used_left.add(left_index)
        used_right.add(right_index)
        result.append(distance)
    return result


def aggregate_metrics(frames: Sequence[dict], cfg: dict) -> dict:
    counts = [float(item["vehicle_count"]) for item in frames]
    occupancies = [float(item["box_occupancy"]) for item in frames]
    confidences = [float(item["mean_detection_confidence"]) for item in frames if item["vehicle_count"]]
    displacements = []
    for first, second in zip(frames, frames[1:]):
        displacements.extend(match_displacements(first, second))
    stationary_threshold = float(cfg["stationary_displacement"])
    stationary_ratio = (
        sum(value <= stationary_threshold for value in displacements) / float(len(displacements))
        if displacements else 0.0
    )
    mean_count = statistics.mean(counts)
    mean_occupancy = statistics.mean(occupancies)
    median_displacement = statistics.median(displacements) if displacements else None
    if (mean_count >= float(cfg["heavy_count"]) and
            mean_occupancy >= float(cfg["heavy_occupancy"]) and
            stationary_ratio >= float(cfg["heavy_stationary_ratio"])):
        level = "heavy"
    elif (mean_count >= float(cfg["medium_count"]) and
          (mean_occupancy >= float(cfg["medium_occupancy"]) or
           stationary_ratio >= float(cfg["medium_stationary_ratio"]))):
        level = "medium"
    else:
        level = "light"
    return {
        "mean_vehicle_count": round(mean_count, 3),
        "max_vehicle_count": int(max(counts) if counts else 0),
        "mean_box_occupancy": round(mean_occupancy, 6),
        "median_center_displacement": round(median_displacement, 6) if median_displacement is not None else None,
        "matched_vehicle_pairs": len(displacements),
        "stationary_ratio": round(stationary_ratio, 6),
        "mean_detection_confidence": round(statistics.mean(confidences), 4) if confidences else 0.0,
        "heuristic_level": level,
        "method_note": "拥堵等级是车辆数量、框占有率和三帧位移的启发式初判；三张静态图不能测出真实到达流量。",
    }


def process_triplet(model, paths: Sequence[Path], folder_name: str, camera: dict, cfg: dict,
                    outbox: Path, class_ids: Sequence[int], names: Dict[int, str]) -> Path:
    results = model.predict(
        source=[str(path) for path in paths],
        conf=float(cfg["conf"]), iou=float(cfg["iou"]), imgsz=int(cfg["imgsz"]),
        device=str(cfg["device"]), classes=list(class_ids), verbose=False, save=False,
    )
    if len(results) != 3:
        raise RuntimeError("YOLO返回帧数不正确: {0}".format(len(results)))
    frame_metrics = []
    for path, result in zip(paths, results):
        metrics = result_metrics(result, names)
        metrics["file_name"] = path.name
        metrics["captured_at_epoch"] = capture_time(path)
        frame_metrics.append(metrics)
    aggregate = aggregate_metrics(frame_metrics, cfg)
    newest = paths[-1]
    output_dir = outbox / folder_name
    output_dir.mkdir(parents=True, exist_ok=True)
    annotated_path = output_dir / (newest.stem + "_YOLO车辆标注.jpg")
    results[-1].save(filename=str(annotated_path))
    case_id = "{0}_{1}".format(camera.get("camera_id", folder_name), newest.stem)
    output = output_dir / (newest.stem + "_交通状态.json")
    payload = {
        "schema_version": "traffic-observation-v1",
        "case_id": case_id,
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "pipeline_mode": "congestion",
        "camera_folder": folder_name,
        "camera": camera,
        "source_images": [
            {"file_name": path.name, "camera_folder": folder_name, "sequence": index + 1}
            for index, path in enumerate(paths)
        ],
        "annotated_image": annotated_path.name,
        "detector": {
            "weights": Path(str(cfg["weights"])).name,
            "vehicle_classes": [names[item] for item in class_ids],
            "conf": float(cfg["conf"]), "iou": float(cfg["iou"]), "imgsz": int(cfg["imgsz"]),
        },
        "capture_span_s": round(frame_metrics[-1]["captured_at_epoch"] - frame_metrics[0]["captured_at_epoch"], 3),
        "frame_metrics": frame_metrics,
        "aggregate": aggregate,
    }
    write_json_atomic(output, payload)
    return output


def run_once(model, cfg: dict, state: dict, class_ids: Sequence[int], names: Dict[int, str]) -> Tuple[int, int]:
    outbox = Path(cfg["outbox"])
    outbox.mkdir(parents=True, exist_ok=True)
    cameras = cfg["cameras"]
    completed = completed_frame_ids(state["processed_triplets"])
    processed = failed = 0
    for inbox_value in cfg["inboxes"]:
        inbox = Path(inbox_value)
        if not inbox.is_dir():
            continue
        for folder in sorted(path for path in inbox.iterdir() if path.is_dir()):
            camera = cameras.get(folder.name)
            if camera is None:
                if cfg["require_registered_camera"]:
                    continue
                camera = {"camera_id": folder.name, "stake": None, "road": "G25长深高速",
                          "carriageway": None, "travel_direction": None}
            images = stable_images(folder, float(cfg["min_age_sec"]))
            pending = make_triplets(images, float(cfg["burst_gap_sec"]), completed)
            log("[诊断][{0}] 图片={1} 待处理三帧组={2}".format(folder.name, len(images), len(pending)))
            for group in pending:
                try:
                    key = signature(group)
                    output = process_triplet(model, group, folder.name, camera, cfg, outbox, class_ids, names)
                    state["processed_triplets"][key] = time.time()
                    completed.update(completed_frame_ids((key,)))
                    processed += 1
                    log("[交通观测完成][{0}] {1} -> {2}".format(folder.name, group[-1].name, output.name))
                except Exception as exc:
                    failed += 1
                    log("[交通观测失败][{0}] {1}: {2}".format(folder.name, group[-1].name, exc))
    return processed, failed


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="连续三帧车辆检测与拥堵观测守护")
    parser.add_argument("--config", default=str(Path(__file__).with_name("config.json")))
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args(argv)
    cfg = load_config(Path(args.config))
    try:
        from ultralytics import YOLO
    except Exception as exc:
        log("[致命] 无法导入ultralytics: {0}".format(exc))
        return 2
    weights = Path(cfg["weights"])
    if not weights.is_file():
        log("[致命] 找不到车辆权重: {0}".format(weights))
        return 2
    log("加载车辆模型: {0}".format(weights))
    model = YOLO(str(weights))
    class_ids, names = vehicle_class_ids(model, cfg["classes"])
    log("车辆类别: {0}".format({item: names[item] for item in class_ids}))
    state_path = Path(cfg["state_file"])
    state = load_state(state_path)
    log("拥堵观测守护启动: inboxes={0} outbox={1} state已有{2}组".format(
        cfg["inboxes"], cfg["outbox"], len(state["processed_triplets"])))
    while True:
        processed, failed = run_once(model, cfg, state, class_ids, names)
        save_state(state_path, state)
        log("本轮汇总: 三帧组完成{0} 失败{1} state={2}组".format(
            processed, failed, len(state["processed_triplets"])))
        if args.once:
            return 0 if failed == 0 else 1
        time.sleep(max(1.0, float(cfg["interval_sec"])))


if __name__ == "__main__":
    raise SystemExit(main())
