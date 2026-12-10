from __future__ import annotations

from copy import deepcopy

from ..schemas import SemanticEvaluation, SpeedLimitAction, SpeedLimitPlan, TrafficState
from .utils import canonicalize_speed_plan, heuristic_semantic_evaluation


class MockReasoningModel:
    """Deterministic highway VSL backend for installation checks and tests."""

    def __init__(self, seed: int = 7):
        self.seed = seed
        self.calls = 0
        self.evaluation_uses_model = False

    @staticmethod
    def _zones(state: TrafficState) -> list[tuple[str, list[str]]]:
        configured = state.constraints.get("control_zones", {})
        order = state.constraints.get("zone_order", list(configured))
        zones = [
            (str(zone), [str(lane) for lane in configured.get(zone, [])])
            for zone in order
            if configured.get(zone)
        ]
        if zones:
            return zones
        lanes = list(state.lane_metrics)
        midpoint = max(1, len(lanes) // 2)
        return [("upstream", lanes[:midpoint]), ("bottleneck", lanes[midpoint:] or lanes[:midpoint])]

    def generate_candidates(
        self,
        state: TrafficState,
        count: int,
        parent: SpeedLimitPlan | None = None,
    ) -> list[SpeedLimitPlan]:
        self.calls += 1
        zones = self._zones(state)
        interval = float(state.constraints.get("control_interval_s", 180.0))
        result = []
        for index in range(count):
            # Keep dry-run candidates within a realistic upstream band, then
            # taper the limit toward the recurrent bottleneck.
            base_speed = max(18.0, 28.5 - index * 1.2)
            actions = []
            for zone_index, (zone_id, lane_ids) in enumerate(zones):
                actions.append(
                    SpeedLimitAction(
                        zone_id=zone_id,
                        lane_ids=list(lane_ids),
                        speed_mps=max(13.9, base_speed - zone_index * 1.5),
                    )
                )
            result.append(
                SpeedLimitPlan(
                    plan_id=f"mock_vsl_d{self.calls}_{index + 1}",
                    control_interval_s=interval,
                    actions=actions,
                    reasoning="按上游至瓶颈顺序平滑降低限速，减少高峰车辆集中到达。",
                    metadata={"parent": parent.plan_id if parent else None},
                )
            )
        return [canonicalize_speed_plan(state, plan) for plan in deepcopy(result)]

    def evaluate_candidate(
        self, state: TrafficState, plan: SpeedLimitPlan
    ) -> SemanticEvaluation:
        return heuristic_semantic_evaluation(state, plan)

    def revise_candidate(
        self,
        state: TrafficState,
        plan: SpeedLimitPlan,
        feedback: dict,
        repair_round: int,
    ) -> SpeedLimitPlan:
        revised = deepcopy(plan)
        revised.plan_id = f"{plan.plan_id}_repair{repair_round}"
        metrics = feedback.get("metrics", {})
        occupancy = float(metrics.get("mean_occupancy_percent", 0.0))
        queue_growth = float(metrics.get("queue_growth_vehicles", 0.0))
        speed_ratio = float(metrics.get("mean_speed_ratio", 1.0))
        lower = occupancy > 30.0 or queue_growth > 5.0
        raise_limit = speed_ratio < 0.40 and occupancy < 20.0
        for index, action in enumerate(revised.actions):
            if lower:
                action.speed_mps = max(13.9, action.speed_mps - max(0.5, 2.0 - 0.5 * index))
            elif raise_limit:
                action.speed_mps = min(33.3, action.speed_mps + 1.5)
            else:
                action.speed_mps = max(13.9, action.speed_mps - 0.5)
        revised.reasoning = (
            f"根据第{repair_round}轮SUMO反馈调整分区限速；"
            f"上一轮原因：{'；'.join(feedback.get('reasons', []))}"
        )
        revised.metadata["revision_of"] = plan.plan_id
        revised.metadata["sumo_feedback"] = feedback
        return canonicalize_speed_plan(state, revised)
