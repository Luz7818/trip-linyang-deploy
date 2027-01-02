"""Isolated video-event jobs. No access to the congestion pipeline or its data."""
from __future__ import annotations

import json
import mimetypes
import os
import re
import subprocess
import threading
from pathlib import Path

from .core import ApiError, atomic_write_json, now_text, new_id


MODULES = {
    "vehicle_press": ("疑似压实线", "ppvehicle-demo", "PP-Vehicle"),
    "reverse_vehicle": ("逆行", "m4d-demo", "M4D-AI"),
    "abnormal_parking": ("异常停车", "m4d-demo", "M4D-AI"),
    "road_debris": ("路面抛洒物", "m4d-demo", "M4D-AI"),
}
DEMO_ROOT = Path(__file__).resolve().parents[4]
WORKER = Path(__file__).resolve().parents[1] / "event_worker.py"
MEDIA_TYPES = {".jpg", ".jpeg", ".png", ".mp4"}


def load_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return default


class EventModules:
    def __init__(self, runtime_dir, live_dxcam=lambda: (), port=8788):
        self.root = runtime_dir / "video-events"
        self.config = runtime_dir / "config" / "video-events.json"
        self.repo = Path(os.environ.get("TRIP_EVENT_DEMO_ROOT", str(DEMO_ROOT))).resolve()
        self.lock = threading.Lock()
        self.running = None
        self.live_dxcam = live_dxcam
        self.port = port

    def _profiles(self):
        try:
            config = load_json(self.config, {})
            profiles = config.get("sources", [])
            if not isinstance(profiles, list) or not all(isinstance(row, dict) for row in profiles):
                raise ValueError
            ids = {"demo"}
            for row in profiles:
                name = row.get("id")
                if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9_-]{1,48}", name) or name in ids:
                    raise ValueError
                if not isinstance(row.get("modules"), list) or any(x not in MODULES for x in row["modules"]):
                    raise ValueError
                if not isinstance(row.get("label"), str):
                    raise ValueError
                if sum(bool(row.get(key)) for key in ("file", "rtsp_env")) != 1:
                    raise ValueError
                if not isinstance(row.get("file") or row.get("rtsp_env"), str):
                    raise ValueError
                ids.add(name)
            return profiles
        except (OSError, ValueError, AttributeError, TypeError) as exc:
            raise ApiError(1001, "视频源配置无效", "请检查 config/video-events.json。") from exc

    def _engine(self, key):
        folder = self.repo / MODULES[key][1]
        runtime = folder / ".runtime"
        python = runtime / "venv" / "Scripts" / "python.exe"
        if key == "vehicle_press":
            assets = (folder / "run_loopback.py", runtime / "server" / "mediamtx.exe",
                      runtime / "models" / "mot_ppyoloe_l_36e_ppvehicle" / "model.pdiparams",
                      runtime / "models" / "pp_lite_stdc2_bdd100k" / "model.pdiparams")
        else:
            assets = (folder / "run_m4d.py", runtime / "yolov8x13.pt", runtime / "server" / "mediamtx.exe")
        ready = all(path.is_file() for path in (python, *assets)) and any(
            path.is_dir() for path in (runtime / "upstream").glob("*"))
        return folder, python, ready

    def catalog(self):
        profiles = self._profiles()
        live = [{"id": "dxcam:" + task["id"], "label": "DXcam · " + task["label"]}
                for task in self.live_dxcam()]
        return {"modules": [
            {"id": key, "label": label, "engine": engine, "ready": self._engine(key)[2],
             "setup": f"{folder}/setup.ps1",
             "sources": [{"id": "demo", "label": "自带演示录像"}] + [
                 {"id": row["id"], "label": row["label"]} for row in profiles if key in row["modules"]
             ] + (live if key == "vehicle_press" else [])}
            for key, (label, folder, engine) in MODULES.items()
        ]}

    def _read_job(self, path):
        job = load_json(path / "job.json", None)
        if not isinstance(job, dict):
            raise ApiError(6011, "未找到视频识别任务")
        if job["status"] == "running" and (self.running is None or self.running[0] != path):
            job.update(status="failed", finished_at=now_text(), message="任务随控制面退出而中断。")
            atomic_write_json(path / "job.json", job)
        result = load_json(path / "result.json", None)
        if result is None:
            result = load_json(path / "progress.json", {})
        return {**job, "events": result.get("events", []), "video": result.get("video"),
                "metrics": result.get("metrics", {})}

    def detail(self, job_id):
        if not re.fullmatch(r"ve-[a-f0-9]{12}", job_id):
            raise ApiError(6011, "未找到视频识别任务")
        with self.lock:
            return self._read_job(self.root / job_id)

    def recent(self):
        with self.lock:
            paths = sorted(self.root.glob("ve-*"), key=lambda p: p.stat().st_mtime, reverse=True)
            return {"runs": [self._read_job(p) for p in paths[:30] if (p / "job.json").is_file()]}

    def start(self, body):
        key, source_id = body.get("module"), body.get("source")
        if not isinstance(key, str) or key not in MODULES or not isinstance(source_id, str):
            raise ApiError(1001, "请选择视频识别模块和视频源")
        folder, python, ready = self._engine(key)
        if not ready:
            raise ApiError(6006, "模型环境未安装", f"先运行 {MODULES[key][1]}/setup.ps1。")

        source = {"id": "demo", "label": "自带演示录像"}
        environment = os.environ.copy()
        environment.pop("TRIP_EVENT_DXCAM", None)
        if key == "vehicle_press" and source_id.startswith("dxcam:"):
            match = next((task for task in self.live_dxcam()
                          if source_id == "dxcam:" + task["id"]), None)
            if match is None:
                raise ApiError(6002, "请先启动 DXcam 采集任务，再刷新视频事件页面。")
            seconds = body.get("seconds", 40)
            if type(seconds) is not int or not 5 <= seconds <= 120:
                raise ApiError(1001, "实时测试时长须为 5 至 120 秒")
            source = {"id": source_id, "label": "DXcam · " + match["label"],
                      "seconds": seconds, "channel": match["channel"]}
            environment.pop("TRIP_EVENT_INPUT", None)
            environment["TRIP_EVENT_DXCAM"] = (
                f"http://127.0.0.1:{self.port}/api/capture/tasks/{match['id']}/stream?fps=3&quality=92")
        elif source_id != "demo":
            source = next((row for row in self._profiles() if row["id"] == source_id and key in row["modules"]), None)
            if source is None:
                raise ApiError(1001, "该模块没有配置此视频源")
            if key == "reverse_vehicle":
                lane = source.get("lane", {})
                directions = {"left", "right", "up", "down"}
                zones = (lane.get("zones") or [lane]) if isinstance(lane, dict) else []
                if (not isinstance(lane, dict) or not lane.get("enabled") or not isinstance(zones, list)
                        or not all(isinstance(zone, dict) and isinstance(zone.get("direction"), str)
                                   and zone["direction"] in directions for zone in zones)):
                    raise ApiError(1001, "逆行检测需要配置车道方向")
            if source.get("file"):
                path = Path(source["file"]).expanduser()
                if not path.is_absolute():
                    path = self.config.parent / path
                if not path.is_file():
                    raise ApiError(6006, "配置的录像不存在")
                environment["TRIP_EVENT_INPUT"] = str(path.resolve())
            else:
                url = environment.get(source["rtsp_env"], "")
                if not url.lower().startswith(("rtsp://", "rtsps://")):
                    raise ApiError(6006, "RTSP 环境变量未配置")
                environment["TRIP_EVENT_INPUT"] = url
        else:
            environment.pop("TRIP_EVENT_INPUT", None)

        with self.lock:
            if self.running is not None:
                raise ApiError(6007, "已有视频识别模块在运行", "请等本轮结束后再启动下一项。")
            job_id = new_id("ve")
            path = self.root / job_id
            path.mkdir(parents=True)
            job = {"id": job_id, "module": key, "source": source["id"], "source_label": source["label"],
                   "label": MODULES[key][0], "status": "running", "started_at": now_text(),
                   "finished_at": None, "message": "正在加载模型、分析视频。"}
            if "channel" in source:
                job["channel"] = source["channel"]
            atomic_write_json(path / "job.json", job)
            options = {name: source[name] for name in ("lane", "seconds", "frame_skip") if name in source}
            atomic_write_json(path / "options.json", options)
            environment.update(PYTHONIOENCODING="utf-8", YOLO_AUTOINSTALL="false",
                               YOLO_CONFIG_DIR=str(folder / ".runtime" / "config"),
                               MPLCONFIGDIR=str(folder / ".runtime" / "matplotlib_config"))
            try:
                with (path / "worker.log").open("wb") as log:
                    process = subprocess.Popen(
                        [str(python), "-u", str(WORKER), key, str(folder), str(path)],
                        stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                        env=environment, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            except OSError as exc:
                job.update(status="failed", finished_at=now_text(), message="无法启动模型进程。")
                atomic_write_json(path / "job.json", job)
                raise ApiError(6005, "无法启动模型进程") from exc
            self.running = (path, process)
            threading.Thread(target=self._wait, args=(path, process, job), daemon=True).start()
            return job

    def _wait(self, path, process, job):
        status = process.wait()
        with self.lock:
            completed = status == 0 and (path / "result.json").is_file()
            job.update(status="done" if completed else "failed", finished_at=now_text(),
                       message="分析完成。" if completed else "分析失败，请查看该任务目录内的 worker.log。")
            atomic_write_json(path / "job.json", job)
            self.running = None

    def media(self, job_id, media_id):
        job = self.detail(job_id)
        media = {}
        if job["video"]:
            media["video"] = job["video"]
        for event in job["events"]:
            for key in ("image", "video"):
                if event.get(key):
                    media[f"{event['id']}-{key}"] = event[key]
        name = media.get(media_id)
        root = (self.root / job_id).resolve()
        path = (root / name).resolve() if name else root
        if not path.is_relative_to(root) or path.suffix.lower() not in MEDIA_TYPES or not path.is_file():
            raise ApiError(6011, "证据文件不存在")
        return mimetypes.guess_type(path.name)[0] or "application/octet-stream", path.read_bytes()
