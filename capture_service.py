"""截图任务中心服务（K1~K16）。

业务规则（规格 4.2 / 4.3 / 4.4 / 4.5）：
  * 一个通道全系统最多一个未删除任务；一个任务只能绑一个通道
  * outputSubdir 由服务端派生，必须等于 channelFolder，不开放任意手改
  * 间隔当前只接受 5000ms（真实链路固定 5 秒）
  * 编辑 / 删除 / 启停带 version 乐观并发，冲突 6012
  * 写操作带 request_id，同一 ID 重放返回首次结果
  * 状态对账：重启后按 PID 身份 + 进程创建时间 + 心跳确认，不能只看 pid 文件
  * 进程状态（running）与产物新鲜度（health）分开；percent 恒为 null
"""
from __future__ import annotations

import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

from . import procs
from .channels import ChannelCatalog
from .core import (ApiError, AuditLog, Ctx, RequestIndex, atomic_write_json, new_id,
                   now_text, paginate, read_json, redact)
from .jobs import JobRunner, JobStore, MutexGroups
from .paths import ensure_writable_dir, resolve_within
from .screenshot import FIXED_INTERVAL_MS, ScreenshotAdapter, normalize_region

RECONCILE_INTERVAL_S = 5          # 一个轮询周期内必须完成对账（规格 4.5）
TRIAL_TTL_S = 600                 # 试拍记录有效期：10 分钟内可据此启动
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png"}

STATES = ("not_started", "running", "paused", "failed", "completed")
STATE_TEXT = {
    "not_started": "未启动", "running": "运行中", "paused": "已暂停",
    "failed": "失败", "completed": "已完成",
}
FIXED_INTERVAL = FIXED_INTERVAL_MS
STALE_FACTOR = 3


