from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import Lock
from typing import Any
from urllib import error, request
from uuid import uuid4

from .cli import _make_model, _make_simulator, _read_json
from .engine import PiTotEngine
from .safety import SafetyConfig, SafetyValidator
from .schemas import TrafficState
from .simulation import ValidationConfig
from .tree import SearchConfig
from .schemas import SpeedLimitPlan


def traffic_state_from_payload(payload: dict[str, Any], template: dict[str, Any]) -> TrafficState:
    """Convert the highway authority's lane records to the ToT canonical state."""
    if not isinstance(payload, dict):
        raise ValueError("请求体必须是JSON对象")
    if isinstance(payload.get("traffic_state"), dict):
        raw = dict(payload["traffic_state"])
        raw.setdefault("constraints", template.get("constraints", {}))
        raw.setdefault("objective", template.get("objective"))
        raw.setdefault("corridor_id", template.get("corridor_id"))
        return TrafficState.from_dict(raw)

    lanes = payload.get("lanes")
    if not isinstance(lanes, list) or not lanes:
        raise ValueError("必须提供非空lanes数组或traffic_state对象")
    lane_metrics: dict[str, dict[str, float]] = {}
    speed_limits: dict[str, float] = {}
    for index, item in enumerate(lanes):
        if not isinstance(item, dict):
            raise ValueError(f"lanes[{index}]必须是JSON对象")
        lane_id = str(item.get("lane_id") or "").strip()
        if not lane_id:
            raise ValueError(f"lanes[{index}].lane_id缺失")
        speed_limit = float(item.get("speed_limit_mps", item.get("current_speed_limit_mps", 0)))
        if speed_limit <= 0:
            raise ValueError(f"车道{lane_id}缺少有效speed_limit_mps")
        speed_limits[lane_id] = speed_limit
        lane_metrics[lane_id] = {
            key: float(item.get(key, 0.0))
            for key in (
                "mean_speed_mps",
                "occupancy_percent",
                "vehicle_count",
                "halting_vehicles",
                "density_veh_per_km",
            )
        }
        lane_metrics[lane_id]["speed_limit_mps"] = speed_limit

    required_lanes = {
        str(lane_id)
        for zone_lanes in template.get("constraints", {}).get("control_zones", {}).values()
        for lane_id in zone_lanes
    }
    missing = sorted(required_lanes - set(lane_metrics))
    if missing:
        raise ValueError(f"实时数据缺少受控车道: {missing}")

    return TrafficState.from_dict(
        {
            "timestamp_s": payload.get("timestamp_s", 0.0),
            "corridor_id": payload.get("corridor_id", template.get("corridor_id")),
            "objective": payload.get("objective", template.get("objective")),
            "lane_metrics": lane_metrics,
            "current_speed_limits_mps": speed_limits,
            "constraints": template.get("constraints", {}),
        }
    )


@dataclass
class DispatchConfig:
    mode: str = "shadow"
    endpoint: str = ""
    token_env: str = "HIGHWAY_CONTROL_TOKEN"
    timeout_s: float = 10.0


