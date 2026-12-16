from __future__ import annotations

from dataclasses import asdict, dataclass
from math import exp
from typing import Protocol

from .schemas import SpeedLimitPlan, TrafficState


@dataclass
class ValidationConfig:
    max_collisions: int = 0
    max_teleports: int = 0
    max_emergency_stops: int = 0
    min_mean_speed_ratio: float = 0.45
    max_mean_occupancy_percent: float = 35.0
    max_mean_halting_vehicles: float = 20.0
    max_queue_growth_vehicles: float = 10.0
    max_time_loss_area_per_step: float = 250.0
    min_throughput_vehicles: int = 0
    pass_score: float = 0.52
    revise_score: float = 0.35
    occupancy_scale_percent: float = 35.0
    halting_scale_vehicles: float = 20.0
    queue_growth_scale_vehicles: float = 10.0
    time_loss_scale_per_step: float = 250.0
    throughput_scale_vehicles: float = 20.0
    max_relative_speed_drop_fraction: float = 0.05
    max_relative_occupancy_increase_fraction: float = 0.10
    max_relative_halting_increase_fraction: float = 0.10
    max_relative_queue_increase_vehicles: float = 2.0
    max_relative_time_loss_increase_fraction: float = 0.05
    min_relative_throughput_ratio: float = 0.80

    @classmethod
    def from_dict(cls, data: dict | None) -> "ValidationConfig":
        if not data:
            return cls()
        allowed = cls.__dataclass_fields__.keys()
        return cls(**{key: data[key] for key in allowed if key in data})


@dataclass
class SimulationMetrics:
    steps: int
    time_loss_area_s: float
    time_loss_area_per_step: float
    mean_speed_mps: float
    mean_speed_ratio: float
    mean_occupancy_percent: float
    mean_halting_vehicles: float
    max_halting_vehicles: int
    queue_growth_vehicles: float
    throughput_vehicles: int
    arrived: int
    departed: int
    collisions: int
    teleports: int
    emergency_stops: int

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class SimulationSnapshot:
    snapshot_id: str
    state: TrafficState
    path: str | None = None

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class NodeSimulationResult:
    verdict: str
    performance_score: float
    metrics: SimulationMetrics
    reasons: list[str]
    child_snapshot: SimulationSnapshot | None
    baseline_metrics: SimulationMetrics | None = None
    relative_components: dict[str, float] | None = None

    def to_dict(self) -> dict:
        return {
            "verdict": self.verdict,
            "performance_score": self.performance_score,
            "metrics": self.metrics.to_dict(),
            "reasons": list(self.reasons),
            "child_snapshot": self.child_snapshot.to_dict() if self.child_snapshot else None,
            "baseline_metrics": (
                self.baseline_metrics.to_dict() if self.baseline_metrics else None
            ),
            "relative_components": dict(self.relative_components or {}),
        }


class NodeSimulator(Protocol):
    calls: int

    def prepare_root(self, state: TrafficState) -> SimulationSnapshot: ...

    def evaluate_baseline(
        self, parent_snapshot: SimulationSnapshot, baseline_id: str
    ) -> SimulationMetrics: ...

    def evaluate_node(
        self,
        parent_snapshot: SimulationSnapshot,
        plan: SpeedLimitPlan,
        node_id: str,
        baseline_metrics: SimulationMetrics | None = None,
    ) -> NodeSimulationResult: ...

    def commit_plan(
        self, parent_snapshot: SimulationSnapshot, plan: SpeedLimitPlan
    ) -> SimulationSnapshot: ...

    def close(self) -> None: ...


def _relative_component(
    candidate: float,
    baseline: float,
    scale: float,
    *,
    lower_is_better: bool,
) -> float:
    improvement = baseline - candidate if lower_is_better else candidate - baseline
    # 这是“相对同父快照基线”的评分，正常情况应按基线量级归一化。
    # 旧实现直接取 max(baseline, scale)，当 time_loss 基线约为41而固定
    # scale=250时，即使延误降低13.6%也只能让总分从0.500升到0.503，
    # 使 pass_score=0.52 在数学上几乎不可达。scale 只用于基线接近0时抑制
    # 噪声，不应压平正常的相对改善。
    stability_floor = 0.05 * abs(scale)
    reference = max(abs(baseline), stability_floor, 1e-6)
    return min(1.0, max(0.0, 0.5 + 0.5 * improvement / reference))


