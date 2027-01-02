"""DXcam (DXGI Desktop Duplication) 非接口实时视频流捕获引擎。

设计要点：
  * 懒加载第三方依赖（dxcam / dxcam_cpp / cv2 / PIL），无依赖时控制面仍可纯标准库启动并自动降级到 GDI。
  * 按物理显示器（output_idx）共享单一 DXGI Desktop Duplication 实例，避免四宫格多路任务重复抓屏耗尽会话配额。
  * 内存中零拷贝切片（NumPy ROI）实现双轨输出：
      1) 轨道 A：向前端提供低延迟 HTTP MJPEG 实时监控流（兼容 Chromium 80 原生 <img>，零第三方前端依赖）；
      2) 轨道 B：按任务 interval_ms（默认 5000ms）定时落盘 JPEG（质量 88），保持下游目录、命名与时间窗完全兼容。
  * 支持多屏负坐标：自动把 Windows VirtualScreen 绝对坐标映射到目标显示器的相对坐标；
    单框跨双屏或 DXGI 不可用时自动返回不可捕获，由上层无感回退到 PowerShell GDI 适配器。
"""
from __future__ import annotations

import os
import sys
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

from . import procs
from .core import ApiError, atomic_write_json, now_text, read_json
from .paths import safe_child_name

JPEG_QUALITY_DISK = 88
DEFAULT_STREAM_FPS = 10
DEFAULT_STREAM_QUALITY = 75
MIN_STREAM_FPS = 1
MAX_STREAM_FPS = 30
MIN_STREAM_QUALITY = 30
MAX_STREAM_QUALITY = 95


def _try_import(module_name: str) -> Any:
    try:
        return __import__(module_name, fromlist=["*"])
    except Exception:  # noqa: BLE001
        return None


def probe_dxcam() -> Dict[str, Any]:
    """探测当前运行环境是否具备 DXcam + JPEG 编码能力。"""
    if not sys.platform.startswith("win"):
        return {
            "available": False,
            "backend": None,
            "encoder": None,
            "reason": "当前非 Windows 平台，DXGI Desktop Duplication 不可用。",
        }
    backend_name = None
    mod = _try_import("dxcam")
    if mod is not None and hasattr(mod, "create"):
        backend_name = "dxcam"
    else:
        mod = _try_import("dxcam_cpp")
        if mod is not None and hasattr(mod, "create"):
            backend_name = "dxcam_cpp"

    if not backend_name:
        return {
            "available": False,
            "backend": None,
            "encoder": None,
            "reason": "未检测到 dxcam / dxcam_cpp，已自动使用 GDI 兼容模式（离线安装轮子包后自动启用 DXGI 实时流）。",
        }

    encoder = None
    cv2_mod = _try_import("cv2")
    if cv2_mod is not None and hasattr(cv2_mod, "imencode"):
        encoder = "cv2"
    else:
        pil_mod = _try_import("PIL.Image")
        if pil_mod is not None and hasattr(pil_mod, "fromarray"):
            encoder = "pil"

    if not encoder:
        return {
            "available": False,
            "backend": backend_name,
            "encoder": None,
            "reason": "已安装 " + backend_name + "，但缺少 cv2 或 Pillow 图像编码库，已回退 GDI 模式。",
        }

    return {
        "available": True,
        "backend": backend_name,
        "encoder": encoder,
        "reason": "",
    }


def _encode_jpeg(frame: Any, quality: int, encoder: str, is_bgr: bool) -> bytes:
    """将 NumPy 图像帧编码为 JPEG 字节流。"""
    q = max(10, min(100, int(quality)))
    if encoder == "cv2":
        cv2 = _try_import("cv2")
        if cv2 is None:
            raise RuntimeError("cv2 不可用")
        ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), q])
        if not ok:
            raise RuntimeError("OpenCV JPEG 编码失败")
        return buf.tobytes()

    pil_image = _try_import("PIL.Image")
    io_mod = _try_import("io")
    if pil_image is None or io_mod is None:
        raise RuntimeError("Pillow 不可用")
    arr = frame[:, :, ::-1] if is_bgr else frame
    img = pil_image.fromarray(arr)
    out = io_mod.BytesIO()
    img.save(out, format="JPEG", quality=q, optimize=False)
    return out.getvalue()


