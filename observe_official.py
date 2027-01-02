"""Log the official pipeline's outcomes over the unchanged RTSP test clip."""

import collections
import json
import os
from pathlib import Path
import runpy
import sys
import time

import cv2
import numpy as np
import yaml


def scene_crop(frame):
    return np.asarray(frame[15:44, 12:340], dtype=np.float32).mean(axis=2)


def read_scene_labels(clip):
    capture = cv2.VideoCapture(str(clip))
    labels = {}
    try:
        for scene, frame in (("A", 8), ("B", 63), ("C", 118)):
            capture.set(cv2.CAP_PROP_POS_FRAMES, frame)
            ok, image = capture.read()
            if not ok:
                raise RuntimeError(f"Cannot read reference frame {frame}")
            labels[scene] = scene_crop(image)
    finally:
        capture.release()
    return labels


def main():
    checkout, clip, detection, lane, output = [Path(arg).resolve() for arg in sys.argv[1:6]]
    rtsp = sys.argv[6]
    output.mkdir(parents=True, exist_ok=True)
    references = read_scene_labels(clip)
    paths = checkout / "deploy" / "pipeline"
    lane_config = output / "lane_seg_cpu.yml"
    settings = yaml.safe_load((paths / "config" / "lane_seg_config.yml").read_text(encoding="utf-8"))
    settings[settings["type"]]["device"] = "cpu"
    settings[settings["type"]]["cpu_threads"] = 4
    settings[settings["type"]]["enable_mkldnn"] = True
    lane_config.write_text(yaml.safe_dump(settings), encoding="utf-8")
    pipeline_config = output / "ppvehicle_cpu.yml"
    cfg = yaml.safe_load((paths / "config" / "infer_cfg_ppvehicle.yml").read_text(encoding="utf-8"))
    cfg["VEHICLE_PRESSING"]["enable"] = True
    cfg["MOT"]["model_dir"] = os.path.relpath(detection, checkout)
    cfg["DET"]["model_dir"] = cfg["MOT"]["model_dir"]
    cfg["LANE_SEG"]["model_dir"] = os.path.relpath(lane, checkout)
    cfg["LANE_SEG"]["lane_seg_config"] = str(lane_config)
    pipeline_config.write_text(yaml.safe_dump(cfg), encoding="utf-8")
    os.chdir(checkout)
    sys.path.insert(0, str(paths))
    from ppvehicle.vehicle_pressing import VehiclePressingRecognizer

    counts = collections.Counter()
    native_rule = VehiclePressingRecognizer.mot_run
    native_capture = cv2.VideoCapture

    class BoundedCapture:
        def __init__(self, capture):
            self.capture = capture
            self.remaining = int(os.environ.get("PPVEHICLE_TEST_FRAMES", "170"))

        def __getattr__(self, name):
            return getattr(self.capture, name)

        def read(self):
            if self.remaining == 0:
                return False, None
            self.remaining -= 1
            return self.capture.read()

    def open_capture(source, *args, **kwargs):
        if source != rtsp:
            return native_capture(source, *args, **kwargs)
        (output / "reader_ready").touch()
        start = time.monotonic()
        while not (output / "publisher_ready").is_file():
            if time.monotonic() - start > 15:
                raise RuntimeError("The RTSP test publisher did not start")
            time.sleep(0.05)
        return BoundedCapture(native_capture(source, *args, **kwargs))

    cv2.VideoCapture = open_capture
    def classify(image):
        sample = scene_crop(image)
        return min(references, key=lambda label: float(np.mean((sample - references[label]) ** 2)))

    # Results are measured after calling the official rule. Neither frame pixels nor
    # detections nor lane segments are replaced by the test harness.
    with (output / "press_frames.jsonl").open("w", encoding="utf-8") as trace:
        def observe(recognizer, lanes, detections):
            result = native_rule(recognizer, lanes, detections)
            context = sys._getframe(1).f_locals
            image = context["frame_rgb"]
            scene = classify(image)
            row = {
                "frame": context["frame_id"], "scene": scene,
                "vehicles": np.asarray(detections).tolist(),
                "lanes": np.asarray(lanes["output"]).tolist(),
                "press_hits": np.asarray(result).tolist(),
            }
            print(json.dumps(row), file=trace, flush=True)
            counts[scene] += len(result)
            return result

        VehiclePressingRecognizer.mot_run = observe
        sys.argv = [str(paths / "pipeline.py"), "--config", str(pipeline_config),
                    "--rtsp", rtsp, "--device", "cpu", "--cpu_threads", "4", "--enable_mkldnn", "True",
                    "--output_dir", str(output)]
        try:
            runpy.run_path(sys.argv[0], run_name="__main__")
        finally:
            print("Raw pressure hits by scene:", dict(counts), flush=True)


if __name__ == "__main__":
    main()
