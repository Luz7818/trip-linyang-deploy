from __future__ import annotations

from dataclasses import asdict, dataclass

from .schemas import SpeedLimitPlan, TrafficState


EPSILON = 1e-9


@dataclass
class SafetyConfig:
    """Non-negotiable checks before applying a VSL plan in SUMO."""

    min_speed_mps: float = 13.9
    max_speed_mps: float = 33.3
    min_control_interval_s: float = 30.0
    max_control_interval_s: float = 900.0
    max_adjacent_zone_delta_mps: float = 5.6
    max_temporal_delta_mps: float = 5.6
    require_all_control_lanes: bool = True

    @classmethod
    def from_dict(cls, data: dict | None) -> "SafetyConfig":
        if not data:
            return cls()
        allowed = cls.__dataclass_fields__.keys()
        return cls(**{key: data[key] for key in allowed if key in data})


@dataclass
class SafetyResult:
    safe: bool
    reasons: list[str]

    def to_dict(self) -> dict:
        return asdict(self)


class SafetyValidator:
    def __init__(self, config: SafetyConfig | None = None):
        self.config = config or SafetyConfig()

    def validate(
        self,
        plan: SpeedLimitPlan,
        state: TrafficState | None = None,
        parent_plan: SpeedLimitPlan | None = None,
    ) -> SafetyResult:
        cfg = self.config
        reasons: list[str] = []
        if not (
            cfg.min_control_interval_s - EPSILON
            <= plan.control_interval_s
            <= cfg.max_control_interval_s + EPSILON
        ):
            reasons.append(
                f"控制间隔 {plan.control_interval_s:.1f}s 超出"
                f" [{cfg.min_control_interval_s:.1f}, {cfg.max_control_interval_s:.1f}]s"
            )
        if not plan.actions:
            reasons.append("限速动作列表为空")
            return SafetyResult(False, reasons)

        seen_lanes: set[str] = set()
        for action in plan.actions:
            if not (
                cfg.min_speed_mps - EPSILON
                <= action.speed_mps
                <= cfg.max_speed_mps + EPSILON
            ):
                reasons.append(
                    f"限速区 {action.zone_id} 的 {action.speed_mps:.1f}m/s 超出"
                    f" [{cfg.min_speed_mps:.1f}, {cfg.max_speed_mps:.1f}]m/s"
                )
            for lane_id in action.lane_ids:
                if lane_id in seen_lanes:
                    reasons.append(f"车道 {lane_id} 被多个限速区重复控制")
                seen_lanes.add(lane_id)

        for left, right in zip(plan.actions, plan.actions[1:]):
            delta = abs(left.speed_mps - right.speed_mps)
            if delta > cfg.max_adjacent_zone_delta_mps + EPSILON:
                reasons.append(
                    f"相邻限速区 {left.zone_id}/{right.zone_id} 速度差 {delta:.1f}m/s"
                    f" 超过 {cfg.max_adjacent_zone_delta_mps:.1f}m/s"
                )

        previous = parent_plan.speed_by_lane() if parent_plan else {}
        if state is not None and not previous:
            previous = state.current_speed_limits_mps
        for lane_id, speed in plan.speed_by_lane().items():
            if lane_id in previous:
                delta = abs(speed - previous[lane_id])
                if delta > cfg.max_temporal_delta_mps + EPSILON:
                    reasons.append(
                        f"车道 {lane_id} 单次限速变化 {delta:.1f}m/s"
                        f" 超过 {cfg.max_temporal_delta_mps:.1f}m/s"
                    )

        if state is not None:
            expected_interval = state.constraints.get("control_interval_s")
            if expected_interval is not None and abs(plan.control_interval_s - float(expected_interval)) > 1e-6:
                reasons.append(
                    f"控制间隔 {plan.control_interval_s:.1f}s 与场景规定"
                    f" {float(expected_interval):.1f}s 不一致"
                )
            configured = state.constraints.get("control_zones", {})
            configured = {
                str(zone): [str(lane) for lane in lanes]
                for zone, lanes in configured.items()
            }
            expected_order = [
                str(zone)
                for zone in state.constraints.get("zone_order", list(configured))
                if str(zone) in configured
            ]
            actual_order = [action.zone_id for action in plan.actions]
            if configured and actual_order != expected_order:
                reasons.append(
                    f"限速区顺序 {actual_order} 与规定的上游到瓶颈顺序 {expected_order} 不一致"
                )
            for action in plan.actions:
                if action.zone_id not in configured:
                    reasons.append(f"方案包含未授权限速区: {action.zone_id}")
                    continue
                expected_zone_lanes = set(configured[action.zone_id])
                actual_zone_lanes = set(action.lane_ids)
                if actual_zone_lanes != expected_zone_lanes:
                    reasons.append(
                        f"限速区 {action.zone_id} 的车道集合与场景配置不一致"
                    )
            allowed_lanes = {
                str(lane)
                for lanes in configured.values()
                for lane in lanes
            }
            if allowed_lanes:
                unknown = sorted(seen_lanes - allowed_lanes)
                missing = sorted(allowed_lanes - seen_lanes)
                if unknown:
                    reasons.append(f"方案包含未授权车道: {unknown}")
                if cfg.require_all_control_lanes and missing:
                    reasons.append(f"方案未覆盖全部可控车道: {missing}")
        return SafetyResult(not reasons, reasons)
