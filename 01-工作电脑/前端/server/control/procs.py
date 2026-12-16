"""Windows 进程与桌面探测（仅标准库：ctypes + subprocess）。

用途：
  * 受管进程身份校验（PID + 进程创建时间），重启对账不能只看 pid 文件
  * 交互桌面探测（Session 0 不能截图 → 6009）
  * 虚拟屏幕与多显示器边界（支持负坐标）
  * 只读枚举进程命令行（分析器 / 总控守护检测）
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import subprocess
import sys
from typing import Any, Dict, List, Optional

IS_WINDOWS = sys.platform.startswith("win")

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_TERMINATE = 0x0001
SYNCHRONIZE = 0x00100000

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79


def _kernel32():
    if not IS_WINDOWS:
        return None
    return ctypes.WinDLL("kernel32", use_last_error=True)


def _user32():
    if not IS_WINDOWS:
        return None
    return ctypes.WinDLL("user32", use_last_error=True)


def process_alive(pid: int) -> bool:
    if not IS_WINDOWS or pid <= 0:
        return False
    k32 = _kernel32()
    handle = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return False
    try:
        exit_code = wt.DWORD(0)
        if not k32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
            return False
        return exit_code.value == 259 or exit_code.value == 0  # STILL_ACTIVE / 刚退出
    finally:
        k32.CloseHandle(handle)


def process_creation_time(pid: int) -> Optional[float]:
    """进程创建时间（epoch 秒）。取不到返回 None —— 视为身份无法确认。"""
    if not IS_WINDOWS or pid <= 0:
        return None
    k32 = _kernel32()
    handle = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return None
    try:
        creation = wt.FILETIME()
        exit_t = wt.FILETIME()
        kernel_t = wt.FILETIME()
        user_t = wt.FILETIME()
        ok = k32.GetProcessTimes(handle, ctypes.byref(creation), ctypes.byref(exit_t),
                                 ctypes.byref(kernel_t), ctypes.byref(user_t))
        if not ok:
            return None
        ticks = (creation.dwHighDateTime << 32) | creation.dwLowDateTime
        # FILETIME: 100ns since 1601-01-01
        return (ticks / 10_000_000.0) - 11644473600.0
    finally:
        k32.CloseHandle(handle)


def terminate_process(pid: int) -> bool:
    """只用于回收控制面自己登记的 PID；绝不按映像名全局结束进程。"""
    if not IS_WINDOWS or pid <= 0:
        return False
    k32 = _kernel32()
    handle = k32.OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, False, int(pid))
    if not handle:
        return False
    try:
        return bool(k32.TerminateProcess(handle, 1))
    finally:
        k32.CloseHandle(handle)


def current_session_id() -> Optional[int]:
    if not IS_WINDOWS:
        return None
    k32 = _kernel32()
    pid = k32.GetCurrentProcessId()
    session = wt.DWORD(0)
    if not k32.ProcessIdToSessionId(pid, ctypes.byref(session)):
        return None
    return int(session.value)


def console_session_id() -> Optional[int]:
    if not IS_WINDOWS:
        return None
    try:
        wts = ctypes.WinDLL("wtsapi32", use_last_error=True)
        return int(wts.WTSGetActiveConsoleSessionId())
    except (OSError, AttributeError):
        # 个别系统上该符号不可用：返回 None，由调用方退化为「非 Session 0 即视为交互桌面」
        return None


def interactive_desktop_available() -> bool:
    """控制面必须运行在登录用户的交互桌面；Session 0 不能截图。"""
    if not IS_WINDOWS:
        return False
    me = current_session_id()
    if me is None or me == 0:
        return False
    console = console_session_id()
    if console is None:
        # 退化判定：只要不在 Session 0（服务会话），就认为在用户会话内
        return True
    return me == console


def show_screenshot_window() -> bool:
    """Restore the existing tool, including a main window hidden in the tray."""
    user32 = _user32()
    if user32 is None:
        return False
    callback_type = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    user32.EnumWindows.argtypes = (callback_type, wt.LPARAM)
    user32.GetWindowTextW.argtypes = (wt.HWND, wt.LPWSTR, ctypes.c_int)
    user32.ShowWindowAsync.argtypes = (wt.HWND, ctypes.c_int)
    user32.SetForegroundWindow.argtypes = (wt.HWND,)
    found = None

    @callback_type
    def find_window(hwnd, _):
        nonlocal found
        title = ctypes.create_unicode_buffer(128)
        user32.GetWindowTextW(hwnd, title, len(title))
        if title.value == "AutoScreenshotPro - 多区域定时截图":
            found = hwnd
            return False
        return True

    user32.EnumWindows(find_window, 0)
    if found and user32.ShowWindowAsync(found, 9):  # SW_RESTORE
        user32.SetForegroundWindow(found)
        return True
    return False


def virtual_screen() -> Optional[Dict[str, int]]:
    if not IS_WINDOWS:
        return None
    u32 = _user32()
    return {
        "x": int(u32.GetSystemMetrics(SM_XVIRTUALSCREEN)),
        "y": int(u32.GetSystemMetrics(SM_YVIRTUALSCREEN)),
        "width": int(u32.GetSystemMetrics(SM_CXVIRTUALSCREEN)),
        "height": int(u32.GetSystemMetrics(SM_CYVIRTUALSCREEN)),
    }


def enumerate_displays() -> List[Dict[str, Any]]:
    """按显示器返回边界（可为负），用于多屏区域校验与展示。"""
    if not IS_WINDOWS:
        return []
    u32 = _user32()

    class RECT(ctypes.Structure):
        _fields_ = [("left", wt.LONG), ("top", wt.LONG), ("right", wt.LONG), ("bottom", wt.LONG)]

    class MONITORINFO(ctypes.Structure):
        _fields_ = [("cbSize", wt.DWORD), ("rcMonitor", RECT), ("rcWork", RECT), ("dwFlags", wt.DWORD)]

    monitors: List[Dict[str, Any]] = []

    def _callback(hmonitor, hdc, lprect, lparam):  # noqa: ANN001
        info = MONITORINFO()
        info.cbSize = ctypes.sizeof(MONITORINFO)
        if u32.GetMonitorInfoW(hmonitor, ctypes.byref(info)):
            r = info.rcMonitor
            monitors.append({
                "display_id": f"display-{len(monitors) + 1}",
                "x": int(r.left),
                "y": int(r.top),
                "width": int(r.right - r.left),
                "height": int(r.bottom - r.top),
                "primary": bool(info.dwFlags & 1),
            })
        return True

    MONITORENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HMONITOR, wt.HDC, ctypes.POINTER(RECT), wt.LPARAM)
    u32.EnumDisplayMonitors(None, None, MONITORENUMPROC(_callback), 0)
    return monitors


def list_processes(filter_name: str, timeout_s: float = 8.0) -> List[Dict[str, Any]]:
    """只读枚举进程命令行（PowerShell Get-CimInstance），用于检测分析器 / 总控守护。

    只读查询，不启动、不结束任何进程。
    """
    if not IS_WINDOWS:
        return []
    script = (
        "$ErrorActionPreference='SilentlyContinue';"
        f"Get-CimInstance Win32_Process -Filter \"Name='{filter_name}'\" |"
        "Select-Object ProcessId,CommandLine,CreationDate | ConvertTo-Json -Compress"
    )
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
            capture_output=True, timeout=timeout_s, shell=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return []
    text = _decode(proc.stdout)
    if not text.strip():
        return []
    import json
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return []
    if isinstance(data, dict):
        data = [data]
    out = []
    for item in data:
        out.append({
            "pid": int(item.get("ProcessId") or 0),
            "command_line": str(item.get("CommandLine") or ""),
            "created": str(item.get("CreationDate") or ""),
        })
    return out


def _all_process_parents(timeout_s: float = 10.0) -> List[Dict[str, int]]:
    """只读枚举全部进程的 (pid, parent_pid)，用于还原进程树。"""
    if not IS_WINDOWS:
        return []
    script = (
        "$ErrorActionPreference='SilentlyContinue';"
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId |"
        "ConvertTo-Json -Compress"
    )
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
            capture_output=True, timeout=timeout_s, shell=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return []
    text = _decode(proc.stdout or b"")
    if not text.strip():
        return []
    import json
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return []
    if isinstance(data, dict):
        data = [data]
    out = []
    for item in data:
        try:
            out.append({"pid": int(item.get("ProcessId") or 0),
                        "parent": int(item.get("ParentProcessId") or 0)})
        except (TypeError, ValueError):
            continue
    return out


def process_tree(pid: int, timeout_s: float = 10.0) -> List[int]:
    """返回 pid 及其全部后代进程（用于「杀进程树」前后的存活复查）。"""
    if pid <= 0:
        return []
    rows = _all_process_parents(timeout_s)
    children: Dict[int, List[int]] = {}
    for r in rows:
        children.setdefault(r["parent"], []).append(r["pid"])
    out = [int(pid)]
    stack = [int(pid)]
    seen = {int(pid)}
    while stack:
        cur = stack.pop()
        for c in children.get(cur, []):
            if c in seen:
                continue
            seen.add(c)
            out.append(c)
            stack.append(c)
    return out


def taskkill_tree(pid: int, timeout_s: float = 15.0) -> Dict[str, Any]:
    """Windows 下终止整个进程树（taskkill /T /F），返回退出码与输出。

    ⚠️ 不能只信退出码：调用方必须用 process_tree + process_alive 复查。
    """
    if not IS_WINDOWS:
        return {"ok": False, "exit_code": -1, "output": "not windows"}
    try:
        proc = subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(int(pid))],
            capture_output=True, timeout=timeout_s, shell=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"ok": False, "exit_code": -1, "output": str(exc)}
    return {
        "ok": proc.returncode == 0,
        "exit_code": proc.returncode,
        "output": _decode(proc.stdout or b"") + _decode(proc.stderr or b""),
    }


def _decode(raw: bytes) -> str:
    """PS 输出按 UTF-8 / GBK 明确解码，errors='replace' 留痕，不依赖控制台默认编码。"""
    if not raw:
        return ""
    for enc in ("utf-8-sig", "gbk"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")
