"""溧阳交警 TRIP 前端 · 静态服务 + 可选控制面。

仅使用 Python 标准库，把 web/ 目录发布到 127.0.0.1:8788。

两种启动方式：
  1. 默认（不带 --control-plane）：只做两件事——
       · 静态托管 web/ 下的 HTML / CSS / JS / 图片；
       · 对所有 /api/* 请求返回统一响应包 code=9003「数据源未就绪」。
     这是既有行为，tools/verify-live.js 依赖它。
  2. 带 --control-plane：挂载运行控制面与本机结果接口，网页默认读取真实结果。
     未接入的接口仍返回 9003。

控制面硬约束：
  · 只读部署包：运行期状态全部写到 --runtime-dir（默认 server/runtime）
  · 不提供任意文件读取或任意命令执行：动作 ID 固定映射到脚本绝对路径
  · 只绑定 127.0.0.1；新增 PUT / DELETE 动词，CORS 同步放行

用法：
    python server/api_server.py                      # 默认 127.0.0.1:8788（静态 + 9003）
    python server/api_server.py --control-plane      # 控制面 + 本机结果展示
    python server/api_server.py --port 8790
    python server/api_server.py --open
    python server/api_server.py --log logs/frontend.log
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import sys
import threading
import webbrowser
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit


WEB_ROOT = Path(__file__).resolve().parent.parent / "web"
SERVER_ROOT = Path(__file__).resolve().parent
DEPLOY_ROOT = SERVER_ROOT.parent.parent
TEXT_SUFFIXES = {".html", ".css", ".js", ".json", ".svg", ".txt", ".md"}
API_NOT_READY = 9003
MAX_BODY_BYTES = 1 << 20          # 请求体上限 1 MB
MAX_PAGE_SIZE = 100


def now_stamp() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def trace_id() -> str:
    return "trp-srv-" + datetime.now().strftime("%Y%m%d%H%M%S%f")


class FrontendServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, handler, web_root: Path, control=None):
        super().__init__(address, handler)
        self.web_root = web_root.resolve()
        self.control = control


class Handler(BaseHTTPRequestHandler):
    server_version = "TRIPFrontend/1.1"

    @property
    def web_root(self) -> Path:
        return self.server.web_root  # type: ignore[attr-defined]

    @property
    def control(self):
        return getattr(self.server, "control", None)

    def log_message(self, fmt: str, *args) -> None:
        print(f"[{self.log_date_time_string()}] {fmt % args}", flush=True)

    # ---------------- 来源校验（S1） ----------------
    def _guard_origin(self) -> bool:
        """只允许本机与 file:// 来源访问控制面。

        控制面能触发「同步前清理」（会删原图），因此不能保留 CORS `*`：
        值班员浏览器里打开的任意网页都不得跨域调用本服务。
        页面以 file:// 双击打开时 Origin 为 null，必须放行。
        """
        port = self.server.server_address[1]
        host = (self.headers.get("Host") or "").strip()
        allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}", "127.0.0.1", "localhost"}
        if host not in allowed_hosts:
            self._reject_origin(f"Host「{host}」不在允许范围内。")
            return False
        origin = self.headers.get("Origin")
        if origin is None:
            self._cors_origin = ""
            return True
        allowed_origins = {"null", f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
        if origin not in allowed_origins:
            self._reject_origin(f"Origin「{origin}」不在允许范围内（仅本机与 file://）。")
            return False
        self._cors_origin = origin
        return True

    def _reject_origin(self, detail: str) -> None:
        self._cors_origin = ""
        body = json.dumps({
            "code": 1001,
            "message": "请求被拒绝",
            "detail": detail,
            "data": None,
            "traceId": trace_id(),
            "timestamp": now_stamp(),
        }, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(HTTPStatus.FORBIDDEN)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    # ---------------- 响应工具 ----------------

    def _send(self, status: int, body: bytes, content_type: str, *, cache: str = "no-cache") -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        # 只回显通过校验的来源，不再使用 *
        cors = getattr(self, "_cors_origin", "")
        if cors:
            self.send_header("Access-Control-Allow-Origin", cors)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Request-Id, X-Operator")
        self.send_header("Access-Control-Max-Age", "600")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_stream(self, stream_resp) -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", stream_resp.content_type)
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Connection", "close")
        self.send_header("X-Content-Type-Options", "nosniff")
        cors = getattr(self, "_cors_origin", "")
        if cors:
            self.send_header("Access-Control-Allow-Origin", cors)
            self.send_header("Vary", "Origin")
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            for chunk in stream_resp.chunks:
                if not chunk:
                    continue
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass

    def send_json(self, value: object, status: int = HTTPStatus.OK) -> None:
        data = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._send(status, data, "application/json; charset=utf-8", cache="no-store")

    def send_envelope(self, code: int, message: str, detail: str, data: object = None,
                      status: int = HTTPStatus.OK) -> None:
        """统一响应包：{code, message, detail, data, traceId, timestamp}"""
        self.send_json({
            "code": code,
            "message": message,
            "detail": detail,
            "data": data,
            "traceId": trace_id(),
            "timestamp": now_stamp(),
        }, status)

    # ---------------- 路由 ----------------

    def handle_api(self) -> None:
        if self.control is not None:
            self.send_envelope(API_NOT_READY, "该功能尚未接入",
                               "此接口未接入现场结果展示。", None, HTTPStatus.SERVICE_UNAVAILABLE)
            return
        self.send_envelope(
            API_NOT_READY,
            "数据源未就绪",
            "当前只提供静态页面服务，/api/* 数据接口尚未实现。"
            "请在 web/js/config.js 把 dataSource 改回 'mock' 使用内置模拟数据，"
            "或按 web/js/api/modules/*.js 的接口契约实现后端。",
            None,
            HTTPStatus.SERVICE_UNAVAILABLE,
        )

    def serve_static(self, request_path: str) -> None:
        relative = "index.html" if request_path in ("", "/") else unquote(request_path.lstrip("/"))
        candidate = (self.web_root / relative).resolve()
        if not candidate.is_relative_to(self.web_root) or not candidate.is_file():
            self.send_json({"error": "页面不存在：" + request_path}, HTTPStatus.NOT_FOUND)
            return
        data = candidate.read_bytes()
        if relative == "js/config.js" and self.control is not None:
            data = b"window.TRIP_OFFLINE_LIVE = true;\n" + data
        mime = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        if candidate.suffix.lower() in TEXT_SUFFIXES:
            mime = (mime.split(";")[0] or "application/octet-stream") + "; charset=utf-8"
        self._send(HTTPStatus.OK, data, mime)

    def read_body(self) -> dict:
        length = self.headers.get("Content-Length")
        if not length:
            return {}
        try:
            size = int(length)
        except ValueError:
            return {}
        if size <= 0:
            return {}
        if size > MAX_BODY_BYTES:
            raise ValueError("请求体超过上限")
        raw = self.rfile.read(size)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    def drain_body(self) -> None:
        try:
            self.read_body()
        except ValueError:
            pass

    # ---------------- 控制面分发 ----------------

    def dispatch_control(self, method: str) -> bool:
        """命中控制面新增接口返回 True；未命中返回 False（回落到 9003）。"""
        control = self.control
        if control is None:
            return False
        from control.core import ApiError, Ctx, error_meta, envelope  # 延迟导入，未启用时不加载
        from control.router import RawResponse, StreamResponse

        parsed = urlsplit(self.path)
        query = {}
        for key, values in parse_qs(parsed.query, keep_blank_values=False).items():
            query[key] = values[0] if len(values) == 1 else values
        body = {}
        if method in ("POST", "PUT", "PATCH"):
            try:
                body = self.read_body()
            except ValueError:
                self.send_envelope(1001, "请求参数非法", "请求体超过 1 MB 上限。", None, HTTPStatus.BAD_REQUEST)
                return True
        headers = {k.lower(): v for k, v in self.headers.items()}
        ctx = Ctx(method=method, path=parsed.path, query=query, body=body, headers=headers,
                  operator=unquote(headers.get("x-operator", "")))
        try:
            result = control.dispatch(ctx)
        except ApiError as exc:
            meta = error_meta(exc.code)
            self.send_json(envelope(exc.code, exc.message, exc.detail, exc.data, ctx.trace),
                           meta.get("http", 500))
            return True
        except Exception as exc:  # noqa: BLE001 - 控制面内部错误也必须落统一包
            self.send_json(envelope(9001, "服务内部错误", str(exc), None, ctx.trace),
                           HTTPStatus.INTERNAL_SERVER_ERROR)
            return True
        if result is None:
            return False
        if isinstance(result, RawResponse):
            self._send(HTTPStatus.OK, result.body, result.content_type, cache=result.cache)
            return True
        if isinstance(result, StreamResponse):
            self._send_stream(result)
            return True
        self.send_json(result, HTTPStatus.OK)
        return True

    # ---------------- HTTP 动词 ----------------

    def do_OPTIONS(self) -> None:  # noqa: N802
        # 预检同样要过来源校验，不能成为绕过口
        if not self._guard_origin():
            return
        self._send(HTTPStatus.NO_CONTENT, b"", "text/plain; charset=utf-8")

    def do_HEAD(self) -> None:  # noqa: N802
        self.do_GET()

    def do_GET(self) -> None:  # noqa: N802
        if not self._guard_origin():
            return
        parsed = urlsplit(self.path)
        try:
            if parsed.path == "/health":
                payload = {
                    "ok": True,
                    "mode": "static-only",
                    "webRoot": str(self.web_root),
                    "apiReady": False,
                    "serverTime": now_stamp(),
                }
                if self.control is not None:
                    payload["mode"] = "control-plane"
                    payload["controlPlane"] = True
                    payload.update(self.control.health())
                self.send_json(payload)
                return
            if parsed.path == "/api" or parsed.path.startswith("/api/"):
                if self.dispatch_control("GET"):
                    return
                self.handle_api()
                return
            self.serve_static(parsed.path)
        except OSError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def _write_verb(self, method: str) -> None:
        if not self._guard_origin():
            return
        parsed = urlsplit(self.path)
        if parsed.path == "/api" or parsed.path.startswith("/api/"):
            if self.dispatch_control(method):
                return
            self.drain_body()
            self.handle_api()
            return
        self.drain_body()
        self.send_json({"error": "页面不存在：" + parsed.path}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:  # noqa: N802
        self._write_verb("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._write_verb("PUT")

    def do_DELETE(self) -> None:  # noqa: N802
        self._write_verb("DELETE")


def build_control(args) -> object | None:
    """按参数装配控制面；未启用时返回 None（保持既有 9003 行为）。"""
    if not args.control_plane:
        return None
    sys.path.insert(0, str(SERVER_ROOT))
    from control.router import ControlPlane  # noqa: WPS433 - 仅在启用控制面时导入

    pc_root = Path(args.pc_root).expanduser().resolve()
    data_root = Path(args.data_root).expanduser().resolve()
    runtime_dir = Path(args.runtime_dir).expanduser().resolve()
    approved = [Path(p).expanduser().resolve() for p in args.approved_root] or [data_root.parent / "screenshot_inbox"]
    default_output_root = approved[0]
    return ControlPlane(runtime_dir, pc_root, data_root, approved, default_output_root, args.port)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="溧阳交警 TRIP 前端静态服务（可选挂载控制面）")
    parser.add_argument("--host", default="127.0.0.1", help="默认仅允许本机访问")
    parser.add_argument("--port", type=int, default=8788, help="与本地决策看板 8787 不冲突")
    parser.add_argument("--open", action="store_true", help="启动后打开默认浏览器")
    parser.add_argument("--log", help="把运行日志追加写入指定文件")
    parser.add_argument("--control-plane", action="store_true", help="挂载控制面（35 条新增接口）")
    pc_package = "工作电脑部署包"
    field_package = Path(r"D:\TRIP\test") / "01-视频网电脑-部署包"
    default_pc_root = field_package if (field_package / "camera_channels.json").is_file() else DEPLOY_ROOT / pc_package
    parser.add_argument("--pc-root", default=str(default_pc_root),
                        help="工作电脑部署包根目录（只读）")
    parser.add_argument("--data-root", default=r"D:\TRIP\yolo_output", help="结果数据根目录（只读扫描）")
    parser.add_argument("--runtime-dir", default=str(SERVER_ROOT / "runtime"),
                        help="控制面运行期目录（唯一可写位置）")
    parser.add_argument("--approved-root", action="append", default=[],
                        help="截图输出批准根目录，可重复指定")
    args = parser.parse_args(argv)

    if args.log:
        log_path = Path(args.log).expanduser().resolve()
        log_path.parent.mkdir(parents=True, exist_ok=True)
        stream = log_path.open("a", encoding="utf-8", buffering=1)
        sys.stdout = stream
        sys.stderr = stream

    if not WEB_ROOT.is_dir():
        print(f"[错误] 找不到 web 目录：{WEB_ROOT}", file=sys.stderr)
        return 2

    control = build_control(args)
    server = FrontendServer((args.host, args.port), Handler, WEB_ROOT, control)
    url = f"http://{args.host}:{args.port}/"
    print(f"[TRIP 前端] {url}", flush=True)
    print(f"[静态目录] {WEB_ROOT}", flush=True)
    if control is None:
        print("[数据接口] 未实现 —— /api/* 一律返回 9003「数据源未就绪」", flush=True)
    else:
        print("[控制面] 已挂载：C6 + K1~K16 + R1~R9 + L1~L9（35 条）", flush=True)
        print("[数据接口] 已挂载本机系统状态、事件、识别、分析、仿真与方案结果。", flush=True)
        print(f"[运行目录] {Path(args.runtime_dir).expanduser().resolve()}", flush=True)
    print("[提示] 按 Ctrl + C 结束", flush=True)
    if args.open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
