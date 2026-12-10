"""双向长深高速球机桩号与 SUMO 位置的里程标定。"""

from __future__ import annotations

import argparse
import json
import math
import re
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STAKE_RE = re.compile(r"^[Kk]\s*(\d+)\s*\+\s*(\d+(?:\.\d+)?)$")


def parse_stake(value: str) -> float:
    match = STAKE_RE.match(str(value).strip())
    if not match:
        raise ValueError(f"桩号格式非法: {value!r}")
    metres = float(match.group(2))
    if not 0 <= metres < 1000:
        raise ValueError(f"桩号米数必须在[0,1000)内: {value!r}")
    return int(match.group(1)) * 1000.0 + metres


def format_stake(value_m: float) -> str:
    rounded = round(value_m, 1)
    km = int(math.floor(rounded / 1000.0))
    metres = rounded - km * 1000
    return f"K{km}+{int(round(metres)):03d}" if abs(metres - round(metres)) < 0.05 else f"K{km}+{metres:05.1f}"


def _shape_offset_and_distance(shape, point):
    best_offset, best_distance, traversed = 0.0, float("inf"), 0.0
    px, py = point
    for (x1, y1), (x2, y2) in zip(shape, shape[1:]):
        dx, dy = x2 - x1, y2 - y1
        length2 = dx * dx + dy * dy
        if length2 <= 1e-12:
            continue
        length = math.sqrt(length2)
        t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / length2))
        distance = math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
        if distance < best_distance:
            best_offset, best_distance = traversed + t * length, distance
        traversed += length
    return best_offset, best_distance


def _shape_point(shape, offset):
    remain = max(0.0, offset)
    for (x1, y1), (x2, y2) in zip(shape, shape[1:]):
        length = math.hypot(x2 - x1, y2 - y1)
        if length <= 1e-12:
            continue
        if remain <= length:
            ratio = remain / length
            return round(x1 + ratio * (x2 - x1), 2), round(y1 + ratio * (y2 - y1), 2)
        remain -= length
    return tuple(round(value, 2) for value in shape[-1])


class Corridor:
    def __init__(self, net_file: Path, corridor_id: str, cfg: dict):
        self.id, self.cfg = corridor_id, cfg
        self.carriageway, self.travel_direction = cfg["carriageway"], cfg["travel_direction"]
        root = ET.parse(net_file).getroot()
        by_id = {}
        for edge in root.findall("edge"):
            if edge.get("function") == "internal":
                continue
            lanes = edge.findall("lane")
            if lanes:
                by_id[edge.get("id")] = {
                    "length": float(lanes[0].get("length")), "speed": float(lanes[0].get("speed")),
                    "lane_ids": [lane.get("id") for lane in lanes],
                    "shape": [tuple(map(float, item.split(","))) for item in lanes[0].get("shape").split()],
                }
        self.edges, cumulative = [], 0.0
        for edge_id in cfg["corridor_edges"]:
            if edge_id not in by_id:
                raise KeyError(f"{corridor_id}: edge {edge_id} 不在路网中")
            item = dict(by_id[edge_id], id=edge_id, cum_start=cumulative)
            cumulative += item["length"]
            item["cum_end"] = cumulative
            self.edges.append(item)
        self.total_length = cumulative
        self._edge_by_id = {edge["id"]: edge for edge in self.edges}
        self._calibrate()

    def _project_control_point(self, point):
        edge = self._edge_by_id[point["expected_edge"]]
        offset, distance = _shape_offset_and_distance(edge["shape"], tuple(point["network_xy"]))
        if distance > float(point.get("max_snap_distance_m", 30)):
            raise ValueError(f"{self.id} {point['stake']} 离道路 {distance:.2f}m，超过阈值")
        return {**point, "stake_abs": parse_stake(point["stake"]),
                "edge_offset": min(offset, edge["length"]),
                "cum": edge["cum_start"] + min(offset, edge["length"]), "snap_distance": distance}

    def _calibrate(self):
        points = [self._project_control_point(point) for point in self.cfg["control_points"]]
        self.control_points = points
        if not points:
            raise ValueError(f"{self.id} 至少需要一个桩号控制点")
        first = points[0]
        configured_scale = self.cfg.get("net_metres_per_stake_metre")
        if len(points) == 1:
            if configured_scale is None:
                raise ValueError(f"{self.id} 单点标定时必须配置 net_metres_per_stake_metre")
            self.net_metres_per_stake_metre = float(configured_scale)
        elif len(points) == 2:
            second = points[1]
            if first["stake_abs"] == second["stake_abs"]:
                raise ValueError(f"{self.id} 的两个控制点桩号不能相同")
            measured = (second["cum"] - first["cum"]) / (second["stake_abs"] - first["stake_abs"])
            self.net_metres_per_stake_metre = float(configured_scale) if configured_scale is not None else measured
        else:
            raise ValueError(f"{self.id} 当前仅支持一个或两个控制点")
        if abs(self.net_metres_per_stake_metre) < 1e-9:
            raise ValueError(f"{self.id} 标定比例为0")
        self.anchor_abs, self.anchor_cum = first["stake_abs"], first["cum"]
        self.direction = 1 if self.net_metres_per_stake_metre > 0 else -1

    @property
    def stake_bounds(self):
        values = (self.cum_to_stake(0), self.cum_to_stake(self.total_length))
        return min(values), max(values)

    def cum_to_stake(self, cumulative_m):
        return self.anchor_abs + (cumulative_m - self.anchor_cum) / self.net_metres_per_stake_metre

    def stake_to_cum(self, stake):
        absolute = parse_stake(stake)
        cumulative = self.anchor_cum + (absolute - self.anchor_abs) * self.net_metres_per_stake_metre
        if not -1e-6 <= cumulative <= self.total_length + 1e-6:
            low, high = self.stake_bounds
            raise ValueError(f"桩号 {stake} 超出 {self.carriageway}{self.travel_direction} 范围 [{format_stake(low)}, {format_stake(high)}]")
        return min(max(cumulative, 0.0), self.total_length)

    def cum_to_pos(self, cumulative_m):
        for edge in self.edges:
            if cumulative_m <= edge["cum_end"] + 1e-9:
                offset = max(0.0, cumulative_m - edge["cum_start"])
                return {"edge": edge["id"], "offset": round(offset, 1), "lanes": edge["lane_ids"],
                        "xy": _shape_point(edge["shape"], offset)}
        raise ValueError("走廊里程越界")

    def stake_to_pos(self, stake):
        return self.cum_to_pos(self.stake_to_cum(stake))

    def interval_to_segments(self, stake_a, stake_b):
        if parse_stake(stake_b) <= parse_stake(stake_a):
            raise ValueError("from_stake 必须小于 to_stake")
        route_start, route_end = sorted((self.stake_to_cum(stake_a), self.stake_to_cum(stake_b)))
        result = []
        for edge in self.edges:
            start, end = max(route_start, edge["cum_start"]), min(route_end, edge["cum_end"])
            if end - start > 1e-6:
                result.append({"edge": edge["id"], "from_pos_m": round(start - edge["cum_start"], 3),
                               "to_pos_m": round(end - edge["cum_start"], 3), "lanes": edge["lane_ids"],
                               "route_cum_start_m": round(start, 3), "route_cum_end_m": round(end, 3)})
        return result

    def table(self):
        return [{"edge": edge["id"], "长度m": round(edge["length"], 1),
                 "行车方向入口桩号": format_stake(self.cum_to_stake(edge["cum_start"])),
                 "行车方向出口桩号": format_stake(self.cum_to_stake(edge["cum_end"])),
                 "lane_ids": edge["lane_ids"]} for edge in self.edges]


