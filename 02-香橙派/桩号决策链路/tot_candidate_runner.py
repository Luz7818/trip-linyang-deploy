"""ToT 多候选的真实 G25 SUMO 同父快照验证器。

每个交通场景只预热一次并保存根快照；基准支路与所有候选都用独立
SUMO进程加载同一快照，避免 quick-load 遗留的跟驰/换道内部状态串扰后续分支。
候选仍使用 stake-control-v1，因而可以复用球机桩号硬校验与 edge 内精确控制。
"""

from __future__ import annotations

import json
import math
import os
import shutil
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from dataclasses import asdict, dataclass
from pathlib import Path
from uuid import uuid4

import traci

ROOT = Path(__file__).resolve().parent
DEPLOY_ROOT = ROOT.parent
TOT_ROOT = DEPLOY_ROOT / "tot_sumo"
if str(TOT_ROOT) not in sys.path:
    sys.path.insert(0, str(TOT_ROOT))

from pi_tot.simulation import SimulationMetrics, ValidationConfig, judge_metrics  # noqa: E402
from stake_mapper import Corridor, load_all  # noqa: E402
from traci_vsl_runner import compile_segments, speed_at, validate_decision  # noqa: E402


DEFAULT_RUNTIME_CONFIG = ROOT / "tot_runtime_config.json"
SUPPORTED_EVENT_TYPES = {
    "rear_end", "collision", "multi_vehicle_collision", "rollover",
    "vehicle_fire", "stalled_vehicle", "other_accident", "congestion",
}


@dataclass
class ScenarioProfile:
    profile_id: str
    weight: float
    flow_veh_per_hour_per_direction: float
    source: str = "preset"


def load_runtime_config(path: Path = DEFAULT_RUNTIME_CONFIG) -> dict:
    if path.is_file():
        cfg = json.loads(path.read_text(encoding="utf-8"))
    else:
        cfg = {}
    cfg.setdefault("warmup_steps", 180)
    cfg.setdefault("incident_warmup_steps", 60)
    cfg.setdefault("evaluation_steps", 180)
    cfg.setdefault("observation_reconstruction_max_steps", 600)
    cfg.setdefault("step_length_s", 1.0)
    cfg.setdefault("sumo_binary", "sumo")
    cfg.setdefault("seed", 42)
    cfg.setdefault("max_revision_requests", 1)
    cfg.setdefault("semantic_weight", 0.15)
    cfg.setdefault("simulation_weight", 0.80)
    cfg.setdefault("stability_weight", 0.05)
    cfg.setdefault("profiles", [])
    cfg.setdefault("validation", {})
    return cfg


def profiles_from_payload(payload: dict, runtime: dict) -> list[ScenarioProfile]:
    traffic = payload.get("traffic_context") or {}
    raw_profiles = traffic.get("profiles")
    if traffic.get("source") == "yolo_three_frame_observation":
        prediction = traffic.get("flow_prediction") or {}
        if prediction.get("status") != "estimated" or not isinstance(raw_profiles, list) or len(raw_profiles) != 1:
            raise ValueError(
                "三球机截图未得到可信的单一车流预测，停止SUMO验证: "
                + str(prediction.get("reason") or "缺少经计数线标定的过车量")
            )
        predicted = float(prediction["flow_veh_per_hour_per_direction"])
        if abs(float(raw_profiles[0]["flow_veh_per_hour_per_direction"]) - predicted) > 0.1:
            raise ValueError("SUMO注入流量与YOLO跨线预测值不一致")
    if not isinstance(raw_profiles, list) or not raw_profiles:
        # 三帧拥堵等级不是流量测量；兼容旧文件但忽略其中的猜测值。
        realtime_flow = (None if traffic.get("source") == "yolo_three_frame_observation"
                         else traffic.get("flow_veh_per_hour_per_direction"))
        if realtime_flow is None and str(traffic.get("source", "")).lower() == "realtime":
            raw_metrics = traffic.get("lane_metrics") or traffic.get("lanes") or []
            records = list(raw_metrics.values()) if isinstance(raw_metrics, dict) else list(raw_metrics)
            inferred = []
            for item in records:
                if not isinstance(item, dict):
                    continue
                if item.get("flow_veh_per_hour") is not None:
                    inferred.append(float(item["flow_veh_per_hour"]))
                elif item.get("density_veh_per_km") is not None and item.get("mean_speed_mps") is not None:
                    # 基本关系 q=k*v；m/s乘3.6换成km/h。多车道记录求和。
                    inferred.append(float(item["density_veh_per_km"]) * float(item["mean_speed_mps"]) * 3.6)
            if inferred:
                realtime_flow = sum(inferred)
        if realtime_flow is not None:
            raw_profiles = [{
                "profile_id": "realtime",
                "weight": 1.0,
                "flow_veh_per_hour_per_direction": realtime_flow,
                "source": "realtime",
            }]
        else:
            raw_profiles = runtime["profiles"]
    profiles = []
    for index, raw in enumerate(raw_profiles):
        flow = float(raw.get("flow_veh_per_hour_per_direction", 1200))
        if not 60 <= flow <= 3600:
            raise ValueError(f"交通流必须在60~3600 veh/h/方向内: {flow}")
        profiles.append(ScenarioProfile(
            profile_id=str(raw.get("profile_id") or f"scenario_{index + 1}"),
            weight=max(0.0, float(raw.get("weight", 1.0))),
            flow_veh_per_hour_per_direction=flow,
            source=str(raw.get("source") or traffic.get("source") or "preset"),
        ))
    total = sum(item.weight for item in profiles)
    if total <= 0:
        raise ValueError("交通场景权重合计必须大于0")
    for item in profiles:
        item.weight /= total
    return profiles