class CaptureService:
    def __init__(self, runtime_dir: Path, channels: ChannelCatalog, jobs: JobStore,
                 runner: JobRunner, groups: MutexGroups, audit: AuditLog,
                 approved_roots: List[Path], default_output_root: Path):
        self.state_path = runtime_dir / "state" / "capture_tasks.json"
        self.images_path = runtime_dir / "state" / "capture_images.json"
        self.config_path = runtime_dir / "config" / "capture.runtime.json"
        self.channels = channels
        self.jobs = jobs
        self.runner = runner
        self.groups = groups
        self.audit = audit
        self.approved_roots = approved_roots
        self.default_output_root = default_output_root
        self.adapter = ScreenshotAdapter(runtime_dir)
        self.requests = RequestIndex(runtime_dir / "state" / "capture_requests.json")
        self._lock = threading.RLock()
        self._tasks: List[Dict[str, Any]] = read_json(self.state_path, []) or []
        self._config: Dict[str, Any] = read_json(self.config_path, {}) or self._default_config()
        self._selections: Dict[str, Dict[str, Any]] = {}
        self._selection_lock = threading.Lock()
        self.reconcile_on_start()
        self._start_watchdog()

    # ---------------- 配置 ----------------
    def _default_config(self) -> Dict[str, Any]:
        return {
            "schema_version": "capture-config-v1",
            "version": 1,
            "output_root": str(self.default_output_root),
            "default_interval_ms": FIXED_INTERVAL,
            "approved_roots": [str(p) for p in self.approved_roots],
            "coordinated_roots": [str(self.default_output_root)],
            "constraints": {
                "min_region_size": 5,
                "fixed_interval_ms": FIXED_INTERVAL,
                "frame_count": 12,
                "frame_gap_seconds": [3, 7],
                "frame_span_seconds": [50, 65],
                "max_tasks_per_channel": 1,
            },
            "declared": {
                "three_frame_interval_seconds": 1,
                "source": "tot_settings.json（声明值，当前无读取者）",
                "effective": False,
            },
            "effective": {
                "interval_ms": FIXED_INTERVAL,
                "source": "截图适配器固定值",
                "effective": True,
            },
        }

    def _persist_config(self) -> None:
        atomic_write_json(self.config_path, self._config)

    def _persist_tasks(self) -> None:
        atomic_write_json(self.state_path, self._tasks)

    # ---------------- 启动对账 + 周期巡检 ----------------
    def reconcile_on_start(self) -> List[str]:
        """控制面重启后重新对账：不能仅因 pid 文件存在就恢复「运行中」。"""
        return self.reconcile_running(reason="控制面重启")

    def reconcile_running(self, reason: str = "周期巡检") -> List[str]:
        """对账所有 running 任务：PID 身份不符 / 进程消失 → 一个轮询周期内落失败态。

        规格 4.5：杀掉受管进程后一个轮询周期内落失败态，不得永久显示「运行中」。
        暂停 / 已完成 / 失败的任务不参与对账（暂停时运行器本就已停止）。
        """
        changed: List[str] = []
        with self._lock:
            for task in self._tasks:
                if task.get("deleted"):
                    continue
                if task.get("state") != "running":
                    continue
                task_id = task["task_id"]
                if self.adapter.runner_alive(task_id):
                    continue
                task["state"] = "failed"
                task["desired_state"] = None
                task["next_capture_at"] = None
                task["end_reason"] = "runner_exited"
                task["last_error"] = {
                    "code": 6005,
                    "message": "控制动作执行失败",
                    "detail": (f"{reason}：受管截图进程已退出或身份不符（PID 不存在、进程创建时间不符），"
                               "任务落失败态，未恢复为运行中。"),
                    "trace_id": "",
                    "at": now_text(),
                }
                task["updated_at"] = now_text()
                changed.append(task_id)
            if changed:
                self._persist_tasks()
        for tid in changed:
            self.jobs.append_log(tid, "error", "reconcile", "受管进程消失，任务落失败态")
        return changed

    def _start_watchdog(self) -> None:
        """后台巡检：把「进程在跑」与「任务健康」分开，进程消失即落失败态。"""
        import threading
        self._stop_watchdog = threading.Event()

        def _loop() -> None:
            while not self._stop_watchdog.wait(RECONCILE_INTERVAL_S):
                try:
                    self.reconcile_running()
                except Exception:  # noqa: BLE001 - 巡检异常不能影响主流程
                    continue

        thread = threading.Thread(target=_loop, name="capture-reconcile", daemon=True)
        thread.start()
        self._watchdog_thread = thread

    # ---------------- 读取 ----------------
    def _live(self) -> List[Dict[str, Any]]:
        return [t for t in self._tasks if not t.get("deleted")]

    def _find(self, task_id: str) -> Dict[str, Any]:
        for t in self._tasks:
            if t["task_id"] == task_id and not t.get("deleted"):
                return t
        raise ApiError(6001, "截图任务不存在", f"任务「{task_id}」不存在或已删除。")

    def _channel_or_none(self, folder: str) -> Optional[Dict[str, Any]]:
        return self.channels.by_folder(folder)

    def _output_dir(self, task: Dict[str, Any]) -> Path:
        root = resolve_within(self.approved_roots, task["output_root"])
        # 子目录由服务端拼接：必须等于通道目录
        return root / task["channel_folder"]

    def _health(self, task: Dict[str, Any]) -> Dict[str, Any]:
        """产物新鲜度（health）与进程状态（state）必须分开。

        ⚠️ 单位统一用「秒」比较：interval_ms 是毫秒，age 来自 total_seconds() 是秒，
        直接比较会导致滞后判定永不触发（需要 15000 秒 ≈ 4.2 小时）。
        """
        interval_ms = int(task.get("interval_ms") or FIXED_INTERVAL)
        threshold_ms = interval_ms * STALE_FACTOR
        threshold_s = threshold_ms / 1000.0
        if task.get("state") != "running":
            return {"health": "unknown", "reason": "任务未在运行，无法判断产物新鲜度。",
                    "threshold_ms": threshold_ms}
        state = self.adapter.runner_state(task["task_id"])
        if not state or not state.get("last_capture_at"):
            return {"health": "unknown", "reason": "尚无成功截图记录。", "threshold_ms": threshold_ms}
        from datetime import datetime
        try:
            last = datetime.strptime(state["last_capture_at"], "%Y-%m-%d %H:%M:%S")
        except (ValueError, TypeError):
            return {"health": "unknown", "reason": "状态文件时间无法解析。", "threshold_ms": threshold_ms}
        age_s = (datetime.now() - last).total_seconds()
        if age_s > threshold_s:
            return {"health": "stale",
                    "reason": f"已 {int(age_s)} 秒没有新图（阈值 {int(threshold_s)} 秒），进程在跑但产出滞后。",
                    "threshold_ms": threshold_ms}
        return {"health": "normal", "reason": "", "threshold_ms": threshold_ms}

    def _progress(self, task: Dict[str, Any]) -> Dict[str, Any]:
        state = self.adapter.runner_state(task["task_id"]) or {}
        health = self._health(task)
        return {
            "mode": "continuous",
            # 连续任务只有计数与心跳，不伪造总进度
            "percent": None,
            "completed": int(state.get("captured_count") or task.get("captured_count") or 0),
            "total": None,
            "captured_count": int(state.get("captured_count") or task.get("captured_count") or 0),
            "interval_ms": int(task.get("interval_ms") or FIXED_INTERVAL),
            "last_capture_at": state.get("last_capture_at") or task.get("last_capture_at"),
            "next_capture_at": state.get("next_capture_at") or task.get("next_capture_at"),
            "health": health["health"],
            "health_reason": health["reason"],
            "stale_threshold_ms": health["threshold_ms"],
        }

    def _actions(self, task: Dict[str, Any]) -> Dict[str, Any]:
        s = task.get("state")
        running = s == "running"
        paused = s == "paused"
        return {
            "can_start": s in ("not_started", "paused", "failed", "completed"),
            "can_pause": running,
            "can_stop": running or paused or s == "failed",
            "can_edit": not (running or paused),
            "can_delete": not (running or paused),
            "can_capture_once": True,
            "blocked_reason": "运行中或暂停中的任务必须先正常停止，才能改绑、改目录或删除。" if (running or paused) else "",
        }

    def _view(self, task: Dict[str, Any]) -> Dict[str, Any]:
        channel = self._channel_or_none(task["channel_folder"])
        sinfo = self.adapter.stream_info(task["task_id"])
        is_running = task.get("state") == "running"
        return {
            "task_id": task["task_id"],
            "name": task["name"],
            "version": task["version"],
            "channel_folder": task["channel_folder"],
            "channel": channel,
            "region": task["region"],
            "output_root": task["output_root"],
            "output_subdir": task["output_subdir"],
            "interval_ms": int(task.get("interval_ms") or FIXED_INTERVAL),
            "state": task.get("state"),
            "state_text": STATE_TEXT.get(task.get("state"), task.get("state")),
            "desired_state": task.get("desired_state"),
            "end_reason": task.get("end_reason"),
            "progress": self._progress(task),
            "latest_capture": task.get("latest_capture"),
            "last_error": task.get("last_error"),
            "last_job_id": task.get("last_job_id"),
            # 试拍门禁状态：前端据此禁用行内启动；服务端启动时仍会再复验一次
            "trial": self._trial_ok(task),
            "actions": self._actions(task),
            "binding_status": "bound" if channel else "invalid",
            "capture_engine": sinfo.get("engine"),
            "stream_fps": sinfo.get("fps_actual"),
            "stream_url": f"/api/capture/tasks/{task['task_id']}/stream" if is_running else None,
            "created_at": task.get("created_at"),
            "updated_at": task.get("updated_at"),
        }

    def _coverage(self) -> Dict[str, Any]:
        items = self.channels.items()
        live = self._live()
        by_folder: Dict[str, int] = {}
        for t in live:
            by_folder[t["channel_folder"]] = by_folder.get(t["channel_folder"], 0) + 1
        bound = sum(1 for c in items if by_folder.get(c["folder"], 0) == 1)
        conflict = sum(1 for c in items if by_folder.get(c["folder"], 0) > 1)
        total = len(items)
        return {
            "total": total,
            "bound": bound,
            "unbound": total - bound - conflict,
            "conflict": conflict,
            "coverage": round(bound * 100.0 / total, 1) if total else None,
        }

    # ---------------- 绑定校验 ----------------
    def validate_binding(self, body: Dict[str, Any], task_id: Optional[str] = None) -> Dict[str, Any]:
        errors: List[Dict[str, Any]] = []
        warnings: List[Dict[str, Any]] = []
        folder = body.get("channelFolder") or body.get("channel_folder")
        channel = self._channel_or_none(folder) if folder else None
        if not channel:
            errors.append({"code": 3001, "field": "channelFolder", "message": "通道未登记",
                           "detail": f"通道目录「{folder}」不在 camera_channels.json 中。"})

        for t in self._live():
            if task_id and t["task_id"] == task_id:
                continue
            if t["channel_folder"] == folder:
                errors.append({"code": 6003, "field": "channelFolder", "message": "通道已绑定其他任务",
                               "detail": f"通道「{folder}」已绑定任务「{t['name']}」，一个通道全系统最多一个未删除任务。"})
                break

        subdir = body.get("outputSubdir") or body.get("output_subdir")
        if subdir and subdir != folder:
            errors.append({"code": 6003, "field": "outputSubdir", "message": "输出子目录必须等于通道目录",
                           "detail": f"outputSubdir「{subdir}」与通道目录「{folder}」不一致。"})

        region = None
        try:
            region = normalize_region(body.get("region"), procs.virtual_screen())
        except ApiError as exc:
            errors.append({"code": exc.code, "field": "region", "message": exc.message, "detail": exc.detail})

        interval = int(body.get("intervalMs") or body.get("interval_ms")
                       or self._config.get("default_interval_ms") or FIXED_INTERVAL)
        if interval != FIXED_INTERVAL:
            errors.append({"code": 6006, "field": "intervalMs", "message": "截图间隔暂不支持自定义",
                           "detail": f"当前链路固定 {FIXED_INTERVAL // 1000} 秒；{interval}ms 只有在新适配器"
                                     "同时满足三帧 3~7 秒与 12 帧 50~65 秒时间窗后才可开放。"})

        output_root = body.get("outputRoot") or body.get("output_root") or self._config.get("output_root")
        try:
            root = resolve_within(self.approved_roots, output_root)
            if root not in [Path(p) for p in self._config.get("coordinated_roots", [])]:
                warnings.append({"code": 6006, "field": "outputRoot", "message": "非全链路协调根目录",
                                 "detail": "同步与清理仍硬编码默认根目录，切换需三处协调支持，当前不可生效。"})
        except ApiError as exc:
            errors.append({"code": exc.code, "field": "outputRoot", "message": exc.message, "detail": exc.detail})

        return {
            "valid": not errors,
            "errors": errors,
            "warnings": warnings,
            "normalized_binding": {
                "channel_folder": folder,
                "output_root": output_root,
                "output_subdir": folder,
                "interval_ms": interval,
                "region": region,
                "channel": channel,
            },
            "pipeline_ready": False,
            "pipeline_ready_reason": "单路绑定不等于三机组合就绪：需业务确认同 carriageway + travel_direction 的"
                                     "三个不同 camera_id，且事件点为空间中间球机。",
        }

    # ---------------- K1 / K3 ----------------
    def list_tasks(self, ctx: Ctx) -> Dict[str, Any]:
        states = ctx.q("state")
        folder = ctx.q("channelFolder")
        base = [t for t in self._live() if not folder or t["channel_folder"] == folder]
        if states:
            wanted = states.split(",") if isinstance(states, str) else states
            items = [t for t in base if t.get("state") in wanted]
        else:
            items = base
        views = [self._view(t) for t in items]
        stats = {"total": len(base), "not_started": 0, "running": 0, "paused": 0, "failed": 0,
                 "completed": 0, "health_normal": 0, "health_stale": 0, "health_unknown": 0}
        for v in views:
            stats[v["state"]] = stats.get(v["state"], 0) + 1
            stats["health_" + v["progress"]["health"]] = stats.get("health_" + v["progress"]["health"], 0) + 1
        page = paginate(views, ctx.int_query("page", 1), ctx.int_query("pageSize", 20))
        page["stats"] = stats
        page["coverage"] = self._coverage()
        page["as_of"] = now_text()
        return page

    def detail(self, ctx: Ctx, task_id: str) -> Dict[str, Any]:
        task = self._find(task_id)
        view = self._view(task)
        job = None
        if task.get("last_job_id"):
            try:
                job = self.jobs.get(task["last_job_id"])
            except ApiError:
                job = None
        return {
            "task": view,
            "job": job,
            "trial": self._trial_ok(task),
            "latest_capture": view["latest_capture"],
            "binding": self.validate_binding({
                "channelFolder": task["channel_folder"],
                "region": task["region"],
                "outputRoot": task["output_root"],
                "outputSubdir": task["output_subdir"],
                "intervalMs": task.get("interval_ms"),
            }, task_id=task_id),
            "progress": view["progress"],
            "last_error": view["last_error"],
            "as_of": now_text(),
        }

    # ---------------- K2 / K4 / K5 ----------------
    def create(self, ctx: Ctx) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        body = ctx.body
        check = self.validate_binding(body)
        if not check["valid"]:
            first = check["errors"][0]
            raise ApiError(first["code"], first["message"], first["detail"],
                           {"errors": check["errors"], "warnings": check["warnings"]})
        folder = body.get("channelFolder")
        with self._lock:
            task = {
                "task_id": new_id("cap"),
                "name": body.get("name"),
                "version": 1,
                "channel_folder": folder,
                "region": check["normalized_binding"]["region"],
                "output_root": check["normalized_binding"]["output_root"],
                # 子目录只由服务端派生
                "output_subdir": folder,
                "interval_ms": check["normalized_binding"]["interval_ms"],
                "state": "not_started",
                "desired_state": None,
                "captured_count": 0,
                "last_capture_at": None,
                "next_capture_at": None,
                "latest_capture": None,
                "last_error": None,
                "last_job_id": None,
                "created_at": now_text(),
                "updated_at": now_text(),
            }
            self._tasks.append(task)
            self._persist_tasks()
        self.audit.write("capture.create", task["task_id"], "success", ctx,
                         {"channel": folder})
        result = {"task": self._view(task), "binding": check}
        self.requests.put(ctx.b("requestId"), result)
        return result

    def update(self, ctx: Ctx, task_id: str) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        body = ctx.body
        with self._lock:
            task = self._find(task_id)
            if task.get("state") in ("running", "paused"):
                raise ApiError(6002, "当前状态不允许该操作",
                               "运行中或暂停中的任务必须先正常停止，才能改绑、改目录或编辑。")
            if int(body.get("version", -1)) != int(task["version"]):
                raise ApiError(6012, "配置版本已变化，请刷新后重试",
                               f"提交 version={body.get('version')}，服务端当前 version={task['version']}。")
            candidate = {
                "channelFolder": body.get("channelFolder") or task["channel_folder"],
                "region": body.get("region") or task["region"],
                "outputRoot": body.get("outputRoot") or task["output_root"],
                "outputSubdir": body.get("outputSubdir", task["output_subdir"]),
                "intervalMs": body.get("intervalMs") or task.get("interval_ms"),
            }
            check = self.validate_binding(candidate, task_id=task_id)
            if not check["valid"]:
                first = check["errors"][0]
                raise ApiError(first["code"], first["message"], first["detail"], {"errors": check["errors"]})
            task["name"] = body.get("name") or task["name"]
            task["channel_folder"] = check["normalized_binding"]["channel_folder"]
            task["region"] = check["normalized_binding"]["region"]
            task["output_root"] = check["normalized_binding"]["output_root"]
            task["output_subdir"] = task["channel_folder"]
            task["interval_ms"] = check["normalized_binding"]["interval_ms"]
            task["version"] += 1
            task["updated_at"] = now_text()
            self._persist_tasks()
        self.audit.write("capture.update", task_id, "success", ctx)
        result = {"task": self._view(task), "binding": check}
        self.requests.put(ctx.b("requestId"), result)
        return result

    def remove(self, ctx: Ctx, task_id: str) -> Dict[str, Any]:
        cached = self.requests.get(ctx.q("requestId"))
        if cached:
            return cached
        with self._lock:
            task = self._find(task_id)
            if task.get("state") in ("running", "paused"):
                raise ApiError(6002, "当前状态不允许该操作", "运行中或暂停中的任务必须先正常停止才能删除。")
            if int(ctx.q("version", -1)) != int(task["version"]):
                raise ApiError(6012, "配置版本已变化，请刷新后重试",
                               f"提交 version={ctx.q('version')}，服务端当前 version={task['version']}。")
            task["deleted"] = True
            task["updated_at"] = now_text()
            self._persist_tasks()
        self.audit.write("capture.remove", task_id, "success", ctx)
        result = {"deleted": True, "task_id": task_id}
        self.requests.put(ctx.q("requestId"), result)
        return result

    # ---------------- K6 / K7 / K8 ----------------
    def _require_version(self, task: Dict[str, Any], body: Dict[str, Any]) -> None:
        if int(body.get("version", -1)) != int(task["version"]):
            raise ApiError(6012, "配置版本已变化，请刷新后重试",
                           f"提交 version={body.get('version')}，服务端当前 version={task['version']}。")

    # ---------------- 试拍记录（S5：服务端复验，不能只靠前端禁用） ----------------
    def _trial_ok(self, task: Dict[str, Any]) -> Dict[str, Any]:
        trial = task.get("last_trial")
        if not trial:
            return {"ok": False, "reason": "该任务没有单路试拍记录；启动前必须先试拍并确认「画面—桩号—侧别—方向—目录」一致。"}
        try:
            from datetime import datetime
            at = datetime.strptime(trial["captured_at"], "%Y-%m-%d %H:%M:%S")
        except (KeyError, ValueError, TypeError):
            return {"ok": False, "reason": "试拍记录时间无法解析，请重新试拍。"}
        age = (datetime.now() - at).total_seconds()
        if age > TRIAL_TTL_S:
            return {"ok": False, "reason": f"试拍记录已过期（{int(age)} 秒前，超过 {TRIAL_TTL_S} 秒），请重新试拍。"}
        # 试拍后绑定被改过 → 旧试拍不能作为启动依据
        if (trial.get("channel_folder") != task["channel_folder"]
                or trial.get("output_root") != task["output_root"]
                or trial.get("region") != task["region"]):
            return {"ok": False, "reason": "试拍之后绑定或区域已被修改，请重新试拍确认。"}
        return {"ok": True, "reason": ""}

    def _register_image(self, image_id: str, path: Path) -> None:
        data = read_json(self.images_path, {}) or {}
        data[image_id] = {"path": str(path), "at": now_text()}
        atomic_write_json(self.images_path, data)

    def image_path(self, image_id: str) -> Path:
        """按图片 ID 解析服务端自己产出的试拍图片（客户端只传 ID，不接受任意路径）。"""
        data = read_json(self.images_path, {}) or {}
        entry = data.get(image_id)
        if not entry:
            raise ApiError(6011, "运行记录不存在或已过期", f"图片「{image_id}」不存在或已过期。")
        raw = entry.get("path")
        if not raw:
            raise ApiError(6011, "运行记录不存在或已过期", f"图片「{image_id}」没有可读路径。")
        # 白名单：必须落在批准根目录内，拒绝 .. / UNC / 重解析点逃逸
        resolved = resolve_within(self.approved_roots, raw, must_exist=True)
        if resolved.suffix.lower() not in IMAGE_SUFFIXES:
            raise ApiError(6004, "路径不在允许范围内", "只允许读取图片扩展名的文件。")
        if not resolved.is_file():
            raise ApiError(6011, "运行记录不存在或已过期", "图片文件不存在。")
        return resolved

    def start(self, ctx: Ctx, task_id: str) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        with self._lock:
            task = self._find(task_id)
            self._require_version(task, ctx.body)
            if task.get("state") == "running":
                raise ApiError(6002, "当前状态不允许该操作", "任务已在运行中。")
            check = self.validate_binding({
                "channelFolder": task["channel_folder"], "region": task["region"],
                "outputRoot": task["output_root"], "outputSubdir": task["output_subdir"],
                "intervalMs": task.get("interval_ms"),
            }, task_id=task_id)
            if not check["valid"]:
                first = check["errors"][0]
                raise ApiError(first["code"], first["message"], first["detail"], {"errors": check["errors"]})
            # S5：服务端复验试拍记录，前端禁用不能当安全边界
            trial = self._trial_ok(task)
            if not trial["ok"]:
                raise ApiError(6002, "当前状态不允许该操作", trial["reason"])
            out_dir = self._output_dir(task)
            ensure_writable_dir(out_dir.parent)
            self.groups.acquire("capture_runner:" + task_id, task_id)
            job = self.jobs.create("capture_start", [{"key": "start", "detail": "启动截图运行器"}],
                                   {"task_id": task_id})
            task["desired_state"] = "running"
            task["last_job_id"] = job["job_id"]
            task["version"] += 1
            task["updated_at"] = now_text()
            self._persist_tasks()
            snapshot = dict(task)

        # S4：不在持锁时同步等待子进程，提交作业后立即返回
        def _work(job_doc: Dict[str, Any]) -> None:
            job_id = job_doc["job_id"]
            record = self.adapter.start_runner(snapshot, out_dir)
            with self._lock:
                t = self._find(task_id)
                t["state"] = "running"
                t["desired_state"] = "running"
                t["last_error"] = None
                t["updated_at"] = now_text()
                self._persist_tasks()
            eng = record.get("engine", "gdi")
            eng_label = "DXcam 实时流" if eng == "dxcam" else "GDI 兼容模式"
            self.jobs.set_step(job_id, "start", "done", f"运行器已启动（{eng_label}，PID {record['pid']}）")
            self.jobs.update(job_id, exit_code=0, counters={"pid": record["pid"], "engine": eng})
            self.jobs.append_log(job_id, "info", "start", f"运行器已启动（{eng_label}，PID {record['pid']}）")

        self.runner.submit(job, _work, timeout_s=60)
        self.audit.write("capture.start", task_id, "accepted", ctx)
        result = {"task": self._view(self._find(task_id)), "desired_state": "running",
                  "job_id": job["job_id"], "job": self.jobs.get(job["job_id"]), "ack_pending": True}
        self.requests.put(ctx.b("requestId"), result)
        return result

    def pause(self, ctx: Ctx, task_id: str) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        with self._lock:
            task = self._find(task_id)
            self._require_version(task, ctx.body)
            if task.get("state") != "running":
                raise ApiError(6002, "当前状态不允许该操作",
                               f"任务当前状态为「{STATE_TEXT.get(task.get('state'))}」，不允许暂停。")
            job = self.jobs.create("capture_pause", [{"key": "pause", "detail": "暂停截图运行器"}],
                                   {"task_id": task_id})
            task["desired_state"] = "paused"
            task["last_job_id"] = job["job_id"]
            task["version"] += 1
            task["updated_at"] = now_text()
            self._persist_tasks()

        def _work(job_doc: Dict[str, Any]) -> None:
            job_id = job_doc["job_id"]
            self.adapter.stop_runner(task_id)
            with self._lock:
                t = self._find(task_id)
                t["state"] = "paused"
                t["desired_state"] = "paused"
                t["next_capture_at"] = None
                t["updated_at"] = now_text()
                self._persist_tasks()
            self.jobs.set_step(job_id, "pause", "done", "运行器已正常停止，暂停后不再产生新图")
            self.jobs.update(job_id, exit_code=0)
            self.jobs.append_log(job_id, "info", "pause", "运行器已正常停止")

        self.runner.submit(job, _work, timeout_s=60)
        self.audit.write("capture.pause", task_id, "accepted", ctx)
        result = {"task": self._view(self._find(task_id)), "desired_state": "paused",
                  "job_id": job["job_id"], "job": self.jobs.get(job["job_id"]), "ack_pending": True}
        self.requests.put(ctx.b("requestId"), result)
        return result

    def stop(self, ctx: Ctx, task_id: str) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        with self._lock:
            task = self._find(task_id)
            self._require_version(task, ctx.body)
            if task.get("state") not in ("running", "paused", "failed"):
                raise ApiError(6002, "当前状态不允许该操作",
                               f"任务当前状态为「{STATE_TEXT.get(task.get('state'))}」，不可停止。")
            job = self.jobs.create("capture_stop", [{"key": "stop", "detail": "停止截图运行器"}],
                                   {"task_id": task_id})
            task["desired_state"] = None
            task["last_job_id"] = job["job_id"]
            task["version"] += 1
            task["updated_at"] = now_text()
            self._persist_tasks()

        def _work(job_doc: Dict[str, Any]) -> None:
            job_id = job_doc["job_id"]
            self.adapter.stop_runner(task_id)
            with self._lock:
                t = self._find(task_id)
                t["state"] = "completed"
                t["desired_state"] = None
                t["end_reason"] = "operator_stop"
                t["next_capture_at"] = None
                t["updated_at"] = now_text()
                self._persist_tasks()
            self.jobs.set_step(job_id, "stop", "done", "操作员正常停止，任务完成")
            self.jobs.update(job_id, exit_code=0)
            self.jobs.append_log(job_id, "info", "stop", "操作员正常停止")

        self.runner.submit(job, _work, timeout_s=60)
        self.audit.write("capture.stop", task_id, "accepted", ctx)
        result = {"task": self._view(self._find(task_id)), "desired_state": None,
                  "job_id": job["job_id"], "job": self.jobs.get(job["job_id"]), "ack_pending": True}
        self.requests.put(ctx.b("requestId"), result)
        return result

    # ---------------- K9 试拍（异步作业，不阻塞 HTTP） ----------------
    def capture_once(self, ctx: Ctx, task_id: str) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        with self._lock:
            task = self._find(task_id)
            check = self.validate_binding({
                "channelFolder": task["channel_folder"], "region": task["region"],
                "outputRoot": task["output_root"], "outputSubdir": task["output_subdir"],
                "intervalMs": task.get("interval_ms"),
            }, task_id=task_id)
            if not check["valid"]:
                first = check["errors"][0]
                raise ApiError(first["code"], first["message"], first["detail"], {"errors": check["errors"]})
            out_dir = self._output_dir(task)
            ensure_writable_dir(out_dir.parent)
            job = self.jobs.create("capture_once", [{"key": "capture", "detail": "单路试拍"}],
                                   {"task_id": task_id})
            task["last_job_id"] = job["job_id"]
            task["updated_at"] = now_text()
            self._persist_tasks()
            snapshot = dict(task)

        def _work(job_doc: Dict[str, Any]) -> None:
            job_id = job_doc["job_id"]
            shot = self.adapter.capture_once(snapshot, out_dir)
            image_id = new_id("img")
            self._register_image(image_id, Path(shot["file_path"]))
            with self._lock:
                t = self._find(task_id)
                t["captured_count"] = int(t.get("captured_count") or 0) + 1
                t["last_capture_at"] = shot["captured_at"]
                t["latest_capture"] = {
                    "image_id": image_id,
                    "file_name": shot["file_name"],
                    "captured_at": shot["captured_at"],
                    "url": "",
                    "simulated": False,
                }
                # 试拍记录：启动时服务端据此复验
                t["last_trial"] = {
                    "image_id": image_id,
                    "captured_at": shot["captured_at"],
                    "channel_folder": t["channel_folder"],
                    "output_root": t["output_root"],
                    "region": t["region"],
                }
                t["updated_at"] = now_text()
                self._persist_tasks()
            self.jobs.set_step(job_id, "capture", "done", "单路试拍成功")
            self.jobs.update(job_id, exit_code=shot["exit_code"], counters={"captured": 1, "failed": 0})
            self.jobs.append_log(job_id, "info", "capture", "单路试拍成功")

        self.runner.submit(job, _work, timeout_s=120)
        self.audit.write("capture.capture_once", task_id, "accepted", ctx)
        result = {
            "job_id": job["job_id"],
            "job": self.jobs.get(job["job_id"]),
            "ack_pending": True,
            "image": None,
            "binding_summary": {
                "channel_folder": task["channel_folder"],
                "output_root": task["output_root"],
                "output_subdir": task["output_subdir"],
                "region": task["region"],
                "interval_ms": task.get("interval_ms"),
                "simulated": False,
            },
        }
        self.requests.put(ctx.b("requestId"), result)
        return result

    # ---------------- K10 日志 ----------------
    def logs(self, ctx: Ctx, task_id: str) -> Dict[str, Any]:
        task = self._find(task_id)
        job_id = task.get("last_job_id")
        entries: List[Dict[str, Any]] = []
        if job_id:
            data = self.jobs.logs(job_id, ctx.q("cursor"), ctx.int_query("limit", 50))
            entries = data["entries"]
        return {
            "task_id": task_id,
            "state": task.get("state"),
            "entries": entries,
            "next_cursor": f"{job_id}:{entries[-1]['seq']}" if entries and job_id else None,
            "has_more": False,
        }

    # ---------------- K11 / K12 配置 ----------------
    def get_config(self, ctx: Ctx) -> Dict[str, Any]:
        cfg = dict(self._config)
        cap = self.adapter.capability()
        cfg["virtual_screens"] = cap["displays"]
        cfg["virtual_screen_bounds"] = cap["virtual_screen"]
        cfg["interactive_desktop"] = cap["interactive_desktop"]
        cfg["dxcam"] = cap.get("dxcam")
        cfg["default_engine"] = cap.get("default_engine")
        cfg["stream_protocol"] = cap.get("stream_protocol", "mjpeg")
        return cfg

    def update_config(self, ctx: Ctx) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        body = ctx.body
        if int(body.get("version", -1)) != int(self._config.get("version", 1)):
            raise ApiError(6012, "配置版本已变化，请刷新后重试",
                           f"提交 version={body.get('version')}，服务端当前 version={self._config.get('version')}。")
        if any(t.get("state") in ("running", "paused") for t in self._live()):
            raise ApiError(6007, "同类作业正在执行", "仍有运行中或暂停中的任务，配置变更必须在全部停止后原子生效。")
        if body.get("outputRoot"):
            root = resolve_within(self.approved_roots, body["outputRoot"])
            if str(root) not in self._config.get("coordinated_roots", []):
                raise ApiError(6006, "该能力尚未接入",
                               "同步与清理仍硬编码默认根目录，切换需三处协调支持后才可生效。")
            self._config["output_root"] = str(root)
        if body.get("defaultIntervalMs") is not None:
            if int(body["defaultIntervalMs"]) != FIXED_INTERVAL:
                raise ApiError(6006, "该能力尚未接入",
                               f"当前链路固定 {FIXED_INTERVAL // 1000} 秒；自定义间隔需满足三帧 3~7 秒与 12 帧 50~65 秒时间窗。")
            self._config["default_interval_ms"] = FIXED_INTERVAL
        self._config["version"] = int(self._config.get("version", 1)) + 1
        self._persist_config()
        affected = [t["task_id"] for t in self._live() if t["output_root"] != self._config["output_root"]]
        self.audit.write("capture.update_config", "capture.config", "success", ctx)
        result = {
            "config": {"output_root": self._config["output_root"],
                       "default_interval_ms": self._config["default_interval_ms"],
                       "version": self._config["version"]},
            "affected_tasks": affected,
            "revalidated": [{"task_id": tid, "valid": False, "reason": "输出根目录与新配置不一致"} for tid in affected],
        }
        self.requests.put(ctx.b("requestId"), result)
        return result

    # ---------------- K13 ----------------
    def validate(self, ctx: Ctx) -> Dict[str, Any]:
        return self.validate_binding(ctx.body, task_id=ctx.b("taskId"))

    # ---------------- K14 / K15 / K16 原生框选 ----------------
    SELECTION_TIMEOUT_S = 120

    def _selection_expired(self, sel: Dict[str, Any]) -> bool:
        from datetime import datetime, timedelta
        try:
            created = datetime.strptime(sel["created_at"], "%Y-%m-%d %H:%M:%S")
        except (ValueError, TypeError, KeyError):
            return True
        return datetime.now() > created + timedelta(seconds=self.SELECTION_TIMEOUT_S)

    def _refresh_selection(self, sel: Dict[str, Any]) -> Dict[str, Any]:
        """把原生会话的实时结果同步到会话状态（完成 / 取消 / 超时）。"""
        if sel["status"] != "selecting":
            return sel
        result = self.adapter.selection_result(sel["result_path"]) if sel.get("result_path") else None
        if result:
            status = result.get("status")
            if status == "succeeded":
                if sel["kind"] == "region":
                    try:
                        sel["region"] = normalize_region({
                            "x": result.get("x"), "y": result.get("y"),
                            "width": result.get("width"), "height": result.get("height"),
                        }, procs.virtual_screen())
                    except ApiError as exc:
                        sel["status"] = "failed"
                        sel["error"] = {"code": exc.code, "message": exc.message, "detail": exc.detail}
                        return sel
                else:
                    path = result.get("path")
                    try:
                        sel["path"] = str(resolve_within(self.approved_roots, path))
                    except ApiError as exc:
                        sel["status"] = "failed"
                        sel["error"] = {"code": exc.code, "message": exc.message, "detail": exc.detail}
                        return sel
                sel["status"] = "succeeded"
                sel["error"] = None
            else:
                sel["status"] = "cancelled"
            self.adapter.cancel_selection(sel.get("proc"))
            return sel
        if self._selection_expired(sel):
            self.adapter.cancel_selection(sel.get("proc"))
            sel["status"] = "failed"
            sel["error"] = {"code": 6008, "message": "作业超时并已回收",
                            "detail": f"原生选择会话超过 {self.SELECTION_TIMEOUT_S} 秒未完成，已回收；原任务配置不变。"}
        return sel

    def start_selection(self, ctx: Ctx) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        kind = ctx.b("kind")
        with self._selection_lock:
            for sel in self._selections.values():
                self._refresh_selection(sel)
                if sel["status"] == "selecting":
                    raise ApiError(6007, "同类作业正在执行",
                                   f"已有原生选择会话在进行（{sel['selection_id']}），同一交互桌面同时只能有一个。")
            sel_id = new_id("sel")
            started = self.adapter.start_selection(kind, sel_id)
            sel = {
                "selection_id": sel_id,
                "kind": kind,
                "task_id": ctx.b("taskId"),
                "status": "selecting",
                "created_at": now_text(),
                "expires_at": now_text(),
                "simulated": False,
                "region": None,
                "path": None,
                "error": None,
                "proc": started["proc"],
                "result_path": started["result_path"],
            }
            self._selections[sel_id] = sel
        self.audit.write("capture.native_selection.start", sel_id, "success", ctx)
        result = {"selection_id": sel_id, "status": "selecting", "simulated": False, "expires_at": sel["expires_at"]}
        self.requests.put(ctx.b("requestId"), result)
        return result

    def get_selection(self, ctx: Ctx, selection_id: str) -> Dict[str, Any]:
        sel = self._selections.get(selection_id)
        if not sel:
            raise ApiError(6011, "运行记录不存在或已过期", f"选择会话「{selection_id}」不存在或已过期。")
        self._refresh_selection(sel)
        return {
            "selection_id": sel["selection_id"],
            "kind": sel["kind"],
            "status": sel["status"],
            "simulated": sel["simulated"],
            "region": sel["region"],
            "path": sel["path"],
            "error": sel["error"],
            "expires_at": sel["expires_at"],
        }

    def cancel_selection(self, ctx: Ctx, selection_id: str) -> Dict[str, Any]:
        sel = self._selections.get(selection_id)
        if not sel:
            raise ApiError(6011, "运行记录不存在或已过期", f"选择会话「{selection_id}」不存在或已过期。")
        if sel["status"] != "selecting":
            raise ApiError(6002, "当前状态不允许该操作",
                           f"选择会话当前状态为「{sel['status']}」，不可取消。")
        self.adapter.cancel_selection(sel.get("proc"))
        sel["status"] = "cancelled"
        # 取消后原任务配置不变：选择会话从不写任务
        self.audit.write("capture.native_selection.cancel", selection_id, "success", ctx)
        return {"selection_id": selection_id, "status": "cancelled", "task_config_changed": False}

    # ---------------- MJPEG 实时视频流 ----------------
    def live_dxcam(self):
        with self._lock:
            return [{"id": task["task_id"], "label": task["name"],
                     "channel": task["channel_folder"]}
                    for task in self._live() if task["state"] == "running"
                    and self.adapter.dxcam.task_alive(task["task_id"])]

    def stream_chunks(self, ctx: Ctx, task_id: str):
        task = self._find(task_id)
        if task.get("state") != "running":
            raise ApiError(6002, "当前状态不允许该操作",
                           f"任务「{task['name']}」当前未在运行，无法拉取实时监控视频流。")
        fps = ctx.int_query("fps", 10)
        quality = ctx.int_query("quality", 75)
        return self.adapter.mjpeg_stream(task_id, fps=fps, quality=quality)