class CommandDispatcher:
    def __init__(self, config: DispatchConfig, allow_field_dispatch: bool = False):
        self.config = config
        self.allow_field_dispatch = allow_field_dispatch

    def dispatch(self, command: dict[str, Any]) -> dict[str, Any]:
        if self.config.mode == "shadow":
            return {"status": "shadow_recorded", "sent": False}
        if self.config.mode != "http":
            raise ValueError(f"未知dispatch.mode: {self.config.mode}")
        if not self.allow_field_dispatch:
            return {"status": "blocked_requires_allow_field_dispatch", "sent": False}
        if not self.config.endpoint:
            raise ValueError("HTTP下发模式缺少dispatch.endpoint")
        headers = {"Content-Type": "application/json"}
        token = os.getenv(self.config.token_env, "")
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = request.Request(
            self.config.endpoint,
            data=json.dumps(command, ensure_ascii=False).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with request.urlopen(req, timeout=self.config.timeout_s) as response:
                body = response.read().decode("utf-8", errors="replace")
                return {
                    "status": "acknowledged",
                    "sent": True,
                    "http_status": response.status,
                    "response": body[:1000],
                }
        except error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            return {"status": "http_error", "sent": True, "http_status": exc.code, "response": detail[:1000]}
        except error.URLError as exc:
            return {"status": "connection_error", "sent": True, "error": str(exc.reason)}


class RealtimeGateway:
    def __init__(self, engine: PiTotEngine, template: dict[str, Any], dispatcher: CommandDispatcher, log_path: Path):
        self.engine = engine
        self.template = template
        self.dispatcher = dispatcher
        self.log_path = log_path
        self.lock = Lock()
        self.processed: dict[str, dict[str, Any]] = {}

    def _append_log(self, record: dict[str, Any]) -> None:
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        with self.log_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")

    def decide(self, payload: dict[str, Any]) -> dict[str, Any]:
        request_id = str(payload.get("request_id") or uuid4().hex)
        with self.lock:
            if request_id in self.processed:
                duplicate = dict(self.processed[request_id])
                duplicate["duplicate_request"] = True
                return duplicate
            state = traffic_state_from_payload(payload, self.template)
            result = self.engine.run(state, execute_selected=False, close_after_run=False)
            plan = result.selected_plan
            command = None
            dispatch = {"status": "no_executable_plan", "sent": False}
            if plan is not None:
                command = {
                    "command_id": f"tot-{request_id}",
                    "request_id": request_id,
                    "corridor_id": state.corridor_id,
                    "issued_at": datetime.now(timezone.utc).isoformat(),
                    "valid_for_s": plan.control_interval_s,
                    "source": result.selected_source,
                    "actions": [
                        {
                            "action_type": "set_speed_limit",
                            "zone_id": action.zone_id,
                            "lane_ids": action.lane_ids,
                            "speed_mps": action.speed_mps,
                            "speed_kph": round(action.speed_mps * 3.6, 1),
                        }
                        for action in plan.actions
                    ],
                }
                dispatch = self.dispatcher.dispatch(command)
            response = {
                "request_id": request_id,
                "decision_status": result.decision_status,
                "selected_source": result.selected_source,
                "used_fallback": result.used_fallback,
                "plan": plan.to_dict() if plan else None,
                "field_command": command,
                "dispatch": dispatch,
                "search_summary": {
                    "model_calls": result.search.model_calls,
                    "simulation_calls": result.search.simulation_calls,
                    "elapsed_s": result.search.elapsed_s,
                    "stopped_reason": result.search.stopped_reason,
                    "selected_node_id": result.search.selected_node_id,
                },
                "duplicate_request": False,
            }
            self.processed[request_id] = response
            self._append_log({"received": payload, "response": response})
            return response

    def close(self) -> None:
        self.engine.close()


def build_gateway(
    config_path: Path,
    scenario_path: Path,
    allow_field_dispatch: bool,
    log_path: Path,
    deadline_s: float | None = None,
    dry_run: bool = False,
) -> RealtimeGateway:
    config = _read_json(str(config_path))
    template = _read_json(str(scenario_path))
    safety = SafetyValidator(SafetyConfig.from_dict(config.get("safety")))
    validation = ValidationConfig.from_dict(config.get("validation"))
    model = _make_model(
        {"backend": "mock"} if dry_run else config.get("model", {"backend": "mock"})
    )
    simulator = _make_simulator(config.get("sumo", {}), validation, dry_run)
    fallback = None
    if config.get("fallback_plan_path"):
        fallback_path = Path(config["fallback_plan_path"])
        if not fallback_path.is_absolute():
            fallback_path = config_path.parent / fallback_path
        fallback = SpeedLimitPlan.from_dict(_read_json(str(fallback_path)))
    search_config = SearchConfig.from_dict(config.get("search"))
    if deadline_s is not None:
        if deadline_s <= 0:
            raise ValueError("deadline_s必须大于0")
        search_config.max_time_s = deadline_s
    engine = PiTotEngine(model, simulator, safety, search_config, fallback)
    raw_dispatch = config.get("dispatch", {})
    dispatcher = CommandDispatcher(
        DispatchConfig(
            mode=str(raw_dispatch.get("mode", "shadow")),
            endpoint=str(raw_dispatch.get("endpoint", "")),
            token_env=str(raw_dispatch.get("token_env", "HIGHWAY_CONTROL_TOKEN")),
            timeout_s=float(raw_dispatch.get("timeout_s", 10)),
        ),
        allow_field_dispatch,
    )
    return RealtimeGateway(engine, template, dispatcher, log_path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="高速大队实时交通数据 -> ToT+SUMO 决策网关")
    parser.add_argument("--config", default="config.orangepi.json")
    parser.add_argument("--scenario", default="examples/changshen_scenario.json")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--log", default="realtime_gateway.jsonl")
    parser.add_argument("--deadline-s", type=float, default=600.0)
    parser.add_argument("--dry-run", action="store_true", help="使用mock模型和mock SUMO测试接口")
    parser.add_argument("--allow-field-dispatch", action="store_true")
    args = parser.parse_args(argv)
    gateway = build_gateway(
        Path(args.config).resolve(),
        Path(args.scenario).resolve(),
        args.allow_field_dispatch,
        Path(args.log).resolve(),
        args.deadline_s,
        args.dry_run,
    )

    class Handler(BaseHTTPRequestHandler):
        def _json(self, status: int, body: dict[str, Any]) -> None:
            encoded = json.dumps(body, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_GET(self) -> None:
            if self.path == "/health":
                self._json(200, {"status": "ok", "service": "pi-tot-realtime-gateway"})
            else:
                self._json(404, {"error": "not_found"})

        def do_POST(self) -> None:
            if self.path != "/v1/decision":
                self._json(404, {"error": "not_found"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > 2_000_000:
                    raise ValueError("请求体为空或超过2MB")
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
                self._json(200, gateway.decide(payload))
            except (ValueError, json.JSONDecodeError) as exc:
                self._json(400, {"error": "invalid_request", "message": str(exc)})
            except Exception as exc:
                self._json(500, {"error": "decision_failed", "message": str(exc)})

        def log_message(self, fmt: str, *items: Any) -> None:
            print("[gateway] " + fmt % items)

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[gateway] listening on http://{args.host}:{args.port}")
    print("[gateway] POST /v1/decision | GET /health")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        gateway.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