def map_region_to_display(
    region: Dict[str, Any],
    displays: Optional[List[Dict[str, Any]]] = None,
) -> Optional[Dict[str, Any]]:
    """将 VirtualScreen 绝对坐标映射到单个物理显示器的 DXGI output_idx 及相对坐标。

    注意：DXGI 的 output_idx=0 通常对应主显示器，其余副屏按枚举顺序排列。
    若选区跨越两块显示器，返回 None，由上层自动回退到 GDI 跨屏截取。
    """
    if not isinstance(region, dict):
        return None
    try:
        x = int(region["x"])
        y = int(region["y"])
        w = int(region["width"])
        h = int(region["height"])
    except (KeyError, TypeError, ValueError):
        return None
    if w <= 0 or h <= 0:
        return None

    mons = displays if displays is not None else procs.enumerate_displays()
    if not mons:
        return None

    # 主显示器排在最前以对齐 DXGI output_idx=0 的默认顺序
    ordered = sorted(mons, key=lambda d: (0 if d.get("primary") else 1, d.get("x", 0), d.get("y", 0)))
    x2 = x + w
    y2 = y + h
    for idx, d in enumerate(ordered):
        dx = int(d["x"])
        dy = int(d["y"])
        dw = int(d["width"])
        dh = int(d["height"])
        if x >= dx and y >= dy and x2 <= dx + dw and y2 <= dy + dh:
            return {
                "output_idx": idx,
                "display_id": d.get("display_id") or f"display-{idx + 1}",
                "left": x - dx,
                "top": y - dy,
                "right": x2 - dx,
                "bottom": y2 - dy,
                "width": w,
                "height": h,
                "display_width": dw,
                "display_height": dh,
            }
    return None


