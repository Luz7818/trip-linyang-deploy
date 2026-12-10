from __future__ import annotations

from dataclasses import asdict, dataclass, field
from time import monotonic

from .model.base import ReasoningModel
from .safety import SafetyValidator
from .schemas import SemanticEvaluation, SpeedLimitPlan, TrafficState
from .simulation import (
    NodeSimulationResult,
    NodeSimulator,
    SimulationMetrics,
    SimulationSnapshot,
)


@dataclass
class SearchConfig:
    max_depth: int = 2
    candidates_per_node: int = 4
    max_children: int = 2
    max_repairs_per_candidate: int = 1
    max_total_repairs_per_cycle: int = 1
    max_model_calls: int = 50
    max_simulation_calls: int = 30
    max_time_s: float = 60.0
    semantic_weight: float = 0.15
    simulation_weight: float = 0.80
    stability_weight: float = 0.05

    def __post_init__(self) -> None:
        if self.max_depth < 1:
            raise ValueError("max_depth 必须至少为1")
        if self.candidates_per_node < 1 or self.max_children < 1:
            raise ValueError("候选数和Top-K必须至少为1")
        if self.max_repairs_per_candidate not in (0, 1):
            raise ValueError("实时闭环中每个候选最多允许Revise一次")
        if self.max_total_repairs_per_cycle < 0:
            raise ValueError("单周期总修订次数不能为负数")
        if self.max_time_s <= 0:
            raise ValueError("max_time_s 必须大于0")

    @classmethod
    def from_dict(cls, data: dict | None) -> "SearchConfig":
        if not data:
            return cls()
        allowed = cls.__dataclass_fields__.keys()
        return cls(**{key: data[key] for key in allowed if key in data})


@dataclass
class TreeNode:
    node_id: str
    depth: int
    plan: SpeedLimitPlan | None
    parent_id: str | None
    input_snapshot_id: str | None = None
    revision_of: str | None = None
    repair_round: int = 0
    semantic_score: float = 0.0
    semantic_evaluation: SemanticEvaluation | None = None
    stability_score: float = 0.0
    simulation: NodeSimulationResult | None = None
    score: float = 0.0
    path_score: float = 0.0
    status: str = "active"
    reasons: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        result = asdict(self)
        if self.plan is not None:
            result["plan"] = self.plan.to_dict()
        if self.simulation is not None:
            result["simulation"] = self.simulation.to_dict()
        if self.semantic_evaluation is not None:
            result["semantic_evaluation"] = self.semantic_evaluation.to_dict()
        return result


@dataclass
class SearchResult:
    best_plan: SpeedLimitPlan | None
    best_sequence: list[SpeedLimitPlan]
    ranked_plans: list[SpeedLimitPlan]
    nodes: list[TreeNode]
    root_snapshot: SimulationSnapshot | None
    model_calls: int
    simulation_calls: int
    elapsed_s: float
    stopped_reason: str
    deadline_exceeded: bool
    selected_node_id: str | None

    def to_dict(self) -> dict:
        return {
            "best_plan": self.best_plan.to_dict() if self.best_plan else None,
            "best_sequence": [plan.to_dict() for plan in self.best_sequence],
            "ranked_plans": [plan.to_dict() for plan in self.ranked_plans],
            "nodes": [node.to_dict() for node in self.nodes],
            "root_snapshot": self.root_snapshot.to_dict() if self.root_snapshot else None,
            "model_calls": self.model_calls,
            "simulation_calls": self.simulation_calls,
            "elapsed_s": self.elapsed_s,
            "stopped_reason": self.stopped_reason,
            "deadline_exceeded": self.deadline_exceeded,
            "selected_node_id": self.selected_node_id,
        }


