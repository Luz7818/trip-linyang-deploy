"""文件同步式 ToT 协调器（香橙派）。

阶段1：*_ToT候选.json -> 多场景SUMO验证 -> *_ToT验证.json
阶段2：*_ToT修订.json -> 再验证 -> *_ToT最终.json + *_最终决策.json
没有 Revise 请求时阶段1直接形成最终结果。旧的 *_分析/r1/r2 协议不再消费。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import time
from pathlib import Path

from tot_candidate_runner import evaluate_candidates, load_runtime_config


def write_json_atomic(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def read_json(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError("JSON根节点必须是对象")
    return value


def file_fingerprint(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_state(path: Path) -> dict:
    if not path.is_file():
        return {"processed": {}}
    try:
        state = read_json(path)
    except Exception as exc:
        print(f"[状态文件损坏] {path}: {exc}，重新建立", flush=True)
        return {"processed": {}}
    state.setdefault("processed", {})
    return state


def save_state(path: Path, state: dict) -> None:
    processed = state.get("processed") or {}
    if len(processed) > 5000:
        newest = sorted(processed.items(), key=lambda item: item[1].get("time", 0), reverse=True)[:3000]
        state["processed"] = dict(newest)
    write_json_atomic(path, state)


def base_for(path: Path, suffix: str) -> str:
    if not path.name.endswith(suffix):
        raise ValueError(f"文件名必须以{suffix}结尾")
    return path.name[: -len(suffix)]


def choose_revision_requests(results: list[dict], maximum: int) -> list[dict]:
    revise = [item for item in results if item["verdict"] == "revise"]
    revise.sort(key=lambda item: item["simulation_score"], reverse=True)
    # 三个候选全部被拒绝时，不能直接以 no_safe_plan 结束。优先选择已经
    # 实际跑过SUMO、且相对最有修订价值的失败方案，给大模型一次修订机会。
    if not revise and not any(item["verdict"] == "pass" for item in results):
        revise = [item for item in results if item["verdict"] == "reject"]
        revise.sort(
            key=lambda item: (
                bool(item.get("scenario_results")),
                float(item.get("simulation_score", 0.0)),
                float(item.get("semantic_score", 0.0)),
            ),
            reverse=True,
        )
    return [
        {
            "candidate_id": item["candidate_id"],
            "original_decision": item["decision"],
            "simulation_score": item["simulation_score"],
            "feedback": item["feedback"],
            "scenario_results": item["scenario_results"],
            "request_reason": (
                "revise_verdict" if item["verdict"] == "revise"
                else "all_candidates_rejected_fallback"
            ),
        }
        for item in revise[:maximum]
    ]


def final_payload(source: dict, initial_results: list[dict], revised_results: list[dict]) -> dict:
    accepted = [item for item in initial_results + revised_results if item["verdict"] == "pass"]
    accepted.sort(key=lambda item: item["combined_score"], reverse=True)
    selected = accepted[0] if accepted else None
    ranking = sorted(
        initial_results + revised_results,
        key=lambda item: (item["verdict"] == "pass", item["simulation_score"]),
        reverse=True,
    )
    return {
        "schema_version": "tot-final-v1",
        "case_id": source.get("case_id"),
        "event_id": source.get("event_id") or source.get("case_id"),
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "traffic_observation": source.get("traffic_context"),
        "visual_camera_reading": source.get("visual_camera_reading"),
        "camera": source.get("camera"),
        "scene_assessment": source.get("scene_assessment"),
        "traffic_context": source.get("traffic_context"),
        "status": "selected" if selected else "no_safe_plan",
        "selected_candidate_id": selected["candidate_id"] if selected else None,
        "selected_decision": selected["decision"] if selected else None,
        "selected_scores": ({
            "semantic_score": selected["semantic_score"],
            "simulation_score": selected["simulation_score"],
            "combined_score": selected["combined_score"],
        } if selected else None),
        "ranking": [{
            "candidate_id": item["candidate_id"],
            "verdict": item["verdict"],
            "semantic_score": item["semantic_score"],
            "simulation_score": item["simulation_score"],
            "combined_score": item["combined_score"],
            "feedback": item["feedback"],
        } for item in ranking],
        "initial_validation_results": initial_results,
        "revised_validation_results": revised_results,
    }


def process_candidates(path: Path, runtime: dict) -> bool:
    base = base_for(path, "_ToT候选.json")
    validation_path = path.with_name(base + "_ToT验证.json")
    final_path = path.with_name(base + "_ToT最终.json")
    if validation_path.exists() or final_path.exists():
        return False
    payload = read_json(path)
    if payload.get("schema_version") != "tot-candidates-v1":
        raise ValueError("候选文件 schema_version 必须为 tot-candidates-v1")
    print(f"[ToT第一阶段] {path.name}: {len(payload.get('candidates') or [])}个候选", flush=True)
    results = evaluate_candidates(payload, runtime)
    requests = choose_revision_requests(results, int(runtime["max_revision_requests"]))
    validation = {
        "schema_version": "tot-validation-v1",
        "case_id": payload.get("case_id"),
        "source_candidates": path.name,
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "visual_camera_reading": payload.get("visual_camera_reading"),
        "camera": payload.get("camera"),
        "scene_assessment": payload.get("scene_assessment"),
        "traffic_context": payload.get("traffic_context"),
        "results": results,
        "revision_requests": requests,
    }
    write_json_atomic(validation_path, validation)
    counts = {name: sum(item["verdict"] == name for item in results) for name in ("pass", "revise", "reject")}
    print(f"[ToT分档] PASS={counts['pass']} REVISE={counts['revise']} REJECT={counts['reject']}", flush=True)
    if not requests:
        final = final_payload(payload, results, [])
        write_json_atomic(final_path, final)
        if final["selected_decision"]:
            write_json_atomic(path.with_name(base + "_最终决策.json"), final["selected_decision"])
        print(f"[ToT完成] 无需修订 -> {final_path.name} ({final['status']})", flush=True)
    else:
        print(f"[等待大模型修订] {len(requests)}个候选 -> {validation_path.name}", flush=True)
    return True


def process_revisions(path: Path, runtime: dict) -> bool:
    base = base_for(path, "_ToT修订.json")
    validation_path = path.with_name(base + "_ToT验证.json")
    candidates_path = path.with_name(base + "_ToT候选.json")
    final_path = path.with_name(base + "_ToT最终.json")
    if final_path.exists():
        return False
    if not validation_path.is_file() or not candidates_path.is_file():
        return False
    revisions = read_json(path)
    if revisions.get("schema_version") != "tot-revisions-v1":
        raise ValueError("修订文件 schema_version 必须为 tot-revisions-v1")
    validation = read_json(validation_path)
    original = read_json(candidates_path)
    merged = {**original, "revisions": revisions.get("revisions") or []}
    print(f"[ToT第二阶段] {path.name}: {len(merged['revisions'])}个修订候选", flush=True)
    revised_results = evaluate_candidates(merged, runtime)
    final = final_payload(original, validation.get("results") or [], revised_results)
    write_json_atomic(final_path, final)
    if final["selected_decision"]:
        write_json_atomic(path.with_name(base + "_最终决策.json"), final["selected_decision"])
    print(f"[ToT完成] {final_path.name} ({final['status']}, selected={final['selected_candidate_id']})", flush=True)
    return True


def process_once(output_dir: Path, runtime: dict, state: dict, state_path: Path) -> int:
    processed = 0
    for path in sorted(output_dir.rglob("*_ToT候选.json"), key=lambda item: item.stat().st_mtime):
        # 同一候选为了复测而改名时应视为新任务；仅使用内容哈希会把改名文件
        # 错误地当成已经处理过。路径与内容共同作为幂等键。
        key = "candidate:" + str(path.resolve()) + ":" + file_fingerprint(path)
        if key in state["processed"]:
            continue
        try:
            changed = process_candidates(path, runtime)
            state["processed"][key] = {"time": time.time(), "file": str(path)}
            save_state(state_path, state)
            processed += int(changed)
        except Exception as exc:
            print(f"[候选处理失败] {path.name}: {exc}", flush=True)
    for path in sorted(output_dir.rglob("*_ToT修订.json"), key=lambda item: item.stat().st_mtime):
        key = "revision:" + str(path.resolve()) + ":" + file_fingerprint(path)
        if key in state["processed"]:
            continue
        try:
            changed = process_revisions(path, runtime)
            base = base_for(path, "_ToT修订.json")
            if changed or path.with_name(base + "_ToT最终.json").exists():
                state["processed"][key] = {"time": time.time(), "file": str(path)}
                save_state(state_path, state)
            processed += int(changed)
        except Exception as exc:
            print(f"[修订处理失败] {path.name}: {exc}", flush=True)
    return processed


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="ToT候选/修订 -> 多场景SUMO验证 -> 最优决策")
    parser.add_argument("--output-dir", default="/home/HwHiAiUser/deploy/yolo_output")
    parser.add_argument("--runtime-config", default=str(Path(__file__).with_name("tot_runtime_config.json")))
    parser.add_argument("--state", default="/home/HwHiAiUser/deploy/tot_watcher_state.json")
    parser.add_argument("--interval", type=float, default=5.0)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args(argv)
    output_dir = Path(args.output_dir)
    if not output_dir.is_dir():
        parser.error(f"输出目录不存在: {output_dir}")
    runtime = load_runtime_config(Path(args.runtime_config))
    state_path = Path(args.state)
    state = load_state(state_path)
    while True:
        processed = process_once(output_dir, runtime, state, state_path)
        if args.once:
            if not processed:
                print("[无新ToT任务]", flush=True)
            return 0
        time.sleep(max(1.0, args.interval))


if __name__ == "__main__":
    raise SystemExit(main())
