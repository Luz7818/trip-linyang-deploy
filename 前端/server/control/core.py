"""控制面公共基础设施（仅 Python 标准库）。

统一响应包、6000 段错误码、原子写入、请求上下文、脱敏。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

# --------------------------------------------------------------------------
# 错误码（重构规格 6.2，6000 段）
# --------------------------------------------------------------------------
CONTROL_ERRORS: Dict[int, Dict[str, Any]] = {
    6001: {"name": "CAPTURE_TASK_NOT_FOUND", "http": 404, "title": "截图任务不存在"},
    6002: {"name": "TASK_STATE_CONFLICT", "http": 409, "title": "当前状态不允许该操作"},
    6003: {"name": "CHANNEL_BINDING_CONFLICT", "http": 409, "title": "通道绑定冲突"},
    6004: {"name": "CONTROL_PATH_FORBIDDEN", "http": 403, "title": "路径不在允许范围内"},
    6005: {"name": "CONTROL_ACTION_FAILED", "http": 500, "title": "控制动作执行失败"},
    6006: {"name": "CAPABILITY_UNAVAILABLE", "http": 409, "title": "该能力尚未接入"},
    6007: {"name": "CONTROL_BUSY", "http": 409, "title": "同类作业正在执行"},
    6008: {"name": "CONTROL_TIMEOUT", "http": 504, "title": "作业超时并已回收"},
    6009: {"name": "INTERACTIVE_DESKTOP_UNAVAILABLE", "http": 503, "title": "没有可用的交互桌面"},
    6010: {"name": "CONTROL_OWNERSHIP_CONFLICT", "http": 409, "title": "进程由外部托管，无法独立控制"},
    6011: {"name": "RUN_RECORD_NOT_FOUND", "http": 404, "title": "运行记录不存在或已过期"},
    6012: {"name": "CONFIG_VERSION_CONFLICT", "http": 409, "title": "配置版本已变化，请刷新后重试"},
}

GENERIC_ERRORS: Dict[int, Dict[str, Any]] = {
    1001: {"name": "INVALID_PARAM", "http": 400, "title": "请求参数非法"},
    9001: {"name": "INTERNAL_ERROR", "http": 500, "title": "服务内部错误"},
    9002: {"name": "DATA_ROOT_UNREADABLE", "http": 500, "title": "数据目录不可读"},
    9003: {"name": "DATA_SOURCE_NOT_READY", "http": 503, "title": "数据源未就绪"},
}


def error_meta(code: int) -> Dict[str, Any]:
    return CONTROL_ERRORS.get(code) or GENERIC_ERRORS.get(code) or {
        "name": "UNKNOWN", "http": 500, "title": "未知错误"}


class ApiError(Exception):
    """业务错误：会被 router 转成统一响应包。"""

    def __init__(self, code: int, message: str = "", detail: str = "", data: Any = None):
        meta = error_meta(code)
        self.code = code
        self.message = message or meta["title"]
        self.detail = detail
        self.data = data
        super().__init__(f"{code} {self.message}")


# --------------------------------------------------------------------------
# 时间 / ID / 哈希
# --------------------------------------------------------------------------
def now_text() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def trace_id() -> str:
    return "trp-ctl-" + uuid.uuid4().hex[:16]


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


# --------------------------------------------------------------------------
# 原子写入 + 互斥锁
# --------------------------------------------------------------------------
_FILE_LOCKS: Dict[str, threading.RLock] = {}
_GLOBAL_LOCK = threading.Lock()


def _lock_for(path: Path) -> threading.RLock:
    key = str(path)
    with _GLOBAL_LOCK:
        if key not in _FILE_LOCKS:
            _FILE_LOCKS[key] = threading.RLock()
        return _FILE_LOCKS[key]


def atomic_write_json(path: Path, value: Any) -> None:
    """原子写：先写临时文件再 replace，避免半截文件。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    lock = _lock_for(path)
    with lock:
        tmp = path.with_suffix(path.suffix + ".tmp")
        text = json.dumps(value, ensure_ascii=False, indent=2)
        with tmp.open("w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)


def read_json(path: Path, default: Any = None) -> Any:
    if not path.is_file():
        return default
    try:
        raw = path.read_text(encoding="utf-8-sig")
        return json.loads(raw)
    except (OSError, json.JSONDecodeError):
        return default


# --------------------------------------------------------------------------
# 脱敏：日志与错误信息不得出现 IP、会话、远端路径、密钥
# --------------------------------------------------------------------------
_RE_IP = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b")
_RE_SESSION = re.compile(r"[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+")
_RE_REMOTE = re.compile(r"/home/[A-Za-z0-9_.-]+")
_RE_SECRET = re.compile(r"(?i)(password|passphrase|secret|token|key)\s*=\s*\S+")
_RE_UNC = re.compile(r"\\\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_$.-]+")


def redact(text: str) -> str:
    if not text:
        return ""
    out = _RE_SECRET.sub(r"\1=[已脱敏]", str(text))
    out = _RE_SESSION.sub("[会话]", out)
    out = _RE_REMOTE.sub("[远端路径]", out)
    out = _RE_UNC.sub("[网络路径]", out)
    out = _RE_IP.sub("[IP]", out)
    return out


# --------------------------------------------------------------------------
# 请求上下文
# --------------------------------------------------------------------------
@dataclass
class Ctx:
    method: str
    path: str
    query: Dict[str, Any] = field(default_factory=dict)
    body: Dict[str, Any] = field(default_factory=dict)
    headers: Dict[str, str] = field(default_factory=dict)
    trace: str = field(default_factory=trace_id)
    operator: str = ""
    request_id: str = ""

    def q(self, name: str, default: Any = None) -> Any:
        value = self.query.get(name, default)
        return value

    def b(self, name: str, default: Any = None) -> Any:
        value = self.body.get(name, default)
        return value

    def require_body(self, name: str) -> Any:
        if name not in self.body or self.body[name] in (None, ""):
            raise ApiError(1001, "请求参数非法", f"缺少必填字段「{name}」。")
        return self.body[name]

    def int_query(self, name: str, default: int) -> int:
        raw = self.query.get(name)
        if raw in (None, ""):
            return default
        try:
            return int(raw)
        except (TypeError, ValueError):
            raise ApiError(1001, "请求参数非法", f"查询参数「{name}」必须是整数。")


def envelope(code: int, message: str, detail: str, data: Any, trace: str) -> Dict[str, Any]:
    return {
        "code": code,
        "message": message,
        "detail": detail,
        "data": data,
        "traceId": trace,
        "timestamp": now_text(),
    }


def ok_envelope(data: Any, trace: str, message: str = "OK") -> Dict[str, Any]:
    return envelope(0, message, "", data, trace)


# --------------------------------------------------------------------------
# 幂等：同一 request_id 重放返回首次结果
# --------------------------------------------------------------------------
class RequestIndex:
    def __init__(self, path: Path, capacity: int = 500):
        self.path = path
        self.capacity = capacity
        self._lock = threading.Lock()
        self._data: Dict[str, Any] = read_json(path, {}) or {}

    def get(self, request_id: str) -> Optional[Any]:
        if not request_id:
            return None
        with self._lock:
            return self._data.get(request_id)

    def put(self, request_id: str, value: Any) -> None:
        if not request_id:
            return
        with self._lock:
            self._data[request_id] = value
            if len(self._data) > self.capacity:
                for key in list(self._data.keys())[: len(self._data) - self.capacity]:
                    self._data.pop(key, None)
            atomic_write_json(self.path, self._data)


# --------------------------------------------------------------------------
# 审计：只记录 operator / requestId / 动作 / 目标 / 结果 / traceId
# --------------------------------------------------------------------------
class AuditLog:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()

    def write(self, action: str, target: str, result: str, ctx: Ctx, extra: Optional[Dict[str, Any]] = None) -> None:
        record = {
            "at": now_text(),
            "action": action,
            "target": redact(target),
            "result": result,
            "operator": redact(ctx.operator or "未登记"),
            "requestId": ctx.request_id or "",
            "traceId": ctx.trace,
        }
        if extra:
            record["extra"] = {k: redact(str(v)) for k, v in extra.items()}
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8", newline="\n") as fh:
                fh.write(json.dumps(record, ensure_ascii=False) + "\n")


def paginate(items: List[Any], page: int, page_size: int) -> Dict[str, Any]:
    start = max(0, (page - 1) * page_size)
    return {
        "page": page,
        "page_size": page_size,
        "total": len(items),
        "items": items[start:start + page_size],
    }


def wait_for(predicate: Callable[[], bool], timeout_s: float, step_s: float = 0.1) -> bool:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(step_s)
    return False