def load_all():
    cfg = json.loads((ROOT / "stake_config.json").read_text(encoding="utf-8"))
    net_file = (ROOT / cfg["net_file"]).resolve()
    corridors = {key: Corridor(net_file, key, value) for key, value in cfg["corridors"].items()}
    return corridors, cfg


def load(corridor_id="hangzhou_side_nanjing_bound"):
    corridors, cfg = load_all()
    return corridors[corridor_id], cfg


def build_table(corridors, cfg):
    cameras = []
    for camera in cfg["cameras"]:
        corridor = corridors[camera["corridor_id"]]
        pos = corridor.stake_to_pos(camera["stake"])
        cameras.append({**camera, "road": cfg["road"], "edge": pos["edge"],
                        "edge内偏移m": pos["offset"], "poi_xy": list(pos["xy"])})
    corridor_tables = {}
    for corridor_id, corridor in corridors.items():
        low, high = corridor.stake_bounds
        corridor_tables[corridor_id] = {
            "carriageway": corridor.carriageway, "travel_direction": corridor.travel_direction,
            "桩号范围": [format_stake(low), format_stake(high)], "走廊总长m": round(corridor.total_length, 1),
            "SUMO米每桩号米": round(abs(corridor.net_metres_per_stake_metre), 6),
            "控制点": [{"stake": p["stake"], "edge": p["expected_edge"],
                        "edge内偏移m": round(p["edge_offset"], 3), "离车道中心m": round(p["snap_distance"], 3)}
                       for p in corridor.control_points], "edge对照表": corridor.table()}
    return {"schema_version": cfg["schema_version"], "road": cfg["road"],
            "coordinate_calibration": cfg["coordinate_calibration"],
            "corridors": corridor_tables, "球机点位": cameras}


def write_pois(table, path):
    root = ET.Element("additional")
    for camera in table["球机点位"]:
        x, y = camera["poi_xy"]
        ET.SubElement(root, "poi", {"id": camera["camera_id"],
            "type": f"camera|{camera['stake']}|{camera['carriageway']}|{camera['travel_direction']}",
            "color": "255,140,0", "layer": "105", "x": str(x), "y": str(y), "width": "14", "height": "14"})
    tree = ET.ElementTree(root)
    ET.indent(tree, space="    ")
    tree.write(path, encoding="utf-8", xml_declaration=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description="双向球机桩号与SUMO位置换算")
    parser.add_argument("--corridor", choices=("hangzhou_side_nanjing_bound", "nanjing_side_hangzhou_bound"),
                        default="hangzhou_side_nanjing_bound")
    parser.add_argument("--check")
    parser.add_argument("--interval", nargs=2, metavar=("FROM", "TO"))
    args = parser.parse_args(argv)
    corridors, cfg = load_all()
    corridor = corridors[args.corridor]
    if args.check:
        pos = corridor.stake_to_pos(args.check)
        print(f"{corridor.carriageway}{corridor.travel_direction} {args.check} -> {pos['edge']} +{pos['offset']}m, xy={pos['xy']}")
        return 0
    if args.interval:
        for segment in corridor.interval_to_segments(*args.interval):
            print(json.dumps(segment, ensure_ascii=False))
        return 0
    table = build_table(corridors, cfg)
    output = ROOT / "stake_table.json"
    output.write_text(json.dumps(table, ensure_ascii=False, indent=2), encoding="utf-8")
    write_pois(table, (ROOT / cfg["additional_file"]).resolve())
    for corridor_id, item in table["corridors"].items():
        print(f"{corridor_id}: {item['桩号范围'][0]}~{item['桩号范围'][1]}, 比例={item['SUMO米每桩号米']}")
    for camera in table["球机点位"]:
        print(f"{camera['camera_id']}: {camera['edge']} +{camera['edge内偏移m']}m")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
