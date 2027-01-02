"""Model-process adapter for the independent video-event workspace."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import time


M4D_SCENARIOS = {"reverse_vehicle": "direction", "abnormal_parking": "parking", "road_debris": "debris"}
M4D_STREAMS = {"reverse_vehicle": "wrong_way", "abnormal_parking": "parking", "road_debris": "trash"}


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def rows(path):
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def run_demo(module, folder, output):
    script = "run_rtsp.py" if module == "road_debris" else "run_m4d.py"
    command = [script, str(output), M4D_SCENARIOS[module]]
    subprocess.run([sys.executable, str(folder / command[0]), *command[1:]], check=True)


def record_source(source, target, seconds):
    import cv2

    capture = cv2.VideoCapture(source, cv2.CAP_FFMPEG, [
        cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 5000, cv2.CAP_PROP_READ_TIMEOUT_MSEC, 5000,
    ])
    writer = None
    frames = 0
    try:
        fps = capture.get(cv2.CAP_PROP_FPS)
        fps = fps if 1 <= fps <= 60 else 25
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            ok, frame = capture.read()
            if not ok:
                break
            if writer is None:
                height, width = frame.shape[:2]
                writer = cv2.VideoWriter(str(target), cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
                if not writer.isOpened():
                    raise RuntimeError("无法创建 RTSP 分析录像")
            writer.write(frame)
            frames += 1
    finally:
        capture.release()
        if writer is not None:
            writer.release()
    if not frames:
        raise RuntimeError("RTSP 未收到可解码的视频帧")
    return target


def configure_ppvehicle(folder, output):
    import yaml

    runtime = folder / ".runtime"
    pipeline = next((path / "deploy" / "pipeline" for path in (runtime / "upstream").iterdir()
                     if (path / "deploy" / "pipeline" / "pipeline.py").is_file())).resolve()
    checkout = pipeline.parent.parent
    models = (runtime / "models").resolve()
    output.mkdir()
    lane = yaml.safe_load((pipeline / "config" / "lane_seg_config.yml").read_text(encoding="utf-8"))
    lane[lane["type"]].update(device="cpu", cpu_threads=4, enable_mkldnn=True)
    lane_path = output / "lane.yml"
    lane_path.write_text(yaml.safe_dump(lane), encoding="utf-8")
    cfg = yaml.safe_load((pipeline / "config" / "infer_cfg_ppvehicle.yml").read_text(encoding="utf-8"))
    cfg["VEHICLE_PRESSING"]["enable"] = True
    # Relative model paths avoid Paddle 2.6's Windows native Unicode-path issue.
    cfg["DET"]["model_dir"] = cfg["MOT"]["model_dir"] = os.path.relpath(
        models / "mot_ppyoloe_l_36e_ppvehicle", checkout)
    cfg["LANE_SEG"].update(model_dir=os.path.relpath(models / "pp_lite_stdc2_bdd100k", checkout),
                           lane_seg_config=str(lane_path))
    config = output / "pipeline.yml"
    config.write_text(yaml.safe_dump(cfg), encoding="utf-8")
    os.chdir(checkout)
    sys.path.insert(0, str(pipeline))
    return pipeline, config


def sample_press_demo(folder, root):
    import imageio_ffmpeg

    source = folder / "sample" / "synthetic_fixed_camera.mp4"
    clip = root / "sampled-demo.mp4"
    # Sample from the recording's first timestamp on every run.
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-loglevel", "error",
                    "-i", str(source), "-vf", "fps=3:start_time=0", "-an",
                    "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", str(clip)], check=True)
    return clip


def add_press_events(item, fps, events, last):
    frame = item["frame"]
    for hit in item["press_hits"]:
        key = (item.get("scene"), int(hit[0]))
        if key in last and frame - last[key]["last_frame"] <= max(2, fps):
            last[key]["last_frame"] = frame
            continue
        event = {"id": f"evt{len(events) + 1}", "type": "vehicle_press", "frame": frame,
                 "last_frame": frame, "track": key[1], "seconds": round(frame / fps, 2),
                 "scene": key[0]}
        events.append(event)
        last[key] = event


def run_ppvehicle(folder, clip, output, publish_root=None):
    import cv2

    pipeline, config = configure_ppvehicle(folder, output)
    from ppvehicle.vehicle_pressing import VehiclePressingRecognizer

    cap = cv2.VideoCapture(str(clip))
    fps = cap.get(cv2.CAP_PROP_FPS)
    decodable, _ = cap.read()
    cap.release()
    if not decodable:
        raise RuntimeError("无法读取压线测试录像")
    fps = fps if fps >= 1 else 25
    write_json(output / "input.json", {"fps": fps})
    original = VehiclePressingRecognizer.mot_run
    events, last = [], {}
    if publish_root is not None:
        from ppvehicle_live import save_progress

    with (output / "press_frames.jsonl").open("w", encoding="utf-8") as trace:
        def observed(recognizer, lanes, detections):
            hits = original(recognizer, lanes, detections)
            frame_id = sys._getframe(1).f_locals["frame_id"]
            row = {"frame": frame_id, "press_hits": [hit.tolist() for hit in hits]}
            print(json.dumps(row), file=trace, flush=True)
            if publish_root is not None and row["press_hits"]:
                count = len(events)
                add_press_events(row, fps, events, last)
                if len(events) > count:
                    save_progress(publish_root, {"events": events})
            return hits

        VehiclePressingRecognizer.mot_run = observed
        cli = str(pipeline / "pipeline.py")
        sys.argv = [cli, "--config", str(config), "--video_file", str(clip), "--device", "cpu",
                    "--cpu_threads", "4", "--enable_mkldnn", "True", "--output_dir", str(output)]
        runpy.run_path(cli, run_name="__main__")


def run_m4d_source(module, folder, clip, output, options):
    sys.path.insert(0, str(folder))
    import run_m4d as native_demo
    import yaml

    output.mkdir()
    native_demo.torch.set_num_threads(4)
    native_demo.cv2.setNumThreads(1)
    configure = native_demo.configure

    def selected_camera(output, urls, skip, confidence, size):
        path = configure(output, urls, skip, confidence, size)
        cfg = yaml.safe_load(path.read_text(encoding="utf-8"))
        stream = cfg["stream"]["streams"][0]
        stream["enabled_event_types"] = [module]
        stream["disabled_event_types"] = []
        stream["lane"] = options.get("lane", {"enabled": False})
        path.write_text(yaml.safe_dump(cfg), encoding="utf-8")
        return path

    native_demo.configure = selected_camera
    skip = max(1, min(12, int(options.get("frame_skip", 3))))
    asyncio.run(native_demo.run(output, {M4D_STREAMS[module]: clip}, skip, 0.5, 640))


def web_video(source, root, name):
    import imageio_ffmpeg

    source = source.resolve()
    if not source.is_relative_to(root) or not source.is_file():
        raise RuntimeError("找不到本轮生成的证据视频")
    media = root / "media"
    media.mkdir(exist_ok=True)
    target = media / f"{name}.mp4"
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-loglevel", "error", "-i", str(source),
                    "-an", "-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p",
                    "-movflags", "+faststart", str(target)], check=True)
    return target.relative_to(root).as_posix()


def pp_result(output, root):
    videos = sorted(output.glob("*.mp4"))
    if not videos:
        raise RuntimeError("PP-Vehicle 未生成标注录像")
    settings = output / "input.json"
    fps = json.loads(settings.read_text(encoding="utf-8"))["fps"] if settings.is_file() else 3
    frames, events, last = rows(output / "press_frames.jsonl"), [], {}
    for item in frames:
        add_press_events(item, fps, events, last)
    return {"events": events, "video": web_video(videos[0], root, "annotated"),
            "metrics": {"evaluated_vehicle_frames": len(frames)}}


def m4d_result(module, output, root):
    events, seen = [], set()
    summary = json.loads((output / "summary.json").read_text(encoding="utf-8"))
    for item in summary["results"]:
        if item["event_type"] != module:
            continue
        meta = item["metadata"]
        track = meta.get("track_id")
        key = (item["stream_name"], meta.get("lane_zone"), track)
        if track is not None and key in seen:
            continue
        seen.add(key)
        event_id = f"evt{len(events) + 1}"
        image = Path(item["keyframe_path"]).resolve() if item.get("keyframe_path") else None
        events.append({"id": event_id, "type": module, "frame": item["frame_number"], "track": track,
                       "time": item["timestamp"], "zone": meta.get("lane_zone"),
                       "score": item["confidence"],
                       "image": image.relative_to(root).as_posix() if image and image.is_relative_to(root) else None,
                       "video": web_video(Path(item["video_path"]), root, event_id) if item.get("video_path") else None})
    return {"events": events, "metrics": {key: row["analyzed_frames"] for key, row in summary["streams"].items()}}


def main():
    module, folder_name, root_name = sys.argv[1:]
    folder, root = Path(folder_name).resolve(), Path(root_name).resolve()
    output = root / "native"
    options = json.loads((root / "options.json").read_text(encoding="utf-8"))
    source = os.environ.pop("TRIP_EVENT_INPUT", "")
    dxcam = os.environ.pop("TRIP_EVENT_DXCAM", "")
    if module == "vehicle_press" and dxcam:
        from ppvehicle_live import analyze_stream

        pipeline, config = configure_ppvehicle(folder, output)
        result = analyze_stream(dxcam, pipeline / "pipeline.py", config, root, options["seconds"])
    elif module == "vehicle_press" and not source:
        run_ppvehicle(folder, sample_press_demo(folder, root), output, publish_root=root)
    elif not source:
        run_demo(module, folder, output)
    else:
        if source.lower().startswith(("rtsp://", "rtsps://")):
            seconds = max(3, min(60, int(options.get("seconds", 12))))
            clip = record_source(source, root / "camera.mp4", seconds)
        else:
            clip = Path(source)
        if module == "vehicle_press":
            run_ppvehicle(folder, clip, output)
        else:
            run_m4d_source(module, folder, clip, output, options)
    if not dxcam:
        result = pp_result(output, root) if module == "vehicle_press" else m4d_result(module, output, root)
    temporary = root / "result.tmp"
    write_json(temporary, result)
    temporary.replace(root / "result.json")


if __name__ == "__main__":
    main()
