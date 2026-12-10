from __future__ import annotations

from dataclasses import dataclass
from math import ceil
import os
from pathlib import Path
import sys
import tempfile
from uuid import uuid4

from ..schemas import SpeedLimitPlan, TrafficState
from ..simulation import (
    NodeSimulationResult,
    SimulationMetrics,
    SimulationSnapshot,
    ValidationConfig,
    judge_metrics,
)


@dataclass
class SumoConfig:
    sumo_binary: str = "sumo"
    sumocfg_path: str = ""
    lane_ids: list[str] | None = None
    safety_monitor_lane_ids: list[str] | None = None
    detector_ids: list[str] | None = None
    throughput_lane_ids: list[str] | None = None
    prefer_input_traffic_state: bool = False
    warmup_steps: int = 300
    evaluation_steps: int = 180
    step_length_s: float = 1.0
    actuation_ramp_s: float = 60.0
    extra_args: list[str] | None = None
    snapshot_dir: str | None = None

    @classmethod
    def from_dict(cls, data: dict | None) -> "SumoConfig":
        if not data:
            return cls()
        allowed = cls.__dataclass_fields__.keys()
        return cls(**{key: data[key] for key in allowed if key in data})


class TraCINodeSimulator:
    """Evaluate every highway VSL node from its parent's SUMO snapshot."""

    def __init__(
        self,
        config: SumoConfig,
        validation: ValidationConfig | None = None,
        connection=None,
    ):
        self.config = config
        self.validation = validation or ValidationConfig()
        self.calls = 0
        self._traci = None
        self._conn = connection
        self._owns_connection = connection is None
        self._label = f"pi_tot_{uuid4().hex[:8]}"
        self._tmp = None
        self._snapshot_root: Path | None = None
        self._prepared_once = False
        self._root_counter = 0

    @staticmethod
    def _import_traci():
        sumo_home = os.getenv("SUMO_HOME")
        if sumo_home:
            tools_dir = str(Path(sumo_home) / "tools")
            if tools_dir not in sys.path:
                sys.path.append(tools_dir)
        try:
            import traci
        except ImportError as exc:
            raise RuntimeError("未找到 traci；请设置 SUMO_HOME 或安装 traci 包") from exc
        return traci

    def _start(self) -> None:
        cfg = self.config
        if not cfg.lane_ids:
            raise ValueError("高速公路节点验证必须显式配置 lane_ids，避免误控全路网")
        if self._conn is None:
            if not cfg.sumocfg_path:
                raise ValueError("TraCI节点验证要求配置 sumocfg_path")
            traci = self._import_traci()
            command = [
                cfg.sumo_binary,
                "-c",
                cfg.sumocfg_path,
                "--step-length",
                str(cfg.step_length_s),
                "--no-step-log",
                "true",
                "--save-state.rng",
                "true",
            ] + list(cfg.extra_args or [])
            traci.start(command, label=self._label)
            self._traci = traci
            self._conn = traci.getConnection(self._label)
        if self._snapshot_root is None:
            if cfg.snapshot_dir:
                self._snapshot_root = Path(cfg.snapshot_dir).expanduser().resolve()
                self._snapshot_root.mkdir(parents=True, exist_ok=True)
            else:
                self._tmp = tempfile.TemporaryDirectory(prefix="tot_sumo_states_")
                self._snapshot_root = Path(self._tmp.name)

        available = set(self._conn.lane.getIDList())
        missing = sorted(set(cfg.lane_ids) - available)
        if missing:
            raise ValueError(f"配置的高速公路车道不存在于SUMO网络: {missing}")
        if cfg.detector_ids:
            detector_set = set(self._conn.inductionloop.getIDList())
            missing_detectors = sorted(set(cfg.detector_ids) - detector_set)
            if missing_detectors:
                raise ValueError(f"配置的下游检测器不存在: {missing_detectors}")
        missing_throughput_lanes = sorted(
            set(cfg.throughput_lane_ids or []) - available
        )
        if missing_throughput_lanes:
            raise ValueError(
                f"配置的下游吞吐统计车道不存在: {missing_throughput_lanes}"
            )
        monitor_lanes = set(cfg.safety_monitor_lane_ids or cfg.lane_ids or [])
        missing_monitor_lanes = sorted(monitor_lanes - available)
        if missing_monitor_lanes:
            raise ValueError(f"配置的安全监测车道不存在于SUMO网络: {missing_monitor_lanes}")

    def _snapshot_path(self, snapshot_id: str) -> Path:
        assert self._snapshot_root is not None
        safe = "".join(char if char.isalnum() or char in "-_" else "_" for char in snapshot_id)
        return self._snapshot_root / f"{safe}.xml.gz"

    def _queue_count(self) -> int:
        assert self._conn is not None
        return sum(
            int(self._conn.lane.getLastStepHaltingNumber(lane))
            for lane in self.config.lane_ids or []
        )

    def _vehicles_on_lanes(self, lane_ids: list[str] | None) -> set[str]:
        assert self._conn is not None
        vehicles: set[str] = set()
        for lane_id in lane_ids or []:
            vehicles.update(str(item) for item in self._conn.lane.getLastStepVehicleIDs(lane_id))
        return vehicles

    def _observe_state(self, template: TrafficState) -> TrafficState:
        assert self._conn is not None
        lane_metrics = {}
        speed_limits = {}
        for lane in self.config.lane_ids or []:
            vehicle_count = float(self._conn.lane.getLastStepVehicleNumber(lane))
            length_m = float(self._conn.lane.getLength(lane))
            speed_limit = float(self._conn.lane.getMaxSpeed(lane))
            speed_limits[lane] = speed_limit
            lane_metrics[lane] = {
                "halting_vehicles": float(self._conn.lane.getLastStepHaltingNumber(lane)),
                "vehicle_count": vehicle_count,
                "density_veh_per_km": vehicle_count / max(0.001, length_m / 1000.0),
                "mean_speed_mps": float(self._conn.lane.getLastStepMeanSpeed(lane)),
                "occupancy_percent": float(self._conn.lane.getLastStepOccupancy(lane)),
                "speed_limit_mps": speed_limit,
            }
        return TrafficState(
            timestamp_s=float(self._conn.simulation.getTime()),
            corridor_id=template.corridor_id,
            objective=template.objective,
            lane_metrics=lane_metrics,
            current_speed_limits_mps=speed_limits,
            constraints=dict(template.constraints),
        )

    @staticmethod
    def _step_counter(domain, method: str) -> int:
        func = getattr(domain, method, None)
        if func is None:
            return 0
        try:
            return int(func())
        except Exception:
            return 0

    def _scoped_event_count(self, id_method: str, count_method: str) -> int:
        """Count safety events only inside the configured control influence area."""
        assert self._conn is not None
        id_func = getattr(self._conn.simulation, id_method, None)
        if id_func is None:
            return self._step_counter(self._conn.simulation, count_method)
        try:
            vehicle_ids = list(id_func())
        except Exception:
            return self._step_counter(self._conn.simulation, count_method)
        monitored = set(
            self.config.safety_monitor_lane_ids or self.config.lane_ids or []
        )
        count = 0
        for vehicle_id in vehicle_ids:
            try:
                if self._conn.vehicle.getLaneID(vehicle_id) in monitored:
                    count += 1
            except Exception:
                continue
        return count

    def _apply_plan(self, plan: SpeedLimitPlan) -> None:
        assert self._conn is not None
        controlled = set(self.config.lane_ids or [])
        for lane_id, speed_mps in plan.speed_by_lane().items():
            if lane_id not in controlled:
                raise ValueError(f"方案试图控制未授权车道 {lane_id}")
            self._conn.lane.setMaxSpeed(lane_id, float(speed_mps))

    def _restore_parent_limits(self, parent_snapshot: SimulationSnapshot) -> None:
        """Restore TraCI lane parameters that SUMO loadState may not restore."""
        assert self._conn is not None
        controlled = set(self.config.lane_ids or [])
        for lane_id, speed_mps in parent_snapshot.state.current_speed_limits_mps.items():
            if lane_id in controlled:
                self._conn.lane.setMaxSpeed(lane_id, float(speed_mps))

    def _plan_start_speeds(self, plan: SpeedLimitPlan) -> dict[str, float]:
        assert self._conn is not None
        return {
            lane_id: float(self._conn.lane.getMaxSpeed(lane_id))
            for lane_id in plan.speed_by_lane()
        }

    def _apply_plan_fraction(
        self,
        plan: SpeedLimitPlan,
        start_speeds: dict[str, float],
        fraction: float,
    ) -> None:
        assert self._conn is not None
        controlled = set(self.config.lane_ids or [])
        fraction = min(1.0, max(0.0, fraction))
        for lane_id, target in plan.speed_by_lane().items():
            if lane_id not in controlled:
                raise ValueError(f"方案试图控制未授权车道 {lane_id}")
            start = start_speeds[lane_id]
            self._conn.lane.setMaxSpeed(
                lane_id, start + fraction * (float(target) - start)
            )

    def prepare_root(self, state: TrafficState) -> SimulationSnapshot:
        self._start()
        assert self._conn is not None
        if not self._prepared_once:
            for _ in range(self.config.warmup_steps):
                self._conn.simulationStep()
            self._prepared_once = True
        observed = self._observe_state(state)
        if self.config.prefer_input_traffic_state and state.lane_metrics:
            # Roadside telemetry drives left-brain reasoning; the saved SUMO
            # state remains the right-brain validation environment.
            observed = TrafficState.from_dict(state.to_dict())
        self._root_counter += 1
        snapshot_id = f"root_{self._root_counter}"
        path = self._snapshot_path(snapshot_id)
        self._conn.simulation.saveState(str(path))
        return SimulationSnapshot(snapshot_id, observed, str(path))

    def _run_window(
        self,
        parent_snapshot: SimulationSnapshot,
        plan: SpeedLimitPlan | None,
    ) -> SimulationMetrics:
        if not parent_snapshot.path:
            raise ValueError("真实SUMO节点验证缺少父快照路径")
        self._start()
        assert self._conn is not None
        self._conn.simulation.loadState(parent_snapshot.path)
        self._restore_parent_limits(parent_snapshot)
        start_speeds = self._plan_start_speeds(plan) if plan is not None else {}
        ramp_steps = max(
            1, ceil(self.config.actuation_ramp_s / self.config.step_length_s)
        )

        initial_queue = self._queue_count()
        time_loss_area = 0.0
        previous_time_loss = {
            vehicle_id: float(self._conn.vehicle.getTimeLoss(vehicle_id))
            for vehicle_id in self._conn.vehicle.getIDList()
        }
        speed_sum = 0.0
        speed_count = 0
        speed_ratio_sum = 0.0
        occupancy_sum = 0.0
        occupancy_count = 0
        halting_sum = 0
        max_halting = initial_queue
        throughput = 0
        # Count vehicles when they first enter the configured lanes immediately
        # downstream of the bottleneck.  Do not count vehicles already present
        # at the beginning of the evaluation window.
        throughput_seen = self._vehicles_on_lanes(self.config.throughput_lane_ids)
        collisions = 0
        teleports = 0
        emergency_stops = 0
        arrived = 0
        departed = 0
        steps = 0
        for step_index in range(self.config.evaluation_steps):
            if plan is not None:
                self._apply_plan_fraction(
                    plan,
                    start_speeds,
                    (step_index + 1) / ramp_steps,
                )
            self._conn.simulationStep()
            steps += 1
            vehicle_ids = self._conn.vehicle.getIDList()
            current_time_loss: dict[str, float] = {}
            for vehicle_id in vehicle_ids:
                speed = float(self._conn.vehicle.getSpeed(vehicle_id))
                allowed = float(self._conn.vehicle.getAllowedSpeed(vehicle_id))
                speed_sum += speed
                speed_ratio_sum += speed / max(0.1, allowed)
                cumulative_loss = float(self._conn.vehicle.getTimeLoss(vehicle_id))
                time_loss_area += max(
                    0.0,
                    cumulative_loss - previous_time_loss.get(vehicle_id, 0.0),
                )
                current_time_loss[vehicle_id] = cumulative_loss
                speed_count += 1
            previous_time_loss = current_time_loss
            for lane_id in self.config.lane_ids or []:
                occupancy_sum += float(self._conn.lane.getLastStepOccupancy(lane_id))
                occupancy_count += 1
            halted = self._queue_count()
            halting_sum += halted
            max_halting = max(max_halting, halted)
            if self.config.detector_ids:
                throughput += sum(
                    int(self._conn.inductionloop.getLastStepVehicleNumber(detector))
                    for detector in self.config.detector_ids
                )
            elif self.config.throughput_lane_ids:
                current_downstream = self._vehicles_on_lanes(
                    self.config.throughput_lane_ids
                )
                new_crossings = current_downstream - throughput_seen
                throughput += len(new_crossings)
                throughput_seen.update(current_downstream)
            arrived += int(self._conn.simulation.getArrivedNumber())
            departed += int(self._conn.simulation.getDepartedNumber())
            collisions += self._scoped_event_count(
                "getCollidingVehiclesIDList", "getCollidingVehiclesNumber"
            )
            teleports += self._scoped_event_count(
                "getStartingTeleportIDList", "getStartingTeleportNumber"
            )
            emergency_stops += self._scoped_event_count(
                "getEmergencyStoppingVehiclesIDList",
                "getEmergencyStoppingVehiclesNumber",
            )
        if not self.config.detector_ids and not self.config.throughput_lane_ids:
            throughput = arrived
        return SimulationMetrics(
            steps=steps,
            time_loss_area_s=time_loss_area,
            time_loss_area_per_step=time_loss_area / max(1, steps),
            mean_speed_mps=speed_sum / max(1, speed_count),
            mean_speed_ratio=speed_ratio_sum / max(1, speed_count),
            mean_occupancy_percent=occupancy_sum / max(1, occupancy_count),
            mean_halting_vehicles=halting_sum / max(1, steps),
            max_halting_vehicles=max_halting,
            queue_growth_vehicles=float(max_halting - initial_queue),
            throughput_vehicles=throughput,
            arrived=arrived,
            departed=departed,
            collisions=collisions,
            teleports=teleports,
            emergency_stops=emergency_stops,
        )

    def evaluate_baseline(
        self, parent_snapshot: SimulationSnapshot, baseline_id: str
    ) -> SimulationMetrics:
        self.calls += 1
        return self._run_window(parent_snapshot, None)

    def evaluate_node(
        self,
        parent_snapshot: SimulationSnapshot,
        plan: SpeedLimitPlan,
        node_id: str,
        baseline_metrics: SimulationMetrics | None = None,
    ) -> NodeSimulationResult:
        self.calls += 1
        metrics = self._run_window(parent_snapshot, plan)
        verdict, score, reasons, components = judge_metrics(
            metrics, self.validation, baseline_metrics
        )
        child = None
        if verdict == "pass":
            assert self._conn is not None
            observed = self._observe_state(parent_snapshot.state)
            path = self._snapshot_path(node_id)
            self._conn.simulation.saveState(str(path))
            child = SimulationSnapshot(node_id, observed, str(path))
        return NodeSimulationResult(
            verdict,
            score,
            metrics,
            reasons,
            child,
            baseline_metrics,
            components,
        )

    def commit_plan(
        self, parent_snapshot: SimulationSnapshot, plan: SpeedLimitPlan
    ) -> SimulationSnapshot:
        if not parent_snapshot.path:
            raise ValueError("执行最终方案需要根父快照路径")
        self._start()
        assert self._conn is not None
        self._conn.simulation.loadState(parent_snapshot.path)
        self._restore_parent_limits(parent_snapshot)
        start_speeds = self._plan_start_speeds(plan)
        steps = max(1, ceil(plan.control_interval_s / self.config.step_length_s))
        ramp_steps = max(
            1, ceil(self.config.actuation_ramp_s / self.config.step_length_s)
        )
        for step_index in range(steps):
            self._apply_plan_fraction(
                plan,
                start_speeds,
                (step_index + 1) / ramp_steps,
            )
            self._conn.simulationStep()
        observed = self._observe_state(parent_snapshot.state)
        snapshot_id = f"committed_{self._root_counter}_{plan.plan_id}"
        path = self._snapshot_path(snapshot_id)
        self._conn.simulation.saveState(str(path))
        return SimulationSnapshot(snapshot_id, observed, str(path))

    def close(self) -> None:
        if self._conn is not None and self._owns_connection:
            try:
                self._conn.close(False)
            finally:
                self._conn = None
        elif not self._owns_connection:
            self._conn = None
        if self._tmp is not None:
            self._tmp.cleanup()
            self._tmp = None
