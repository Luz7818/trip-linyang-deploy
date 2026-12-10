"""G25 ToT 最终决策本地看板。

仅使用 Python 标准库，读取工作电脑 yolo_output 中的 *_ToT最终.json，
并在 127.0.0.1 提供离线网页和只读 API。
"""

from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import sys
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit


FINAL_SUFFIX = "_ToT最终.json"
IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp", ".bmp")
WEB_ROOT = Path(__file__).resolve().with_name("web")


def read_json(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError("JSON 根节点必须是对象")
    return value


def encode_case_id(relative_path: str) -> str:
    return base64.urlsafe_b64encode(relative_path.encode("utf-8")).decode("ascii").rstrip("=")


def decode_case_id(case_id: str) -> str:
    raw = case_id + "=" * (-len(case_id) % 4)
    return base64.urlsafe_b64decode(raw.encode("ascii")).decode("utf-8")


def safe_case_path(root: Path, case_id: str) -> Path:
    relative = Path(decode_case_id(case_id))
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError("非法事件编号")
    resolved = (root / relative).resolve()
    if not resolved.is_relative_to(root):
        raise ValueError("非法事件路径")
    if not resolved.name.endswith(FINAL_SUFFIX):
        raise ValueError("不是 ToT 最终结果")
    return resolved


def find_case_image(final_path: Path) -> Path | None:
    base = final_path.name[: -len(FINAL_SUFFIX)]
    annotated = final_path.with_name(base + "_YOLO车辆标注.jpg")
    if annotated.is_file():
        return annotated
    for suffix in IMAGE_SUFFIXES:
        candidate = final_path.with_name(base + suffix)
        if candidate.is_file():
            return candidate
        upper = final_path.with_name(base + suffix.upper())
        if upper.is_file():
            return upper
    return None


def selected_result(payload: dict) -> dict:
    selected_id = payload.get("selected_candidate_id")
    results = (payload.get("initial_validation_results") or []) + (payload.get("revised_validation_results") or [])
    return next((item for item in results if item.get("candidate_id") == selected_id), {})


def normalize_case(root: Path, path: Path, payload: dict, *, detail: bool) -> dict:
    relative = path.relative_to(root).as_posix()
    case_id = encode_case_id(relative)
    decision = payload.get("selected_decision") or {}
    camera = decision.get("camera") or payload.get("camera") or {}
    scene = decision.get("scene_assessment") or payload.get("scene_assessment") or {}
    plan = decision.get("control_plan") or {}
    result = selected_result(payload)
    image = find_case_image(path)
    item = {
        "id": case_id,
        "source_file": relative,
        "case_id": payload.get("case_id") or path.name[: -len(FINAL_SUFFIX)],
        "generated_at": payload.get("generated_at"),
        "modified_at": path.stat().st_mtime,
        "status": payload.get("status") or "unknown",
        "camera": camera,
        "scene_assessment": scene,
        "traffic_context": payload.get("traffic_context") or {},
        "visual_camera_reading": payload.get("visual_camera_reading") or {},
        "selected_candidate_id": payload.get("selected_candidate_id"),
        "selected_scores": payload.get("selected_scores") or {},
        "control_plan": plan,
        "has_image": image is not None,
        "image_url": f"/api/cases/{case_id}/image" if image else None,
        "candidate_count": len(payload.get("ranking") or []),
        "scenario_count": len(result.get("scenario_results") or []),
    }
    if detail:
        item.update({
            "ranking": payload.get("ranking") or [],
            "selected_result": result,
            "initial_validation_results": payload.get("initial_validation_results") or [],
            "revised_validation_results": payload.get("revised_validation_results") or [],
        })
    return item


class DashboardServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, handler, output_root: Path):
        super().__init__(address, handler)
        self.output_root = output_root.resolve()


