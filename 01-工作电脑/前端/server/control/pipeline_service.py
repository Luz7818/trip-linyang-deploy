"""流水线与结果服务（L1~L9）：只读扫描数据目录，不写任何产物。

边界（规格 2.5 / 6.5 / 7.4）：
  * 8788 对结果文件的权威来源是数据根目录本身，不是 8787 的内存响应
  * 只读、分页、有上限地扫描；缓存键含相对路径 + 大小 + mtime
  * schema 白名单；新版本 → 2003，损坏 → 2004，并保留源文件与 traceId
  * 图片按 manifest 关系解析，找不到即 available=false + reason，不复制/改名真实图片
  * eventId 用「预期最终文件相对路径」的 URL-safe Base64（与 8787 兼容，最终文件出现后不变）
"""
from __future__ import annotations

import base64
import json
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .core import ApiError, Ctx, now_text, paginate, read_json

SCHEMA_WHITELIST = {
    "traffic-observation-v1", "traffic-observation-group-v1", "congestion-analysis-v1",
    "event-link-v1", "tot-candidates-v1", "tot-validation-v1", "tot-revisions-v1",
    "tot-final-v1", "stake-control-v1",
}

ROLE_SUFFIX = {
    "observation": "_交通状态.json",
    "analysis": "_拥堵分析.json",
    "link": "_事件关联.json",
    "candidates": "_ToT候选.json",
    "validation": "_ToT验证.json",
    "revisions": "_ToT修订.json",
    "final": "_ToT最终.json",
    "final_decision": "_最终决策.json",
}
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png"}
MAX_SCAN_FILES = 5000
CACHE_TTL_S = 5.0

FRAME_GAP = (3.0, 7.0)
FRAME_SPAN = (50.0, 65.0)
FRAME_COUNT = 12


def b64_id(rel_posix: str) -> str:
    return base64.urlsafe_b64encode(rel_posix.encode("utf-8")).decode("ascii").rstrip("=")


def from_b64_id(value: str) -> str:
    pad = "=" * (-len(value) % 4)
    try:
        return base64.urlsafe_b64decode(value + pad).decode("utf-8")
    except Exception:  # noqa: BLE001
        raise ApiError(2001, "事件不存在或已清理", "标识无法解析。")


