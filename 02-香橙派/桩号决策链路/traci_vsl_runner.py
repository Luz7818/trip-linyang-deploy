"""TraCI 桩号限速执行器。

严格消费 stake-control-v1 JSON。区间被换算为 edge 内精确位置，并按车辆当前位置
施加/撤销 maxSpeed，避免 SUMO 的 lane.setMaxSpeed 把只覆盖半条 edge 的区间扩大。
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

import traci

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from stake_mapper import Corridor, load_all, parse_stake  # noqa: E402

ALLOWED_SPEEDS = (13.9, 16.7, 19.4, 22.2, 25.0, 27.8, 30.6, 33.33)
MAX_DELTA = 5.6
CONTROL_INTERVAL = 180


def write_json_atomic(path: Path, payload: dict) -> None:
    """写完整后再改名，避免 WinSCP/监听器读到半个 JSON。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def _speed_is_allowed(value) -> bool:
    try:
        return any(abs(float(value) - allowed) < 1e-6 for allowed in ALLOWED_SPEEDS)
    except (TypeError, ValueError):
        return False


def validate_decision(decision: dict, corridor: Corridor, cfg: dict) -> list[str]:
    errors: list[str] = []
    if decision.get("schema_version") != "stake-control-v1":
        errors.append("schema_version 必须为 stake-control-v1")
    camera = decision.get("camera") or {}
    expected = next((c for c in cfg["cameras"] if c["camera_id"] == camera.get("camera_id")), None)
    if expected is None:
        errors.append(f"camera_id 未登记: {camera.get('camera_id')!r}")
    else:
        for field in ("stake", "road", "carriageway", "travel_direction"):
            registered = cfg["road"] if field == "road" else expected.get(field)
            if camera.get(field) != registered:
                errors.append(f"camera.{field} 与登记值不一致")
    plan = decision.get("control_plan") or {}
    if plan.get("control_interval_s") != CONTROL_INTERVAL:
        errors.append(f"control_interval_s 必须为 {CONTROL_INTERVAL}")
    actions = plan.get("actions")
    if not isinstance(actions, list):
        return errors + ["control_plan.actions 必须是数组"]
    has_incident = bool((decision.get("scene_assessment") or {}).get("has_incident"))
    incident_stake = (decision.get("scene_assessment") or {}).get("incident_stake")
    incident_cum = None
    if has_incident:
        try:
            if incident_stake != camera.get("stake"):
                raise ValueError("必须等于登记球机桩号")
            incident_cum = corridor.stake_to_cum(incident_stake)
        except (TypeError, ValueError) as exc:
            errors.append(f"incident_stake 非法: {exc}")
    if has_incident and not actions:
        errors.append("有事件时 actions 不得为空")
    if not has_incident and actions:
        errors.append("无事件时 actions 必须为空，表示维持当前限速")

    normalized = []
    for index, action in enumerate(actions):
        if not isinstance(action, dict):
            errors.append(f"action[{index}] 必须是对象")
            continue
        try:
            low = parse_stake(action["from_stake"])
            high = parse_stake(action["to_stake"])
            if high <= low:
                raise ValueError("端点未按数值升序")
            segments = corridor.interval_to_segments(action["from_stake"], action["to_stake"])
        except (KeyError, ValueError) as exc:
            errors.append(f"action[{index}] 桩号非法: {exc}")
            continue
        speed = action.get("speed_mps")
        if not _speed_is_allowed(speed):
            errors.append(f"action[{index}] speed_mps={speed!r} 不在合法档位")
            continue
        speed = float(speed)
        controlled_edges = {segment["edge"] for segment in segments}
        current = min(edge["speed"] for edge in corridor.edges if edge["id"] in controlled_edges)
        if current - speed > MAX_DELTA + 1e-6:
            errors.append(f"action[{index}] 单周期降幅 {current - speed:.2f}m/s 超过 {MAX_DELTA}")
        route_start = min(segment["route_cum_start_m"] for segment in segments)
        route_end = max(segment["route_cum_end_m"] for segment in segments)
        if incident_cum is not None and route_end > incident_cum + 1e-6:
            errors.append(f"action[{index}] 位于拥堵点下游；限速区间必须在球机上游")
        normalized.append((route_start, route_end, speed, index))

    along_route = sorted(normalized)
    for previous, current in zip(along_route, along_route[1:]):
        if current[0] < previous[1] - 1e-6:
            errors.append(f"action[{current[3]}] 与 action[{previous[3]}] 区间重叠")
        if current[2] > previous[2] + 1e-6:
            errors.append(f"沿{corridor.travel_direction}行车方向限速必须非递增")
    return errors


