# PP‑Vehicle 实线检测演示

这个演示用本机 RTSP 将合成高速球机录像送进飞桨官方 PP‑Vehicle。模型权重和运行环境首次启动前从官方地址下载。演示不需要外部球机、GPU 或香橙派。

## 直接看上次演示

- [合成输入录像](sample/synthetic_fixed_camera.mp4)
- [官方标注录像](sample/previous_result.mp4)
- [上次的场景统计](sample/previous_summary.json)

上次测试中，正常通行没有报警，压实线后返回有 2 帧报警，跨实线变道有 1 帧报警。PP‑Vehicle 将后两种都输出为压线。录像是合成样片，输入采样到 3 FPS，结果用于展示功能。

## 在 Windows 上现场跑

需要 Windows x64、64 位 Python 3.11（带 `py` 启动器）、Git，以及首次安装时可访问 GitHub、PyPI 和飞桨模型下载地址。从仓库根目录打开 PowerShell，进入本演示目录后运行。

```powershell
cd ppvehicle-demo
powershell -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\run.ps1
```

首次安装会下载 PaddlePaddle、PP‑YOLOE‑L 和 PP‑LiteSeg 等文件。安装完成后，每次演示只需运行第二个脚本。CPU 推理可能需要几分钟。结果保存在 `runs/`，包括终端日志、逐帧压线结果、摘要和官方标注录像。

[PP‑Vehicle 官方压线文档](https://github.com/PaddlePaddle/PaddleDetection/blob/release/2.9/deploy/pipeline/docs/tutorials/ppvehicle_press.md)
