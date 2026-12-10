from __future__ import annotations

import json
import re
from typing import Any

from ..schemas import SemanticEvaluation, SpeedLimitAction, SpeedLimitPlan, TrafficState


def extract_json(text: str) -> Any:
    text = text.strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    fenced = re.search(r"```(?:json)?\s*(.*?)\s*```", text, flags=re.DOTALL | re.IGNORECASE)
    if fenced:
        return json.loads(fenced.group(1))
    starts = [(text.find("["), "[", "]"), (text.find("{"), "{", "}")]
    starts = [item for item in starts if item[0] >= 0]
    for start, left, right in sorted(starts):
        depth = 0
        in_string = False
        escaped = False
        for index in range(start, len(text)):
            char = text[index]
            if in_string:
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == '"':
                    in_string = False
                continue
            if char == '"':
                in_string = True
            elif char == left:
                depth += 1
            elif char == right:
                depth -= 1
                if depth == 0:
                    return json.loads(text[start:index + 1])
    raise ValueError("模型响应中没有可解析的 JSON")


def clamp_score(value: float) -> float:
    return min(1.0, max(0.0, float(value)))


def candidate_items(raw: Any) -> list[dict[str, Any]]:
    """Recursively find plan objects in common local-model JSON wrappers."""
    result: list[dict[str, Any]] = []

    def visit(value: Any) -> None:
        if isinstance(value, dict):
            if isinstance(value.get("actions"), list):
                result.append(value)
                return
            for nested in value.values():
                visit(nested)
            return
        if isinstance(value, list):
            for nested in value:
                visit(nested)
            return
        if isinstance(value, str):
            stripped = value.strip()
            if stripped.startswith(("{", "[")):
                try:
                    visit(json.loads(stripped))
                except json.JSONDecodeError:
                    return

    visit(raw)
    if not result:
        preview = json.dumps(raw, ensure_ascii=False, default=str)[:800]
        raise ValueError(f"候选响应中没有包含actions的方案对象；原始JSON片段: {preview}")
    return result


def extract_candidate_items(text: str) -> list[dict[str, Any]]:
    """Scan the whole reply instead of accepting the first JSON fragment.

    Local reasoning models sometimes repeat the allowed-speed array before the
    actual answer.  Generic ``extract_json`` would mistake that array for the
    response and never reach the plans.
    """
    decoder = json.JSONDecoder()
    matches: list[tuple[int, list[dict[str, Any]]]] = []
    stripped = text.strip()
    starts = [index for index, char in enumerate(stripped) if char in "[{"]
    for start in starts:
        try:
            value, _ = decoder.raw_decode(stripped, start)
            plans = candidate_items(value)
        except (json.JSONDecodeError, ValueError):
            continue
        matches.append((start, plans))
    if not matches:
        preview = stripped[:1200]
        raise ValueError(f"模型回复中没有包含actions的方案对象；原始回复片段: {preview}")
    # Prefer a complete multi-candidate wrapper.  On ties prefer the later
    # fragment, which is normally the final answer after any echoed context.
    _, plans = max(matches, key=lambda item: (len(item[1]), item[0]))
    return plans


def canonicalize_speed_plan(
    state: TrafficState, plan: SpeedLimitPlan
) -> SpeedLimitPlan:
    """Snap generated speeds to the scenario's approved engineering menu.

    The raw value is retained in metadata. Hard safety validation still runs
    afterwards and remains authoritative for lanes, order and temporal change.
    """

    raw_menu = state.constraints.get("allowed_speed_mps")
    if not raw_menu:
        return plan
    menu = sorted({float(value) for value in raw_menu})
    if not menu:
        return plan
    changes = []
    for action in plan.actions:
        original = float(action.speed_mps)
        temporal_delta = state.constraints.get("max_temporal_delta_mps")
        feasible_menu = menu
        if temporal_delta is not None:
            current = [
                state.current_speed_limits_mps[lane]
                for lane in action.lane_ids
                if lane in state.current_speed_limits_mps
            ]
            if current:
                feasible_menu = [
                    value
                    for value in menu
                    if all(abs(value - speed) <= float(temporal_delta) + 1e-9 for speed in current)
                ]
                if not feasible_menu:
                    feasible_menu = menu
        normalized = min(feasible_menu, key=lambda value: abs(value - original))
        if abs(normalized - original) > 1e-9:
            changes.append(
                {
                    "zone_id": action.zone_id,
                    "original_speed_mps": original,
                    "normalized_speed_mps": normalized,
                }
            )
            action.speed_mps = normalized
    if changes:
        plan.metadata.setdefault("speed_normalization", []).extend(changes)
    return plan