class PiTotSearch:
    def __init__(
        self,
        model: ReasoningModel,
        simulator: NodeSimulator,
        safety: SafetyValidator,
        config: SearchConfig | None = None,
    ):
        self.model = model
        self.simulator = simulator
        self.safety = safety
        self.config = config or SearchConfig()
        self.model_calls = 0
        self.simulation_calls = 0
        self.started_at = 0.0
        self._node_counter = 0
        self._baseline_cache: dict[str, SimulationMetrics] = {}

    def _within_budget(self) -> bool:
        return (
            self.model_calls < self.config.max_model_calls
            and self.simulation_calls < self.config.max_simulation_calls
            and monotonic() - self.started_at < self.config.max_time_s
        )

    def _budget_reason(self) -> str:
        if monotonic() - self.started_at >= self.config.max_time_s:
            return "达到本控制周期墙钟截止时间"
        if self.model_calls >= self.config.max_model_calls:
            return "达到本控制周期模型调用预算"
        if self.simulation_calls >= self.config.max_simulation_calls:
            return "达到本控制周期SUMO调用预算"
        return "本控制周期预算耗尽"

    def _new_node_id(self, depth: int) -> str:
        self._node_counter += 1
        return f"d{depth}_n{self._node_counter}"

    @staticmethod
    def _stability(parent: SpeedLimitPlan | None, plan: SpeedLimitPlan) -> float:
        if parent is None:
            return 1.0
        previous = parent.speed_by_lane()
        current = plan.speed_by_lane()
        shared = set(previous) & set(current)
        if not shared:
            return 0.0
        mean_change = sum(abs(current[lane] - previous[lane]) for lane in shared) / len(shared)
        return max(0.0, 1.0 - mean_change / 10.0)

    def _fused_score(self, semantic: float, simulation: float, stability: float) -> float:
        total = (
            self.config.semantic_weight
            + self.config.simulation_weight
            + self.config.stability_weight
        )
        if total <= 0:
            return simulation
        return (
            self.config.semantic_weight * semantic
            + self.config.simulation_weight * simulation
            + self.config.stability_weight * stability
        ) / total

    def _baseline_for(
        self, parent_snapshot: SimulationSnapshot
    ) -> SimulationMetrics | None:
        cached = self._baseline_cache.get(parent_snapshot.snapshot_id)
        if cached is not None:
            return cached
        if not self._within_budget():
            return None
        self.simulation_calls += 1
        baseline = self.simulator.evaluate_baseline(
            parent_snapshot, f"baseline_{parent_snapshot.snapshot_id}"
        )
        self._baseline_cache[parent_snapshot.snapshot_id] = baseline
        return baseline

    def _evaluate_attempt(
        self,
        depth: int,
        parent_node: TreeNode,
        parent_snapshot: SimulationSnapshot,
        state: TrafficState,
        plan: SpeedLimitPlan,
        repair_round: int = 0,
        revision_of: str | None = None,
    ) -> TreeNode:
        node = TreeNode(
            node_id=self._new_node_id(depth),
            depth=depth,
            plan=plan,
            parent_id=parent_node.node_id,
            input_snapshot_id=parent_snapshot.snapshot_id,
            revision_of=revision_of,
            repair_round=repair_round,
        )
        safety = self.safety.validate(plan, state, parent_node.plan)
        if not safety.safe:
            node.status = "pruned_safety"
            node.reasons.extend(safety.reasons)
            return node
        if not self._within_budget():
            node.status = "pruned_budget"
            node.reasons.append(self._budget_reason())
            return node
        try:
            baseline = self._baseline_for(parent_snapshot)
            if baseline is None:
                node.status = "pruned_budget"
                node.reasons.append(self._budget_reason())
                return node
            if not self._within_budget():
                node.status = "pruned_budget"
                node.reasons.append(self._budget_reason())
                return node
            if getattr(self.model, "evaluation_uses_model", True):
                self.model_calls += 1
            node.semantic_evaluation = self.model.evaluate_candidate(state, plan)
            node.semantic_score = node.semantic_evaluation.score
            self.simulation_calls += 1
            node.simulation = self.simulator.evaluate_node(
                parent_snapshot,
                plan,
                node.node_id,
                baseline_metrics=baseline,
            )
        except Exception as exc:
            node.status = "simulation_error"
            node.reasons.append(f"节点仿真异常: {exc}")
            return node

        node.reasons.extend(node.simulation.reasons)
        if node.simulation.verdict in {"fail", "reject"}:
            node.status = "pruned_simulation"
            return node
        if node.simulation.verdict == "revise":
            node.status = "needs_revision"
            return node
        if node.simulation.child_snapshot is None:
            node.status = "simulation_error"
            node.reasons.append("SUMO通过节点未返回子快照")
            return node
        node.stability_score = self._stability(parent_node.plan, plan)
        node.score = self._fused_score(
            node.semantic_score,
            node.simulation.performance_score,
            node.stability_score,
        )
        node.path_score = (
            node.score
            if depth == 1
            else ((parent_node.path_score * (depth - 1)) + node.score) / depth
        )
        return node

    @staticmethod
    def _feedback(node: TreeNode) -> dict:
        assert node.simulation is not None
        return {
            "verdict": node.simulation.verdict,
            "performance_score": node.simulation.performance_score,
            "reasons": node.simulation.reasons,
            "metrics": node.simulation.metrics.to_dict(),
            "baseline_metrics": (
                node.simulation.baseline_metrics.to_dict()
                if node.simulation.baseline_metrics is not None
                else None
            ),
            "relative_components": node.simulation.relative_components or {},
        }

    def run(self, initial_state: TrafficState) -> SearchResult:
        self.started_at = monotonic()
        self.model_calls = 0
        self.simulation_calls = 0
        self._node_counter = 0
        self._baseline_cache = {}
        root_snapshot = self.simulator.prepare_root(initial_state)
        root = TreeNode("root", 0, None, None, input_snapshot_id=root_snapshot.snapshot_id)
        all_nodes = [root]
        frontier: list[tuple[TreeNode, SimulationSnapshot]] = [(root, root_snapshot)]
        stopped_reason = "达到最大深度"
        total_repairs = 0

        for depth in range(1, self.config.max_depth + 1):
            depth_candidates: list[tuple[TreeNode, SimulationSnapshot]] = []
            for parent_node, parent_snapshot in frontier:
                if not self._within_budget():
                    stopped_reason = self._budget_reason()
                    break
                state = parent_snapshot.state
                try:
                    self.model_calls += 1
                    candidates = self.model.generate_candidates(
                        state, self.config.candidates_per_node, parent_node.plan
                    )
                except Exception as exc:
                    parent_node.reasons.append(f"候选生成失败: {exc}")
                    continue

                siblings: list[tuple[TreeNode, SimulationSnapshot]] = []
                pending_revisions: list[TreeNode] = []
                for plan in candidates:
                    attempt = self._evaluate_attempt(
                        depth, parent_node, parent_snapshot, state, plan
                    )
                    all_nodes.append(attempt)
                    if attempt.status == "active" and attempt.simulation:
                        child = attempt.simulation.child_snapshot
                        if child is not None:
                            siblings.append((attempt, child))
                    elif attempt.status == "needs_revision":
                        pending_revisions.append(attempt)

                pending_revisions.sort(
                    key=lambda node: (
                        node.simulation.performance_score if node.simulation else 0.0
                    ),
                    reverse=True,
                )
                for attempt in pending_revisions:
                    can_revise = (
                        not siblings
                        and self.config.max_repairs_per_candidate > 0
                        and total_repairs < self.config.max_total_repairs_per_cycle
                        and self._within_budget()
                    )
                    if not can_revise:
                        attempt.status = "pruned_revision_budget"
                        attempt.reasons.append(
                            "已有Pass方案，跳过额外Revise"
                            if siblings
                            else "未进入本周期最高优先级Revise名额"
                        )
                        continue
                    attempt.status = "revised"
                    total_repairs += 1
                    try:
                        self.model_calls += 1
                        revised_plan = self.model.revise_candidate(
                            state,
                            attempt.plan,
                            self._feedback(attempt),
                            1,
                        )
                    except Exception as exc:
                        attempt.status = "revision_error"
                        attempt.reasons.append(f"大模型修订失败: {exc}")
                        continue
                    revised = self._evaluate_attempt(
                        depth,
                        parent_node,
                        parent_snapshot,
                        state,
                        revised_plan,
                        repair_round=1,
                        revision_of=attempt.node_id,
                    )
                    all_nodes.append(revised)
                    if revised.status == "needs_revision":
                        revised.status = "pruned_simulation"
                        revised.reasons.append("达到最大修订轮次后仍未通过SUMO")
                    elif revised.status == "active" and revised.simulation:
                        child = revised.simulation.child_snapshot
                        if child is not None:
                            siblings.append((revised, child))

                siblings.sort(key=lambda item: item[0].path_score, reverse=True)
                keep = siblings[: self.config.max_children]
                keep_ids = {node.node_id for node, _ in keep}
                for node, _ in siblings:
                    if node.node_id not in keep_ids:
                        node.status = "pruned_topk"
                        node.reasons.append(f"未进入同父节点 Top-{self.config.max_children}")
                depth_candidates.extend(keep)

            if not depth_candidates:
                if not self._within_budget():
                    stopped_reason = self._budget_reason()
                elif any(
                    node.plan is not None and node.status == "active"
                    for node in all_nodes
                ):
                    stopped_reason = "当前层无新增Pass，采用已验证的上一层最优路径"
                elif "预算" not in stopped_reason:
                    stopped_reason = "本层无通过SUMO验证的候选，需回退安全方案"
                frontier = []
                break
            depth_candidates.sort(key=lambda item: item[0].path_score, reverse=True)
            frontier = depth_candidates[: self.config.max_children]
            keep_ids = {node.node_id for node, _ in frontier}
            for node, _ in depth_candidates:
                if node.node_id not in keep_ids:
                    node.status = "pruned_topk"
                    node.reasons.append(f"未进入全层 Top-{self.config.max_children}")
            if not self._within_budget():
                stopped_reason = self._budget_reason()
                break

        active_nodes = [
            node for node in all_nodes if node.plan is not None and node.status == "active"
        ]
        active_parent_ids = {node.parent_id for node in active_nodes if node.parent_id}
        leaves = [node for node in active_nodes if node.node_id not in active_parent_ids]
        ranked_nodes = sorted(leaves or active_nodes, key=lambda node: node.path_score, reverse=True)
        ranked_plans = [node.plan for node in ranked_nodes if node.plan is not None]
        best_sequence: list[SpeedLimitPlan] = []
        if ranked_nodes:
            nodes_by_id = {node.node_id: node for node in all_nodes}
            cursor: TreeNode | None = ranked_nodes[0]
            while cursor is not None and cursor.plan is not None:
                best_sequence.append(cursor.plan)
                cursor = nodes_by_id.get(cursor.parent_id) if cursor.parent_id else None
            best_sequence.reverse()
        return SearchResult(
            # The engine must apply the first action now; later actions belong
            # to future simulated states in the chosen branch.
            best_plan=best_sequence[0] if best_sequence else None,
            best_sequence=best_sequence,
            ranked_plans=ranked_plans,
            nodes=all_nodes,
            root_snapshot=root_snapshot,
            model_calls=self.model_calls,
            simulation_calls=self.simulation_calls,
            elapsed_s=monotonic() - self.started_at,
            stopped_reason=stopped_reason,
            deadline_exceeded=monotonic() - self.started_at >= self.config.max_time_s,
            selected_node_id=ranked_nodes[0].node_id if ranked_nodes else None,
        )