class _MonitorWorker:
    """单个物理显示器的共享 DXcam 抓帧器。"""

    def __init__(self, output_idx: int, backend: str, color: str, target_fps: int = DEFAULT_STREAM_FPS):
        self.output_idx = output_idx
        self.backend = backend
        self.color = color
        self.target_fps = max(MIN_STREAM_FPS, min(MAX_STREAM_FPS, int(target_fps)))
        self._lock = threading.RLock()
        self._camera: Any = None
        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._stop_evt = threading.Event()
        self._latest_frame: Any = None
        self._latest_ts: float = 0.0
        self._frame_seq: int = 0
        self._fps_actual: float = 0.0
        self._last_error: Optional[str] = None
        self._refcount: int = 0

    def acquire(self) -> None:
        with self._lock:
            self._refcount += 1
            if not self._running:
                self._start_locked()

    def release(self) -> int:
        with self._lock:
            self._refcount = max(0, self._refcount - 1)
            if self._refcount == 0 and self._running:
                self._stop_locked()
            return self._refcount

    def _start_locked(self) -> None:
        mod = _try_import(self.backend)
        if mod is None:
            raise RuntimeError(f"无法加载采集模块 {self.backend}")
        try:
            cam = mod.create(output_idx=self.output_idx, output_color=self.color)
        except TypeError:
            cam = mod.create(output_idx=self.output_idx)
        if cam is None:
            raise RuntimeError(f"DXGI 显示器 output_idx={self.output_idx} 初始化失败")
        try:
            cam.start(target_fps=self.target_fps, video_mode=True)
        except Exception:
            try:
                cam.release()
            except Exception:  # noqa: BLE001
                pass
            raise
        self._camera = cam
        self._stop_evt.clear()
        self._running = True
        self._last_error = None
        self._thread = threading.Thread(
            target=self._pump_loop,
            name=f"dxcam-mon-{self.output_idx}",
            daemon=True,
        )
        self._thread.start()

    def _stop_locked(self) -> None:
        self._running = False
        self._stop_evt.set()
        cam = self._camera
        self._camera = None
        if cam is not None:
            try:
                cam.stop()
            except Exception:  # noqa: BLE001
                pass
            try:
                cam.release()
            except Exception:  # noqa: BLE001
                pass

    def _pump_loop(self) -> None:
        win_start = time.monotonic()
        win_frames = 0
        sleep_step = max(0.01, 1.0 / max(1, self.target_fps * 2))
        while not self._stop_evt.is_set():
            cam = self._camera
            if cam is None:
                break
            try:
                frame = cam.get_latest_frame()
                if frame is not None:
                    now_m = time.monotonic()
                    with self._lock:
                        self._latest_frame = frame
                        self._latest_ts = now_m
                        self._frame_seq += 1
                        self._last_error = None
                    win_frames += 1
                    elapsed = now_m - win_start
                    if elapsed >= 2.0:
                        with self._lock:
                            self._fps_actual = round(win_frames / elapsed, 1)
                        win_start = now_m
                        win_frames = 0
            except Exception as exc:  # noqa: BLE001
                with self._lock:
                    self._last_error = str(exc)
            self._stop_evt.wait(sleep_step)

    def alive(self) -> bool:
        with self._lock:
            return self._running and self._thread is not None and self._thread.is_alive()

    def latest_crop(self, left: int, top: int, right: int, bottom: int) -> Tuple[Any, int, float]:
        with self._lock:
            frame = self._latest_frame
            seq = self._frame_seq
            fps = self._fps_actual
        if frame is None:
            return None, seq, fps
        h, w = frame.shape[0], frame.shape[1]
        l = max(0, min(w - 1, left))
        t = max(0, min(h - 1, top))
        r = max(l + 1, min(w, right))
        b = max(t + 1, min(h, bottom))
        return frame[t:b, l:r], seq, fps

    def metrics(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "output_idx": self.output_idx,
                "alive": self._running and self._thread is not None and self._thread.is_alive(),
                "fps_actual": self._fps_actual,
                "target_fps": self.target_fps,
                "last_error": self._last_error,
                "refcount": self._refcount,
            }


