"""Run the publisher's weights, stream processor, event rules, and evidence writer."""

import asyncio
from collections import Counter, defaultdict
import copy
import json
import os
from pathlib import Path
import sys
import threading
import time

import cv2
import torch
import yaml


ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / ".runtime"
UPSTREAM = next(path for path in (RUNTIME / "upstream").iterdir()
                if (path / "highway_incident_detection").is_dir())
sys.path.insert(0, str(UPSTREAM))
from highway_incident_detection.system import HighwayIncidentDetectionSystem


def configure(output, urls, frame_skip, confidence, image_size):
    cfg = yaml.safe_load((UPSTREAM / "config" / "config.yaml").read_text(encoding="utf-8"))
    cfg["yolo"].update(model_path=str(RUNTIME / "yolov8x13.pt"), device="cpu", img_size=image_size,
                       auto_restart=False, batch_inference_enabled=False, confidence_threshold=confidence)
    parking, trash = copy.deepcopy(cfg["stream"]["streams"])
    parking.update(name="parking", url=str(urls.get("parking", UPSTREAM / "data" / "parking.mp4")),
                   enabled_event_types=["abnormal_parking"])
    trash.update(name="trash", url=str(urls.get("trash", UPSTREAM / "data" / "trash.mp4")))
    streams = {"parking": parking, "trash": trash}
    for kind in ("forward", "wrong_way"):
        if kind in urls:
            streams[kind] = {"name": kind, "url": str(urls[kind]), "enabled": True,
                             "enabled_event_types": ["reverse_vehicle"], "lane": {"enabled": True, "direction": "down",
                             "roi_points": [[0, 0], [639, 0], [639, 359], [0, 359]]}}
    cfg["stream"].update(streams=[streams[name] for name in urls], frame_skip=frame_skip,
                         max_pending_frames=1, drop_frames_when_busy=False, auto_reconnect=False,
                         reconnect_interval=1)
    evidence = output / "evidence"
    cfg["output"].update(output_dir=str(evidence), keyframe_dir=str(evidence / "keyframes"),
                         video_dir=str(evidence / "videos"), summary_dir=str(evidence / "summaries"),
                         audit_dir=str(evidence / "audits"), video_fps=max(10, round(24 / frame_skip)))
    cfg["logging"].update(log_dir=str(output / "logs"))
    cfg["audit"]["enabled"] = False
    settings = output / "test_config.yml"
    settings.write_text(yaml.safe_dump(cfg), encoding="utf-8")
    return settings


async def run(output, urls, frame_skip, confidence, image_size):
    settings = configure(output, urls, frame_skip, confidence, image_size)
    system = HighwayIncidentDetectionSystem(config_path=str(settings))
    if system.yolo_model.model is None:
        raise RuntimeError("M4D-AI official checkpoint did not load")
    results = []
    frame_counts = Counter()
    class_counts = defaultdict(Counter)
    original_finalize = system._finalize_frame_locked
    mutation = threading.Lock()
    output_handle = (output / "per_frame.jsonl").open("w", encoding="utf-8")

    def record_frame(stream_name, frame, frame_number, timestamp, detections):
        events = original_finalize(stream_name, frame, frame_number, timestamp, detections)
        with mutation:
            frame_counts[stream_name] += 1
            class_counts[stream_name].update(class_id for class_id, _, _ in detections)
            row = {"stream": stream_name, "frame": frame_number, "detections": detections,
                   "events": [event.event_type_value for event in events]}
            print(json.dumps(row), file=output_handle, flush=True)
            if frame_number % 10 == 0:
                print(f"{stream_name}: analyzed {frame_number} frames", flush=True)
        return events

    async def capture_result(event):
        row = event.to_dict()
        results.append(row)
        with (output / "events.jsonl").open("a", encoding="utf-8") as handle:
            print(json.dumps(row, ensure_ascii=False), file=handle)

    system._finalize_frame_locked = record_frame
    system.register_result_handler(capture_result)
    labels = system.yolo_model.model.names
    print(f"Model classes: {labels}", flush=True)
    uses_rtsp = str(urls.get("trash", "")).startswith("rtsp://")
    if uses_rtsp:
        (output / "reader_ready").touch()
        deadline = time.monotonic() + 20
        while not (output / "publisher_ready").is_file():
            if time.monotonic() > deadline:
                raise RuntimeError("RTSP test publisher did not start")
            await asyncio.sleep(0.05)
    targets = {}
    for name, url in urls.items():
        if str(url).startswith("rtsp://"):
            targets[name] = 291 // frame_skip + 2
        else:
            cap = cv2.VideoCapture(str(url))
            count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
            cap.release()
            if count < 2:
                raise RuntimeError(f"Invalid local test source for {name}")
            targets[name] = (count - 1) // frame_skip

    # The upstream auto_reconnect flag also controls the first open. For this
    # finite benchmark, use its own connector once and avoid replaying file inputs.
    for name, url in urls.items():
        if not await system.stream_processor._connect_stream(name, str(url)):
            raise RuntimeError(f"Cannot open test stream {name}")

    async def stop_after_inputs_are_processed():
        while not all(frame_counts[name] >= count for name, count in targets.items()):
            await asyncio.sleep(0.25)
        while system._shutdown_event is None:
            await asyncio.sleep(0.05)
        system._shutdown_event.set()

    start = time.monotonic()
    stopping = asyncio.create_task(stop_after_inputs_are_processed()) if uses_rtsp else None
    try:
        await system.run()
    finally:
        if stopping is not None:
            stopping.cancel()
            await asyncio.gather(stopping, return_exceptions=True)
        output_handle.close()
    elapsed = time.monotonic() - start
    report = {"weights": str(RUNTIME / "yolov8x13.pt"), "model_classes": labels, "frame_skip": frame_skip,
              "confidence": confidence, "image_size": image_size, "wall_time_seconds": round(elapsed, 2),
              "streams": {name: {"analyzed_frames": frame_counts[name], "expected_test_frames": targets[name],
                                 "input_mode": "RTSP" if str(urls[name]).startswith("rtsp://") else "file",
                                 "boxes_by_class": class_counts[name],
                                 "events": [row["event_type"] for row in results if row["stream_name"] == name]}
                          for name in urls},
              "results": results}
    (output / "summary.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items() if key != "results"}, indent=2), flush=True)
    if any(frame_counts[name] == 0 for name in urls):
        raise RuntimeError("At least one input stream did not reach the detector")


def main():
    torch.set_num_threads(4)
    cv2.setNumThreads(1)
    output = Path(sys.argv[1]).resolve()
    output.mkdir(parents=True)
    scenario = sys.argv[2]
    frame_skip, confidence, image_size = 6, 0.5, 640
    urls = {}
    if scenario in ("debris", "all"):
        urls["trash"] = os.environ["M4D_TEST_RTSP"]
    if scenario in ("parking", "all"):
        urls["parking"] = UPSTREAM / "data" / "parking.mp4"
    if scenario in ("direction", "all"):
        for name in ("forward", "wrong_way"):
            urls[name] = ROOT / "inputs" / f"{name}.mp4"
    if not urls:
        raise ValueError(f"Unknown scenario {scenario}")

    asyncio.run(run(output, urls, frame_skip, confidence, image_size))


if __name__ == "__main__":
    main()