def semantic_score(candidate: dict) -> float:
    evaluation = candidate.get("semantic_evaluation") or {}
    if "score" in evaluation:
        return min(1.0, max(0.0, float(evaluation["score"])))
    fields = ("goal_alignment", "state_consistency", "causal_logic", "field_completeness")
    if all(field in evaluation for field in fields):
        values = [min(4.0, max(0.0, float(evaluation[field]))) for field in fields]
        return 0.35 * values[0] / 4 + 0.25 * values[1] / 4 + 0.20 * values[2] / 4 + 0.20 * values[3] / 4
    return min(1.0, max(0.0, float(candidate.get("semantic_score", 0.5))))


def decision_from_candidate(candidate: dict) -> dict:
    decision = candidate.get("decision")
    if not isinstance(decision, dict):
        raise ValueError("candidate.decision 必须是 stake-control-v1 对象")
    return decision


def spatial_incident_index(observations: list[dict]) -> int:
    roles = [site.get("role") for site in observations]
    if len(roles) not in (3, 4) or roles.count("incident") != 1:
        raise ValueError("合并事件须包含三或四处观测与一个事件球机")
    index = roles.index("incident")
    if not 0 < index < len(roles) - 1 or (
        roles[:index] != ["upstream"] * index
        or roles[index + 1:] != ["downstream"] * (len(roles) - index - 1)
    ):
        raise ValueError("观测须沿行车方向排序，事件点两侧均须有观测")
    return index


