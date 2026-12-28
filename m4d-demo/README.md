# M4D‑AI 高速事件演示

这个目录和 `ppvehicle-demo/` 并排放在仓库根目录。M4D‑AI 展示高速事件，PP‑Vehicle 展示疑似压实线。

## 直接播放实测录像

| 演示 | 看哪里 |
| --- | --- |
| [路面抛洒物](videos/road-debris.mp4) | 看左侧路边的小杂物。仓库样片经本机 RTSP 推流后触发了 `road_debris`。 |
| [异常停车](videos/abnormal-parking.mp4) | 看停在白色斜纹导流区里的车。 |
| [逆行](videos/reverse-vehicle.mp4) | 看右侧车道里的白车。这是合成轨迹倒放的方向对照。 |

这三段录像是官方模型实际保存的事件片段。逆行试验中，正向行驶片段没有报警。当前验证的是功能链路，现场多路实时性能需要另外实测。

## 在 Windows 上重跑

需要 Windows x64、64 位 Python 3.11（带 `py` 启动器）。首次安装需要联网下载依赖和约 273 MB 的官方车辆检测权重。以下命令从 clone 好的仓库根目录运行。

```powershell
cd m4d-demo
powershell -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\run.ps1 -Scenario debris
```

第一次安装完成后，直接用 `run.ps1` 选择演示场景。

| 参数 | 输入和输出 |
| --- | --- |
| `debris` | 本机 RTSP 推送仓库的抛洒物样片，输出疑似路面杂物事件。 |
| `parking` | 读取原仓库停车录像，输出异常停车事件。 |
| `direction` | 跑正向和反向两段合成录像，验证指定方向可以区分正向行驶和逆行。 |
| `all` | 一次跑全部场景。Windows CPU 上可能需要数分钟，演示时可以单个场景启动。 |

每轮输出在 `runs/`。先看 `summary.json`，然后在 `evidence/` 找告警截图、片段和摘要。脚本使用官方 `yolov8x13.pt`、CPU 和每六帧取一帧的配置。现场不会对外发送告警，本机 RTSP 服务在运行结束后关闭。

[上游 GitHub 项目](https://github.com/M4D-AI/Highway-Incident-Detection/)
