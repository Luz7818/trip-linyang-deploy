"""Publish the repository's debris demo on loopback for the M4D-AI test."""

import os
from pathlib import Path
import socket
import subprocess
import sys
import time

import imageio_ffmpeg


ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / ".runtime"
UPSTREAM = next(path for path in (RUNTIME / "upstream").iterdir()
                if (path / "highway_incident_detection").is_dir())


def wait_for(predicate, process, timeout, message):
    deadline = time.monotonic() + timeout
    while not predicate():
        if process.poll() is not None or time.monotonic() > deadline:
            raise RuntimeError(message)
        time.sleep(0.1)


def main():
    output = Path(sys.argv[1]).resolve()
    run_dir = output.with_name(output.name + "_rtsp")
    run_dir.mkdir(parents=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    config = run_dir / "mediamtx.yml"
    config.write_text(f"""rtspAddress: 127.0.0.1:{port}
rtspTransports: [tcp]
writeQueueSize: 65536
readTimeout: 600s
writeTimeout: 600s
rtmp: false
hls: false
webrtc: false
srt: false
paths:
  debris:
""", encoding="utf-8")
    url = f"rtsp://127.0.0.1:{port}/debris"
    env = {**os.environ, "M4D_TEST_RTSP": url, "OPENCV_FFMPEG_CAPTURE_OPTIONS": "rtsp_transport;tcp"}
    tools = []

    def start(args, log):
        process = subprocess.Popen([str(x) for x in args], stdout=log, stderr=subprocess.STDOUT,
                                   env=env, creationflags=subprocess.CREATE_NO_WINDOW)
        tools.append(process)
        return process

    def is_listening():
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                return True
        except OSError:
            return False

    with (run_dir / "server.log").open("wb") as server_log, (run_dir / "publisher.log").open("wb") as stream_log:
        try:
            server = start([RUNTIME / "server" / "mediamtx.exe", config], server_log)
            wait_for(is_listening, server, 10, "RTSP server did not start")
            app = start([sys.executable, "-u", ROOT / "run_m4d.py", *sys.argv[1:]], None)
            wait_for(lambda: (output / "reader_ready").is_file(), app, 150, "M4D-AI did not request RTSP")
            ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
            clip = UPSTREAM / "data" / "trash.mp4"
            publisher = start([ffmpeg, "-nostdin", "-loglevel", "error", "-stream_loop", "-1", "-re", "-i", clip,
                               "-an", "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-tune",
                               "zerolatency", "-g", "8", "-f", "rtsp", "-rtsp_transport", "tcp", url], stream_log)
            wait_for(lambda: "is publishing" in (run_dir / "server.log").read_text(encoding="utf-8", errors="replace"),
                     publisher, 10, "FFmpeg did not publish the debris video")
            (output / "publisher_ready").touch()
            return app.wait(timeout=660)
        finally:
            for process in reversed(tools):
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=8)


if __name__ == "__main__":
    sys.exit(main())
