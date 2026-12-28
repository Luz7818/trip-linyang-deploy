"""Summarize per-frame official PP-Vehicle outputs by synthetic test scenario."""

import collections
import json
from pathlib import Path
import sys

import cv2


def main():
    run = Path(sys.argv[1])
    rows = [json.loads(line) for line in (run / "press_frames.jsonl").read_text(encoding="utf-8").splitlines()]
    if not rows:
        raise RuntimeError("Official pressure module did not evaluate any tracked vehicles")
    by_scene = collections.defaultdict(lambda: {"frames_evaluated": 0, "frames_with_lanes": 0,
                                                  "frames_with_press": 0, "hit_track_ids": set()})
    for row in rows:
        group = by_scene[row["scene"]]
        group["frames_evaluated"] += 1
        group["frames_with_lanes"] += any(row["lanes"])
        group["frames_with_press"] += bool(row["press_hits"])
        group["hit_track_ids"].update(int(box[0]) for box in row["press_hits"])

    video, = run.glob("*_rtsp.mp4")
    capture = cv2.VideoCapture(str(video))
    try:
        frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        if frame_count < 1:
            raise RuntimeError("Official annotated video could not be decoded")
    finally:
        capture.release()
    result = {"annotated_video": video.name, "decoded_video_frames": frame_count,
              "scenes": {scene: {**stats, "hit_track_ids": sorted(stats["hit_track_ids"])}
                         for scene, stats in sorted(by_scene.items())}}
    (run / "summary.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
