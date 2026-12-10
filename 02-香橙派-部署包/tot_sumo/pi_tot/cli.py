from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

from .engine import PiTotEngine
from .model import HfLoraModel, MockReasoningModel, OpenAICompatibleModel
from .safety import SafetyConfig, SafetyValidator
from .schemas import SpeedLimitPlan, TrafficState
from .simulation import MockNodeSimulator, ValidationConfig
from .sumo import SumoConfig, TraCINodeSimulator
from .tree import SearchConfig


def _read_json(path: str) -> dict:
    with Path(path).open("r", encoding="utf-8") as handle:
        return json.load(handle)


def _make_model(config: dict):
    backend = config.get("backend", "mock")
    if backend == "mock":
        return MockReasoningModel(seed=int(config.get("seed", 7)))
    if backend == "openai_compatible":
        return OpenAICompatibleModel(
            base_url=config["base_url"],
            model=config["model"],
            api_key_env=config.get("api_key_env", "PI_TOT_API_KEY"),
            timeout_s=float(config.get("timeout_s", 120)),
            temperature=float(config.get("temperature", 0.3)),
            max_tokens=int(config.get("max_tokens", 2048)),
            semantic_evaluation_mode=config.get("semantic_evaluation_mode", "model"),
            enable_thinking=config.get("enable_thinking"),
        )
    if backend == "hf_lora":
        return HfLoraModel(
            base_model_path=config["base_model_path"],
            adapter_path=config.get("adapter_path"),
            device_map=config.get("device_map", "auto"),
            trust_remote_code=bool(config.get("trust_remote_code", True)),
            max_new_tokens=int(config.get("max_new_tokens", 2048)),
            temperature=float(config.get("temperature", 0.3)),
            semantic_evaluation_mode=config.get("semantic_evaluation_mode", "model"),
            enable_thinking=config.get("enable_thinking"),
        )
    raise ValueError(f"未知模型 backend: {backend}")


def _make_simulator(config: dict, validation: ValidationConfig, dry_run: bool):
    backend = "mock" if dry_run else config.get("backend", "mock")
    if backend == "mock":
        return MockNodeSimulator(
            validation=validation,
            horizon_steps=int(config.get("evaluation_steps", 120)),
        )
    if backend == "traci":
        return TraCINodeSimulator(SumoConfig.from_dict(config), validation)
    raise ValueError(f"未知 sumo.backend: {backend}，应为 mock 或 traci")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="有墙钟截止时间、SUMO逐节点验证的ToT交通决策框架")
    parser.add_argument("--config", default="config.example.json")
    parser.add_argument("--scenario", default="examples/scenario.json")
    parser.add_argument("--output", default="run_result.json")
    parser.add_argument("--dry-run", action="store_true", help="模型与SUMO均使用确定性mock")
    parser.add_argument("--validate-plan", help="仅执行发送SUMO前的静态安全门控")
    parser.add_argument(
        "--execute-selected",
        action="store_true",
        help="搜索结束后从根父快照执行最优路径第一步，并推进一个控制周期",
    )
    parser.add_argument(
        "--cycles",
        type=int,
        default=1,
        help="连续滚动决策周期数；大于1时必须同时使用--execute-selected",
    )
    parser.add_argument(
        "--decision-deadline-s",
        type=float,
        help="覆盖配置中的单周期墙钟截止时间",
    )
    args = parser.parse_args(argv)

    config = _read_json(args.config)
    safety = SafetyValidator(SafetyConfig.from_dict(config.get("safety")))
    if args.validate_plan:
        result = safety.validate(SpeedLimitPlan.from_dict(_read_json(args.validate_plan)))
        print(json.dumps(result.to_dict(), ensure_ascii=False, indent=2))
        return 0 if result.safe else 2

    if args.cycles < 1:
        parser.error("--cycles 必须至少为1")
    if args.cycles > 1 and not args.execute_selected:
        parser.error("连续周期必须使用--execute-selected，否则无法形成下一周期真实状态")

    state = TrafficState.from_dict(_read_json(args.scenario))
    model_config = {"backend": "mock"} if args.dry_run else config.get("model", {"backend": "mock"})
    model = _make_model(model_config)
    validation = ValidationConfig.from_dict(config.get("validation"))
    simulator = _make_simulator(config.get("sumo", {}), validation, args.dry_run)

    fallback = None
    if config.get("fallback_plan_path"):
        fallback = SpeedLimitPlan.from_dict(_read_json(config["fallback_plan_path"]))
    search_config = SearchConfig.from_dict(config.get("search"))
    if args.decision_deadline_s is not None:
        if args.decision_deadline_s <= 0:
            parser.error("--decision-deadline-s 必须大于0")
        search_config.max_time_s = args.decision_deadline_s
    engine = PiTotEngine(
        model=model,
        simulator=simulator,
        safety=safety,
        search_config=search_config,
        fallback_plan=fallback,
    )
    results = []
    try:
        for cycle in range(1, args.cycles + 1):
            result = engine.run(
                state,
                execute_selected=args.execute_selected,
                close_after_run=False,
            )
            results.append(result)
            print(
                f"周期{cycle}: 状态={result.decision_status}, "
                f"来源={result.selected_source}, 耗时={result.search.elapsed_s:.3f}s"
            )
            if result.selected_plan:
                print(f"周期{cycle}: 当前必须执行的第一步={result.selected_plan.plan_id}")
            if cycle < args.cycles:
                if result.execution_snapshot is None:
                    print("本周期没有可执行状态，停止连续滚动决策", file=sys.stderr)
                    break
                state = result.execution_snapshot.state
    finally:
        engine.close()

    result = results[-1]
    output = Path(args.output)
    payload = (
        result.to_dict()
        if args.cycles == 1
        else {"requested_cycles": args.cycles, "completed_cycles": len(results), "cycles": [item.to_dict() for item in results]}
    )
    output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"结果已写入: {output.resolve()}")
    print(
        f"节点SUMO调用: {result.search.simulation_calls}, "
        f"模型调用: {result.search.model_calls}"
    )
    if result.selected_plan:
        print(f"最终选中方案: {result.selected_plan.plan_id}")
        return 0
    if result.selected_source == "fallback_blocked_by_safety":
        print("没有Pass方案，实时自适应回退也未通过安全门控", file=sys.stderr)
    else:
        print("没有通过节点SUMO验证的方案，且未配置回退方案", file=sys.stderr)
    return 3


if __name__ == "__main__":
    raise SystemExit(main())
