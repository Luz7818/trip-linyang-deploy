from __future__ import annotations

import json

from .schemas import SpeedLimitPlan, TrafficState


SCHEMA_EXAMPLE = {
    "plan_id": "vsl_candidate_1",
    "control_interval_s": 180,
    "actions": [
        {"zone_id": "upstream", "lane_ids": ["E0_0", "E0_1"], "speed_mps": 25.0},
        {"zone_id": "bottleneck", "lane_ids": ["E1_0", "E1_1"], "speed_mps": 22.2},
    ],
    "reasoning": "上游适度降速，减小车辆集中到达瓶颈的冲击。",
}


def generation_prompt(
    state: TrafficState,
    count: int,
    parent: SpeedLimitPlan | None = None,
) -> str:
    parent_text = "无" if parent is None else json.dumps(parent.to_dict(), ensure_ascii=False)
    speed_menu = state.constraints.get(
        "allowed_speed_mps", [13.9, 16.7, 19.4, 22.2, 25.0, 27.8, 30.6, 33.33]
    )
    return (
        "你是高速公路可变限速候选生成器。目标是在高峰期通过分区限速缓解瓶颈拥堵，"
        "减少排队和速度突降，同时避免过低限速和相邻区段速度跳变。控制原则是上游控流、瓶颈保通："
        "需要限速时优先降低upstream，其次才调整transition；bottleneck应尽量保持较高释放速度，"
        "不得生成沿行驶方向逐区降低、在瓶颈处限速最低的方案。只输出JSON数组，不要Markdown。"
        f"请生成{count}个互不相同的限速方案。speed_mps必须直接从允许菜单{speed_menu}中选取，"
        "单位是m/s而不是km/h；33.33m/s约等于120km/h，是绝对上限。三个方案的速度动作元组必须不同，"
        "优先使用30.6m/s（110km/h）进行单档渐进调整，禁止输出35、36、39等超限值。"
        "lane_ids必须来自输入约束中的可控车道。\n"
        f"当前交通状态：{json.dumps(state.to_dict(), ensure_ascii=False)}\n"
        f"上一层方案：{parent_text}\n"
        f"格式示例：{json.dumps([SCHEMA_EXAMPLE], ensure_ascii=False)}\n"
        "不要复述任务，不要解释，不要先分析；第一个输出字符必须是[，最后一个字符必须是]。\n/no_think"
    )


def evaluation_prompt(state: TrafficState, plan: SpeedLimitPlan) -> str:
    return (
        "你是独立的高速公路控制方案语义评审器，不是候选生成器。"
        "实际安全性由硬门控判断，交通效果由SUMO判断；你不得猜测仿真收益，也不得用语义分抵消违规。"
        "请对以下四项分别给出0到4分：goal_alignment（目标一致性）、"
        "state_consistency（状态一致性）、causal_logic（因果合理性）、"
        "field_completeness（结构化字段完整性）。"
        "只输出JSON对象，不要Markdown；不要输出总分，总分由程序按固定公式计算。"
        "evidence中为每项给出一句简短依据。格式："
        "{\"goal_alignment\":4,\"state_consistency\":3,\"causal_logic\":3,"
        "\"field_completeness\":4,\"evidence\":{\"goal_alignment\":\"...\"}}。\n"
        f"状态：{json.dumps(state.to_dict(), ensure_ascii=False)}\n"
        f"方案：{json.dumps(plan.to_dict(), ensure_ascii=False)}\n/no_think"
    )


def revision_prompt(
    state: TrafficState,
    plan: SpeedLimitPlan,
    feedback: dict,
    repair_round: int,
) -> str:
    speed_menu = state.constraints.get(
        "allowed_speed_mps", [13.9, 16.7, 19.4, 22.2, 25.0, 27.8, 30.6, 33.33]
    )
    compact_state = {
        "timestamp_s": state.timestamp_s,
        "objective": state.objective,
        "current_speed_limits_mps": state.current_speed_limits_mps,
        "constraints": state.constraints,
    }
    compact_plan = {
        "plan_id": plan.plan_id,
        "control_interval_s": plan.control_interval_s,
        "actions": [
            {
                "zone_id": action.zone_id,
                "lane_ids": action.lane_ids,
                "speed_mps": action.speed_mps,
            }
            for action in plan.actions
        ],
        "reasoning": plan.reasoning,
    }
    compact_feedback = {
        "verdict": feedback.get("verdict"),
        "performance_score": feedback.get("performance_score"),
        "reasons": feedback.get("reasons", []),
        "metrics": feedback.get("metrics", {}),
        "baseline_metrics": feedback.get("baseline_metrics"),
        "relative_components": feedback.get("relative_components", {}),
    }
    return (
        "你是高速公路可变限速方案修订器。上一方案已经从相同父节点SUMO快照运行，"
        "但速度、占有率、排队、时间损失或吞吐量没有达到通过条件。必须将候选指标与同一父快照的"
        "no-change基准比较：若吞吐下降、速度比下降或时间损失增加，应提高transition或bottleneck限速；"
        "若排队增长而吞吐未恶化，才适度降低upstream。不要把所有区段一起继续降速。"
        f"请根据SUMO反馈调整各控制区的speed_mps，且必须从允许菜单{speed_menu}中选取。"
        "单位是m/s，33.33m/s约等于120km/h并且是绝对上限，优先每次只调整一个速度档位。"
        "不要改变lane_ids，不要新增未授权车道；"
        "上游至瓶颈的限速变化应平滑，并遵循上游控流、瓶颈保通，避免一次调整过大。"
        "reasoning必须描述最终JSON中的实际速度，不得描述未输出的速度。只输出一个JSON对象，不要Markdown。\n"
        f"修订轮次：{repair_round}\n"
        f"当前状态：{json.dumps(compact_state, ensure_ascii=False)}\n"
        f"原方案：{json.dumps(compact_plan, ensure_ascii=False)}\n"
        f"SUMO反馈：{json.dumps(compact_feedback, ensure_ascii=False)}\n"
        f"格式参考：{json.dumps(SCHEMA_EXAMPLE, ensure_ascii=False)}\n"
        "不要复述任务，不要解释，不要先分析；立即输出修订后的JSON对象。\n/no_think"
    )