class _TaskSession:
    """单路采集任务会话：绑定共享显示器抓帧器 + 5 秒定时落盘线程。"""

    def __init__(
        self,
        task_id: str,
        worker: _MonitorWorker,
        mapping: Dict[str, Any],
        output_dir: Path,
        name: str,
        interval_ms: int,
        state_path: Path,
        stop_path: Path,
        encoder: str,
        is_bgr: bool,
    ):
        self.task_id = task_id
        self.worker = worker
        self.mapping = mapping
        self.output_dir = output_dir
        self.name = name
        self.interval_ms = max(1000, int(interval_ms))
        self.state_path = state_path
        self.stop_path = stop_path
        self.encoder = encoder
        self.is_bgr = is_bgr
        self.started_at = now_text()
        self.captured_count = 0
        self.last_capture_at: Optional[str] = None
        self.last_file: Optional[str] = None
        self.last_error: Optional[str] = None
        self._stop_evt = threading.Event()
        self._thread = threading.Thread(
            target=self._disk_loop,
            name=f"dxcam-task-{task_id}",
            daemon=True,
        )

    def start(self) -> None:
        self._thread.start()

    def stop(self, timeout_s: float = 5.0) -> None:
        self._stop_evt.set()
        if self._thread.is_alive():
            self._thread.join(timeout=timeout_s)

    def alive(self) -> bool:
        return self._thread.is_alive() and self.worker.alive()

    def grab_jpeg(self, quality: int = DEFAULT_STREAM_QUALITY) -> Tuple[Optional[bytes], int, float]:
        crop, seq, fps = self.worker.latest_crop(
            self.mapping["left"],
            self.mapping["top"],
            self.mapping["right"],
            self.mapping["bottom"],
        )
        if crop is None:
            return None, seq, fps
        return _encode_jpeg(crop, quality, self.encoder, self.is_bgr), seq, fps

    def _write_state(self, next_capture_at: Optional[str], stopped: bool = False) -> None:
        m = self.worker.metrics()
        payload: Dict[str, Any] = {
            "captured_count": self.captured_count,
            "started_at": self.started_at,
            "last_capture_at": self.last_capture_at,
            "next_capture_at": next_capture_at,
            "last_file": self.last_file,
            "last_error": self.last_error,
            "heartbeat_at": now_text(),
            "pid": os.getpid(),
            "engine": "dxcam",
            "fps_actual": m["fps_actual"],
            "target_fps": m["target_fps"],
            "display_id": self.mapping["display_id"],
        }
        if stopped:
            payload["stopped"] = True
        for attempt in range(5):
            try:
                atomic_write_json(self.state_path, payload)
                return
            except PermissionError:
                if attempt == 4:
                    raise
                # Windows may briefly hold the state file open during a status read.
                time.sleep(0.03)

    def _disk_loop(self) -> None:
        interval_s = self.interval_ms / 1000.0
        # 等待首帧到达（最多 3 秒）
        wait_deadline = time.monotonic() + 3.0
        while not self._stop_evt.is_set() and time.monotonic() < wait_deadline:
            crop, _, _ = self.worker.latest_crop(
                self.mapping["left"], self.mapping["top"],
                self.mapping["right"], self.mapping["bottom"],
            )
            if crop is not None:
                break
            self._stop_evt.wait(0.05)

        while not self._stop_evt.is_set():
            if self.stop_path.exists():
                break
            tick_start = time.monotonic()
            next_dt = (datetime.now() + timedelta(milliseconds=self.interval_ms)).strftime("%Y-%m-%d %H:%M:%S")
            try:
                jpg, _, _ = self.grab_jpeg(JPEG_QUALITY_DISK)
                if jpg is None:
                    self.last_error = "等待 DXGI 首帧输出"
                else:
                    self.output_dir.mkdir(parents=True, exist_ok=True)
                    stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3]
                    file_path = self.output_dir / f"{self.name}_{stamp}.jpg"
                    file_path.write_bytes(jpg)
                    self.captured_count += 1
                    self.last_capture_at = now_text()
                    self.last_file = str(file_path)
                    self.last_error = None
                self._write_state(next_dt)
            except Exception as exc:  # noqa: BLE001
                self.last_error = str(exc)
                self._write_state(next_dt)

            remain = interval_s - (time.monotonic() - tick_start)
            if remain > 0:
                self._stop_evt.wait(remain)

        self._write_state(None, stopped=True)