class StakeScenarioEvaluator:
    def __init__(self, corridor: Corridor, map_cfg: dict, runtime: dict, scene: dict,
                 traffic_context: dict, camera: dict):
        self.corridor = corridor
        self.map_cfg = map_cfg
        self.runtime = runtime
        self.scene = scene
        self.traffic_context = traffic_context
        self.camera = camera
        self.connection = None
        self.label = f"trip_tot_{uuid4().hex[:8]}"
        temp_parent = Path(runtime.get("temp_dir") or tempfile.gettempdir())
        temp_parent.mkdir(parents=True, exist_ok=True)
        self.tmp_root = temp_parent / f"trip_tot_{uuid4().hex}"
        self.tmp_root.mkdir(parents=True, exist_ok=False)
        self.snapshot_path = self.tmp_root / "root.xml.gz"
        self.route_path = self.tmp_root / "scenario.rou.xml"
        self.snapshot_time = 0.0
        self.incident_lane_speeds: dict[str, float] = {}
        self.incident_original_speeds: dict[str, float] = {}
        self.congestion_persistence_steps = 0
        self.bottleneck_zones: list[tuple[str, float, float]] = []
        self.active_bottleneck_vehicles: set[str] = set()
        self.held_bottleneck_leads: dict[str, str] = {}
        self.parent_snapshot_info: dict = {"mode": "synthetic_flow_only"}

    def _write_routes(self, flow: float) -> None:
        source = (ROOT / self.map_cfg["sumocfg_file"]).resolve().parent / "real_g25.rou.xml"
        root = ET.parse(source).getroot()
        period = 3600.0 / flow
        for item in root.findall("flow"):
            item.set("period", f"{period:.6f}")
            item.set("end", str(
                int(self.runtime["warmup_steps"] + self.runtime["incident_warmup_steps"]
                    + self.runtime["evaluation_steps"] + 600)
            ))
        tree = ET.ElementTree(root)
        ET.indent(tree, space="    ")
        tree.write(self.route_path, encoding="utf-8", xml_declaration=True)

    def _sumo_command(self, load_snapshot: bool = False) -> list[str]:
        sumocfg = (ROOT / self.map_cfg["sumocfg_file"]).resolve()
        command = [
            self.runtime["sumo_binary"], "-c", str(sumocfg),
            "--route-files", str(self.route_path),
            "--step-length", str(self.runtime["step_length_s"]),
            "--seed", str(self.runtime["seed"]),
            "--time-to-teleport", "-1", "--no-step-log", "true", "--no-warnings", "true",
            "--save-state.rng", "true",
        ]
        if load_snapshot:
            command.extend([
                "--load-state", str(self.snapshot_path),
                "--begin", f"{self.snapshot_time:.6f}",
            ])
        return command

    def _close_connection(self) -> None:
        if self.connection is None:
            return
        try:
            self.connection.close()
        finally:
            self.connection = None

    def _open_connection(self, command: list[str]) -> None:
        self._close_connection()
        self.label = f"trip_tot_{uuid4().hex[:8]}"
        traci.start(command, label=self.label)
        self.connection = traci.getConnection(self.label)

    def _start(self, profile: ScenarioProfile) -> None:
        self._write_routes(profile.flow_veh_per_hour_per_direction)
        self._open_connection(self._sumo_command())
        for _ in range(int(self.runtime["warmup_steps"])):
            self.connection.simulationStep()
        if str(self.scene.get("incident_type") or "").lower() == "congestion":
            self._reconstruct_congestion_from_observation()
        else:
            self._configure_incident()
            for _ in range(int(self.runtime["incident_warmup_steps"])):
                self.connection.simulationStep()
        self.snapshot_time = float(self.connection.simulation.getTime())
        self.connection.simulation.saveState(str(self.snapshot_path))
        self._close_connection()

    def _start_branch(self) -> None:
        # simulation.loadState() 仅快速清理/加载车辆，不重载路网；而SUMO快照
        # 又不完整保存跟驰和换道模型的内部状态。如果在同一进程反复快速载入，
        # 即使两次 actions 都为空，结果也会漂移。新进程使每个分支的未保存
        # 内部状态都从同一默认值开始，保证基准与候选可比。
        self._open_connection(self._sumo_command(load_snapshot=True))
        self._restore_incident()
        self.active_bottleneck_vehicles.clear()

    def _apply_point_bottlenecks(self, enabled: bool, select_leads: bool = False) -> None:
        """Slow only vehicles passing the observed camera position, not its full edge."""
        assert self.connection is not None
        current_ids = set(self.connection.vehicle.getIDList())
        newly_controlled: set[str] = set()
        if enabled and select_leads:
            for vehicle_id in current_ids:
                edge = self.connection.vehicle.getRoadID(vehicle_id)
                offset = self.connection.vehicle.getLanePosition(vehicle_id)
                for zone_edge, zone_offset, speed in self.bottleneck_zones:
                    if edge == zone_edge and zone_offset - 30 <= offset <= zone_offset + 10:
                        lane = self.connection.vehicle.getLaneID(vehicle_id)
                        self.held_bottleneck_leads.setdefault(lane, vehicle_id)
                        break
        if enabled:
            for vehicle_id in self.held_bottleneck_leads.values():
                if vehicle_id in current_ids:
                    self.connection.vehicle.setSpeed(vehicle_id, 0.1)
                    newly_controlled.add(vehicle_id)
        for vehicle_id in (self.active_bottleneck_vehicles - newly_controlled) & current_ids:
            self.connection.vehicle.setSpeed(vehicle_id, -1)
        self.active_bottleneck_vehicles = newly_controlled

    def _reconstruct_congestion_from_observation(self) -> None:
        """把三帧YOLO观测还原成同一份、可重复加载的SUMO排队父快照。"""
        assert self.connection is not None
        observation = self.traffic_context.get("observation") or {}
        if "mean_vehicle_count" not in observation or "stationary_ratio" not in observation:
            raise ValueError("拥堵仿真缺少YOLO三帧观测，不能构造真实父快照")
        mean_count = max(0.0, float(observation.get("mean_vehicle_count") or 0.0))
        first_count = max(0.0, float(self.traffic_context.get("first_frame_vehicle_count", mean_count)))
        spatial = self.traffic_context.get("spatial_observations") or []
        if spatial:
            spatial_incident_index(spatial)
            first_count = sum(max(0.0, float(site["first_frame_vehicle_count"])) for site in spatial)
        stationary_ratio = min(1.0, max(0.0, float(observation.get("stationary_ratio") or 0.0)))
        displacement = observation.get("median_center_displacement")
        displacement = None if displacement is None else max(0.0, float(displacement))

        # 目标不是凭空生成一条“理想畅通流”，而是让预热交通在球机处自然排队。
        # 至少保留1辆目标车；上限避免异常检测值造成无限等待。
        target_visible = max(1, min(120, int(round(first_count))))
        target_halting = max(1, int(round(target_visible * max(0.35, stationary_ratio))))
        if spatial:
            target_halting = max(1, min(120, int(round(sum(
                float(site["first_frame_vehicle_count"]) *
                float((site.get("aggregate") or {}).get("stationary_ratio") or 0)
                for site in spatial
            )))))
        stake = str(self.scene.get("incident_stake") or self.camera.get("stake") or "")
        if not stake:
            raise ValueError("拥堵父快照缺少球机桩号")
        position = self.corridor.stake_to_pos(stake)
        bottleneck_lanes = list(position["lanes"])
        if not bottleneck_lanes:
            raise ValueError(f"球机桩号 {stake} 未映射到车道")

        # 三帧几乎无位移且静止比例高时，将瓶颈压到接近停车；否则保留低速蠕行。
        if stationary_ratio >= 0.80 or (displacement is not None and displacement <= 0.01):
            queue_speed = 0.1
        elif stationary_ratio >= 0.55:
            queue_speed = 1.5
        else:
            queue_speed = 4.0

        zones = [(position["edge"], float(position["offset"]), queue_speed)]
        for site in spatial:
            ratio = float((site.get("aggregate") or {}).get("stationary_ratio") or 0)
            if ratio < 0.55:
                continue
            site_position = self.corridor.stake_to_pos(site["camera"]["stake"])
            site_speed = 0.1 if ratio >= 0.8 else 1.5
            zone = (site_position["edge"], float(site_position["offset"]), site_speed)
            if zone not in zones:
                zones.append(zone)
        self.bottleneck_zones = zones

        corridor_lanes = self._controlled_lanes()
        actual_halting = 0
        build_steps = 0
        max_steps = int(self.runtime["observation_reconstruction_max_steps"])
        try:
            for build_steps in range(1, max_steps + 1):
                self._apply_point_bottlenecks(True, select_leads=True)
                self.connection.simulationStep()
                actual_halting = sum(
                    self.connection.lane.getLastStepHaltingNumber(lane_id)
                    for lane_id in corridor_lanes
                )
                if actual_halting >= target_halting:
                    break
        finally:
            # Snapshot records the queue, not an artificial permanent slowdown.
            self._apply_point_bottlenecks(False)

        self.congestion_persistence_steps = min(
            int(self.runtime["evaluation_steps"]),
            max(1, int(round(float(self.traffic_context.get("capture_span_s") or 0)))),
        )
        if actual_halting < target_halting:
            raise ValueError(
                f"桩号点瓶颈未重建观测排队: {actual_halting}/{target_halting}，拒绝用不匹配父快照做SUMO验证"
            )

        self.parent_snapshot_info = {
            "mode": "yolo_observation_queue",
            "camera_stake": stake,
            "mean_vehicle_count": mean_count,
            "first_frame_vehicle_count": first_count,
            "spatial_observations": [
                {"role": site["role"], "stake": site["camera"]["stake"],
                 "first_frame_vehicle_count": site["first_frame_vehicle_count"],
                 "stationary_ratio": (site.get("aggregate") or {}).get("stationary_ratio")}
                for site in spatial
            ],
            "stationary_ratio": stationary_ratio,
            "median_center_displacement": displacement,
            "target_visible_vehicles": target_visible,
            "target_halting_vehicles": target_halting,
            "actual_halting_vehicles": actual_halting,
            "queue_speed_mps": queue_speed,
            "reconstruction_steps": build_steps,
            "reconstruction_reached_target": actual_halting >= target_halting,
            "bottleneck_lanes": bottleneck_lanes,
            "bottleneck_zones": zones,
            "held_bottleneck_leads": self.held_bottleneck_leads,
            "branch_bottleneck_steps": self.congestion_persistence_steps,
        }
        print("[父快照] " + json.dumps(self.parent_snapshot_info, ensure_ascii=False), flush=True)

    def _incident_block_count(self) -> int:
        incident_type = str(self.scene.get("incident_type") or "").lower()
        if incident_type in {"", "none"}:
            return 0
        # 拥堵由高交通流和车辆排队形成，不可像车祸那样人为堵死一条车道。
        if incident_type == "congestion":
            return 0
        explicit = self.scene.get("blocked_lane_count")
        if explicit is not None:
            return max(0, int(explicit))
        affected = self.scene.get("affected_lanes")
        return max(1, len(affected)) if isinstance(affected, list) and affected else 1

    def _configure_incident(self) -> None:
        assert self.connection is not None
        block_count = self._incident_block_count()
        if block_count <= 0:
            return
        stake = self.scene.get("incident_stake")
        if not stake:
            return
        position = self.corridor.stake_to_pos(str(stake))
        lanes = list(position["lanes"])
        severity = str(self.scene.get("severity") or "medium").lower()
        primary_speed = 1.5 if severity in {"high", "critical", "严重", "重大"} else 4.0
        # 保留至少一条可通行车道，避免用“彻底断路”代替交通事故。
        for index, lane_id in enumerate(lanes[: min(block_count, len(lanes))]):
            target = primary_speed if index == 0 else 8.3
            self.incident_lane_speeds[lane_id] = target
            self.connection.lane.setMaxSpeed(lane_id, target)

    def _restore_incident(self) -> None:
        assert self.connection is not None
        for lane_id, speed in self.incident_lane_speeds.items():
            self.connection.lane.setMaxSpeed(lane_id, speed)

    def _controlled_lanes(self) -> list[str]:
        return [lane for edge in self.corridor.edges for lane in edge["lane_ids"]]

    @staticmethod
    def _counter(domain, name: str) -> int:
        method = getattr(domain, name, None)
        if method is None:
            return 0
        try:
            return int(method())
        except Exception:
            return 0

    @staticmethod
    def _ids(domain, name: str) -> tuple[str, ...]:
        method = getattr(domain, name, None)
        if method is None:
            return ()
        try:
            return tuple(str(value) for value in method())
        except Exception:
            return ()

    def _target_route_id(self) -> str:
        if self.corridor.travel_direction == "南京方向":
            return "to_nanjing"
        if self.corridor.travel_direction == "杭州方向":
            return "to_hangzhou"
        raise ValueError(f"未知行车方向: {self.corridor.travel_direction}")

    def run_window(self, decision: dict | None) -> SimulationMetrics:
        self._start_branch()
        assert self.connection is not None
        segments = compile_segments((decision or {}).get("control_plan", {}).get("actions", []), self.corridor)
        lane_ids = self._controlled_lanes()
        initial_queue = sum(self.connection.lane.getLastStepHaltingNumber(lane) for lane in lane_ids)
        max_queue = initial_queue
        time_loss_area = speed_sum = speed_ratio_sum = occupancy_sum = halting_sum = 0.0
        speed_count = occupancy_count = hard_brakes = arrived = departed = 0
        collisions = teleports = emergency_stops = 0
        previous_speed: dict[str, float] = {}
        target_route_id = self._target_route_id()
        route_by_vehicle: dict[str, str] = {
            vid: str(self.connection.vehicle.getRouteID(vid))
            for vid in self.connection.vehicle.getIDList()
        }
        spatial = self.traffic_context.get("spatial_observations") or []
        downstream_cum = (
            self.corridor.stake_to_cum(spatial[-1]["camera"]["stake"])
            if spatial else None
        )
        edge_by_id = {edge["id"]: edge for edge in self.corridor.edges}
        last_cum: dict[str, float] = {}
        if downstream_cum is not None:
            for vid in route_by_vehicle:
                edge = edge_by_id.get(self.connection.vehicle.getRoadID(vid))
                if edge is not None:
                    last_cum[vid] = edge["cum_start"] + self.connection.vehicle.getLanePosition(vid)
        downstream_crossings = 0
        step_length = float(self.runtime["step_length_s"])
        original_max: dict[str, float] = {}
        net_root = ET.parse((ROOT / self.map_cfg["net_file"]).resolve()).getroot()
        reference_lane_speeds = {
            lane.get("id"): float(lane.get("speed"))
            for edge in net_root.findall("edge") for lane in edge.findall("lane")
        }
        controlled: set[str] = set()
        for step_index in range(int(self.runtime["evaluation_steps"])):
            self._apply_point_bottlenecks(step_index < self.congestion_persistence_steps)
            if step_index % 30 == 0:
                print(f"[SUMO进度] step={step_index}/{self.runtime['evaluation_steps']}", flush=True)
            self.connection.simulationStep()
            all_vehicle_ids = set(self.connection.vehicle.getIDList())
            vehicle_ids = set()
            for vid in all_vehicle_ids:
                route_id = str(self.connection.vehicle.getRouteID(vid))
                route_by_vehicle[vid] = route_id
                if route_id == target_route_id:
                    vehicle_ids.add(vid)
            for vid in vehicle_ids:
                if downstream_cum is not None:
                    edge = edge_by_id.get(self.connection.vehicle.getRoadID(vid))
                    if edge is not None:
                        current_cum = edge["cum_start"] + self.connection.vehicle.getLanePosition(vid)
                        previous_cum = last_cum.get(vid)
                        if previous_cum is not None and previous_cum < downstream_cum <= current_cum:
                            downstream_crossings += 1
                        last_cum[vid] = current_cum
                original_max.setdefault(vid, float(self.connection.vehicle.getMaxSpeed(vid)))
                target = speed_at(segments, self.connection.vehicle.getRoadID(vid), self.connection.vehicle.getLanePosition(vid))
                if target is not None:
                    self.connection.vehicle.setMaxSpeed(vid, min(original_max[vid], target))
                    controlled.add(vid)
                elif vid in controlled:
                    self.connection.vehicle.setMaxSpeed(vid, original_max[vid])
                    controlled.discard(vid)
                speed = float(self.connection.vehicle.getSpeed(vid))
                lane_id = self.connection.vehicle.getLaneID(vid)
                allowed = min(
                    original_max[vid],
                    reference_lane_speeds[lane_id]
                    * float(self.connection.vehicle.getSpeedFactor(vid)),
                )
                speed_sum += speed
                speed_ratio_sum += speed / max(0.1, allowed)
                # getTimeLoss() 会受 vehicle.setMaxSpeed() 改写后的车辆最大速度影响，
                # 会让“降低限速”通过改小标尺来虚假降低时间损失。固定以
                # 当前道路允许速度（含车辆speedFactor）作为自由流参照，使各
                # 候选使用同一把尺。
                time_loss_area += max(0.0, 1.0 - speed / max(0.1, allowed)) * step_length
                if vid in previous_speed and previous_speed[vid] - speed > 6.5:
                    hard_brakes += 1
                previous_speed[vid] = speed
                speed_count += 1
            for lane in lane_ids:
                occupancy_sum += float(self.connection.lane.getLastStepOccupancy(lane))
                occupancy_count += 1
            halted = sum(self.connection.lane.getLastStepHaltingNumber(lane) for lane in lane_ids)
            halting_sum += halted
            max_queue = max(max_queue, halted)
            arrived += sum(
                route_by_vehicle.get(vid) == target_route_id
                for vid in self._ids(self.connection.simulation, "getArrivedIDList")
            )
            departed += sum(
                route_by_vehicle.get(vid) == target_route_id
                for vid in self._ids(self.connection.simulation, "getDepartedIDList")
            )
            collisions += sum(
                route_by_vehicle.get(vid) == target_route_id
                for vid in self._ids(self.connection.simulation, "getCollidingVehiclesIDList")
            )
            teleports += sum(
                route_by_vehicle.get(vid) == target_route_id
                for vid in self._ids(self.connection.simulation, "getStartingTeleportIDList")
            )
            emergency_stops += sum(
                route_by_vehicle.get(vid) == target_route_id
                for vid in self._ids(self.connection.simulation, "getEmergencyStoppingVehiclesIDList")
            )
        steps = int(self.runtime["evaluation_steps"])
        # 在最下游观测断面计通过量。整条SUMO路线可能远长于180秒
        # 窗口，使用终点arrived会让所有方案的吞吐恒为零。
        return SimulationMetrics(
            steps=steps,
            time_loss_area_s=time_loss_area,
            time_loss_area_per_step=time_loss_area / max(1, steps),
            mean_speed_mps=speed_sum / max(1, speed_count),
            mean_speed_ratio=speed_ratio_sum / max(1, speed_count),
            mean_occupancy_percent=occupancy_sum / max(1, occupancy_count),
            mean_halting_vehicles=halting_sum / max(1, steps),
            max_halting_vehicles=int(max_queue),
            queue_growth_vehicles=float(max_queue - initial_queue),
            throughput_vehicles=downstream_crossings if downstream_cum is not None else arrived,
            arrived=arrived,
            departed=departed,
            collisions=collisions,
            teleports=teleports,
            emergency_stops=emergency_stops + hard_brakes,
        )

    def evaluate(self, profile: ScenarioProfile, candidates: list[dict], validation: ValidationConfig) -> tuple[dict, list[dict]]:
        try:
            self._start(profile)
            baseline = self.run_window(None)
            results = []
            for candidate in candidates:
                decision = decision_from_candidate(candidate)
                metrics = self.run_window(decision)
                verdict, score, reasons, components = judge_metrics(metrics, validation, baseline)
                results.append({
                    "candidate_id": candidate["candidate_id"],
                    "profile": asdict(profile),
                    "verdict": verdict,
                    "performance_score": score,
                    "reasons": reasons,
                    "metrics": metrics.to_dict(),
                    "baseline_metrics": baseline.to_dict(),
                    "relative_components": components,
                    "parent_snapshot": self.parent_snapshot_info,
                })
            return baseline.to_dict(), results
        finally:
            if self.connection is not None:
                try:
                    self._close_connection()
                except Exception:
                    pass
            try:
                shutil.rmtree(self.tmp_root, ignore_errors=True)
            except OSError:
                # Windows上的SUMO子进程偶尔会在close后短暂持有状态文件；
                # 不能让临时目录清理失败覆盖已经完成的仿真结果。
                pass


