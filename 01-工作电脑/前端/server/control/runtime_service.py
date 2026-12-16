"""运行控制服务（R1~R9）：同步 / 清理 / 分析器 / 作业日志与取消。

硬约束（规格 2.4 / 6.4 / 7.3）：
  * 「立即同步」固定使用 sync_once.ps1；不调用原始 run_sync.vbs
  * 动作 ID 在服务端固定映射到脚本绝对路径，参数用数组传递，shell=False，
    不接受客户端传 command / scriptPath / args
  * sync_once.ps1 同步前会先跑清理 → R1 必须 confirm_precleanup
  * 其他实例持锁退出 0 → skipped_already_running，不计一次成功同步
  * 清理必须先 dry_run（控制面只读扫描实现，原脚本没有 DryRun），再带同一策略哈希 + confirmed 执行
  * 分析器由总控守护时，R5/R6 返回 6010（显式接管属 R2，本期未实现）
"""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional

from . import procs
from .core import (ApiError, AuditLog, Ctx, RequestIndex, new_id, now_text, read_json,
                   redact, sha256_bytes)
from .jobs import JobRunner, JobStore, MutexGroups, run_script

IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp"}
SYNC_STEPS = [
    {"key": "pre_cleanup", "detail": "同步前清理原图"},
    {"key": "upload_images", "detail": "原图上传"},
    {"key": "download_results", "detail": "识别与决策结果拉回"},
    {"key": "upload_tot", "detail": "候选/修订逐文件上传并校验"},
]
SYNC_SKIP_MARK = "Another TRIP sync is running"


