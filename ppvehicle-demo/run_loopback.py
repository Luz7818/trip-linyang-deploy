"""Publish the preserved synthetic clip to a temporary loopback RTSP server."""

import os
from pathlib import Path
import socket
import subprocess
import sys
import time

import imageio_ffmpeg


def main():
    root = Path(__file__).resolve().parent
    runtime = root / ".runtime"
    checkout = next(path for path in (runtime / "upstream").iterdir()
                    if (path / "deploy" / "pipeline" / "pipeline.py").is_file())
    clip = root / "sample" / "synthetic_fixed_camera.mp4"
    detection = runtime / "models" / "mot_ppyoloe_l_36e_ppvehicle"
    lanes = runtime / "models" / "pp_lite_stdc2_bdd100k"
    server = runtime / "server" / "mediamtx.exe"
    output = Path(sys.argv[1]).resolve()
    publish_fps = int(sys.argv[2]) if len(sys.argv) > 2 else 10
    output.mkdir(parents=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    config = output / "mediamtx.yml"
    config.write_text(f"""rtspAddress: 127.0.0.1:{port}
rtspTransports: [tcp]
writeQueueSize: 65536
readTimeout: 240s
writeTimeout: 240s
rtmp: false
hls: false
webrtc: false
srt: false
paths:
  synthetic:
""", encoding="utf-8")
    rtsp = f"rtsp://127.0.0.1:{port}/synthetic"
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "OMP_NUM_THREADS": "4",
           "OPENCV_FFMPEG_CAPTURE_OPTIONS": "rtsp_transport;tcp",
           "PPVEHICLE_TEST_FRAMES": str(round(17 * publish_fps) + 2)}
    processes = []

    def start(command, log):
        process = subprocess.Popen([str(arg) for arg in command], stdout=log,
                                   stderr=subprocess.STDOUT, env=env,
                                   creationflags=subprocess.CREATE_NO_WINDOW)
        processes.append(process)
        return process

    with (output / "server.log").open("wb") as server_log, \
            (output / "publisher.log").open("wb") as publish_log, \
            (output / "official.log").open("wb") as native_log:
        try:
            service = start([server, config], server_log)
            for _ in range(50):
                if service.poll() is not None:
                    raise RuntimeError("MediaMTX exited; see server.log")
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                        break
                except OSError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("MediaMTX did not open its loopback port")
            pipeline = start([sys.executable, "-u", root / "observe_official.py", checkout, clip,
                              detection, lanes, output, rtsp], native_log)
            deadline = time.monotonic() + 90
            while not (output / "reader_ready").is_file():
                if pipeline.poll() is not None:
                    raise RuntimeError("The official pipeline exited; see official.log")
                if time.monotonic() > deadline:
                    raise RuntimeError("The official pipeline did not request RTSP")
                time.sleep(0.1)
            publisher = start([imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-hide_banner", "-loglevel", "error",
                               "-stream_loop", "-1", "-re", "-i", clip,
                               "-vf", f"fps={publish_fps}",
                               "-an", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency",
                               "-threads", "2", "-g", "2", "-f", "rtsp", "-rtsp_transport", "tcp", rtsp], publish_log)
            for _ in range(50):
                if publisher.poll() is not None:
                    raise RuntimeError("Publisher exited; see publisher.log")
                if "is publishing" in (output / "server.log").read_text(encoding="utf-8", errors="replace"):
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError("Publisher did not register; see server.log")
            (output / "publisher_ready").touch()
            print(f"Testing with the official pipeline at {rtsp}; output {output}", flush=True)
            return pipeline.wait(timeout=240)
        finally:
            for child in reversed(processes):
                if child.poll() is None:
                    child.terminate()
                    child.wait(timeout=8)


if __name__ == "__main__":
    sys.exit(main())