def judge_metrics(
    metrics: SimulationMetrics,
    config: ValidationConfig,
    baseline: SimulationMetrics | None = None,
) -> tuple[str, float, list[str], dict[str, float]]:
    hard: list[str] = []
    if metrics.collisions > config.max_collisions:
        hard.append(f"碰撞数 {metrics.collisions} 超过阈值 {config.max_collisions}")
    if metrics.teleports > config.max_teleports:
        hard.append(f"车辆传送数 {metrics.teleports} 超过阈值 {config.max_teleports}")
    if metrics.emergency_stops > config.max_emergency_stops:
        hard.append(f"紧急停车数 {metrics.emergency_stops} 超过阈值 {config.max_emergency_stops}")
    if hard:
        return "reject", 0.0, hard, {}

    speed_component = min(1.0, max(0.0, metrics.mean_speed_ratio))
    occupancy_component = exp(
        -metrics.mean_occupancy_percent / max(0.1, config.occupancy_scale_percent)
    )
    halting_component = exp(
        -metrics.mean_halting_vehicles / max(0.1, config.halting_scale_vehicles)
    )
    queue_component = exp(
        -max(0.0, metrics.queue_growth_vehicles)
        / max(0.1, config.queue_growth_scale_vehicles)
    )
    loss_component = exp(
        -metrics.time_loss_area_per_step / max(0.1, config.time_loss_scale_per_step)
    )
    throughput_reference = max(1, metrics.departed)
    throughput_component = min(1.0, metrics.throughput_vehicles / throughput_reference)
    if baseline is None:
        components = {
            "speed": speed_component,
            "occupancy": occupancy_component,
            "halting": halting_component,
            "queue_growth": queue_component,
            "time_loss": loss_component,
            "throughput": throughput_component,
        }
        score = (
            0.25 * speed_component
            + 0.20 * occupancy_component
            + 0.15 * halting_component
            + 0.15 * queue_component
            + 0.15 * loss_component
            + 0.10 * throughput_component
        )
    else:
        # The primary score is relative to the no-change branch from the same
        # snapshot. Mean speed is reported but deliberately not rewarded alone.
        components = {
            "time_loss": _relative_component(
                metrics.time_loss_area_per_step,
                baseline.time_loss_area_per_step,
                config.time_loss_scale_per_step,
                lower_is_better=True,
            ),
            "queue_growth": _relative_component(
                metrics.queue_growth_vehicles,
                baseline.queue_growth_vehicles,
                config.queue_growth_scale_vehicles,
                lower_is_better=True,
            ),
            "throughput": _relative_component(
                float(metrics.throughput_vehicles),
                float(baseline.throughput_vehicles),
                config.throughput_scale_vehicles,
                lower_is_better=False,
            ),
            "occupancy": _relative_component(
                metrics.mean_occupancy_percent,
                baseline.mean_occupancy_percent,
                config.occupancy_scale_percent,
                lower_is_better=True,
            ),
            "halting": _relative_component(
                metrics.mean_halting_vehicles,
                baseline.mean_halting_vehicles,
                config.halting_scale_vehicles,
                lower_is_better=True,
            ),
        }
        score = (
            0.30 * components["time_loss"]
            + 0.25 * components["queue_growth"]
            + 0.25 * components["throughput"]
            + 0.10 * components["occupancy"]
            + 0.10 * components["halting"]
        )

    reasons: list[str] = []
    # Operational limits are absolute while the unchanged baseline is healthy.
    # Once the parent snapshot is already congested, requiring a candidate to
    # recover to a fixed healthy threshold in one control interval makes Pass
    # impossible.  In that case compare against the no-change run from exactly
    # the same parent snapshot and reject only material deterioration.
    speed_floor = config.min_mean_speed_ratio
    if baseline is not None and baseline.mean_speed_ratio < speed_floor:
        speed_floor = baseline.mean_speed_ratio * (
            1.0 - config.max_relative_speed_drop_fraction
        )
    if metrics.mean_speed_ratio < speed_floor:
        reasons.append(
            f"平均速度/限速比 {metrics.mean_speed_ratio:.2f} 低于动态下限 {speed_floor:.2f}"
        )

    occupancy_ceiling = config.max_mean_occupancy_percent
    if baseline is not None and baseline.mean_occupancy_percent > occupancy_ceiling:
        occupancy_ceiling = baseline.mean_occupancy_percent * (
            1.0 + config.max_relative_occupancy_increase_fraction
        )
    if metrics.mean_occupancy_percent > occupancy_ceiling:
        reasons.append(
            f"平均占有率 {metrics.mean_occupancy_percent:.1f}% 超过"
            f"动态上限 {occupancy_ceiling:.1f}%"
        )

    halting_ceiling = config.max_mean_halting_vehicles
    if baseline is not None and baseline.mean_halting_vehicles > halting_ceiling:
        halting_ceiling = baseline.mean_halting_vehicles * (
            1.0 + config.max_relative_halting_increase_fraction
        )
    if metrics.mean_halting_vehicles > halting_ceiling:
        reasons.append(
            f"平均停车车辆 {metrics.mean_halting_vehicles:.1f} 超过"
            f"动态上限 {halting_ceiling:.1f}"
        )

    queue_ceiling = config.max_queue_growth_vehicles
    if baseline is not None and baseline.queue_growth_vehicles > queue_ceiling:
        queue_ceiling = baseline.queue_growth_vehicles + config.max_relative_queue_increase_vehicles
    if metrics.queue_growth_vehicles > queue_ceiling:
        reasons.append(
            f"排队增长 {metrics.queue_growth_vehicles:.1f} 辆超过"
            f"动态上限 {queue_ceiling:.1f}"
        )

    loss_ceiling = config.max_time_loss_area_per_step
    if baseline is not None and baseline.time_loss_area_per_step > loss_ceiling:
        loss_ceiling = baseline.time_loss_area_per_step * (
            1.0 + config.max_relative_time_loss_increase_fraction
        )
    if metrics.time_loss_area_per_step > loss_ceiling:
        reasons.append(
            f"单位步时间损失面积 {metrics.time_loss_area_per_step:.1f} 超过"
            f"动态上限 {loss_ceiling:.1f}"
        )

    if baseline is not None and baseline.throughput_vehicles > 0:
        throughput_floor = baseline.throughput_vehicles * config.min_relative_throughput_ratio
        if metrics.throughput_vehicles < throughput_floor:
            reasons.append(
                f"下游通过车辆 {metrics.throughput_vehicles} 低于基准"
                f" {baseline.throughput_vehicles} 的"
                f" {config.min_relative_throughput_ratio:.0%}"
            )
    if metrics.throughput_vehicles < config.min_throughput_vehicles:
        reasons.append(
            f"下游通过车辆 {metrics.throughput_vehicles} 少于 {config.min_throughput_vehicles}"
        )

    if score >= config.pass_score and not reasons:
        return "pass", score, ["高速公路短时SUMO验证通过"], components
    if score >= config.revise_score:
        if not reasons:
            reasons.append(f"综合仿真分 {score:.3f} 未达到通过阈值 {config.pass_score:.3f}")
        return "revise", score, reasons, components
    reasons.append(f"综合仿真分 {score:.3f} 低于可修订阈值 {config.revise_score:.3f}")
    return "reject", score, reasons, components


