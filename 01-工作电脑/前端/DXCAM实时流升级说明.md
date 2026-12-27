# TRIP 实时视频流采集升级说明（DXcam / MJPEG）

本次升级将截图板块从“单按钮拉起旧版 GDI 定时截图工具”升级为 **DXcam (DXGI Desktop Duplication) 非接口实时视频流捕获中心**，同时完全兼容下游 5 秒标准 JPG 落盘链路。

## 1. 升级改动总览

- **新增 `server/control/dxcam_engine.py`**
  - 基于 Windows DXGI Desktop Duplication，按物理显示器（`output_idx`）共享单个 `DXcam` 采集实例，避免四宫格多路任务重复抓屏占满 DXGI 会话配额。
  - 支持多屏负坐标自动映射（VirtualScreen → 显示器相对坐标）；单框跨双屏或未安装 DXcam 时自动无感回退至原有 PowerShell GDI 模式。
  - **双轨输出**：
    - 轨道 A：内存零拷贝切片编码，提供低延迟 HTTP MJPEG 实时流（`multipart/x-mixed-replace; boundary=frame`）。
    - 轨道 B：按任务 `interval_ms`（固定 5000ms）定时落盘 `<区域名>_<yyyyMMdd_HHmmss_fff>.jpg`（JPEG 质量 88），保持下游 WinSCP 同步与边缘识别/仿真零改动兼容。
- **更新 `server/control/screenshot.py`、`capture_service.py`、`router.py`、`api_server.py`**
  - 新增只读实时视频流接口：`GET /api/capture/tasks/{taskId}/stream?fps=10&quality=75`。
  - 任务视图新增 `stream_url`、`capture_engine`、`stream_fps`；`/api/capture/config` 新增 `dxcam` 能力探测结果。
  - 保留全部 35 条控制面契约接口与 9 条展示接口签名不变。
- **更新 `web/capture.html`、`web/js/pages/capture.js`、`web/assets/css/pages.css`**
  - 新增**实时监控视频流画廊**（支持 `2×2` / `1×1` / `3 列` 切换、`5 / 10 / 15 FPS` 预览调节、暂停预览、断流一键重连）。
  - 完整接入 K1–K16 任务管理台账：新建/编辑任务、绑定 `camera_channels.json` 通道、桌面原生框选监控区域、单路试拍预览、启停/暂停、日志查看与删除。
  - 保留右上角「旧版截图器」兼容入口；兼容 Chromium 80+ / ES5 / 离线 mock 预览。

## 2. 运行依赖：已随部署包内置，无需安装

部署包内置的便携 Python（`01-工作电脑/runtime/python/`，Python 3.13.17 embeddable amd64）已预装 DXcam 实时流所需的全部第三方包；`01-工作电脑/启动-前端控制面.bat` 会自动优先使用该解释器，目标电脑无需联网、无需 pip，也无需系统安装 Python。

| 包 | 版本 | 作用 |
| :--- | :--- | :--- |
| dxcam | 0.3.0 | DXGI Desktop Duplication 采集后端 |
| opencv-python-headless | 5.1.0.95 | dxcam 默认处理器依赖 cv2（缺少时抓帧报 `No module named 'cv2'`，引擎会静默回退 GDI）；同时是引擎首选的 JPEG 编码器 |
| numpy | 2.5.5 | dxcam / OpenCV 的数组依赖 |
| comtypes | 1.5.1 | dxcam 的 COM 接口依赖 |
| Pillow | 13.0.0 | 无 cv2 时的备用 JPEG 编码器 |

各轮子的文件名与 SHA-256 见 `01-工作电脑/runtime/README.txt`。

### 2.1 启动后核对

1. 运行 `01-工作电脑/启动-前端控制面.bat` 打开 `http://127.0.0.1:8788/capture.html`。
2. 页面右上角徽标显示 **`DXcam 实时流引擎 (dxcam / cv2)`** 即表示启用成功；若显示 `GDI 兼容模式`，按横幅给出的原因排查（常见：控制面运行在无交互桌面的会话，或 dxcam 探测失败）。
3. 新建任务 → 绑定通道并点击「屏幕框选监控区域」 → 点击「试拍」核验画面 → 点击「启动」，上方实时视频流画廊即会自动开始播放监控实时画面。

### 2.2 在联网开发机上重装或升级依赖（维护用）

以下命令只允许写在文档里，不得写入任何 `.py`。嵌入式 Python 未内置 pip，请勿在目标电脑上执行 `python -m pip`；用开发机的 pip 以跨环境方式把 cp313 / win_amd64 轮子装进内置 Python（`dxcam` 与 `opencv-python-headless` 必须同时安装）：

```bat
set SP=%CD%\01-工作电脑\runtime\python\Lib\site-packages
pip install --target "%SP%" --python-version 3.13 --platform win_amd64 --implementation cp --only-binary=:all: --no-compile --upgrade dxcam opencv-python-headless Pillow
```

装完依次：删除 `%SP%\bin`（pip 生成的启动器内含开发机 Python 路径）、各包内的 `tests` / `test` 目录与 `__pycache__`；确认无单文件超过 100 MB；同步 `runtime\README.txt` 的版本与 SHA-256；重新生成根目录 `文件校验-SHA256.txt`。

## 3. 现场使用注意事项

- DXGI 捕获的是物理显示器最终合成画面，请确保控制面运行在已登录用户的交互桌面（非 Windows 服务 Session 0），且监控软件窗口不要被最小化或完全遮挡（建议双屏部署：副屏放监控软件，主屏展示 TRIP 前端）。

## 4. 全局中度及以上异常语音播报（全站 7 页生效）

- **挂载位置**：已内置于 `web/js/pages/shared.js`，所有页面顶栏右侧均自动提供 **「播报:开 / 关」** 与 **「试听」** 按钮。
- **双通道离线发声**：优先调用 Windows 系统离线中文语音引擎（`window.speechSynthesis`），自动将桩号 `K2105+735` 读作「K2105 加 735」；若精简系统缺少 TTS 语音包（2.5 秒看门狗未起播或报错），自动降级为 Web Audio `AudioContext` 告警提示音（中度双短音、重度三急促音），同时弹出视觉告警 Toast。
- **触发与去重规则**：
  - 仅针对**待处置**的中度（`medium`）与重度（`heavy`）拥堵事件，自动过滤轻度、已下发、已转人工、已撤销与 30 分钟抑制事件；
  - 首次打开页面记录历史基线，避免刷屏重读旧事件；后续新出现或由 `medium` 升级为 `heavy` 的事件按重度优先排队播报，并写入 `localStorage` 实现跨页去重。
