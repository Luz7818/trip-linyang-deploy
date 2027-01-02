"""Run the official PP-Vehicle tracker, lane model and pressing rule on DXcam frames."""
import json
import runpy
import threading
import time
from datetime import datetime
from urllib.request import urlopen

import cv2
import numpy as np
import paddle


class MjpegFrames:
    """Keep only the newest captured frame when inference takes longer than capture."""

    def __init__(self, url):
        self.url = url
        self.condition = threading.Condition()
        self.stop = threading.Event()
        self.latest = None
        self.error = None
        self.thread = threading.Thread(target=self.read, daemon=True)

    def read(self):
        try:
            with urlopen(self.url, timeout=5) as stream:
                if stream.headers.get_content_type() != "multipart/x-mixed-replace":
                    raise RuntimeError("DXcam did not return an MJPEG stream")
                while not self.stop.is_set():
                    line = stream.readline(512)
                    if line == b"\r\n":
                        continue
                    if line.strip() != b"--frame":
                        raise RuntimeError("DXcam stream ended or returned an invalid frame")
                    headers = {}
                    while (line := stream.readline(512)) != b"\r\n":
                        key, value = line.split(b":", 1)
                        headers[key.lower()] = value.strip()
                    size = int(headers[b"content-length"])
                    if not 0 < size <= 16_000_000:
                        raise RuntimeError("Invalid DXcam JPEG size")
                    image = stream.read(size)
                    if len(image) != size:
                        raise RuntimeError("Incomplete DXcam JPEG")
                    with self.condition:
                        self.latest = (image, time.monotonic())
                        self.condition.notify()
        except Exception as exc:
            with self.condition:
                self.error = exc
                self.condition.notify()

    def take(self):
        with self.condition:
            available = self.condition.wait_for(lambda: self.latest is not None or self.error, timeout=7)
            if not available or self.error:
                raise RuntimeError("DXcam 实时流中断或超时") from self.error
            packet, self.latest = self.latest, None
            return packet


def save_progress(root, result):
    temporary = root / "progress.tmp"
    temporary.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    for attempt in range(5):
        try:
            temporary.replace(root / "progress.json")
            return
        except PermissionError:
            if attempt == 4:
                raise
            time.sleep(0.02)


def analyze_stream(source, pipeline, config, root, seconds):
    paddle.enable_static()
    cv2.setNumThreads(1)
    # Load the entry script without shadowing the upstream pipeline package.
    native = runpy.run_path(str(pipeline))
    args = native["argsparser"]().parse_args(["--config", str(config), "--rtsp", source, "--device", "cpu",
                                              "--cpu_threads", "4", "--enable_mkldnn", "True"])
    args.device = args.device.upper()
    model = native["PipePredictor"](args, native["merge_cfg"](args), is_video=True)
    parse_mot_res = native["parse_mot_res"]

    events, last_seen = [], {}
    metrics = {"evaluated_vehicle_frames": 0}
    result = {"events": events, "metrics": metrics}
    evidence = root / "media"
    evidence.mkdir()
    lanes, lane_time = {"output": []}, float("-inf")
    frames = MjpegFrames(source)
    frames.thread.start()
    started = time.monotonic()
    try:
        while time.monotonic() - started < seconds:
            jpeg, received = frames.take()
            frame = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
            if frame is None:
                continue
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            position = metrics["evaluated_vehicle_frames"]
            tracked = model.mot_predictor.predict_image([rgb.copy()], visual=False, frame_count=position)
            boxes = parse_mot_res(tracked)["boxes"]
            # DXcam jobs use a fixed camera region. Reuse lanes between refreshes.
            refresh_interval = 8 if len(lanes["output"]) else 3
            if received - lane_time >= refresh_interval:
                lines, directions = model.laneseg_predictor.run([rgb.copy()])
                if len(lines):
                    lanes = {"output": lines, "directions": directions}
                lane_time = received
            metrics["evaluated_vehicle_frames"] += 1
            fresh = False
            for hit in model.vehicle_press_predictor.mot_run(lanes, boxes):
                track = int(hit[0])
                previous = last_seen.get(track, float("-inf"))
                last_seen[track] = received
                if received - previous <= 2:
                    continue
                event_id = f"evt{len(events) + 1}"
                x1, y1, x2, y2 = map(int, hit[3:])
                marked = frame.copy()
                cv2.rectangle(marked, (x1, y1), (x2, y2), (0, 70, 255), 2)
                ok, encoded = cv2.imencode(".jpg", marked)
                image = evidence / f"{event_id}.jpg"
                if ok:
                    image.write_bytes(encoded.tobytes())
                event = {"id": event_id, "type": "vehicle_press", "frame": position, "track": track,
                         "seconds": round(received - started, 2),
                         "time": datetime.now().astimezone().isoformat(timespec="milliseconds"),
                         "inference_delay_ms": round((time.monotonic() - received) * 1000),
                         "image": image.relative_to(root).as_posix() if ok else None}
                events.append(event)
                print("DXcam PP-Vehicle:", json.dumps(event, ensure_ascii=False), flush=True)
                fresh = True
            if fresh or position % 6 == 0:
                save_progress(root, result)
    finally:
        frames.stop.set()
        frames.thread.join(timeout=6)
    if not metrics["evaluated_vehicle_frames"]:
        raise RuntimeError("未收到可供识别的 DXcam 帧")
    return result
