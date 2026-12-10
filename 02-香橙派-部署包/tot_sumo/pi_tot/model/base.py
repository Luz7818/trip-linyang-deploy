from __future__ import annotations

from typing import Protocol

from ..schemas import SemanticEvaluation, SpeedLimitPlan, TrafficState


class ReasoningModel(Protocol):
    def generate_candidates(
        self, state: TrafficState, count: int, parent: SpeedLimitPlan | None = None
    ) -> list[SpeedLimitPlan]: ...

    def evaluate_candidate(
        self, state: TrafficState, plan: SpeedLimitPlan
    ) -> SemanticEvaluation: ...

    def revise_candidate(
        self,
        state: TrafficState,
        plan: SpeedLimitPlan,
        feedback: dict,
        repair_round: int,
    ) -> SpeedLimitPlan: ...