def enforce_revision_direction(
    state: TrafficState,
    original: SpeedLimitPlan,
    revised: SpeedLimitPlan,
    feedback: dict[str, Any],
) -> SpeedLimitPlan:
    """Prevent a Revise response from moving opposite to its SUMO evidence."""
    metrics = feedback.get("metrics") or {}
    baseline = feedback.get("baseline_metrics") or {}
    if not baseline:
        return revised
    efficiency_worse = (
        float(metrics.get("time_loss_area_per_step", 0.0))
        > float(baseline.get("time_loss_area_per_step", 0.0)) * 1.01
        or float(metrics.get("mean_speed_ratio", 1.0))
        < float(baseline.get("mean_speed_ratio", 1.0)) * 0.99
        or float(metrics.get("throughput_vehicles", 0.0))
        < float(baseline.get("throughput_vehicles", 0.0)) * 0.99
    )
    if not efficiency_worse:
        return revised

    menu = sorted({float(value) for value in state.constraints.get("allowed_speed_mps", [])})
    if not menu:
        return revised
    original_by_zone = {action.zone_id: action.speed_mps for action in original.actions}
    changes = []
    for action in revised.actions:
        if action.zone_id not in original_by_zone:
            continue
        old_speed = float(original_by_zone[action.zone_id])
        old_index = min(range(len(menu)), key=lambda index: abs(menu[index] - old_speed))
        if action.zone_id == "upstream":
            guarded = max(float(action.speed_mps), menu[old_index])
        else:
            raised = menu[min(len(menu) - 1, old_index + 1)]
            current_values = [
                state.current_speed_limits_mps[lane]
                for lane in action.lane_ids
                if lane in state.current_speed_limits_mps
            ]
            current_cap = min(current_values) if current_values else menu[-1]
            guarded = max(float(action.speed_mps), min(raised, current_cap))
        if abs(guarded - float(action.speed_mps)) > 1e-9:
            changes.append(
                {
                    "zone_id": action.zone_id,
                    "model_speed_mps": action.speed_mps,
                    "guarded_speed_mps": guarded,
                    "reason": "候选效率劣于同父快照基准，禁止继续降速",
                }
            )
            action.speed_mps = guarded
    if changes:
        revised.metadata.setdefault("revision_direction_guard", []).extend(changes)
        revised.reasoning = (
            "SUMO反馈显示原候选的时间损失、速度或吞吐劣于基准；"
            "修订后保持上游不再降档，并将过渡区/瓶颈向当前限速回调。"
        )
    return canonicalize_speed_plan(state, revised)