class DXCamEngine:
    """管理所有显示器的共享 DXcam 采集与任务会话。"""

    def __init__(self, runtime_dir: Path, target_fps: int = DEFAULT_STREAM_FPS):
        self.run_dir = runtime_dir / "run"
        self.run_dir.mkdir(parents=True, exist_ok=True)
        self.target_fps = target_fps
        self._lock = threading.RLock()
        self._workers: Dict[int, _MonitorWorker] = {}
        self._sessions: Dict[str, _TaskSession] = {}
        self._probe_cache: Optional[Dict[str, Any]] = None

    def probe(self, refresh: bool = False) -> Dict[str, Any]:
        if refresh or self._probe_cache is None:
            self._probe_cache = probe_dxcam()
        return dict(self._probe_cache)

    def available(self) -> bool:
        return bool(self.probe()["available"])

    def can_capture(self, region: Dict[str, Any]) -> bool:
        if not self.available():
            return False
        return map_region_to_display(region) is not None

    def has_task(self, task_id: str) -> bool:
        with self._lock:
            return task_id in self._sessions

    def task_alive(self, task_id: str) -> bool:
        with self._lock:
            sess = self._sessions.get(task_id)
            return sess.alive() if sess is not None else False

    def task_status(self, task_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            sess = self._sessions.get(task_id)
            if sess is None:
                return None
            m = sess.worker.metrics()
            return {
                "engine": "dxcam",
                "active": sess.alive(),
                "fps_actual": m["fps_actual"],
                "target_fps": m["target_fps"],
                "display_id": sess.mapping["display_id"],
                "encoder": sess.encoder,
            }

    def _acquire_worker(self, output_idx: int, probe_info: Dict[str, Any]) -> _MonitorWorker:
        worker = self._workers.get(output_idx)
        color = "BGR" if probe_info["encoder"] == "cv2" else "RGB"
        if worker is None:
            worker = _MonitorWorker(output_idx, probe_info["backend"], color, self.target_fps)
            self._workers[output_idx] = worker
        try:
            worker.acquire()
        except Exception:
            if worker.metrics()["refcount"] == 0:
                self._workers.pop(output_idx, None)
            raise
        return worker

    def _release_worker(self, output_idx: int) -> None:
        worker = self._workers.get(output_idx)
        if worker is None:
            return
        if worker.release() == 0:
            self._workers.pop(output_idx, None)

    def start_task(
        self,
        task: Dict[str, Any],
        output_dir: Path,
        state_path: Path,
        stop_path: Path,
    ) -> Dict[str, Any]:
        probe_info = self.probe()
        if not probe_info["available"]:
            raise RuntimeError(probe_info["reason"] or "DXcam 不可用")
        mapping = map_region_to_display(task["region"])
        if mapping is None:
            raise RuntimeError("选区跨越多块显示器或不在可见显示范围内，DXGI 单输出模式无法覆盖")

        task_id = task["task_id"]
        with self._lock:
            if task_id in self._sessions:
                self.stop_task(task_id)
            worker = self._acquire_worker(mapping["output_idx"], probe_info)
            sess = _TaskSession(
                task_id=task_id,
                worker=worker,
                mapping=mapping,
                output_dir=output_dir,
                name=safe_child_name(task.get("name") or task["channel_folder"]),
                interval_ms=int(task.get("interval_ms") or 5000),
                state_path=state_path,
                stop_path=stop_path,
                encoder=probe_info["encoder"],
                is_bgr=(probe_info["encoder"] == "cv2"),
            )
            self._sessions[task_id] = sess
            sess.start()

        return {
            "task_id": task_id,
            "pid": os.getpid(),
            "engine": "dxcam",
            "display_id": mapping["display_id"],
            "output_idx": mapping["output_idx"],
            "started_at": now_text(),
        }

    def stop_task(self, task_id: str) -> Dict[str, Any]:
        with self._lock:
            sess = self._sessions.pop(task_id, None)
        if sess is None:
            return {"stopped": True, "reason": "no_dxcam_session"}
        sess.stop()
        with self._lock:
            self._release_worker(sess.mapping["output_idx"])
        return {"stopped": True, "engine": "dxcam", "task_id": task_id}

    def capture_once(self, task: Dict[str, Any], output_dir: Path) -> Dict[str, Any]:
        """利用 DXcam 执行一次单路试拍（若该显示器已有共享实例则直接零开销复用）。"""
        probe_info = self.probe()
        if not probe_info["available"]:
            raise RuntimeError(probe_info["reason"] or "DXcam 不可用")
        mapping = map_region_to_display(task["region"])
        if mapping is None:
            raise RuntimeError("选区跨越多块显示器，DXGI 单输出模式无法覆盖")

        is_bgr = probe_info["encoder"] == "cv2"
        encoder = probe_info["encoder"]
        jpg: Optional[bytes] = None

        with self._lock:
            existing = self._workers.get(mapping["output_idx"])
        if existing is not None and existing.alive():
            crop, _, _ = existing.latest_crop(
                mapping["left"], mapping["top"], mapping["right"], mapping["bottom"]
            )
            if crop is not None:
                jpg = _encode_jpeg(crop, JPEG_QUALITY_DISK, encoder, is_bgr)

        if jpg is None:
            mod = _try_import(probe_info["backend"])
            if mod is None:
                raise RuntimeError("无法加载 DXcam 模块")
            color = "BGR" if is_bgr else "RGB"
            try:
                cam = mod.create(output_idx=mapping["output_idx"], output_color=color)
            except TypeError:
                cam = mod.create(output_idx=mapping["output_idx"])
            if cam is None:
                raise RuntimeError("DXcam 实例创建失败")
            try:
                region_tuple = (mapping["left"], mapping["top"], mapping["right"], mapping["bottom"])
                frame = None
                for _ in range(10):
                    frame = cam.grab(region=region_tuple)
                    if frame is not None:
                        break
                    time.sleep(0.05)
                if frame is None:
                    # 静态画面兜底：抓全屏再切片
                    full = cam.grab()
                    if full is not None:
                        frame = full[mapping["top"]:mapping["bottom"], mapping["left"]:mapping["right"]]
                if frame is None:
                    raise RuntimeError("DXGI 画面当前无帧返回（可能窗口处于静止或锁屏状态）")
                jpg = _encode_jpeg(frame, JPEG_QUALITY_DISK, encoder, is_bgr)
            finally:
                try:
                    cam.release()
                except Exception:  # noqa: BLE001
                    pass

        output_dir.mkdir(parents=True, exist_ok=True)
        name = safe_child_name(task.get("name") or task["channel_folder"])
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3]
        file_path = output_dir / f"{name}_{stamp}.jpg"
        file_path.write_bytes(jpg)
        return {
            "file_path": str(file_path),
            "file_name": file_path.name,
            "captured_at": now_text(),
            "exit_code": 0,
            "engine": "dxcam",
        }

    def mjpeg_stream(
        self,
        task_id: str,
        fps: int = DEFAULT_STREAM_FPS,
        quality: int = DEFAULT_STREAM_QUALITY,
        fallback_state_path: Optional[Path] = None,
    ) -> Iterator[bytes]:
        """产出标准 multipart/x-mixed-replace MJPEG 实时视频流。

        若任务运行于 DXcam，则按目标 fps 实时编码推送；
        若任务运行于 GDI 兼容模式，则读取最新落盘 JPG 持续推送，确保前端预览无缝衔接。
        """
        clamped_fps = max(MIN_STREAM_FPS, min(MAX_STREAM_FPS, int(fps)))
        clamped_quality = max(MIN_STREAM_QUALITY, min(MAX_STREAM_QUALITY, int(quality)))
        frame_interval = 1.0 / clamped_fps

        last_sent_bytes: Optional[bytes] = None
        last_mtime = 0.0

        while True:
            t0 = time.monotonic()
            with self._lock:
                sess = self._sessions.get(task_id)

            if sess is not None:
                if not sess.alive():
                    break
                try:
                    jpg, _, _ = sess.grab_jpeg(clamped_quality)
                except Exception:  # noqa: BLE001
                    jpg = None
                if jpg:
                    last_sent_bytes = jpg
                    header = (
                        b"--frame\r\n"
                        b"Content-Type: image/jpeg\r\n"
                        + f"Content-Length: {len(jpg)}\r\n\r\n".encode("ascii")
                    )
                    yield header + jpg + b"\r\n"
            elif fallback_state_path is not None:
                state = read_json(fallback_state_path, None) or {}
                if state.get("stopped"):
                    break
                last_file = state.get("last_file")
                if last_file:
                    p = Path(last_file)
                    try:
                        if p.is_file():
                            mt = p.stat().st_mtime
                            if mt != last_mtime or last_sent_bytes is None:
                                last_sent_bytes = p.read_bytes()
                                last_mtime = mt
                    except OSError:
                        pass
                if last_sent_bytes:
                    header = (
                        b"--frame\r\n"
                        b"Content-Type: image/jpeg\r\n"
                        + f"Content-Length: {len(last_sent_bytes)}\r\n\r\n".encode("ascii")
                    )
                    yield header + last_sent_bytes + b"\r\n"
                time.sleep(0.5)
                continue
            else:
                break

            remain = frame_interval - (time.monotonic() - t0)
            if remain > 0:
                time.sleep(remain)