class Handler(BaseHTTPRequestHandler):
    server_version = "TRIPDashboard/1.0"

    @property
    def output_root(self) -> Path:
        return self.server.output_root  # type: ignore[attr-defined]

    def log_message(self, fmt: str, *args) -> None:
        print(f"[{self.log_date_time_string()}] {fmt % args}", flush=True)

    def send_json(self, value: object, status: int = HTTPStatus.OK) -> None:
        data = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def send_error_json(self, message: str, status: int) -> None:
        self.send_json({"error": message}, status)

    def scan_cases(self) -> tuple[list[dict], list[dict]]:
        items: list[dict] = []
        errors: list[dict] = []
        if not self.output_root.is_dir():
            return items, [{"file": str(self.output_root), "error": "目录不存在"}]
        paths = sorted(
            self.output_root.rglob(f"*{FINAL_SUFFIX}"),
            key=lambda item: item.stat().st_mtime,
            reverse=True,
        )
        for path in paths:
            try:
                payload = read_json(path)
                if payload.get("schema_version") != "tot-final-v1":
                    raise ValueError("schema_version 不是 tot-final-v1")
                items.append(normalize_case(self.output_root, path, payload, detail=False))
            except (OSError, ValueError, json.JSONDecodeError) as exc:
                errors.append({"file": str(path.relative_to(self.output_root)), "error": str(exc)})
        return items, errors

    def handle_cases(self, query: dict[str, list[str]]) -> None:
        items, errors = self.scan_cases()
        status_filter = (query.get("status") or [""])[0].strip().lower()
        keyword = (query.get("q") or [""])[0].strip().lower()
        if status_filter:
            items = [item for item in items if str(item.get("status", "")).lower() == status_filter]
        if keyword:
            def searchable(item: dict) -> str:
                camera = item.get("camera") or {}
                scene = item.get("scene_assessment") or {}
                return " ".join(str(value) for value in (
                    item.get("case_id"), camera.get("camera_id"), camera.get("stake"),
                    camera.get("carriageway"), camera.get("travel_direction"),
                    scene.get("incident_type"), scene.get("severity"),
                )).lower()
            items = [item for item in items if keyword in searchable(item)]
        all_items, _ = self.scan_cases() if status_filter or keyword else (items, errors)
        stats = {
            "total": len(all_items),
            "selected": sum(item.get("status") == "selected" for item in all_items),
            "no_safe_plan": sum(item.get("status") == "no_safe_plan" for item in all_items),
            "with_image": sum(bool(item.get("has_image")) for item in all_items),
        }
        self.send_json({"items": items, "stats": stats, "errors": errors, "root": str(self.output_root)})

    def handle_case_detail(self, case_id: str) -> None:
        try:
            path = safe_case_path(self.output_root, case_id)
            if not path.is_file():
                self.send_error_json("事件不存在", HTTPStatus.NOT_FOUND)
                return
            payload = read_json(path)
            if payload.get("schema_version") != "tot-final-v1":
                raise ValueError("schema_version 不是 tot-final-v1")
            self.send_json(normalize_case(self.output_root, path, payload, detail=True))
        except (ValueError, UnicodeError, json.JSONDecodeError) as exc:
            self.send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
        except OSError as exc:
            self.send_error_json(str(exc), HTTPStatus.INTERNAL_SERVER_ERROR)

    def handle_case_image(self, case_id: str) -> None:
        try:
            final_path = safe_case_path(self.output_root, case_id)
            image = find_case_image(final_path)
            if image is None:
                self.send_error_json("未找到同名交通观测图片", HTTPStatus.NOT_FOUND)
                return
            data = image.read_bytes()
            mime = mimetypes.guess_type(image.name)[0] or "application/octet-stream"
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(data)
        except (ValueError, UnicodeError) as exc:
            self.send_error_json(str(exc), HTTPStatus.BAD_REQUEST)
        except OSError as exc:
            self.send_error_json(str(exc), HTTPStatus.INTERNAL_SERVER_ERROR)

    def serve_static(self, request_path: str) -> None:
        relative = "index.html" if request_path in ("", "/") else unquote(request_path.lstrip("/"))
        candidate = (WEB_ROOT / relative).resolve()
        if not candidate.is_relative_to(WEB_ROOT.resolve()) or not candidate.is_file():
            self.send_error_json("页面不存在", HTTPStatus.NOT_FOUND)
            return
        data = candidate.read_bytes()
        mime = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        if candidate.suffix in {".html", ".css", ".js"}:
            mime += "; charset=utf-8"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlsplit(self.path)
        parts = [part for part in parsed.path.split("/") if part]
        if parsed.path == "/health":
            self.send_json({"ok": True, "root_exists": self.output_root.is_dir()})
            return
        if parsed.path == "/api/cases":
            self.handle_cases(parse_qs(parsed.query))
            return
        if len(parts) == 3 and parts[:2] == ["api", "cases"]:
            self.handle_case_detail(parts[2])
            return
        if len(parts) == 4 and parts[:2] == ["api", "cases"] and parts[3] == "image":
            self.handle_case_image(parts[2])
            return
        try:
            self.serve_static(parsed.path)
        except OSError as exc:
            self.send_error_json(str(exc), HTTPStatus.INTERNAL_SERVER_ERROR)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="G25 ToT 最终决策本地离线看板")
    parser.add_argument("--root", default=r"D:\TRIP\yolo_output", help="工作电脑 yolo_output 目录")
    parser.add_argument("--host", default="127.0.0.1", help="默认仅允许本机访问")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--open", action="store_true", help="启动后打开默认浏览器")
    parser.add_argument("--log", help="把运行日志追加写入指定文件")
    args = parser.parse_args(argv)
    if args.log:
        log_path = Path(args.log).expanduser().resolve()
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log_stream = log_path.open("a", encoding="utf-8", buffering=1)
        sys.stdout = log_stream
        sys.stderr = log_stream
    output_root = Path(args.root).expanduser().resolve()
    server = DashboardServer((args.host, args.port), Handler, output_root)
    url = f"http://{args.host}:{args.port}/"
    print(f"[本地决策看板] {url}", flush=True)
    print(f"[数据目录] {output_root}", flush=True)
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
