"""Read-only views of the result files produced on the deployment PC."""
from collections import Counter

from .core import ApiError, now_text, paginate
from .pipeline_service import ROLE_SUFFIX


class DisplayService:
    def __init__(self, pipeline, channels):
        self.pipeline = pipeline
        self.channels = channels

    @staticmethod
    def _doc(entry, role):
        return entry["files"].get(role, {}).get("doc", {})

    @staticmethod
    def _corridor(direction):
        return {"南京方向": "hangzhou_side_nanjing_bound",
                "杭州方向": "nanjing_side_hangzhou_bound"}.get(direction)

    def _rows(self):
        rows = []
        for entry in self.pipeline._events():
            obs = self._doc(entry, "observation")
            ana = self._doc(entry, "analysis")
            final = self._doc(entry, "final")
            candidates = self._doc(entry, "candidates")
            scene = final.get("scene_assessment") or ana.get("scene_assessment") or {}
            camera = obs.get("camera") or final.get("camera") or ana.get("camera") or {}
            files = entry["files"]
            stage = ("final" if final else "validation" if "validation" in files
                     else "analysis" if candidates or ana else "yolo")
            status = ("error" if entry["errors"] else "no_safe_plan" if final.get("status") == "no_safe_plan"
                      else "awaiting_confirm" if final.get("status") == "selected" else "processing")
            rows.append({
                "event_id": entry["event_id"], "group_key": entry["key"],
                "case_id": obs.get("case_id") or final.get("case_id"),
                "occurred_at": obs.get("generated_at") or self.pipeline._generated_at(entry),
                "camera": camera, "scene": scene, "stage": stage, "status": status,
                "candidate_count": len(candidates.get("candidates") or []),
                "has_image": any(i["available"] for i in self.pipeline._images_for(entry)),
                "stages": list(files), "error_type": (
                    "schema_mismatch" if any("白名单" in e for e in entry["errors"].values())
                    else "corrupted" if entry["errors"] else None),
            })
        return rows

    @staticmethod
    def _page(rows, ctx):
        return paginate(rows, ctx.int_query("page", 1), ctx.int_query("pageSize", 20))

    @staticmethod
    def _stats(rows):
        return {"total": len(rows), **Counter(row["status"] for row in rows)}

    def events(self, ctx):
        rows = self._rows()
        status = ctx.query.get("status") or []
        if isinstance(status, str):
            status = status.split(",")
        term = (ctx.q("q") or "").casefold()
        level = ctx.q("congestionLevel")
        corridor = ctx.q("corridorId")
        start, end = ctx.q("from"), ctx.q("to")
        filtered = []
        for row in rows:
            camera = row["camera"]
            when = (row["occurred_at"] or "").replace(" ", "T")
            if (status and row["status"] not in status
                    or ctx.q("onlyUnhandled") == "true" and row["status"] == "error"
                    or level and row["scene"].get("congestion_level") not in level
                    or corridor and corridor != self._corridor(camera.get("travel_direction"))
                    or term and term not in str((row["group_key"], row["case_id"], camera)).casefold()
                    or start and when[:len(start)] < start
                    or end and when[:len(end)] > end):
                continue
            filtered.append(row)
        filtered.sort(key=lambda row: row["occurred_at"] or "",
                      reverse=ctx.q("sort") != "occurredAt:asc")
        return {**self._page(filtered, ctx), "stats": self._stats(rows)}

    def event(self, event_id):
        for row in self._rows():
            if row["event_id"] == event_id:
                return row
        raise ApiError(2001, "事件不存在或已清理", "结果目录中没有找到该事件。")

    def health(self):
        return {"ok": self.pipeline.data_root.is_dir(), "version": "TRIP 离线控制面"}

    def status(self, ctx):
        ready = self.pipeline.data_root.is_dir()
        overview = self.pipeline.overview(ctx) if ready else {"stages": []}
        rows = self._rows() if ready else []
        groups = self.pipeline._events() if ready else []
        sync_stage = next((s for s in overview["stages"] if s["key"] == "sync"), {})
        return {
            "mode": "live", "data_root": str(self.pipeline.data_root), "server_time": now_text(),
            "events": self._stats(rows),
            "error_file_count": sum(len(row["errors"]) for row in groups),
            "cameras": {"total": len(self.channels.items()), "online": None, "offline": None, "offline_ids": []},
            "sync": {"last_success_at": sync_stage.get("last_success_at"), "last_duration_sec": None,
                     "consecutive_failures": None},
            "subsystems": [
                {"name": stage["name"], "state": "running" if stage["run_state"] == "running" else "unknown",
                 "last_active_at": stage["last_success_at"], "detail": stage.get("block_reason")}
                for stage in overview["stages"]
            ],
        }

    def errors(self, ctx):
        rows = []
        entries = self.pipeline._events() if self.pipeline.data_root.is_dir() else []
        for entry in entries:
            for role, detail in entry["errors"].items():
                kind = "schema_mismatch" if "白名单" in detail else "corrupted"
                if not ctx.q("type") or kind == ctx.q("type"):
                    rows.append({"file": entry["key"] + ROLE_SUFFIX[role],
                                 "type": kind, "detail": detail, "event_id": entry["event_id"]})
        return self._page(rows, ctx)

    def cameras(self):
        return {"items": [
            {**camera, "camera_id": "G25-" + camera["stake"] +
             ("-NJ" if camera["travel_direction"] == "南京方向" else "-HZ"),
             "carriageway": camera.get("camera_side"), "corridor_id": self._corridor(camera["travel_direction"]),
             "state": "unknown"}
            for camera in self.channels.items()
        ]}

    def traffic(self):
        corridors = {}
        for camera in self.cameras()["items"]:
            direction = camera.get("travel_direction")
            corridor = corridors.setdefault(direction, {
                "corridor_id": self._corridor(direction), "travel_direction": direction,
                "carriageway": camera.get("carriageway"), "cameras": [],
                "level": None, "online_cameras": None,
            })
            corridor["cameras"].append(camera)
        for corridor in corridors.values():
            corridor["total_cameras"] = len(corridor["cameras"])
        return {"as_of": now_text(), "corridors": list(corridors.values()), "alerts": []}

    @staticmethod
    def _plan_row(entry, doc):
        decision = doc.get("selected_decision") or {}
        camera = doc.get("camera") or decision.get("camera") or {}
        plan = decision.get("control_plan") or {}
        actions = plan.get("actions") or []
        speeds = [action["speed_mps"] for action in actions if isinstance(action.get("speed_mps"), (int, float))]
        return {
            "event_id": entry["event_id"], "plan_id": plan.get("plan_id") or doc.get("selected_candidate_id"),
            "camera_id": camera.get("camera_id"), "stake": camera.get("stake"),
            "carriageway": camera.get("carriageway"), "travel_direction": camera.get("travel_direction"),
            "action_count": len(actions), "min_speed_mps": min(speeds) if speeds else None,
            "max_speed_mps": max(speeds) if speeds else None, "covered_length_m": None,
            "control_interval_s": plan.get("control_interval_s"),
            "scores": doc.get("selected_scores"), "created_at": doc.get("generated_at"),
            "status": "no_safe_plan" if doc.get("status") == "no_safe_plan" else "awaiting_confirm",
            "final_status": doc.get("status"),
        }

    def plans(self, ctx):
        rows = [self._plan_row(entry, self._doc(entry, "final"))
                for entry in self.pipeline._events() if "final" in entry["files"]]
        term, status, camera = ctx.q("q"), ctx.q("status"), ctx.q("cameraId")
        start, end = ctx.q("from"), ctx.q("to")
        selected = []
        for row in rows:
            when = (row["created_at"] or "").replace(" ", "T")
            if (status and row["status"] not in status or camera and camera != row["camera_id"]
                    or term and term.casefold() not in str(row).casefold()
                    or start and when[:len(start)] < start or end and when[:len(end)] > end):
                continue
            selected.append(row)
        return {**self._page(selected, ctx), "stats": self._stats(rows)}

    def plan(self, event_id):
        entry = self.pipeline._find_event(event_id)
        doc = self._doc(entry, "final")
        if not doc:
            raise ApiError(4001, "方案不存在", "该事件尚未形成最终方案。")
        plan = self._plan_row(entry, doc)
        return {
            "plan": plan, "event": {**self.event(event_id), "final_status": plan["final_status"]},
            "decision": doc.get("selected_decision"), "ranking": self.pipeline._ranking(doc),
            "can_dispatch": False, "can_revoke": False,
            "block_reason": {"message": "离线结果仅供查看"}, "operations": [],
        }
