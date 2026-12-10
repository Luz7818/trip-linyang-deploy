"""Estimate one-minute section flow only from calibrated, matchable detections."""
from __future__ import annotations

import math


def _center(detection: dict, axis: str) -> float:
    return float(detection["center_normalized"][0 if axis == "x" else 1])


def estimate_crossing_flow(frames: list[dict], calibration: dict) -> dict:
    """Return a flow estimate with explicit quality gates, or an unknown status.

    A line, image motion direction, and fixed camera must be calibrated outside
    the detector. Counts in one frame alone are never treated as flow.
    """
    unknown = lambda reason: {"status": "unknown", "reason": reason}
    if len(frames) != 12:
        return unknown("需要同一球机连续12帧")
    axis = calibration.get("axis")
    sign = calibration.get("motion_sign")
    line = calibration.get("count_line_normalized")
    if axis not in {"x", "y"} or sign not in {-1, 1} or not isinstance(line, (int, float)) or not 0.1 < line < 0.9:
        return unknown("缺少固定球机的计数线与行车图像方向标定")
    timestamps = [float(frame.get("captured_at_epoch") or 0) for frame in frames]
    span = timestamps[-1] - timestamps[0]
    if not 50 <= span <= 65 or any(not 3 <= b - a <= 7 for a, b in zip(timestamps, timestamps[1:])):
        return unknown("帧间隔或一分钟观测窗不符合要求")
    if any("detections" not in frame for frame in frames):
        return unknown("YOLO逐车检测框缺失")
    max_distance = float(calibration.get("max_match_distance", 0.05))
    minimum_quality = float(calibration.get("min_match_fraction", 0.65))
    min_crossing_displacement = float(calibration.get("min_crossing_displacement", 0.01))
    if not 0.01 <= max_distance <= 0.2 or not 0.5 <= minimum_quality <= 1.0 or not 0.005 <= min_crossing_displacement <= max_distance:
        return unknown("计数线匹配参数超出允许范围")
    crossings = 0
    match_fractions = []
    for previous, current in zip(frames, frames[1:]):
        left, right = previous["detections"], current["detections"]
        possibilities = []
        for i, a in enumerate(left):
            ax, ay = map(float, a["center_normalized"])
            for j, b in enumerate(right):
                if a.get("class_name") != b.get("class_name"):
                    continue
                bx, by = map(float, b["center_normalized"])
                distance = math.hypot(ax - bx, ay - by)
                if distance <= max_distance:
                    possibilities.append((distance, i, j))
        used_left, used_right = set(), set()
        for _, i, j in sorted(possibilities):
            if i in used_left or j in used_right:
                continue
            used_left.add(i); used_right.add(j)
            a = _center(left[i], axis) * sign
            b = _center(right[j], axis) * sign
            if a < float(line) * sign <= b and b - a >= min_crossing_displacement:
                crossings += 1
        denominator = max(1, min(len(left), len(right)))
        match_fractions.append(len(used_left) / denominator)
    quality = sum(match_fractions) / len(match_fractions)
    if quality < minimum_quality:
        return {"status": "unknown", "reason": "相邻帧车辆匹配率不足，5秒采样可能漏过快车",
                "match_fraction": round(quality, 3)}
    if crossings < 10:
        return {"status": "unknown", "reason": "一分钟内有效跨线车辆少于10辆，外推每小时流量不稳定",
                "crossings": crossings, "match_fraction": round(quality, 3)}
    # 55-second span is the interval between first and last samples. The result
    # is a short-window equivalent hourly rate, not an observed full-hour count.
    return {"status": "estimated", "method": "calibrated_line_crossings_v1",
            "crossings": crossings, "observation_span_s": round(span, 3),
            "flow_veh_per_hour_per_direction": round(crossings * 3600 / span, 1),
            "forecast_horizon_s": 180,
            "forecast_method": "recent_flow_persistence",
            "match_fraction": round(quality, 3), "axis": axis,
            "motion_sign": sign, "count_line_normalized": float(line),
            "min_crossing_displacement": min_crossing_displacement}