def diversify_candidates(
    state: TrafficState,
    plans: list[SpeedLimitPlan],
    count: int,
) -> list[SpeedLimitPlan]:
    """Deduplicate normalized LLM branches and add gradual engineered branches."""
    result: list[SpeedLimitPlan] = []
    signatures: set[tuple] = set()

    def append_unique(plan: SpeedLimitPlan) -> None:
        signature = tuple(
            (action.zone_id, tuple(action.lane_ids), round(action.speed_mps, 3))
            for action in plan.actions
        )
        if signature not in signatures and len(result) < count:
            signatures.add(signature)
            result.append(plan)

    for plan in plans:
        append_unique(canonicalize_speed_plan(state, plan))

    zones = state.constraints.get("control_zones", {})
    order = state.constraints.get("zone_order", list(zones))
    menu = sorted({float(value) for value in state.constraints.get("allowed_speed_mps", [])})
    if not zones or not order or not menu:
        return result

    current_by_zone: list[float] = []
    for zone in order:
        lanes = [str(lane) for lane in zones.get(zone, [])]
        values = [state.current_speed_limits_mps[lane] for lane in lanes if lane in state.current_speed_limits_mps]
        current = sum(values) / len(values) if values else menu[-1]
        current_by_zone.append(min(menu, key=lambda value: abs(value - current)))

    # Always retain one conservative, interpretable VSL branch in a three-way
    # search.  LLM candidates often lower every zone together; that suppresses
    # bottleneck discharge and gives SUMO no useful alternative to compare.
    if count >= 3 and order:
        conservative_actions = []
        for zone_index, zone in enumerate(order):
            speed = current_by_zone[zone_index]
            if zone_index == 0:
                speed = menu[max(0, menu.index(speed) - 1)]
            conservative_actions.append(
                SpeedLimitAction(
                    zone_id=str(zone),
                    lane_ids=[str(lane) for lane in zones.get(zone, [])],
                    speed_mps=speed,
                )
            )
        conservative = SpeedLimitPlan(
            plan_id="engineered_upstream_metering",
            control_interval_s=float(state.constraints.get("control_interval_s", 180)),
            actions=conservative_actions,
            reasoning="上游单档降速控制到达波，过渡区与瓶颈保持释放能力。",
            metadata={"source": "deterministic_conservative_branch"},
        )
        signature = tuple(
            (action.zone_id, tuple(action.lane_ids), round(action.speed_mps, 3))
            for action in conservative.actions
        )
        if signature not in signatures:
            if len(result) >= count:
                removed = result.pop()
                signatures.discard(
                    tuple(
                        (action.zone_id, tuple(action.lane_ids), round(action.speed_mps, 3))
                        for action in removed.actions
                    )
                )
            append_unique(conservative)

    # Meter demand before it reaches the bottleneck: first lower the upstream
    # prefix, then progressively include the transition zone.  Keep the
    # bottleneck discharge zone as open as possible.  These branches are only
    # used when normalized LLM outputs collapse to duplicates.
    prefix_ends = list(range(1, len(order) + 1))
    for branch_index, prefix_end in enumerate(prefix_ends, start=1):
        actions = []
        for zone_index, zone in enumerate(order):
            speed = current_by_zone[zone_index]
            if zone_index < prefix_end:
                menu_index = menu.index(speed)
                speed = menu[max(0, menu_index - 1)]
            actions.append(
                SpeedLimitAction(
                    zone_id=str(zone),
                    lane_ids=[str(lane) for lane in zones.get(zone, [])],
                    speed_mps=speed,
                )
            )
        append_unique(
            SpeedLimitPlan(
                plan_id=f"engineered_gradual_branch_{branch_index}",
                control_interval_s=float(state.constraints.get("control_interval_s", 180)),
                actions=actions,
                reasoning="模型候选规范化后发生分支重复，补充上游控流、瓶颈保通的单档渐进分支。",
                metadata={
                    "source": "deterministic_diversification",
                    "trigger": "duplicate_normalized_llm_candidates",
                },
            )
        )
        if len(result) >= count:
            break
    return result


def heuristic_semantic_evaluation(
    state: TrafficState, plan: SpeedLimitPlan
) -> SemanticEvaluation:
    configured = state.constraints.get("control_zones", {})
    expected_lanes = {
        str(lane) for lanes in configured.values() for lane in lanes
    }
    actual_lanes = set(plan.speed_by_lane())
    coverage = (
        1.0
        if not expected_lanes
        else len(expected_lanes & actual_lanes) / len(expected_lanes)
    )
    speeds = [action.speed_mps for action in plan.actions]
    jumps = [abs(right - left) for left, right in zip(speeds, speeds[1:])]
    smoothness = max(0.0, 1.0 - sum(jumps) / max(1.0, 5.6 * max(1, len(jumps))))
    expected_order = state.constraints.get("zone_order", list(configured))
    actual_order = [action.zone_id for action in plan.actions]
    order_match = 1.0 if not expected_order or actual_order == list(expected_order) else 0.0
    complete = 1.0 if plan.actions and plan.reasoning.strip() else 0.0
    return SemanticEvaluation(
        goal_alignment=4.0 if plan.actions else 0.0,
        state_consistency=round(4.0 * coverage, 3),
        causal_logic=round(4.0 * min(smoothness, order_match), 3),
        field_completeness=round(4.0 * min(coverage, complete), 3),
        evidence={
            "goal_alignment": "候选包含当前周期可执行控制动作",
            "state_consistency": f"受控车道覆盖率={coverage:.3f}",
            "causal_logic": f"区段顺序匹配={order_match:.0f}，速度平滑度={smoothness:.3f}",
            "field_completeness": "程序已检查动作、对象、参数、时长和解释字段",
        },
    )