class MockNodeSimulator:
    """Deterministic motorway substitute used only for tests and dry-runs."""

    def __init__(
        self,
        validation: ValidationConfig | None = None,
        horizon_steps: int = 180,
        scripted_verdicts: list[str] | None = None,
    ):
        self.validation = validation or ValidationConfig()
        self.horizon_steps = horizon_steps
        self.scripted_verdicts = list(scripted_verdicts or [])
        self.calls = 0

    def prepare_root(self, state: TrafficState) -> SimulationSnapshot:
        return SimulationSnapshot("mock_root", state)

    def _metrics(self, speeds: list[float]) -> SimulationMetrics:
        if not speeds:
            speeds = [24.0]
        average_limit = sum(speeds) / len(speeds)
        jumps = [abs(speeds[i] - speeds[i - 1]) for i in range(1, len(speeds))]
        jump_penalty = sum(jumps) / max(1.0, 8.0 * max(1, len(jumps)))
        operating_penalty = abs(average_limit - 24.0) / 12.0 + 0.25 * jump_penalty
        operating_penalty = min(1.5, operating_penalty)
        mean_speed_ratio = max(0.18, 0.78 - 0.38 * operating_penalty)
        mean_speed = average_limit * mean_speed_ratio
        occupancy = 23.0 + 20.0 * operating_penalty
        mean_halting = 3.0 + 28.0 * operating_penalty
        queue_growth = max(0.0, 24.0 * operating_penalty - 4.0)
        time_loss_per_step = mean_halting * (4.0 + 8.0 * operating_penalty)
        throughput = max(1, int(35 * (1.0 - 0.35 * min(1.0, operating_penalty))))
        return SimulationMetrics(
            steps=self.horizon_steps,
            time_loss_area_s=time_loss_per_step * self.horizon_steps,
            time_loss_area_per_step=time_loss_per_step,
            mean_speed_mps=mean_speed,
            mean_speed_ratio=mean_speed_ratio,
            mean_occupancy_percent=occupancy,
            mean_halting_vehicles=mean_halting,
            max_halting_vehicles=int(mean_halting + 4),
            queue_growth_vehicles=queue_growth,
            throughput_vehicles=throughput,
            arrived=throughput,
            departed=35,
            collisions=0,
            teleports=0,
            emergency_stops=0,
        )

    def evaluate_baseline(
        self, parent_snapshot: SimulationSnapshot, baseline_id: str
    ) -> SimulationMetrics:
        self.calls += 1
        state = parent_snapshot.state
        configured = state.constraints.get("control_zones", {})
        order = state.constraints.get("zone_order", list(configured))
        speeds: list[float] = []
        for zone in order:
            lanes = configured.get(zone, [])
            values = [state.current_speed_limits_mps[lane] for lane in lanes if lane in state.current_speed_limits_mps]
            if values:
                speeds.append(sum(values) / len(values))
        if not speeds:
            speeds = list(state.current_speed_limits_mps.values())
        return self._metrics(speeds)

    def evaluate_node(
        self,
        parent_snapshot: SimulationSnapshot,
        plan: SpeedLimitPlan,
        node_id: str,
        baseline_metrics: SimulationMetrics | None = None,
    ) -> NodeSimulationResult:
        self.calls += 1
        speeds = [action.speed_mps for action in plan.actions]
        metrics = self._metrics(speeds)
        verdict, score, reasons, components = judge_metrics(
            metrics, self.validation, baseline_metrics
        )
        if self.scripted_verdicts:
            verdict = self.scripted_verdicts.pop(0)
            reasons = [f"测试脚本指定 verdict={verdict}"]
            if verdict in {"fail", "reject"}:
                score = 0.0
        next_state = TrafficState.from_dict(parent_snapshot.state.to_dict())
        next_state.timestamp_s += self.horizon_steps
        next_state.current_speed_limits_mps.update(plan.speed_by_lane())
        next_state.lane_metrics.setdefault("simulation", {}).update(
            {
                "mean_speed_mps": metrics.mean_speed_mps,
                "mean_occupancy_percent": metrics.mean_occupancy_percent,
                "queue_growth_vehicles": metrics.queue_growth_vehicles,
            }
        )
        child = (
            SimulationSnapshot(f"mock_{node_id}", next_state)
            if verdict == "pass"
            else None
        )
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
        state = TrafficState.from_dict(parent_snapshot.state.to_dict())
        state.timestamp_s += plan.control_interval_s
        state.current_speed_limits_mps.update(plan.speed_by_lane())
        return SimulationSnapshot(f"mock_committed_{plan.plan_id}", state)

    def close(self) -> None:
        return None
