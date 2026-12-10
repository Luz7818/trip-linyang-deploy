"""作业模型：有界 worker、步骤进度、脱敏日志游标、互斥组、取消与超时回收。

规格 7.3：
  * HTTP handler 不执行长任务；有界 worker 执行，stdout/stderr 写入有大小上限的日志
  * 互斥组：sync+cleanup / native_selection / analyzer / capture_runner
  * 取消先请求脚本正常停止；超时只终止登记的 PID，再完成管道回收
  * percent 只有已知 completed/total 才给，否则为 null
"""
from __future__ import annotations

import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from . import procs
from .core import ApiError, atomic_write_json, new_id, now_text, read_json, redact

LOG_LINE_CAP = 2000          # 单条日志最大字符
LOG_TOTAL_CAP = 200_000      # 单个作业日志总字符上限


class MutexGroups:
    """同名互斥组同一时刻只允许一个作业。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._held: Dict[str, str] = {}

    def acquire(self, group: str, job_id: str) -> None:
        with self._lock:
            current = self._held.get(group)
            if current and current != job_id:
                raise ApiError(6007, "同类作业正在执行",
                               f"互斥组「{group}」已有作业在执行（{current}）。")
            self._held[group] = job_id

    def release(self, group: str, job_id: str) -> None:
        with self._lock:
            if self._held.get(group) == job_id:
                self._held.pop(group, None)

    def holder(self, group: str) -> Optional[str]:
        with self._lock:
            return self._held.get(group)


class JobStore:
    def __init__(self, state_dir: Path):
        self.path = state_dir / "jobs.json"
        self.log_dir = state_dir.parent / "logs"
        self._lock = threading.RLock()
        self._jobs: Dict[str, Dict[str, Any]] = read_json(self.path, {}) or {}
        self._logs: Dict[str, List[Dict[str, Any]]] = {}
        self._log_sizes: Dict[str, int] = {}

    # ---------------- 持久化 ----------------
    def _persist(self) -> None:
        atomic_write_json(self.path, self._jobs)

    # ---------------- 生命周期 ----------------
    def create(self, kind: str, steps: List[Dict[str, Any]], meta: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        with self._lock:
            job_id = new_id("job")
            job = {
                "job_id": job_id,
                "kind": kind,
                "state": "queued",
                "queued_at": now_text(),
                "started_at": None,
                "ended_at": None,
                "current_step": None,
                "steps": [{"key": s["key"], "state": "pending", "detail": s.get("detail", "")} for s in steps],
                "progress": {"mode": "steps", "percent": None, "completed": 0, "total": len(steps) or None},
                "counters": {},
                "exit_code": None,
                "last_error": None,
                "log_cursor": f"{job_id}:0",
            }
            if meta:
                job.update(meta)
            self._jobs[job_id] = job
            self._logs[job_id] = []
            self._persist()
            return job

    def is_cancelled(self, job_id: str) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            return bool(job and job.get("state") == "cancelled")

    def get(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                raise ApiError(6011, "运行记录不存在或已过期", f"作业「{job_id}」不存在。")
            return job

    def update(self, job_id: str, **fields: Any) -> Dict[str, Any]:
        with self._lock:
            job = self.get(job_id)
            # 已取消的作业不得被工作线程「复活」：状态与结果语义都不允许再改写
            if job.get("state") == "cancelled":
                fields = {k: v for k, v in fields.items() if k not in ("state", "outcome")}
            job.update(fields)
            self._persist()
            return job

    def set_step(self, job_id: str, key: str, state: str, detail: str = "") -> None:
        with self._lock:
            job = self.get(job_id)
            for step in job["steps"]:
                if step["key"] == key:
                    step["state"] = state
                    if detail:
                        step["detail"] = redact(detail)
            done = sum(1 for s in job["steps"] if s["state"] == "done")
            total = len(job["steps"])
            job["progress"] = {
                "mode": "steps",
                "percent": round(done * 100.0 / total, 1) if total else None,
                "completed": done,
                "total": total or None,
            }
            job["current_step"] = key
            self._persist()

    def list(self, kind: Optional[str] = None) -> List[Dict[str, Any]]:
        with self._lock:
            items = list(self._jobs.values())
            if kind:
                items = [j for j in items if j.get("kind") == kind]
            items.sort(key=lambda j: j.get("queued_at") or "", reverse=True)
            return items

    # ---------------- 日志 ----------------
    def append_log(self, job_id: str, level: str, step: str, message: str) -> Dict[str, Any]:
        with self._lock:
            entries = self._logs.setdefault(job_id, [])
            seq = entries[-1]["seq"] + 1 if entries else 1
            text = redact(message)[:LOG_LINE_CAP]
            entry = {"seq": seq, "at": now_text(), "level": level, "step": step, "message": text}
            size = self._log_sizes.get(job_id, 0) + len(text)
            if size > LOG_TOTAL_CAP:
                entry["message"] = "[日志已达上限，后续输出被截断]"
                self._log_sizes[job_id] = LOG_TOTAL_CAP
            else:
                self._log_sizes[job_id] = size
            entries.append(entry)
            try:
                job = self._jobs.get(job_id)
                if job:
                    job["log_cursor"] = f"{job_id}:{seq}"
            except KeyError:
                pass
            self._write_log_file(job_id, entry)
            return entry

    def _write_log_file(self, job_id: str, entry: Dict[str, Any]) -> None:
        try:
            self.log_dir.mkdir(parents=True, exist_ok=True)
            with (self.log_dir / f"{job_id}.log").open("a", encoding="utf-8", newline="\n") as fh:
                fh.write(f"{entry['at']} [{entry['level']}] {entry['step']} {entry['message']}\n")
        except OSError:
            pass

    def logs(self, job_id: str, cursor: Optional[str], limit: int) -> Dict[str, Any]:
        with self._lock:
            if job_id not in self._jobs and job_id not in self._logs:
                raise ApiError(6011, "运行记录不存在或已过期", f"作业「{job_id}」不存在。")
            entries = self._logs.get(job_id, [])
            after = 0
            if cursor:
                tail = str(cursor).rsplit(":", 1)[-1]
                try:
                    after = int(tail)
                except ValueError:
                    after = 0
            items = [e for e in entries if e["seq"] > after][:limit]
            next_cursor = f"{job_id}:{items[-1]['seq']}" if items else None
            return {
                "job_id": job_id,
                "job_state": self._jobs.get(job_id, {}).get("state", "unknown"),
                "entries": items,
                "next_cursor": next_cursor,
                "has_more": len(entries) > (items[-1]["seq"] if items else after),
            }

    def cancel(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            job = self.get(job_id)
            if job["state"] not in ("queued", "running"):
                raise ApiError(6002, "当前状态不允许该操作",
                               f"作业当前状态为「{job['state']}」，不可取消。")
            job["state"] = "cancelled"
            job["ended_at"] = now_text()
            self._persist()
            return job


class JobRunner:
    """有界 worker：每个作业一个线程，超时后回收登记的进程。"""

    def __init__(self, store: JobStore, groups: MutexGroups):
        self.store = store
        self.groups = groups
        self._procs: Dict[str, subprocess.Popen] = {}
        self._lock = threading.Lock()

    def register_proc(self, job_id: str, proc: subprocess.Popen) -> None:
        with self._lock:
            self._procs[job_id] = proc

    def _reap(self, job_id: str) -> None:
        with self._lock:
            proc = self._procs.pop(job_id, None)
        if proc is None:
            return
        if proc.poll() is None:
            try:
                proc.terminate()
            except OSError:
                pass
        try:
            proc.communicate(timeout=5)
        except (subprocess.TimeoutExpired, ValueError):
            try:
                proc.kill()
                proc.communicate(timeout=5)
            except (subprocess.TimeoutExpired, OSError, ValueError):
                pass

    def terminate(self, job_id: str, timeout_s: float = 15.0) -> Dict[str, Any]:
        """真正终止受管进程**树**并回收管道。

        语义必须诚实：
          * 没跟踪到进程 ≠ 终止成功 → 返回 terminated=False（状态未知）
          * 只有确认树内进程全部消失才返回 terminated=True
          * Windows 下必须杀整棵树（taskkill /T /F），否则 PowerShell 拉起的子进程会残留并继续删图/上传
        """
        with self._lock:
            proc = self._procs.get(job_id)
        if proc is None:
            return {
                "terminated": False,
                "reason": "no_registered_process",
                "detail": "未跟踪到该作业的受管进程，无法确认它是否已停止；作业保持真实状态。",
                "survivors": [],
            }

        pid = proc.pid
        # 杀之前先快照整棵树：父进程死后子进程会被重新挂载，事后无法再按父子关系找回
        tree = procs.process_tree(pid)
        if proc.poll() is not None:
            self._reap(job_id)
            survivors = [p for p in tree if procs.process_alive(p)]
            if survivors:
                return {"terminated": False, "reason": "children_alive", "detail": "父进程已退出但仍有子进程存活。",
                        "survivors": survivors}
            return {"terminated": True, "reason": "already_exited", "exit_code": proc.returncode, "survivors": []}

        kill = procs.taskkill_tree(pid)
        # 复查：不能只信 taskkill 的退出码
        deadline = time.time() + timeout_s
        survivors = [p for p in tree if procs.process_alive(p)]
        while survivors and time.time() < deadline:
            time.sleep(0.3)
            survivors = [p for p in tree if procs.process_alive(p)]

        # 回收管道，避免僵尸进程与句柄泄漏
        try:
            proc.communicate(timeout=5)
        except (subprocess.TimeoutExpired, ValueError, OSError):
            pass

        if survivors:
            return {
                "terminated": False,
                "reason": "survivors",
                "detail": f"进程树中仍有 {len(survivors)} 个进程存活，作业不得标为已取消。",
                "survivors": survivors,
                "taskkill": kill,
            }

        with self._lock:
            self._procs.pop(job_id, None)
        return {"terminated": True, "reason": "tree_terminated", "exit_code": proc.returncode,
                "tree": tree, "survivors": [], "taskkill": kill}

    def submit(self, job: Dict[str, Any], fn: Callable[[Dict[str, Any]], None],
               timeout_s: float, group: Optional[str] = None) -> None:
        job_id = job["job_id"]

        def _run() -> None:
            try:
                if group:
                    self.groups.acquire(group, job_id)
                self.store.update(job_id, state="running", started_at=now_text())
                fn(job)
                current = self.store.get(job_id)
                if current["state"] not in ("cancelled", "failed", "succeeded"):
                    self.store.update(job_id, state="succeeded", ended_at=now_text())
            except ApiError as exc:
                self.store.update(job_id, state="failed", ended_at=now_text(),
                                  last_error={"code": exc.code, "message": exc.message, "detail": redact(exc.detail)})
                self.store.append_log(job_id, "error", "job", f"{exc.code} {exc.message}：{exc.detail}")
            except Exception as exc:  # noqa: BLE001 - 作业失败必须落态，不能永久转圈
                self.store.update(job_id, state="failed", ended_at=now_text(),
                                  last_error={"code": 9001, "message": "服务内部错误", "detail": redact(str(exc))})
                self.store.append_log(job_id, "error", "job", f"内部错误：{exc}")
            finally:
                self._reap(job_id)
                if group:
                    self.groups.release(group, job_id)

        thread = threading.Thread(target=_run, name=f"job-{job_id}", daemon=True)
        thread.start()
        watchdog = threading.Thread(target=self._watchdog, args=(job_id, timeout_s), daemon=True)
        watchdog.start()

    def _watchdog(self, job_id: str, timeout_s: float) -> None:
        deadline = time.time() + max(1.0, timeout_s)
        while time.time() < deadline:
            try:
                job = self.store.get(job_id)
            except ApiError:
                return
            if job["state"] not in ("queued", "running"):
                return
            time.sleep(0.5)
        try:
            job = self.store.get(job_id)
        except ApiError:
            return
        if job["state"] in ("queued", "running"):
            self._reap(job_id)
            self.store.update(job_id, state="failed", ended_at=now_text(),
                              last_error={"code": 6008, "message": "作业超时并已回收",
                                          "detail": f"超过 {int(timeout_s)} 秒未结束，已回收登记的进程。"})
            self.store.append_log(job_id, "error", "timeout", "作业超时并已回收")


def run_script(argv: List[str], *, cwd: Optional[Path] = None, timeout_s: float = 60.0,
               on_line: Optional[Callable[[str], None]] = None,
               job_id: Optional[str] = None, runner: Optional["JobRunner"] = None) -> Dict[str, Any]:
    """固定参数数组启动子进程（shell=False），按字节捕获输出并显式解码。

    ⚠️ S2：必须在 Popen 之后**立刻**把句柄注册进 runner._procs，
    否则取消时无法跟踪进程，会出现「界面显示已取消、实际仍在删图/上传」。
    """
    from .procs import _decode  # 局部导入避免循环依赖

    started = time.time()
    try:
        proc = subprocess.Popen(argv, cwd=str(cwd) if cwd else None, shell=False,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    except OSError as exc:
        raise ApiError(6005, "控制动作执行失败", "无法启动受控脚本：" + str(exc))

    if runner is not None and job_id:
        runner.register_proc(job_id, proc)

    lines: List[str] = []
    try:
        out, _ = proc.communicate(timeout=timeout_s)
        text = _decode(out or b"")
        lines = [ln for ln in text.splitlines() if ln.strip()]
        if on_line:
            for ln in lines:
                on_line(ln)
        return {"exit_code": proc.returncode, "lines": lines, "duration_s": round(time.time() - started, 2)}
    except subprocess.TimeoutExpired:
        # 官方语义：超时后必须显式 kill 并再次 communicate 完成管道回收
        proc.kill()
        try:
            out, _ = proc.communicate(timeout=10)
        except (subprocess.TimeoutExpired, ValueError):
            out = b""
        text = _decode(out or b"")
        if on_line:
            for ln in text.splitlines():
                if ln.strip():
                    on_line(ln)
        raise ApiError(6008, "作业超时并已回收",
                       f"脚本执行超过 {int(timeout_s)} 秒，已终止登记的进程并回收管道。")
