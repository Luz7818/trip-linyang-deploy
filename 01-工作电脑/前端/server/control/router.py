"""控制面与本地结果查看路由。未登记的接口由 HTTP 层返回 9003。"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from .capture_service import CaptureService
from .channels import ChannelCatalog
from .core import ApiError, AuditLog, Ctx, RequestIndex, now_text, ok_envelope, paginate
from .display_service import DisplayService
from .event_modules import EventModules
from .jobs import JobRunner, JobStore, MutexGroups
from .pipeline_service import PipelineService
from .runtime_service import RuntimeService


class RawResponse:
    """非 JSON 响应（目前只有只读试拍图片）。"""

    def __init__(self, content_type: str, body: bytes, cache: str = "no-store"):
        self.content_type = content_type
        self.body = body
        self.cache = cache


class StreamResponse:
    """流式响应（用于 DXcam 实时监控 MJPEG 视频流）。"""

    def __init__(self, content_type: str, chunks: Any, cache: str = "no-store"):
        self.content_type = content_type
        self.chunks = chunks
        self.cache = cache


class ControlPlane:
    def __init__(self, runtime_dir: Path, pc_root: Path, data_root: Path,
                 approved_roots: List[Path], default_output_root: Path, port: int = 8788):
        self.runtime_dir = runtime_dir
        self.pc_root = pc_root
        self.data_root = data_root
        for sub in ("config", "state", "operations", "logs", "run"):
            (runtime_dir / sub).mkdir(parents=True, exist_ok=True)

        self.channels = ChannelCatalog(pc_root / "camera_channels.json")
        self.audit = AuditLog(runtime_dir / "operations" / "audit.jsonl")
        self.jobs = JobStore(runtime_dir / "state")
        self.groups = MutexGroups()
        self.runner = JobRunner(self.jobs, self.groups)
        self.capture = CaptureService(runtime_dir, self.channels, self.jobs, self.runner,
                                      self.groups, self.audit, approved_roots, default_output_root)
        self.runtime = RuntimeService(runtime_dir, pc_root, data_root, self.jobs, self.runner,
                                      self.groups, self.audit)
        self.pipeline = PipelineService(data_root, self.capture, self.runtime)
        self.display = DisplayService(self.pipeline, self.channels)
        self.video_events = EventModules(runtime_dir, self.capture.live_dxcam, port)
        self.routes: List[Tuple[str, re.Pattern, Callable[[Ctx, Dict[str, str]], Any]]] = []
        self._register()

    # ---------------- 路由注册 ----------------
    def _add(self, method: str, pattern: str, fn: Callable[[Ctx, Dict[str, str]], Any]) -> None:
        regex = re.compile("^" + re.sub(r"\{(\w+)\}", r"(?P<\1>[^/]+)", pattern) + "$")
        self.routes.append((method.upper(), regex, fn))

    def _register(self) -> None:
        c = self.capture
        r = self.runtime
        p = self.pipeline

        self._add("GET", "/api/camera-channels", self._channel_catalog)
        self._add("GET", "/api/capture/tasks", lambda ctx, m: c.list_tasks(ctx))
        self._add("POST", "/api/capture/tasks", lambda ctx, m: c.create(ctx))
        self._add("GET", "/api/capture/tasks/{taskId}", lambda ctx, m: c.detail(ctx, m["taskId"]))
        self._add("PUT", "/api/capture/tasks/{taskId}", lambda ctx, m: c.update(ctx, m["taskId"]))
        self._add("DELETE", "/api/capture/tasks/{taskId}", lambda ctx, m: c.remove(ctx, m["taskId"]))
        self._add("POST", "/api/capture/tasks/{taskId}/start", lambda ctx, m: c.start(ctx, m["taskId"]))
        self._add("POST", "/api/capture/tasks/{taskId}/pause", lambda ctx, m: c.pause(ctx, m["taskId"]))
        self._add("POST", "/api/capture/tasks/{taskId}/stop", lambda ctx, m: c.stop(ctx, m["taskId"]))
        self._add("POST", "/api/capture/tasks/{taskId}/capture-once", lambda ctx, m: c.capture_once(ctx, m["taskId"]))
        self._add("GET", "/api/capture/tasks/{taskId}/logs", lambda ctx, m: c.logs(ctx, m["taskId"]))
        self._add("GET", "/api/capture/config", lambda ctx, m: c.get_config(ctx))
        self._add("PUT", "/api/capture/config", lambda ctx, m: c.update_config(ctx))
        self._add("POST", "/api/capture/bindings/validate", lambda ctx, m: c.validate(ctx))
        self._add("POST", "/api/capture/native-selections", lambda ctx, m: c.start_selection(ctx))
        self._add("GET", "/api/capture/native-selections/{selectionId}", lambda ctx, m: c.get_selection(ctx, m["selectionId"]))
        self._add("DELETE", "/api/capture/native-selections/{selectionId}", lambda ctx, m: c.cancel_selection(ctx, m["selectionId"]))
        self._add("POST", "/api/runtime/sync/runs", lambda ctx, m: r.sync_now(ctx))
        self._add("GET", "/api/runtime/sync/runs/{jobId}", lambda ctx, m: r.sync_status(ctx, m["jobId"]))
        self._add("POST", "/api/runtime/cleanup/runs", lambda ctx, m: r.cleanup(ctx))
        self._add("GET", "/api/runtime/cleanup/runs/{jobId}", lambda ctx, m: r.cleanup_status(ctx, m["jobId"]))
        self._add("POST", "/api/runtime/analyzer/start", lambda ctx, m: r.analyzer_start(ctx))
        self._add("POST", "/api/runtime/analyzer/stop", lambda ctx, m: r.analyzer_stop(ctx))
        self._add("GET", "/api/runtime/analyzer/status", lambda ctx, m: r.analyzer_status(ctx))
        self._add("GET", "/api/runtime/jobs/{jobId}/logs", lambda ctx, m: r.job_logs(ctx, m["jobId"]))
        self._add("POST", "/api/runtime/jobs/{jobId}/cancel", lambda ctx, m: r.cancel_job(ctx, m["jobId"]))

        self._add("GET", "/api/pipeline/overview", lambda ctx, m: p.overview(ctx))
        self._add("GET", "/api/pipeline/capabilities", lambda ctx, m: p.capabilities(ctx))
        self._add("PUT", "/api/pipeline/mode", lambda ctx, m: p.set_mode(ctx))
        self._add("GET", "/api/recognition/results", lambda ctx, m: p.recognition_list(ctx))
        self._add("GET", "/api/recognition/results/{observationId}", lambda ctx, m: p.recognition_detail(ctx, m["observationId"]))
        self._add("GET", "/api/llm-analyses/{eventId}", lambda ctx, m: p.analysis_detail(ctx, m["eventId"]))
        self._add("GET", "/api/simulation-tot/results/{eventId}", lambda ctx, m: p.simulation_detail(ctx, m["eventId"]))
        self._add("GET", "/api/recommendations", lambda ctx, m: p.recommendation_list(ctx))
        self._add("GET", "/api/recommendations/{eventId}", lambda ctx, m: p.recommendation_detail(ctx, m["eventId"]))

        # 35 条契约接口到此为止（与接口目录 77 条一致）
        self.contract_routes = len(self.routes)

        d = self.display
        self._add("GET", "/api/health", lambda ctx, m: d.health())
        self._add("GET", "/api/system/status", lambda ctx, m: d.status(ctx))
        self._add("GET", "/api/system/errors", lambda ctx, m: d.errors(ctx))
        self._add("GET", "/api/traffic/overview", lambda ctx, m: d.traffic())
        self._add("GET", "/api/cameras", lambda ctx, m: d.cameras())
        self._add("GET", "/api/events", lambda ctx, m: d.events(ctx))
        self._add("GET", "/api/events/{eventId}", lambda ctx, m: d.event(m["eventId"]))
        self._add("GET", "/api/plans", lambda ctx, m: d.plans(ctx))
        self._add("GET", "/api/plans/{eventId}", lambda ctx, m: d.plan(m["eventId"]))
        self.display_routes = len(self.routes) - self.contract_routes

        self._add("GET", "/api/recognition/images/{imageId}", self._recognition_image)
        self._add("POST", "/api/runtime/screenshot/launch", lambda ctx, m: r.launch_screenshot_tool(ctx))

        # S3：只读试拍图片。客户端只传图片 ID，服务端自己拼路径并做白名单校验，
        # 不接受任意路径，不得变成任意文件读取。本接口不登记进 35 条契约目录
        # （目录保持 77 条），页面通过 baseUrl 直接作为 <img src> 使用。
        self._add("GET", "/api/capture/images/{imageId}", self._image)
        self._add("GET", "/api/capture/tasks/{taskId}/stream", self._task_stream)

        video = self.video_events
        self._add("GET", "/api/event-modules", lambda ctx, m: video.catalog())
        self._add("GET", "/api/event-modules/runs", lambda ctx, m: video.recent())
        self._add("POST", "/api/event-modules/runs", lambda ctx, m: video.start(ctx.body))
        self._add("GET", "/api/event-modules/runs/{jobId}", lambda ctx, m: video.detail(m["jobId"]))
        self._add("GET", "/api/event-modules/runs/{jobId}/media/{mediaId}", self._video_event_media)

    def _video_event_media(self, ctx: Ctx, m: Dict[str, str]) -> RawResponse:
        content_type, body = self.video_events.media(m["jobId"], m["mediaId"])
        return RawResponse(content_type, body)

    # ---------------- C6 ----------------
    def _channel_catalog(self, ctx: Ctx, _m: Dict[str, str]) -> Dict[str, Any]:
        items = self.channels.items()
        tasks = [t for t in self.capture._live()]
        by_folder: Dict[str, int] = {}
        for t in tasks:
            by_folder[t["channel_folder"]] = by_folder.get(t["channel_folder"], 0) + 1
        q = ctx.q("q")
        direction = ctx.q("travelDirection")
        bound = ctx.q("bound")
        rows = []
        for ch in items:
            if direction and ch["travel_direction"] != direction:
                continue
            if q:
                hay = " ".join(str(v) for v in ch.values()).lower()
                if q.lower() not in hay:
                    continue
            n = by_folder.get(ch["folder"], 0)
            status = "unbound" if n == 0 else ("bound" if n == 1 else "conflict")
            if bound and status != bound:
                continue
            rows.append({**ch, "binding_status": status, "bound_task_count": n})
        page = paginate(rows, ctx.int_query("page", 1), ctx.int_query("pageSize", 20))
        page["stats"] = self.capture._coverage()
        page["schema_version"] = self.channels._load()["schema_version"]
        page["version"] = self.channels.version()
        return page

    # ---------------- 只读试拍图片（S3） ----------------
    def _image(self, ctx: Ctx, m: Dict[str, str]) -> RawResponse:
        path = self.capture.image_path(m["imageId"])
        try:
            body = path.read_bytes()
        except OSError as exc:
            raise ApiError(6011, "运行记录不存在或已过期", "图片读取失败：" + str(exc))
        mime = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}.get(path.suffix.lower(), "application/octet-stream")
        return RawResponse(mime, body)

    def _task_stream(self, ctx: Ctx, m: Dict[str, str]) -> StreamResponse:
        chunks = self.capture.stream_chunks(ctx, m["taskId"])
        return StreamResponse("multipart/x-mixed-replace; boundary=frame", chunks)

    def _recognition_image(self, ctx: Ctx, m: Dict[str, str]) -> RawResponse:
        path = self.pipeline.annotated_image_path(m["imageId"])
        try:
            body = path.read_bytes()
        except OSError:
            raise ApiError(2001, "标注图不存在或已清理", "请刷新观测详情。")
        return RawResponse("image/png" if path.suffix.lower() == ".png" else "image/jpeg", body)

    # ---------------- 分发 ----------------
    def dispatch(self, ctx: Ctx):
        """命中新增接口返回统一响应包（或 RawResponse）；未命中返回 None（由调用方回落到 9003）。"""
        for method, regex, fn in self.routes:
            if method != ctx.method.upper():
                continue
            m = regex.match(ctx.path)
            if not m:
                continue
            self._require_request_id(ctx)
            data = fn(ctx, m.groupdict())
            if isinstance(data, (RawResponse, StreamResponse)):
                return data
            return ok_envelope(data, ctx.trace)
        return None

    @staticmethod
    def _require_request_id(ctx: Ctx) -> None:
        if ctx.method.upper() == "GET":
            return
        rid = ctx.body.get("requestId") or ctx.query.get("requestId") or ctx.headers.get("x-request-id")
        if not rid:
            raise ApiError(1001, "请求参数非法", "写操作必须携带 request_id（请求体、查询参数或 X-Request-Id 头）。")
        ctx.request_id = str(rid)

    def health(self) -> Dict[str, Any]:
        return {
            "controlPlane": True,
            "endpoints": {
                "new": getattr(self, "contract_routes", len(self.routes)),
                "extra": len(self.routes) - self.contract_routes - self.display_routes,
                "legacy": self.display_routes,
            },
            "dataRoot": str(self.data_root),
            "runtimeDir": str(self.runtime_dir),
            "channels": self.channels.version(),
            "serverTime": now_text(),
        }