def aggregate_candidate(candidate: dict, scenario_results: list[dict], runtime: dict) -> dict:
    weighted = sum(item["profile"]["weight"] * item["performance_score"] for item in scenario_results)
    worst = min(item["performance_score"] for item in scenario_results)
    robust_score = 0.7 * weighted + 0.3 * worst
    hard_reject = any(
        item["metrics"]["collisions"] > 0 or item["metrics"]["teleports"] > 0
        for item in scenario_results
    )
    if hard_reject or all(item["verdict"] == "reject" for item in scenario_results):
        verdict = "reject"
    elif all(item["verdict"] == "pass" for item in scenario_results):
        verdict = "pass"
    elif robust_score >= float(runtime["validation"].get("revise_score", 0.35)):
        verdict = "revise"
    else:
        verdict = "reject"
    semantic = semantic_score(candidate)
    total_weight = runtime["semantic_weight"] + runtime["simulation_weight"] + runtime["stability_weight"]
    combined = (
        runtime["semantic_weight"] * semantic
        + runtime["simulation_weight"] * robust_score
        + runtime["stability_weight"] * 1.0
    ) / max(1e-9, total_weight)
    reasons = []
    for item in scenario_results:
        for reason in item["reasons"]:
            reasons.append(f"[{item['profile']['profile_id']}] {reason}")
    return {
        "candidate_id": candidate["candidate_id"],
        "verdict": verdict,
        "semantic_score": semantic,
        "simulation_score": robust_score,
        "combined_score": combined if verdict == "pass" else 0.0,
        "feedback": reasons,
        "scenario_results": scenario_results,
        "decision": decision_from_candidate(candidate),
    }


