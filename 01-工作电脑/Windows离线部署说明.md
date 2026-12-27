# TRIP Windows 10/11 离线便携部署说明

本包已内置 Windows 10/11（64 位）离线运行所需的 **Python** 与 **WinSCP** 便携环境，并已修改相关启动/安装脚本使其优先调用 `runtime\` 目录，目标电脑无需联网、无需安装 Python 或 WinSCP，也无需配置环境变量或管理员权限。

## 1. 环境清单

| 组件 | 状态 | 位置 / 说明 |
| --- | --- | --- |
| Python 3.13.17 (64 位嵌入式版) | **已内置** | `runtime\python\`，含 `vcruntime140.dll` / `vcruntime140_1.dll` / `vcomp140.dll` / `msvcp140.dll` / `msvcp140_1.dll` / `concrt140.dll` 及完整标准库（本地决策看板、三球机分组脚本仅依赖标准库）；另在 `Lib\site-packages` 预装 dxcam、opencv-python-headless、numpy、comtypes、Pillow（约 178 MB），供前端控制面的 DXcam 实时视频流使用，清单见 `runtime\README.txt` |
| WinSCP 6.7.2 便携版 | **已内置** | `runtime\winscp\`，含 `WinSCP.exe` 与 `WinSCP.com`，免安装使用 |
| PowerShell 5.1 / .NET / WSH / Edge | **系统自带** | Windows 10/11 默认包含，供截图、同步、清理、定时自启与页面浏览使用 |
| Ollama 与模型 `qwen3.5:4b-q4_K_M` | **需单独离线拷入** | 合计体积约数 GB，无法打入本压缩包；**仅运行 ToT 大模型分析器时需要**，见第 3 节 |
| `..\02-香橙派` | **原样保留** | 该目录面向香橙派 Linux（openEuler，`192.168.1.100`，需 `ultralytics==8.4.98` 与 `sumo`），并非 Windows 端程序，未做改动 |
| `前端\tools\` | **开发期工具** | 仅用于研发自检（Node.js / Pillow），内网实际运行不需要 |

## 2. 首次部署步骤（Windows 10/11 64 位）

1. **完整解压**：将整份 ZIP 解压到本机硬盘可写目录（例如 `D:\TRIP\部署包`）。切勿直接在压缩包预览窗口双击脚本，也不要删掉或脱离根目录的 `runtime\` 文件夹。
2. **环境自检**：双击根目录 `0-环境自检.bat`，确认内置 Python、脚本导入校验和 WinSCP 均显示 `[通过]`。
3. **启动前端（按需）**：
   - 现场结果展示：双击根目录 `启动-前端控制面.bat`。浏览器打开总览后，点「事件中心」，再点最新一条事件即可查看截图、同步、识别、分析、仿真与建议。
   - 展示服务使用包内 Python，默认读取工作电脑的 `D:\TRIP\yolo_output`。运行目录和部署代码可以放在不同位置。非默认结果目录可给启动脚本传入 `--data-root "结果目录"`。
   - 纯静态模式（端口 `8788`）：双击根目录 `启动-前端.bat`（或 `前端\启动-前端.bat`）。
4. **配置香橙派同步（如需联动香橙派）**：
   - 双击根目录 `打开-WinSCP配置会话.bat`，连接香橙派（默认主机 `192.168.1.100`），勾选保存密码，并将会话保存为 `root@192.168.1.100`（与 `工作电脑部署包\winscp_sync.txt` 一致）。配置会自动写入 `runtime\winscp\WinSCP.ini`。
   - 双击 `工作电脑部署包\检查-WinSCP会话.bat` 实测连通性。
   - 若本机此前已安装过系统版 WinSCP 并保存过注册表会话（且 `runtime\winscp\WinSCP.ini` 不存在），脚本会自动沿用原系统会话。
5. **安装工作电脑后台任务（在 `工作电脑部署包\` 内）**：
   - 本地决策看板（端口 `8787`）：双击 `安装-本地决策看板.bat`（后续可双击 `打开-本地决策看板.bat`）。
   - 无管理员权限总控（同步 + 清理 + 守护分析器）：双击 `0-首次安装-无管理员权限.bat`。
   - 或按需分别双击 `1-安装-截图自启.bat`、`2-安装同步并立即执行-新版.bat`、`3-安装-原图清理.bat`、`4-安装-ToT分析器.bat`。

## 3. Ollama 与 `qwen3.5:4b-q4_K_M` 离线迁移（仅 ToT 分析器需要）

如果目标电脑尚未安装 Ollama，请先在一台可联网的 64 位 Windows 电脑上准备：

1. 下载并安装 Windows 版 Ollama（`OllamaSetup.exe` 或官方 Windows zip 便携包）。
2. 在联网电脑执行：
   ```powershell
   ollama pull qwen3.5:4b-q4_K_M
   ollama show qwen3.5:4b-q4_K_M
   ```
   确认输出包含 `vision` 能力。
3. 通过 U 盘/摆渡盘将以下两项拷到内网电脑：
   - **Ollama 程序**：在内网电脑离线运行 `OllamaSetup.exe` 安装；**或**免安装将含 `ollama.exe` 的文件直接放到本部署包 `runtime\ollama\` 目录（`4-安装-ToT分析器.bat` 会自动识别）。
   - **模型缓存目录**：将联网电脑 `%USERPROFILE%\.ollama\models` 整个文件夹复制到内网电脑相同路径（或复制到其他盘后设置环境变量 `OLLAMA_MODELS` 指向该目录）。
4. 启动 Ollama 后，双击根目录 `0-环境自检.bat` 确认模型已识别，再运行 `工作电脑部署包\4-安装-ToT分析器.bat`。

## 4. 已调整脚本与查找优先级

- **Python 查找顺序**（`前端\启动-前端.bat`、`前端\启动-控制面.bat`、`工作电脑部署包\安装-本地决策看板.bat`、`工作电脑部署包\本地决策看板\run_local_dashboard.vbs`、`工作电脑部署包\tot_analyzer.ps1`、`工作电脑部署包\install_tot_analyzer.ps1`）：
  1. 子目录同级 `runtime\python\python.exe`（若单独拷走某子目录，把 `runtime\` 一并复制进去即可）
  2. 部署包根目录 `..\runtime\python\python.exe`（默认）
  3. 系统已安装 Python（自动跳过 Windows 10/11 Microsoft Store 占位命令 `WindowsApps\python.exe`）
- **WinSCP 查找顺序**（`run_sync.vbs`、`sync_once.ps1`、`agent_loop.ps1`、`winscp_preflight.ps1`）：
  1. 已生成 `WinSCP.ini` 的内置便携版（显式传入 `/ini=...`，任务计划程序后台运行时也能读到同一配置）
  2. 本机已安装的系统版 WinSCP（兼容既有注册表会话）
  3. 内置便携版 `runtime\winscp\WinSCP.com`

## 5. 常见问题

- **被 Windows Defender / SmartScreen 拦截**：文件从外部拷入后可能带“锁定”标记，可在解压后的根目录按住 `Shift` 右键打开 PowerShell，执行 `Get-ChildItem -Recurse | Unblock-File`。
- **移动部署包位置**：若已运行过 `0-首次安装-无管理员权限.bat`、`1~4` 安装脚本或 `安装-本地决策看板.bat`，移动文件夹后需在新路径重新双击对应安装脚本刷新启动项。
- **官方内置文件校验（SHA-256）**：
  - `python-3.13.17-embed-amd64.zip`: `9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38`
  - `WinSCP-6.7.2-Portable.zip`: `003abeb70e01674b3b817e0df748f5d431950cdc05c69f93908fa6ad5a716fd9`
