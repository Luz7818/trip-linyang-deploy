"""通道表只读导入（camera_channels.json，camera-channel-v1，14 路）。

控制面只读通道源表，运行期绑定关系写在 runtime/state，不回写源文件。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

from .core import ApiError, sha256_file

SCHEMA = "camera-channel-v1"


class ChannelCatalog:
    def __init__(self, path: Path):
        self.path = path
        self._cache: Dict[str, Any] = {}

    def _load(self) -> Dict[str, Any]:
        if not self.path.is_file():
            raise ApiError(9002, "数据目录不可读", "通道表不存在：" + str(self.path))
        try:
            raw = self.path.read_bytes()
        except OSError as exc:
            raise ApiError(9002, "数据目录不可读", "通道表读取失败：" + str(exc))
        digest = sha256_file(self.path)
        cached = self._cache
        if cached.get("hash") == digest:
            return cached
        try:
            doc = json.loads(raw.decode("utf-8-sig"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ApiError(9002, "数据目录不可读", "通道表不是合法 JSON：" + str(exc))
        if doc.get("schema_version") != SCHEMA:
            raise ApiError(9002, "数据目录不可读",
                           f"通道表 schema_version 不是 {SCHEMA}（实际 {doc.get('schema_version')}）。")
        items: List[Dict[str, Any]] = []
        for ch in doc.get("channels", []):
            items.append({
                "folder": ch.get("folder"),
                "stake": ch.get("stake"),
                "camera_side": ch.get("camera_side"),
                "travel_direction": ch.get("travel_direction"),
            })
        self._cache = {
            "schema_version": SCHEMA,
            "version": len(items),
            "hash": digest,
            "items": items,
        }
        return self._cache

    # ---- 对外 ----
    def items(self) -> List[Dict[str, Any]]:
        return list(self._load()["items"])

    def version(self) -> int:
        return int(self._load()["version"])

    def hash(self) -> str:
        return str(self._load()["hash"])

    def by_folder(self, folder: str) -> Dict[str, Any] | None:
        for item in self.items():
            if item["folder"] == folder:
                return item
        return None