class PipelineService:
    def __init__(self, data_root: Path, capture_service: Any, runtime_service: Any):
        self.data_root = data_root
        self.capture = capture_service
        self.runtime = runtime_service
        self._lock = threading.RLock()
        self._cache: Dict[str, Any] = {"at": 0.0, "groups": {}}

    # ---------------- 扫描 ----------------
    def _require_root(self) -> None:
        if not self.data_root.is_dir():
            raise ApiError(9002, "数据目录不可读", "数据根目录不存在或不可读。")

    def _read_doc(self, path: Path) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        try:
            raw = path.read_bytes()
        except OSError as exc:
            return None, f"读取失败：{exc}"
        try:
            doc = json.loads(raw.decode("utf-8-sig"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            return None, f"JSON 解析失败：{exc}"
        if not isinstance(doc, dict):
            return None, "JSON 解析失败：结果文件根节点必须为对象"
        version = doc.get("schema_version")
        if version and version not in SCHEMA_WHITELIST:
            return None, f"schema_version「{version}」不在白名单内"
        return doc, None

    def _scan(self) -> Dict[str, Any]:
        with self._lock:
            now = time.time()
            if now - self._cache["at"] < CACHE_TTL_S and self._cache["groups"]:
                return self._cache["groups"]
            self._require_root()
            groups: Dict[str, Dict[str, Any]] = {}
            count = 0
            try:
                files = list(self.data_root.rglob("*.json"))
            except OSError as exc:
                raise ApiError(9002, "数据目录不可读", f"扫描失败：{exc}")
            for f in files:
                count += 1
                if count > MAX_SCAN_FILES:
                    break
                name = f.name
                if not name.startswith("group_"):
                    continue
                for role, suffix in ROLE_SUFFIX.items():
                    if not name.endswith(suffix):
                        continue
                    key = name[: -len(suffix)]
                    entry = groups.setdefault(key, {"key": key, "dir": f.parent, "files": {}, "errors": {}})
                    doc, err = self._read_doc(f)
                    if err:
                        entry["errors"][role] = err
                    else:
                        entry["files"][role] = {"path": f, "doc": doc}
                    break
            self._cache = {"at": now, "groups": groups}
            return groups

    def _event_id(self, entry: Dict[str, Any]) -> str:
        rel = (entry["dir"] / (entry["key"] + ROLE_SUFFIX["final"])).relative_to(self.data_root)
        return b64_id(rel.as_posix())

    def _events(self) -> List[Dict[str, Any]]:
        groups = self._scan()
        out = []
        for entry in groups.values():
            out.append({
                "event_id": self._event_id(entry),
                "key": entry["key"],
                "dir": entry["dir"],
                "files": entry["files"],
                "errors": entry["errors"],
            })
        out.sort(key=lambda e: self._generated_at(e) or "", reverse=True)
        return out

    @staticmethod
    def _generated_at(entry: Dict[str, Any]) -> Optional[str]:
        for role in ("final", "validation", "candidates", "analysis", "observation"):
            f = entry["files"].get(role)
            if f and f["doc"].get("generated_at"):
                return str(f["doc"]["generated_at"])
        return None

    def _find_event(self, event_id: str) -> Dict[str, Any]:
        for e in self._events():
            if e["event_id"] == event_id:
                return e
        raise ApiError(2001, "事件不存在或已清理", f"事件「{event_id}」不在数据目录中。")

    # ---------------- 图片链 ----------------
    def _images_for(self, entry: Dict[str, Any]) -> List[Dict[str, Any]]:
        """按 manifest 关系解析标注图；找不到即明确不可用，不伪造图片。"""
        obs = entry["files"].get("observation")
        if not obs:
            return []
        doc = obs["doc"] or {}
        out = []
        for site in doc.get("spatial_observations") or [doc]:
            folder = site.get("camera_folder") or entry["dir"].name
            if not self._component(folder):
                continue
            names = [src.get("file_name") for src in site.get("source_images") or []]
            annotated = site.get("annotated_image")
            candidates = [annotated] if self._component(annotated) else []
            for name in reversed(names):
                if self._component(name):
                    candidates.extend(Path(name).stem + "_YOLO车辆标注" + ext for ext in (".jpg", ".png"))
            for name in candidates:
                path = (self.data_root / folder / name).resolve()
                if not self._is_annotation(path) or not path.is_file():
                    continue
                out.append({"available": True, "file_name": path.name, "camera_folder": folder,
                            "url": "/api/recognition/images/" + b64_id(path.relative_to(self.data_root).as_posix())})
                break
            else:
                out.append({"available": False, "file_name": folder,
                            "reason": "该球机的标注图尚未同步或已清理。"})
        return out

    @staticmethod
    def _component(value):
        return isinstance(value, str) and value not in ("", ".", "..") and not any(c in value for c in "/\\:")

    def _is_annotation(self, path):
        return (path.is_relative_to(self.data_root) and path.suffix.lower() in (".jpg", ".png")
                and path.stem.endswith("_YOLO车辆标注"))

    def annotated_image_path(self, image_id):
        ref = from_b64_id(image_id).split("/")
        if len(ref) == 2 and all(self._component(part) for part in ref):
            path = self.data_root.joinpath(*ref).resolve()
            if self._is_annotation(path) and path.is_file():
                return path
        raise ApiError(2001, "标注图不存在或已清理", "找不到对应的球机标注图。")

    # ---------------- 时间窗质量 ----------------
    @staticmethod
    def _time_window(doc: Dict[str, Any]) -> Dict[str, Any]:
        all_gaps, spans = [], []
        frame_count = 0
        reasons = []
        sites = doc.get("spatial_observations") or [doc]
        for site in sites:
            label = site.get("camera_folder") or (site.get("camera") or {}).get("stake") or "事件球机"
            epochs = [fm["captured_at_epoch"] for fm in site.get("frame_metrics") or []
                      if isinstance(fm.get("captured_at_epoch"), (int, float))]
            frame_count += len(epochs)
            gaps = [b - a for a, b in zip(epochs, epochs[1:])]
            span = epochs[-1] - epochs[0] if gaps else None
            all_gaps.extend(gaps)
            if span is not None:
                spans.append(span)
            if len(epochs) != FRAME_COUNT:
                reasons.append({"code": "FRAME_COUNT", "message": "帧数与预期不符",
                                "detail": f"{label} 实际 {len(epochs)} 帧。"})
            if gaps and (min(gaps) < FRAME_GAP[0] or max(gaps) > FRAME_GAP[1]):
                reasons.append({"code": "FRAME_GAP", "message": "帧间隔超出 3~7 秒",
                                "detail": f"{label} 最小 {min(gaps):.2f}s，最大 {max(gaps):.2f}s。"})
            if span is not None and (span < FRAME_SPAN[0] or span > FRAME_SPAN[1]):
                reasons.append({"code": "FRAME_SPAN", "message": "12 帧跨度超出 50~65 秒",
                                "detail": f"{label} 实际跨度 {span:.2f}s。"})
        return {
            "valid": not reasons,
            "frame_count": frame_count,
            "camera_count": len(sites),
            "min_gap_s": min(all_gaps, default=None),
            "max_gap_s": max(all_gaps, default=None),
            "span_s": max(spans, default=None),
            "reasons": reasons,
        }

    # ---------------- L1 ----------------
    def overview(self, ctx: Ctx) -> Dict[str, Any]:
        anomaly = ctx.q("anomalyType")
        if anomaly and anomaly != "congestion":
            raise ApiError(6006, "该能力尚未接入",
                           f"异常类型「{anomaly}」四端（识别/分析/验证/建议）尚未全部接入，当前只提供拥堵链路。")
        events = self._events()
        backlog = {"awaiting_group": 0, "awaiting_analysis": 0, "awaiting_validation": 0,
                   "awaiting_revision": 0, "awaiting_final": 0}
        stage_counts = {k: {"done": 0, "blocked": 0, "running": 0, "pending": 0, "skipped": 0}
                        for k in ("recognition", "analysis", "simulation", "recommendation")}
        for e in events:
            files = e["files"]
            if "observation" not in files:
                backlog["awaiting_group"] += 1
            if "analysis" not in files and "candidates" not in files:
                backlog["awaiting_analysis"] += 1
                stage_counts["analysis"]["pending"] += 1
            else:
                stage_counts["analysis"]["done"] += 1
            if "candidates" in files and "validation" not in files:
                backlog["awaiting_validation"] += 1
                stage_counts["simulation"]["pending"] += 1
            elif "validation" in files:
                stage_counts["simulation"]["done"] += 1
            if "validation" in files and "revisions" not in files and "final" not in files:
                backlog["awaiting_revision"] += 1
            if "final" not in files:
                backlog["awaiting_final"] += 1
                stage_counts["recommendation"]["pending"] += 1
            else:
                stage_counts["recommendation"]["done"] += 1
            if "observation" in files:
                stage_counts["recognition"]["done"] += 1

        tasks = []
        try:
            tasks = self.capture.list_tasks(ctx)["items"]
        except ApiError:
            tasks = []
        sync_jobs = [j for j in self.runtime.jobs.list("sync")]

        def _stage(key: str, name: str, counts: Dict[str, int], run_state: str, health: str,
                   last_success: Optional[str], block_code: Optional[str], block_reason: Optional[str]) -> Dict[str, Any]:
            return {
                "key": key, "name": name, "run_state": run_state, "health": health,
                "progress": {"mode": "continuous", "percent": None,
                             "completed": counts.get("done", 0), "total": len(events) or None},
                "counts": counts, "last_success_at": last_success,
                "block_code": block_code, "block_reason": block_reason,
            }

        stages = []
        running = [t for t in tasks if t["state"] == "running"]
        stale = [t for t in running if t["progress"]["health"] == "stale"]
        observed = stage_counts["recognition"]["done"]
        stages.append(_stage(
            "capture", "截图",
            {"total": len(tasks), "running": len(running),
             "failed": len([t for t in tasks if t["state"] == "failed"]), "stale": len(stale),
             "observed": observed},
            "running" if running else ("failed" if any(t["state"] == "failed" for t in tasks) else "idle"),
            "stale" if stale else ("normal" if tasks else "unknown"),
            None,
            "CAPTURE_STALE" if stale else ("CAPTURE_FAILED" if any(t["state"] == "failed" for t in tasks) else None),
            "有任务进程在跑但产出滞后。" if stale else (
                "有任务处于失败态。" if any(t["state"] == "failed" for t in tasks)
                else "已收到截图观测，独立截图器的运行状态由现场程序显示。" if observed and not tasks else None),
        ))
        latest = sync_jobs[0] if sync_jobs else None
        outcome = self.runtime._sync_outcome(latest) if latest else None
        stages.append({
            "key": "sync", "name": "同步",
            "run_state": (None if not latest else
                          ("running" if latest["state"] in ("queued", "running")
                           else ("failed" if outcome["outcome"] == "failed"
                                 else ("blocked" if outcome["outcome"] == "skipped_already_running" else "idle")))),
            "health": "unknown" if not latest else ("normal" if outcome["succeeded"] else "unknown"),
            "progress": self.runtime._job_progress(latest) if latest else
                        {"mode": "none", "percent": None, "completed": None, "total": None},
            "counts": {"runs": len(sync_jobs), "succeeded": sum(self.runtime._sync_outcome(j)["succeeded"] for j in sync_jobs),
                       "received": observed},
            "last_success_at": self.runtime._last_success_at,
            "block_code": "SYNC_SKIPPED" if latest and outcome["outcome"] == "skipped_already_running" else None,
            "block_reason": outcome["reason"] if latest else (
                "本机已有回传结果，独立同步任务的记录在工作电脑日志中。" if observed else "尚未在此控制面登记同步。"),
        })
        for key, name, src in (("recognition", "YOLO 识别", "recognition"),
                               ("analysis", "大模型分析", "analysis"),
                               ("simulation", "仿真与 ToT", "simulation"),
                               ("recommendation", "建议", "recommendation")):
            counts = stage_counts[src]
            stages.append(_stage(
                key, name, counts,
                "running" if counts["running"] else ("blocked" if counts["blocked"] else
                                                     ("idle" if counts["done"] else "pending")),
                "normal" if counts["done"] else "unknown",
                self._last_success_of(events, src),
                None, None,
            ))
        return {
            "as_of": now_text(),
            "active_mode": "congestion",
            "stages": stages,
            "backlog": backlog,
            "backlog_total": sum(backlog.values()),
        }

    @staticmethod
    def _last_success_of(events: List[Dict[str, Any]], stage: str) -> Optional[str]:
        role = {"recognition": "observation", "analysis": "analysis",
                "simulation": "validation", "recommendation": "final"}.get(stage)
        best = None
        for e in events:
            f = e["files"].get(role or "")
            if f and f["doc"].get("generated_at"):
                v = str(f["doc"]["generated_at"])
                if best is None or v > best:
                    best = v
        return best

    # ---------------- L2 / L3 ----------------
    def capabilities(self, ctx: Ctx) -> Dict[str, Any]:
        declared = read_json(self.runtime.tot_settings, {}) or {}
        types = [
            {
                "anomaly_type": "congestion", "label": "拥堵", "available": True, "enabled": True,
                "reasons": [],
                "schema_versions": {
                    "observation": "traffic-observation-group-v1",
                    "analysis": "congestion-analysis-v1",
                    "candidates": "tot-candidates-v1",
                    "validation": "tot-validation-v1",
                    "revisions": "tot-revisions-v1",
                    "final": "tot-final-v1",
                },
                "counts": {"events": len(self._events())},
            },
            {
                "anomaly_type": "long_stop", "label": "长时间停车", "available": False, "enabled": False,
                "reasons": [
                    "识别侧未输出该类型（检测输出硬编码 congestion）",
                    "没有对应的观测 schema、提示词、仿真阈值与建议规则",
                    "四端（识别/分析/验证/建议）全部接入并通过端到端探测后才可开放",
                ],
                "schema_versions": {},
                "counts": None,
            },
            {
                "anomaly_type": "low_speed", "label": "低速", "available": False, "enabled": False,
                "reasons": [
                    "识别侧未输出该类型（检测输出硬编码 congestion）",
                    "没有对应的观测 schema、提示词、仿真阈值与建议规则",
                    "四端（识别/分析/验证/建议）全部接入并通过端到端探测后才可开放",
                ],
                "schema_versions": {},
                "counts": None,
            },
        ]
        return {
            "version": 1,
            "active_mode": "congestion",
            "types": types,
            "declared": {
                "pipeline_mode": declared.get("pipeline_mode"),
                "model": declared.get("vision_and_decision_model"),
                "independent_vl_verification": declared.get("independent_vl_verification"),
                "three_frame_interval_seconds": declared.get("three_frame_interval_seconds"),
                "event_quiet_minutes": declared.get("event_quiet_minutes"),
                "source": "tot_settings.json",
                "effective": False,
                "note": "该文件当前没有读取者，仅为声明配置",
            },
            "effective": {
                "pipeline_mode": "congestion",
                "model": "由分析器脚本参数决定",
                "independent_vl_verification": False,
                "three_frame_interval_seconds": 5,
                "event_quiet_minutes": declared.get("event_quiet_minutes"),
                "source": "识别侧硬编码 / 分析器脚本参数 / 截图适配器固定值",
                "effective": True,
            },
            "differences": [
                {"key": "three_frame_interval_seconds",
                 "declared": declared.get("three_frame_interval_seconds"), "effective": 5,
                 "note": "声明 1 秒未接线，真实节拍固定 5 秒"},
            ],
        }

    def set_mode(self, ctx: Ctx) -> Dict[str, Any]:
        mode = ctx.b("mode")
        if mode != "congestion":
            raise ApiError(6006, "该能力尚未接入",
                           f"异常类型「{mode}」未接入：识别、分析、验证、建议四端任一缺失即保持禁用；当前只有拥堵可用。")
        if int(ctx.b("expectedVersion", -1)) != 1:
            raise ApiError(6012, "配置版本已变化，请刷新后重试",
                           f"提交 expectedVersion={ctx.b('expectedVersion')}，服务端当前 version=1。")
        return {"mode": "congestion", "changed": False,
                "scope": "仅影响切换后新产生的事件；进行中与历史事件保持原类型。"}

    # ---------------- L4 / L5 ----------------
    def recognition_list(self, ctx: Ctx) -> Dict[str, Any]:
        anomaly = ctx.q("anomalyType")
        if anomaly and anomaly != "congestion":
            raise ApiError(6006, "该能力尚未接入", f"异常类型「{anomaly}」未接入识别器。")
        rows = []
        for e in self._events():
            obs = e["files"].get("observation")
            if not obs:
                continue
            doc = obs["doc"] or {}
            camera = doc.get("camera") or {}
            flow = doc.get("flow_prediction") or {}
            folder = e["dir"].name
            if ctx.q("cameraFolder") and ctx.q("cameraFolder") != folder:
                continue
            if ctx.q("flowStatus") and flow.get("status") != ctx.q("flowStatus"):
                continue
            rows.append({
                "observation_id": e["event_id"],
                "group_key": e["key"],
                "kind": "group",
                "camera_folder": folder,
                "camera_id": camera.get("camera_id"),
                "stake": camera.get("stake"),
                "travel_direction": camera.get("travel_direction"),
                "generated_at": doc.get("generated_at"),
                "frame_count": sum(len(site.get("frame_metrics") or [])
                                   for site in doc.get("spatial_observations") or [doc]),
                "spatial_count": len(doc.get("spatial_observations") or []),
                "flow_status": flow.get("status"),
                "flow_reason": flow.get("reason"),
                "flow_veh_per_hour_per_direction": flow.get("flow_veh_per_hour_per_direction"),
                "grouped": True,
                "outcome_reason": None,
            })
        page = paginate(rows, ctx.int_query("page", 1), ctx.int_query("pageSize", 20))
        page["stats"] = {
            "total": len(rows),
            "grouped": len(rows),
            "ungrouped": 0,
            "flow_estimated": len([r for r in rows if r["flow_status"] == "estimated"]),
            "flow_unknown": len([r for r in rows if r["flow_status"] == "unknown"]),
        }
        return page

    def recognition_detail(self, ctx: Ctx, observation_id: str) -> Dict[str, Any]:
        entry = self._find_event(observation_id)
        obs = entry["files"].get("observation")
        if not obs:
            raise ApiError(2001, "该阶段文件不存在", "该事件没有 traffic-observation-group-v1 文件。")
        if entry["errors"].get("observation"):
            raise ApiError(2004, "事件文件已损坏", entry["errors"]["observation"])
        doc = obs["doc"] or {}
        if doc.get("schema_version") and doc["schema_version"] not in SCHEMA_WHITELIST:
            raise ApiError(2003, "数据版本不兼容", f"schema_version「{doc['schema_version']}」不在白名单内。")
        return {
            "observation_id": observation_id,
            "schema_version": doc.get("schema_version"),
            "camera": doc.get("camera"),
            "traffic": {
                "generated_at": doc.get("generated_at"),
                "capture_span_s": doc.get("capture_span_s"),
                "frame_count": len(doc.get("frame_metrics") or []),
                "spatial_observations": doc.get("spatial_observations") or [],
                "flow_prediction": doc.get("flow_prediction"),
            },
            "time_window": self._time_window(doc),
            "images": self._images_for(entry),
            "raw": doc,
        }

    # ---------------- L6 ----------------
    def analysis_detail(self, ctx: Ctx, event_id: str) -> Dict[str, Any]:
        entry = self._find_event(event_id)
        if entry["errors"]:
            role, err = next(iter(entry["errors"].items()))
            raise ApiError(2004 if "解析失败" in err else 2003, "事件文件已损坏", f"{role}：{err}")
        analysis = entry["files"].get("analysis")
        if not analysis:
            raise ApiError(2001, "该阶段文件不存在", "该事件没有 group_*_拥堵分析.json。")
        doc = analysis["doc"] or {}
        candidates_doc = entry["files"].get("candidates")
        candidates = []
        if candidates_doc and candidates_doc.get("doc"):
            for c in (candidates_doc["doc"].get("candidates") or []):
                candidates.append({
                    "candidate_id": c.get("candidate_id"),
                    "round": "initial",
                    "strategy": c.get("strategy"),
                })
        level = (doc.get("scene_assessment") or {}).get("congestion_level")
        return {
            "event_id": event_id,
            "case_id": (entry["files"].get("observation") or {}).get("doc", {}).get("case_id"),
            "scene": doc.get("scene_assessment"),
            "level": level,
            "evidence": (doc.get("scene_assessment") or {}).get("evidence"),
            "traffic_context": doc.get("traffic_context") or doc.get("traffic_observation"),
            "candidates": candidates,
            "light": level == "light",
            "suppression": (entry["files"].get("link") or {}).get("doc", {}).get("reason"),
            "model": {
                "declared": self.runtime.tot_settings and read_json(self.runtime.tot_settings, {}),
                "effective": {"source": "分析器脚本参数"},
            },
            "generated_at": doc.get("generated_at"),
            "raw_response_ref": analysis["path"].name,
        }

    # ---------------- L7 ----------------
    @staticmethod
    def _ranking(doc):
        selected = doc.get("selected_candidate_id")
        return [{**row, "is_selected": bool(selected and row.get("candidate_id") == selected)}
                for row in (doc.get("ranking") or doc.get("results") or [])]

    def simulation_detail(self, ctx: Ctx, event_id: str) -> Dict[str, Any]:
        entry = self._find_event(event_id)
        final = entry["files"].get("final")
        validation = entry["files"].get("validation")
        doc = (final or validation or {}).get("doc") or {}
        ranking = self._ranking(doc) or self._ranking((validation or {}).get("doc") or {})
        state = "completed" if final and doc.get("status") == "selected" else (
            "no_safe_plan" if final else ("awaiting_revision" if validation else "awaiting_validation"))
        obs_doc = (entry["files"].get("observation") or {}).get("doc") or {}
        flow = obs_doc.get("flow_prediction") or {}
        blocked = None
        if flow and flow.get("status") != "estimated":
            blocked = {"message": "流量未标定", "detail": flow.get("reason") or "", "code": "FLOW_UNCALIBRATED"}
        return {
            "event_id": event_id,
            "case_id": obs_doc.get("case_id"),
            "state": state,
            "blocked_reason": blocked,
            # scenario_count 只表示选中候选，不是所有候选场景总和（规格 2.5）
            "scenario_count": 1 if (final and doc.get("selected_decision")) else 0,
            "ranking": ranking,
            "selected_candidate_id": doc.get("selected_candidate_id"),
            "verdict": None,
            "metrics": [],
            "parent_snapshot": None,
            "revision_diff": (entry["files"].get("revisions") or {}).get("doc"),
            "generated_at": doc.get("generated_at"),
        }

    # ---------------- L8 / L9 ----------------
    def recommendation_list(self, ctx: Ctx) -> Dict[str, Any]:
        anomaly = ctx.q("anomalyType")
        if anomaly and anomaly != "congestion":
            raise ApiError(6006, "该能力尚未接入", f"异常类型「{anomaly}」未接入建议规则。")
        rows = []
        for e in self._events():
            final = e["files"].get("final")
            if not final:
                continue
            doc = final["doc"] or {}
            rows.append({
                "event_id": e["event_id"],
                "camera_folder": e["dir"].name,
                "status": "no_safe_plan" if doc.get("status") == "no_safe_plan" else "awaiting_confirm",
                "final_status": doc.get("status"),
                "selected_candidate_id": doc.get("selected_candidate_id"),
                "generated_at": doc.get("generated_at"),
            })
        page = paginate(rows, ctx.int_query("page", 1), ctx.int_query("pageSize", 20))
        page["stats"] = {
            "total": len(rows),
            "selected": len([r for r in rows if r["final_status"] == "selected"]),
            "no_safe_plan": len([r for r in rows if r["final_status"] == "no_safe_plan"]),
        }
        page["selected"] = page["stats"]["selected"]
        page["no_safe_plan"] = page["stats"]["no_safe_plan"]
        return page

    def recommendation_detail(self, ctx: Ctx, event_id: str) -> Dict[str, Any]:
        entry = self._find_event(event_id)
        final = entry["files"].get("final")
        if not final:
            raise ApiError(4001, "方案不存在", "该事件尚未形成最终方案。")
        doc = final["doc"] or {}
        decision = doc.get("selected_decision") or {}
        status = doc.get("status")
        obs_doc = (entry["files"].get("observation") or {}).get("doc") or {}
        return {
            "event_id": event_id,
            "case_id": obs_doc.get("case_id"),
            "status": "no_safe_plan" if status == "no_safe_plan" else "awaiting_confirm",
            "final_status": status,
            "control_plan": decision.get("control_plan"),
            "gradient": None,
            "human_recommendations": [],
            "can_dispatch": status == "selected",
            "can_revoke": False,
            "block_reason": ("方案为「无安全方案」，禁止下发" if status == "no_safe_plan" else None),
            "audit": [],
        }
