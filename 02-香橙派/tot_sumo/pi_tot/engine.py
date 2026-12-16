from __future__ import annotations

from dataclasses import dataclass
from copy import deepcopy

from .model.base import ReasoningModel
from .model.utils import canonicalize_speed_plan
from .safety import SafetyValidator
from .schemas import SpeedLimitPlan, TrafficState
from .simulation import NodeSimulator, SimulationSnapshot
from .tree import PiTotSearch, SearchConfig, SearchResult


@dataclass
class EngineResult:
    selected_plan: SpeedLimitPlan | None
    search: SearchResult
    used_fallback: bool
    selected_source: str
    decision_status: str
    executed: bool = False
    execution_snapshot: SimulationSnapshot | None = None

    def to_dict(self) -> dict:
        return {
            "selected_plan": self.selected_plan.to_dict() if self.selected_plan else None,
            "action_to_execute_now": (
                self.selected_plan.to_dict() if self.selected_plan else None
            ),
            "future_simulated_sequence_only": [
                plan.to_dict() for plan in self.search.best_sequence[1:]
            ],
            "used_fallback": self.used_fallback,
            "selected_source": self.selected_source,
            "decision_status": self.decision_status,
            "executed": self.executed,
            "execution_snapshot": (
                self.execution_snapshot.to_dict() if self.execution_snapshot else None
            ),
            "search": self.search.to_dict(),
        }


class PiTotEngine:
    def __init__(
        self,
        model: ReasoningModel,
        simulator: NodeSimulator,
        safety: SafetyValidator,
        search_config: SearchConfig | None = None,
        fallback_plan: SpeedLimitPlan | None = None,
    ):
        self.model = model
        self.simulator = simulator
        self.safety = safety
        self.search_config = search_config or SearchConfig()
        self.fallback_plan = fallback_plan

    @staticmethod
    def _is_verified_hold(plan: SpeedLimitPlan, state: TrafficState, search: SearchResult) -> bool:
        speeds = plan.speed_by_lane()
        if not speeds or any(
            lane not in state.current_speed_limits_mps
            or abs(speed - state.current_speed_limits_mps[lane]) > 1e-6
            for lane, speed in speeds.items()
        ):
            return False
        baselines = [
            node.simulation.baseline_metrics
            for node in search.nodes
            if node.simulation is not None and node.simulation.baseline_metrics is not None
        ]
        return bool(baselines) and all(
            item.collisions == 0 and item.teleports == 0 and item.emergency_stops == 0
            for item in baselines
        )

    def run(
        self,
        state: TrafficState,
        *,
        execute_selected: bool = False,
        close_after_run: bool = True,
    ) -> EngineResult:
        try:
            search = PiTotSearch(
                self.model, self.simulator, self.safety, self.search_config
            ).run(state)
            selected = search.best_plan
            used_fallback = selected is None
            selected_source = "tot_pass"
            if used_fallback and self.fallback_plan is not None:
                fallback_state = (
                    search.root_snapshot.state if search.root_snapshot is not None else state
                )
                # The preapproved file expresses the desired fallback target.  Its
                # executable value must still be adapted to the live parent state,
                # otherwise a low current SUMO limit could make the target an unsafe
                # one-cycle jump.
                fallback = canonicalize_speed_plan(
                    fallback_state, deepcopy(self.fallback_plan)
                )
                if fallback.metadata.get("speed_normalization"):
                    fallback.plan_id = f"{fallback.plan_id}_adaptive"
                    fallback.metadata["fallback_mode"] = "live_state_adaptive"
                safety = self.safety.validate(fallback, fallback_state)
                if not safety.safe:
                    selected = None
                    selected_source = "fallback_blocked_by_safety"
                else:
                    selected = fallback
                    if self._is_verified_hold(fallback, fallback_state, search):
                        selected.plan_id = "verified_hold_current"
                        selected.reasoning = (
                            "所有主动控制候选均未优于同父快照基准；"
                            "SUMO基准分支无安全事故，保持当前控制状态。"
                        )
                        selected.metadata["decision_mode"] = "verified_hold"
                        selected_source = "verified_hold"
                        used_fallback = False
                        search.stopped_reason = (
                            "所有主动控制候选均未优于同父快照基准，执行经SUMO验证的保持方案"
                        )
                    else:
                        selected_source = (
                            "adaptive_preapproved_fallback"
                            if fallback.metadata.get("fallback_mode")
                            else "preapproved_fallback"
                        )
            elif selected is None:
                selected_source = "none"

            execution_snapshot = None
            if execute_selected and selected is not None:
                if search.root_snapshot is None:
                    raise RuntimeError("搜索结果缺少根父快照，无法执行最终方案")
                execution_snapshot = self.simulator.commit_plan(
                    search.root_snapshot, selected
                )
            decision_status = (
                "executed"
                if execution_snapshot is not None
                else "ready_to_execute"
                if selected is not None
                else "no_safe_decision"
            )
            return EngineResult(
                selected_plan=selected,
                search=search,
                used_fallback=used_fallback,
                selected_source=selected_source,
                decision_status=decision_status,
                executed=execution_snapshot is not None,
                execution_snapshot=execution_snapshot,
            )
        finally:
            if close_after_run:
                self.simulator.close()

    def close(self) -> None:
        self.simulator.close()
