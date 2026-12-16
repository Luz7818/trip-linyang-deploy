from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any


def _as_float(value: Any, name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} 不能是布尔值")
    try:
        result = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} 必须是数字") from exc
    if result != result or result in (float("inf"), float("-inf")):
        raise ValueError(f"{name} 必须是有限数")
    return result


def _rubric_score(value: Any, name: str) -> float:
    score = _as_float(value, name)
    if not 0.0 <= score <= 4.0:
        raise ValueError(f"{name} 必须位于 0 到 4 之间")
    return score


@dataclass
class SemanticEvaluation:
    """Independent semantic rubric; safety and physics are scored elsewhere."""

    goal_alignment: float
    state_consistency: float
    causal_logic: float
    field_completeness: float
    evidence: dict[str, str] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SemanticEvaluation":
        if not isinstance(data, dict):
            raise ValueError("语义评审结果必须是 JSON 对象")
        return cls(
            goal_alignment=_rubric_score(data.get("goal_alignment"), "goal_alignment"),
            state_consistency=_rubric_score(
                data.get("state_consistency"), "state_consistency"
            ),
            causal_logic=_rubric_score(data.get("causal_logic"), "causal_logic"),
            field_completeness=_rubric_score(
                data.get("field_completeness"), "field_completeness"
            ),
            evidence={
                str(key): str(value)
                for key, value in dict(data.get("evidence", {})).items()
            },
        )

    @property
    def score(self) -> float:
        return (
            0.35 * self.goal_alignment / 4.0
            + 0.25 * self.state_consistency / 4.0
            + 0.20 * self.causal_logic / 4.0
            + 0.20 * self.field_completeness / 4.0
        )

    def to_dict(self) -> dict[str, Any]:
        result = asdict(self)
        result["score"] = self.score
        return result


@dataclass
class SpeedLimitAction:
    zone_id: str
    lane_ids: list[str]
    speed_mps: float

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SpeedLimitAction":
        zone_id = str(data.get("zone_id") or data.get("id") or "").strip()
        lane_ids = [str(item).strip() for item in data.get("lane_ids", []) if str(item).strip()]
        if not zone_id:
            raise ValueError("zone_id 缺失")
        if not lane_ids:
            raise ValueError(f"限速区 {zone_id} 的 lane_ids 为空")
        return cls(
            zone_id=zone_id,
            lane_ids=lane_ids,
            speed_mps=_as_float(data.get("speed_mps"), f"zone[{zone_id}].speed_mps"),
        )


@dataclass
class SpeedLimitPlan:
    plan_id: str
    control_interval_s: float
    actions: list[SpeedLimitAction]
    reasoning: str = ""
    metadata: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SpeedLimitPlan":
        if not isinstance(data, dict):
            raise ValueError("候选限速方案必须是 JSON 对象")
        plan_id = str(data.get("plan_id") or "").strip()
        if not plan_id:
            raise ValueError("plan_id 缺失")
        actions_raw = data.get("actions")
        if not isinstance(actions_raw, list) or not actions_raw:
            raise ValueError("actions 必须是非空数组")
        return cls(
            plan_id=plan_id,
            control_interval_s=_as_float(data.get("control_interval_s"), "control_interval_s"),
            actions=[SpeedLimitAction.from_dict(item) for item in actions_raw],
            reasoning=str(data.get("reasoning", "")),
            metadata=dict(data.get("metadata", {})),
        )

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def speed_by_lane(self) -> dict[str, float]:
        result: dict[str, float] = {}
        for action in self.actions:
            for lane_id in action.lane_ids:
                result[lane_id] = action.speed_mps
        return result


@dataclass
class TrafficState:
    timestamp_s: float
    corridor_id: str
    objective: str
    lane_metrics: dict[str, dict[str, float]] = field(default_factory=dict)
    current_speed_limits_mps: dict[str, float] = field(default_factory=dict)
    constraints: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "TrafficState":
        return cls(
            timestamp_s=_as_float(data.get("timestamp_s", 0.0), "timestamp_s"),
            corridor_id=str(data.get("corridor_id") or "highway_corridor").strip(),
            objective=str(data.get("objective") or "缓解高速公路高峰拥堵并保持交通流稳定").strip(),
            lane_metrics=dict(data.get("lane_metrics", {})),
            current_speed_limits_mps={
                str(key): _as_float(value, f"current_speed_limits_mps[{key}]")
                for key, value in dict(data.get("current_speed_limits_mps", {})).items()
            },
            constraints=dict(data.get("constraints", {})),
        )

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
