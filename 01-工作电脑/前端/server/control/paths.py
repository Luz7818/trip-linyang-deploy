"""路径安全：白名单根目录校验，拒绝 ..、UNC、重解析点逃逸。

控制面不提供任意文件读取或任意命令执行：所有读写都必须落在批准根目录内。
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Iterable, List

from .core import ApiError

_ILLEGAL_CHARS = set('<>:"|?*')


def _reject_unsafe(raw: str) -> None:
    text = str(raw or "").strip()
    if not text:
        raise ApiError(1001, "请求参数非法", "路径不能为空。")
    if "\x00" in text:
        raise ApiError(6004, "路径不在允许范围内", "路径包含非法控制字符。")
    if text.startswith("\\\\") or text.startswith("//"):
        raise ApiError(6004, "路径不在允许范围内", "拒绝 UNC / 网络路径。")
    if ".." in text.replace("\\", "/").split("/"):
        raise ApiError(6004, "路径不在允许范围内", "拒绝包含 .. 的路径。")
    if any(ch in _ILLEGAL_CHARS for ch in text.replace("\\", "/").replace(":", "", 1)):
        raise ApiError(6004, "路径不在允许范围内", "路径包含非法字符。")


def is_absolute_windows(raw: str) -> bool:
    text = str(raw or "")
    return len(text) >= 3 and text[1] == ":" and text[2] in ("\\", "/")


def resolve_within(roots: Iterable[Path], raw: str, *, must_exist: bool = False) -> Path:
    """把客户端给的路径解析成真实路径，并校验它落在某个批准根目录内。

    - 拒绝相对路径、UNC、.. 逃逸
    - 解析后必须 is_relative_to 某个根（防 junction / 符号链接逃逸）
    """
    _reject_unsafe(raw)
    if not is_absolute_windows(raw):
        raise ApiError(6004, "路径不在允许范围内", "只接受绝对路径。")

    candidate = Path(raw)
    try:
        resolved = candidate.resolve()
    except (OSError, RuntimeError):
        raise ApiError(6004, "路径不在允许范围内", "路径无法解析。")

    root_list: List[Path] = []
    for root in roots:
        try:
            root_list.append(Path(root).resolve())
        except (OSError, RuntimeError):
            continue
    if not root_list:
        raise ApiError(6004, "路径不在允许范围内", "控制面没有可用的批准根目录。")

    for root in root_list:
        if resolved == root or root in resolved.parents:
            if must_exist and not resolved.exists():
                raise ApiError(6004, "路径不在允许范围内", "目标路径不存在。")
            return resolved
    raise ApiError(6004, "路径不在允许范围内", "路径越出控制面批准根目录。")


def ensure_writable_dir(path: Path) -> None:
    """目录可写性预检（不创建任何文件）。"""
    if not path.exists():
        raise ApiError(6004, "路径不在允许范围内", "目录不存在：" + str(path))
    if not path.is_dir():
        raise ApiError(6004, "路径不在允许范围内", "不是目录：" + str(path))
    if not os.access(str(path), os.W_OK):
        raise ApiError(6004, "路径不在允许范围内", "目录不可写：" + str(path))


def safe_child_name(name: str) -> str:
    """区域名 → 安全文件名前缀（与原截图器一致：非法字符替换为 _）。"""
    out = []
    for ch in str(name or ""):
        out.append("_" if ch in '\\/:*?"<>|' else ch)
    text = "".join(out).strip()
    return text or "region"