def evaluate_candidates(payload: dict, runtime: dict | None = None) -> list[dict]:
    runtime = runtime or load_runtime_config()
    # 第二阶段合并文档同时保留原candidates用于审计；只要revisions非空，
    # 本轮必须验证修订方案，不能误跑第一轮候选。
    candidates = payload.get("revisions") or payload.get("candidates") or []
    if not isinstance(candidates, list) or not candidates:
        raise ValueError("ToT输入没有候选方案")
    scene = payload.get("scene_assessment") or {}
    incident_type = str(scene.get("incident_type") or "none").lower()
    if bool(scene.get("has_incident")) and incident_type not in SUPPORTED_EVENT_TYPES:
        raise ValueError(f"当前链路不支持事件类型: {incident_type}")
    if not bool(scene.get("has_incident")) and incident_type != "none":
        raise ValueError("has_incident=false时incident_type必须为none")
    corridors, map_cfg = load_all()
    camera_id = (payload.get("camera") or {}).get("camera_id")
    camera = next((item for item in map_cfg["cameras"] if item["camera_id"] == camera_id), None)
    if camera is None:
        raise ValueError(f"未登记球机: {camera_id}")
    corridor = corridors[camera["corridor_id"]]
    spatial = (payload.get("traffic_context") or {}).get("spatial_observations") or []
    incident_index = spatial_incident_index(spatial)
    for site in spatial:
        observed = site.get("camera") or {}
        registered = next((item for item in map_cfg["cameras"] if item["camera_id"] == observed.get("camera_id")), None)
        if registered is None or registered["corridor_id"] != camera["corridor_id"] or registered["stake"] != observed.get("stake"):
            raise ValueError("观测球机不属于同一登记行车方向或桩号不匹配")
    if spatial[incident_index]["camera"]["camera_id"] != camera_id:
        raise ValueError("事件观测与顶层球机不一致")
    positions = [corridor.stake_to_cum(site["camera"]["stake"]) for site in spatial]
    if any(left >= right for left, right in zip(positions, positions[1:])):
        raise ValueError("观测球机桩号须沿行车方向严格排序")
    for candidate in candidates:
        candidate.setdefault("candidate_id", candidate.get("revision_id") or f"candidate_{candidates.index(candidate)+1}")
        decision = decision_from_candidate(candidate)
        errors = validate_decision(decision, corridor, map_cfg)
        if decision.get("camera") != payload.get("camera"):
            errors.append("候选camera与ToT顶层camera不一致")
        candidate_scene = decision.get("scene_assessment") or {}
        # evidence/recommendations 是自然语言，大模型可能产生“全静止/完全静止”这类
        # 等价改写，不能因此跳过SUMO。只校验决定仿真条件的结构化字段。
        scene_keys = (
            "has_incident", "incident_type", "congestion_level", "incident_stake",
            "blocked_lane_count", "blocking_degree", "severity",
        )
        scene_mismatch = [
            key for key in scene_keys
            if candidate_scene.get(key) != scene.get(key)
        ]
        if scene_mismatch:
            errors.append("候选scene_assessment结构化字段不一致: " + ",".join(scene_mismatch))
        else:
            # 通过核心字段校验后统一使用顶层权威场景，避免最终文档出现多份措辞。
            decision["scene_assessment"] = json.loads(json.dumps(scene, ensure_ascii=False))
        if errors:
            candidate["_hard_errors"] = errors
    valid = [candidate for candidate in candidates if not candidate.get("_hard_errors")]
    if not bool(scene.get("has_incident")):
        hold_results = []
        for candidate in valid:
            semantic = semantic_score(candidate)
            total_weight = runtime["semantic_weight"] + runtime["simulation_weight"] + runtime["stability_weight"]
            combined = (
                runtime["semantic_weight"] * semantic
                + runtime["simulation_weight"] * 1.0
                + runtime["stability_weight"] * 1.0
            ) / max(1e-9, total_weight)
            hold_results.append({
                "candidate_id": candidate["candidate_id"], "verdict": "pass",
                "semantic_score": semantic, "simulation_score": 1.0,
                "combined_score": combined, "feedback": ["无事件，保持当前控制"],
                "scenario_results": [], "decision": decision_from_candidate(candidate),
            })
        return hold_results
    by_candidate: dict[str, list[dict]] = {candidate["candidate_id"]: [] for candidate in valid}
    validation = ValidationConfig.from_dict(runtime.get("validation"))
    for profile in profiles_from_payload(payload, runtime):
        evaluator = StakeScenarioEvaluator(
            corridor, map_cfg, runtime, scene,
            payload.get("traffic_context") or {}, camera,
        )
        _baseline, results = evaluator.evaluate(profile, valid, validation)
        for result in results:
            by_candidate[result["candidate_id"]].append(result)
    aggregated = [aggregate_candidate(candidate, by_candidate[candidate["candidate_id"]], runtime) for candidate in valid]
    for candidate in candidates:
        if candidate.get("_hard_errors"):
            aggregated.append({
                "candidate_id": candidate["candidate_id"], "verdict": "reject",
                "semantic_score": semantic_score(candidate), "simulation_score": 0.0,
                "combined_score": 0.0, "feedback": candidate["_hard_errors"],
                "scenario_results": [], "decision": decision_from_candidate(candidate),
            })
    return sorted(aggregated, key=lambda item: (item["verdict"] == "pass", item["simulation_score"]), reverse=True)