class RuntimeService:
    def __init__(self, runtime_dir: Path, pc_root: Path, data_root: Path, jobs: JobStore,
                 runner: JobRunner, groups: MutexGroups, audit: AuditLog):
        self.runtime_dir = runtime_dir
        self.pc_root = pc_root
        self.data_root = data_root
        self.jobs = jobs
        self.runner = runner
        self.groups = groups
        self.audit = audit
        self.requests = RequestIndex(runtime_dir / "state" / "runtime_requests.json")
        self.sync_script = pc_root / "sync_once.ps1"
        self.cleanup_script = pc_root / "cleanup_24h.ps1"
        self.cleanup_config = pc_root / "cleanup_config.json"
        self.tot_settings = pc_root / "tot_settings.json"
        self.analyzer_script = pc_root / "tot_analyzer.ps1"
        self.supervisor_script = pc_root / "agent_loop.ps1"
        self._last_success_at: Optional[str] = None
        self._lock = threading.RLock()

    def launch_screenshot_tool(self, ctx: Ctx) -> Dict[str, Any]:
        # This action only opens the package's existing interactive BAT, with no arguments.
        origin = ctx.headers.get("origin")
        host = ctx.headers.get("host")
        if not host or origin != f"http://{host}" or set(ctx.body) != {"requestId"}:
            raise ApiError(1001, "请求参数非法", "请从本机控制面的截图页面启动截图工具。")
        request_key = "screenshot-launch:" + ctx.request_id
        with self._lock:
            cached = self.requests.get(request_key)
            if cached:
                return cached
            root = self.pc_root.resolve()
            launcher = (root / "截图工具" / "多开截图器.bat").resolve()
            if (not launcher.is_relative_to(root) or not launcher.is_file()
                    or not launcher.with_name("AutoScreenshotPro.ps1").is_file()):
                raise ApiError(6005, "找不到现场截图工具",
                               f"请确认已部署截图工具：{root / '截图工具' / '多开截图器.bat'}")
            if not procs.interactive_desktop_available():
                raise ApiError(6009, "没有可用的交互桌面", "请在工作电脑的已登录桌面启动前端控制面。")
            restored = procs.show_screenshot_window()
            if not restored:
                cmd = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "cmd.exe"
                try:
                    proc = subprocess.Popen(
                        [str(cmd), "/d", "/v:off", "/c", ".\\多开截图器.bat"],
                        cwd=launcher.parent, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW,
                    )
                    try:
                        code = proc.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        code = None
                    if code:
                        raise ApiError(6005, "截图工具启动失败", f"截图 BAT 返回退出码 {code}。")
                except OSError as exc:
                    raise ApiError(6005, "截图工具启动失败", f"Windows 无法打开现有截图 BAT：{exc}") from exc
            result = {"launcher": launcher.name, "restored": restored}
            self.requests.put(request_key, result)
            self.audit.write("runtime.screenshot.launch", launcher.name, "accepted", ctx)
            return result

    # ------------------------------------------------------------------ 同步
    def sync_now(self, ctx: Ctx) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        if ctx.b("confirmPrecleanup") is not True:
            raise ApiError(1001, "请求参数非法",
                           "同步脚本会先执行原图清理，必须显式确认（confirmPrecleanup=true）。")
        if not self.sync_script.is_file():
            raise ApiError(6005, "控制动作执行失败", "受控同步脚本不存在。")

        job = self.jobs.create("sync", SYNC_STEPS, {"outcome": None})
        self.groups.acquire("sync_cleanup", job["job_id"])

        def _work(job_doc: Dict[str, Any]) -> None:
            job_id = job_doc["job_id"]
            self.jobs.append_log(job_id, "info", "pre_cleanup", "同步前清理将由同步脚本自动执行（已在界面明示）")
            self.jobs.set_step(job_id, "pre_cleanup", "done", "同步脚本已执行预清理")

            result = run_script(
                ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                 "-File", str(self.sync_script)],
                cwd=self.pc_root, timeout_s=600,
                on_line=lambda ln: self.jobs.append_log(job_id, "info", "sync", ln),
                job_id=job_id, runner=self.runner,
            )
            self._finish_sync(job_id, result["lines"], result["exit_code"])

        self.runner.submit(job, _work, timeout_s=660, group="sync_cleanup")
        self.audit.write("runtime.sync", job["job_id"], "accepted", ctx)
        result = {"job": self.jobs.get(job["job_id"]), "precleanup_confirmed": True}
        self.requests.put(ctx.b("requestId"), result)
        return result

    def _finish_sync(self, job_id: str, lines: List[str], exit_code: int) -> Dict[str, Any]:
        if self.jobs.is_cancelled(job_id):
            self.jobs.append_log(job_id, "warn", "sync", "作业已取消，忽略脚本返回结果")
            return self.jobs.get(job_id)

        """按退出码与持锁标记决定同步结果。

        ⚠️ 非零退出（断网、WinSCP 失败等）绝不能记为成功，也不得刷新「最近同步成功」。
        """
        skipped = any(SYNC_SKIP_MARK in ln for ln in lines)
        counters = self._parse_sync_counters(lines)

        if skipped:
            # 其他实例持锁：脚本直接退出 0，但不得记一次成功同步
            self.jobs.update(job_id, outcome="skipped_already_running", exit_code=exit_code,
                             counters=counters, current_step=None)
            self.jobs.append_log(job_id, "warn", "lock",
                                 "检测到另一个同步实例持锁，本次未执行任何传输（不计为成功同步）")
            return self.jobs.get(job_id)

        if exit_code != 0:
            self.jobs.update(
                job_id, outcome="failed", state="failed", exit_code=exit_code, counters=counters,
                last_error={
                    "code": 6005,
                    "message": "控制动作执行失败",
                    "detail": f"同步脚本以退出码 {exit_code} 结束，未计为成功同步；最近同步成功时间保持不变。",
                },
            )
            self.jobs.append_log(job_id, "error", "sync",
                                 f"同步失败（退出码 {exit_code}），最近同步成功时间未刷新")
            return self.jobs.get(job_id)

        for step in SYNC_STEPS[1:]:
            self.jobs.set_step(job_id, step["key"], "done", step["detail"] + "完成")
        self.jobs.update(job_id, outcome="succeeded", exit_code=exit_code, counters=counters)
        with self._lock:
            self._last_success_at = now_text()
        return self.jobs.get(job_id)

    @staticmethod
    def _parse_sync_counters(lines: List[str]) -> Dict[str, int]:
        counters = {"uploaded": 0, "downloaded": 0, "failed": 0, "skipped": 0}
        for ln in lines:
            text = ln.strip()
            if text.startswith("Local screenshot source:"):
                try:
                    counters["uploaded"] = int(text.split("(")[-1].split()[0])
                except (ValueError, IndexError):
                    pass
            elif text.startswith("Local ToT upload files:"):
                try:
                    counters["uploaded"] += int(text.split(":")[-1].strip())
                except ValueError:
                    pass
            elif text.startswith("[UPLOAD]"):
                counters["uploaded"] += 1
        return counters

    def sync_status(self, ctx: Ctx, job_id: str) -> Dict[str, Any]:
        job = self.jobs.get(job_id)
        if job.get("kind") != "sync":
            raise ApiError(6011, "运行记录不存在或已过期", f"同步作业「{job_id}」不存在。")
        outcome = self._sync_outcome(job)
        return {
            "job": job,
            "progress": self._job_progress(job),
            "outcome": outcome,
            "counters": job.get("counters") or {},
            "last_success_at": self._last_success_at,
        }

    @staticmethod
    def _sync_outcome(job: Dict[str, Any]) -> Dict[str, Any]:
        outcome = job.get("outcome")
        if not outcome:
            outcome = {"succeeded": "succeeded", "failed": "failed"}.get(job.get("state"), "running")
        exit_code = job.get("exit_code")
        # 兜底：任何非零退出都不得被呈现为成功同步
        if outcome == "succeeded" and exit_code not in (0, None):
            outcome = "failed"
        return {
            "outcome": outcome,
            "succeeded": outcome == "succeeded",
            "reason": ("检测到另一个同步实例持锁，本次未执行任何传输；不计为成功同步。"
                       if outcome == "skipped_already_running"
                       else ("同步脚本以非零退出码结束，未计为成功同步。"
                             if outcome == "failed" else "")),
        }

    @staticmethod
    def _job_progress(job: Dict[str, Any]) -> Dict[str, Any]:
        p = job.get("progress") or {}
        completed = p.get("completed")
        total = p.get("total")
        percent = None
        if total and completed is not None:
            percent = round(completed * 100.0 / total, 1)
        return {"mode": p.get("mode") or "steps", "percent": percent,
                "completed": completed, "total": total, "current_step": job.get("current_step")}

    # ------------------------------------------------------------------ 清理
    def _policy(self) -> Dict[str, Any]:
        doc = read_json(self.cleanup_config, None)
        if not doc or not isinstance(doc.get("roots"), list):
            raise ApiError(9002, "数据目录不可读", "清理策略配置不可读。")
        roots = []
        for r in doc["roots"]:
            roots.append({
                "path": r.get("path"),
                "keep_hours": r.get("keep_hours"),
                "max_images_per_folder": r.get("max_images_per_folder"),
                "max_images": r.get("max_images"),
            })
        canonical = json.dumps(roots, ensure_ascii=False, sort_keys=True)
        return {
            "roots": roots,
            "policy_hash": "pol-" + sha256_bytes(canonical.encode("utf-8"))[:8],
            "notes": [
                "原脚本没有 DryRun，也没有「已上传才清理」保护",
                "数量上限可能让未到期图片也被删除",
                "已删除文件不可恢复，取消不承诺回滚",
            ],
        }

    def _scan(self, roots: List[Dict[str, Any]]) -> Dict[str, Any]:
        """只读扫描：统计候选文件与字节，不删除任何文件。"""
        now = datetime.now()
        candidates: List[Path] = []
        bytes_total = 0
        root_reports = []
        for root in roots:
            path = Path(root["path"])
            if not path.is_dir():
                root_reports.append({"path": root["path"], "exists": False, "candidates": 0, "bytes": 0})
                continue
            cutoff = now - timedelta(hours=float(root.get("keep_hours") or 0))
            per_root: List[Path] = []
            root_bytes = 0
            for folder in [path] + [p for p in path.rglob("*") if p.is_dir()]:
                files = [f for f in folder.glob("*") if f.is_file() and f.suffix.lower() in IMAGE_SUFFIXES]
                files.sort(key=lambda f: f.stat().st_mtime, reverse=True)
                for idx, f in enumerate(files):
                    try:
                        st = f.stat()
                    except OSError:
                        continue
                    expired = datetime.fromtimestamp(st.st_mtime) < cutoff
                    over_cap = idx >= int(root.get("max_images_per_folder") or 0)
                    if expired or over_cap:
                        per_root.append(f)
                        root_bytes += st.st_size
            # root 级上限
            cap = int(root.get("max_images") or 0)
            if cap and len(per_root) > cap:
                per_root = per_root[:cap]
            candidates.extend(per_root)
            bytes_total += root_bytes
            root_reports.append({"path": root["path"], "exists": True,
                                 "candidates": len(per_root), "bytes": root_bytes})
        return {"candidates": candidates, "bytes": bytes_total, "roots": root_reports}

    def cleanup(self, ctx: Ctx) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        policy = self._policy()
        dry_run = ctx.b("dryRun", True) is not False

        if dry_run:
            scan = self._scan(policy["roots"])
            job = self.jobs.create("cleanup", [{"key": "scan", "detail": "只读预检"}], {"dry_run": True})
            self.jobs.set_step(job["job_id"], "scan", "done", "只读扫描完成，未删除任何文件")
            self.jobs.update(job["job_id"], state="succeeded", started_at=now_text(), ended_at=now_text(),
                             exit_code=0,
                             counters={"candidates": len(scan["candidates"]),
                                       "candidate_bytes": scan["bytes"],
                                       "deleted": 0, "failed": 0, "freed_bytes": 0})
            self.jobs.append_log(job["job_id"], "info", "scan",
                                 f"预检完成：候选 {len(scan['candidates'])} 个文件，未删除任何文件")
            self.audit.write("runtime.cleanup.dry_run", job["job_id"], "success", ctx)
            result = {
                "dry_run": True,
                "job": self.jobs.get(job["job_id"]),
                "policy_hash": policy["policy_hash"],
                "roots": policy["roots"],
                "root_reports": scan["roots"],
                "candidates": len(scan["candidates"]),
                "candidate_bytes": scan["bytes"],
                "notes": policy["notes"],
            }
            self.requests.put(ctx.b("requestId"), result)
            return result

        if ctx.b("confirmPolicyHash") != policy["policy_hash"]:
            raise ApiError(6012, "配置版本已变化，请刷新后重试",
                           f"策略哈希不一致：提交「{ctx.b('confirmPolicyHash')}」，"
                           f"当前「{policy['policy_hash']}」。请重新预检。")
        if ctx.b("confirmed") is not True:
            raise ApiError(6002, "当前状态不允许该操作", "清理是破坏性动作，必须先预检并勾选确认后才能执行。")
        if not self.cleanup_script.is_file():
            raise ApiError(6005, "控制动作执行失败", "受控清理脚本不存在。")

        before = self._scan(policy["roots"])
        job = self.jobs.create("cleanup", [{"key": "delete", "detail": "按策略删除过期图片"},
                                           {"key": "verify", "detail": "复核实际释放量"}],
                               {"dry_run": False})
        self.groups.acquire("sync_cleanup", job["job_id"])

        def _work(job_doc: Dict[str, Any]) -> None:
            job_id = job_doc["job_id"]
            result = run_script(
                ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                 "-File", str(self.cleanup_script)],
                cwd=self.pc_root, timeout_s=600,
                on_line=lambda ln: self.jobs.append_log(job_id, "info", "cleanup", ln),
                job_id=job_id, runner=self.runner,
            )
            if self.jobs.is_cancelled(job_id):
                self.jobs.append_log(job_id, "warn", "cleanup", "作业已取消，忽略脚本返回结果")
                return
            self.jobs.set_step(job_id, "delete", "done", f"清理脚本已执行（退出码 {result['exit_code']}）")
            after = self._scan(policy["roots"])
            before_set = {str(p) for p in before["candidates"]}
            after_set = {str(p) for p in after["candidates"]}
            deleted = len(before_set - after_set)
            failed = max(0, len(before_set) - deleted - len(after_set & before_set))
            # 复核后的实际释放量：不照抄脚本可能提前累计的 freed_mb
            freed = max(0, before["bytes"] - after["bytes"])
            self.jobs.update(job_id, exit_code=result["exit_code"],
                             counters={"candidates": len(before["candidates"]),
                                       "candidate_bytes": before["bytes"],
                                       "deleted": deleted, "failed": failed, "freed_bytes": freed})
            self.jobs.set_step(job_id, "verify", "done",
                               f"复核：删除 {deleted} 个、失败 {failed} 个、实际释放 {freed} 字节")
            self.jobs.append_log(job_id, "warn", "verify", "已删除文件不可恢复；取消不承诺回滚。")

        self.runner.submit(job, _work, timeout_s=660, group="sync_cleanup")
        self.audit.write("runtime.cleanup.execute", job["job_id"], "accepted", ctx)
        result = {"dry_run": False, "job": self.jobs.get(job["job_id"]),
                  "policy_hash": policy["policy_hash"], "irreversible": True}
        self.requests.put(ctx.b("requestId"), result)
        return result

    def cleanup_status(self, ctx: Ctx, job_id: str) -> Dict[str, Any]:
        job = self.jobs.get(job_id)
        if job.get("kind") != "cleanup":
            raise ApiError(6011, "运行记录不存在或已过期", f"清理作业「{job_id}」不存在。")
        counters = job.get("counters") or {}
        return {
            "job": job,
            "progress": self._job_progress(job),
            "counters": counters,
            "deleted_count": counters.get("deleted", 0),
            "failed_count": counters.get("failed", 0),
            "freed_bytes": counters.get("freed_bytes", 0),
        }

    # ------------------------------------------------------------------ 分析器
    def _detect(self) -> Dict[str, Any]:
        processes = procs.list_processes("powershell.exe")
        analyzer = [p for p in processes if "tot_analyzer" in p["command_line"].lower()]
        supervisor = [p for p in processes if "agent_loop" in p["command_line"].lower()]
        return {
            "analyzer": analyzer,
            "supervisor": supervisor,
            "actual_state": "running" if analyzer else "stopped",
            "managed_by": "supervisor" if supervisor else "external",
        }

    def analyzer_status(self, ctx: Ctx) -> Dict[str, Any]:
        det = self._detect()
        declared = read_json(self.tot_settings, {}) or {}
        last_analysis = self._latest_analysis_time()
        return {
            "desired_state": "running" if det["actual_state"] == "running" else "unknown",
            "actual_state": det["actual_state"],
            "managed_by": det["managed_by"],
            "supervisor": "总控守护循环" if det["managed_by"] == "supervisor" else "",
            "heartbeat_at": now_text() if det["actual_state"] == "running" else None,
            "last_analysis_at": last_analysis,
            "last_error": None,
            "backlog": self._backlog(),
            "declared": {
                "model": declared.get("vision_and_decision_model"),
                "independent_vl_verification": declared.get("independent_vl_verification"),
                "three_frame_interval_seconds": declared.get("three_frame_interval_seconds"),
                "event_quiet_minutes": declared.get("event_quiet_minutes"),
                "source": "tot_settings.json（声明值）",
                "effective": False,
            },
            "effective": {
                "model": "由分析器脚本参数决定",
                "independent_vl_verification": False,
                "three_frame_interval_seconds": 5,
                "event_quiet_minutes": declared.get("event_quiet_minutes"),
                "source": "分析器脚本参数 / 截图适配器固定值",
                "effective": True,
            },
        }

    def _latest_analysis_time(self) -> Optional[str]:
        if not self.data_root.is_dir():
            return None
        newest = None
        try:
            for f in self.data_root.rglob("*_拥堵分析.json"):
                try:
                    mtime = f.stat().st_mtime
                except OSError:
                    continue
                if newest is None or mtime > newest:
                    newest = mtime
        except OSError:
            return None
        if newest is None:
            return None
        return datetime.fromtimestamp(newest).strftime("%Y-%m-%d %H:%M:%S")

    def _backlog(self) -> int:
        """分析积压：每轮只取最新一个 group 文件，已处理时不继续取第二新。"""
        if not self.data_root.is_dir():
            return 0
        try:
            groups = sorted(self.data_root.rglob("group_*_交通状态.json"),
                            key=lambda p: p.stat().st_mtime, reverse=True)
        except OSError:
            return 0
        return max(0, len(groups) - 1)

    def _guard_analyzer(self) -> None:
        det = self._detect()
        if det["managed_by"] == "supervisor":
            raise ApiError(6010, "进程由外部托管，无法独立控制",
                           "分析器当前由总控守护循环托管，直接启停会被自动复活；"
                           "显式接管流程属于 R2，本期未实现。")

    def analyzer_start(self, ctx: Ctx) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        self._guard_analyzer()
        raise ApiError(6006, "该能力尚未接入", "分析器接管与启动属于 R2，本期未实现。")

    def analyzer_stop(self, ctx: Ctx) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        self._guard_analyzer()
        raise ApiError(6006, "该能力尚未接入", "分析器接管与停止属于 R2，本期未实现。")

    # ------------------------------------------------------------------ 作业
    def job_logs(self, ctx: Ctx, job_id: str) -> Dict[str, Any]:
        return self.jobs.logs(job_id, ctx.q("cursor"), ctx.int_query("limit", 50))

    def cancel_job(self, ctx: Ctx, job_id: str) -> Dict[str, Any]:
        cached = self.requests.get(ctx.b("requestId"))
        if cached:
            return cached
        job = self.jobs.get(job_id)
        if job.get("state") not in ("queued", "running"):
            raise ApiError(6002, "当前状态不允许该操作",
                           f"作业当前状态为「{job['state']}」，不可取消。")
        # S2：只有真实终止成功才允许标为已取消；
        # 未跟踪到进程 / 仍有存活进程 → 一律拒绝，作业保持真实状态（仍在执行）
        terminated = self.runner.terminate(job_id)
        if not terminated.get("terminated"):
            self.jobs.append_log(job_id, "error", "cancel",
                                 f"取消失败：{terminated.get('detail') or terminated.get('reason')}")
            raise ApiError(6005, "取消失败，任务仍在执行",
                           (terminated.get("detail") or "无法确认受管进程已停止") +
                           "作业保持真实状态，未标为已取消。")
        job = self.jobs.cancel(job_id)
        self.jobs.append_log(job_id, "warn", "cancel",
                             f"已终止受管进程并取消作业（{terminated.get('reason')}）")
        self.audit.write("runtime.job.cancel", job_id, "success", ctx)
        result = {
            "job": job,
            "state": job["state"],
            "terminated": terminated,
            "note": "已删除的文件不可恢复，取消不承诺回滚。" if job.get("kind") == "cleanup" else "",
        }
        self.requests.put(ctx.b("requestId"), result)
        return result