def compile_segments(actions: list[dict], corridor: Corridor) -> dict[str, list[tuple[float, float, float]]]:
    by_edge: dict[str, list[tuple[float, float, float]]] = {}
    for action in actions:
        for segment in corridor.interval_to_segments(action["from_stake"], action["to_stake"]):
            by_edge.setdefault(segment["edge"], []).append(
                (segment["from_pos_m"], segment["to_pos_m"], float(action["speed_mps"]))
            )
    return by_edge


def speed_at(segments: dict[str, list[tuple[float, float, float]]], edge_id: str, position: float) -> float | None:
    for start, end, speed in segments.get(edge_id, []):
        if start - 1e-6 <= position < end + 1e-6:
            return speed
    return None


def run(
    decision: dict | None,
    corridor: Corridor,
    cfg: dict,
    gui: bool = False,
    end_time: int = 3600,
    feedback_output: Path | None = None,
    iteration: int = 1,
    source_decision: str | None = None,
) -> int:
    sumocfg = (ROOT / cfg["sumocfg_file"]).resolve()
    tripinfo = ROOT / "tripinfo.xml"
    command = ["sumo-gui" if gui else "sumo", "-c", str(sumocfg), "--end", str(end_time),
               "--tripinfo-output", str(tripinfo), "--time-to-teleport", "-1",
               "--no-warnings", "true", "--no-step-log", "true"]
    if gui:
        command.append("--start")
    label = "stake-vsl"
    traci.start(command, label=label)
    connection = traci.getConnection(label)
    segments: dict[str, list[tuple[float, float, float]]] = {}
    if decision is not None:
        errors = validate_decision(decision, corridor, cfg)
        if errors:
            connection.close()
            print("[拒绝执行] 决策JSON未通过硬校验:")
            for error in errors:
                print(f"  - {error}")
            return 2
        actions = decision["control_plan"]["actions"]
        segments = compile_segments(actions, corridor)
        print(f"[决策通过] {len(actions)}个桩号区间，覆盖{len(segments)}个edge；按edge内位置精确控制")
        for action in actions:
            print(f"  {action['from_stake']} ~ {action['to_stake']} -> {action['speed_mps']}m/s")
    else:
        print("[基线] 不施加限速")

    original_max: dict[str, float] = {}
    controlled: set[str] = set()
    controlled_ever: set[str] = set()
    previous_speed: dict[str, float] = {}
    hard_brakes = arrived_total = departed_total = 0
    try:
        while connection.simulation.getTime() < end_time:
            connection.simulationStep()
            arrived_total += connection.simulation.getArrivedNumber()
            departed_total += connection.simulation.getDepartedNumber()
            current_ids = set(connection.vehicle.getIDList())
            for vehicle_id in current_ids:
                original_max.setdefault(vehicle_id, connection.vehicle.getMaxSpeed(vehicle_id))
                target = speed_at(segments, connection.vehicle.getRoadID(vehicle_id), connection.vehicle.getLanePosition(vehicle_id))
                if target is not None:
                    connection.vehicle.setMaxSpeed(vehicle_id, min(original_max[vehicle_id], target))
                    controlled.add(vehicle_id)
                    controlled_ever.add(vehicle_id)
                elif vehicle_id in controlled:
                    connection.vehicle.setMaxSpeed(vehicle_id, original_max[vehicle_id])
                    controlled.discard(vehicle_id)
                speed = connection.vehicle.getSpeed(vehicle_id)
                if vehicle_id in previous_speed and previous_speed[vehicle_id] - speed > 6.5:
                    hard_brakes += 1
                previous_speed[vehicle_id] = speed
            departed_ids = set(original_max) - current_ids
            for vehicle_id in departed_ids:
                original_max.pop(vehicle_id, None)
                previous_speed.pop(vehicle_id, None)
                controlled.discard(vehicle_id)
    finally:
        running = len(connection.vehicle.getIDList())
        connection.close()

    durations = []
    if tripinfo.exists():
        durations = [float(item.get("duration")) for item in ET.parse(tripinfo).getroot().findall("tripinfo")]
    print("===== 仿真结果 =====")
    print(f"出发={departed_total} 到达={arrived_total} 仍在路网={running} 急减速事件={hard_brakes}")
    if durations:
        print(f"平均旅行时间={statistics.mean(durations):.1f}s 中位数={statistics.median(durations):.1f}s")
    if feedback_output is not None:
        arrived_ratio = round(arrived_total / departed_total, 4) if departed_total else None
        payload = {
            "schema_version": "sumo-feedback-v1",
            "iteration": iteration,
            "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "source_decision": source_decision,
            "camera": (decision or {}).get("camera"),
            "applied_control_plan": (decision or {}).get("control_plan"),
            "simulation": {
                "configured_end_s": end_time,
                "departed_vehicles": departed_total,
                "arrived_vehicles": arrived_total,
                "arrived_ratio": arrived_ratio,
                "vehicles_still_running": running,
                "controlled_vehicle_count": len(controlled_ever),
                "hard_brake_events": hard_brakes,
                "completed_trip_count": len(durations),
                "mean_travel_time_s": round(statistics.mean(durations), 3) if durations else None,
                "median_travel_time_s": round(statistics.median(durations), 3) if durations else None,
            },
            "revision_guidance": {
                "goal": "在不违反桩号、方向、限速档位及单周期降幅约束的前提下，降低急减速并改善通行效率。",
                "note": "这是仿真观测数据，不是控制指令；第二轮模型必须输出完整 stake-control-v1 决策。",
            },
        }
        write_json_atomic(feedback_output, payload)
        print(f"[反馈已写入] {feedback_output}")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="长深高速球机桩号 TraCI 限速执行器")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--decision", help="大模型输出的 stake-control-v1 JSON")
    group.add_argument("--baseline", action="store_true")
    parser.add_argument("--gui", action="store_true")
    parser.add_argument("--end", type=int, default=3600, help="仿真结束秒数")
    parser.add_argument("--feedback-output", help="写出 sumo-feedback-v1 JSON 的路径")
    parser.add_argument("--iteration", type=int, choices=(1, 2), default=1, help="闭环轮次")
    args = parser.parse_args(argv)
    corridors, cfg = load_all()
    decision = json.loads(Path(args.decision).read_text(encoding="utf-8-sig")) if args.decision else None
    if decision:
        camera_id = (decision.get("camera") or {}).get("camera_id")
        camera = next((item for item in cfg["cameras"] if item["camera_id"] == camera_id), None)
        corridor = corridors[camera["corridor_id"]] if camera else next(iter(corridors.values()))
    else:
        corridor = next(iter(corridors.values()))
    return run(
        decision,
        corridor,
        cfg,
        gui=args.gui,
        end_time=args.end,
        feedback_output=Path(args.feedback_output) if args.feedback_output else None,
        iteration=args.iteration,
        source_decision=Path(args.decision).name if args.decision else None,
    )


if __name__ == "__main__":
    raise SystemExit(main())
