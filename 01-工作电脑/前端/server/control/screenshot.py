"""新截图适配器（Python 标准库调度 + PowerShell/.NET System.Drawing 截屏）。

为什么需要新适配器（规格 Q1 / 4.1）：
  原截图器没有独立常驻 CLI 启停协议、没有热重载、没有单实例互斥，运行态只在 GUI 内存，
  而且保存配置会回写部署包。本适配器：
    * 每路任务独立启停（每任务一个受管 PowerShell 进程 + 停止文件）
    * 间隔可配（当前链路只接受 5000ms，由控制面校验）
    * 输出根 / 子目录可配，但子目录必须等于通道目录（outputSubdir 由服务端派生）
    * 支持多屏负坐标（VirtualScreen 绝对坐标）
    * 单路试拍（capture-once）
    * 产物命名与目录结构与下游完全兼容：
        <output_root>\\<channel_folder>\\<区域名>_<yyyyMMdd_HHmmss_fff>.jpg，JPEG 质量 88
    * 运行期状态写控制面自己的 runtime 目录，绝不回写部署包

⚠️ 截图必须运行在登录用户的交互桌面；Session 0 下返回 6009。
"""
from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from . import procs
from .core import ApiError, atomic_write_json, now_text, read_json, redact
from .dxcam_engine import DEFAULT_STREAM_FPS, DEFAULT_STREAM_QUALITY, DXCamEngine
from .paths import safe_child_name

JPEG_QUALITY = 88
FIXED_INTERVAL_MS = 5000
MIN_REGION_SIZE = 5
STALE_FACTOR = 3

CAPTURE_PS1 = r'''<#
  TRIP 控制面截图适配器 · 单次截图（由 server/control/screenshot.py 生成，勿手改）
#>
param([string]$ConfigPath)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

Add-Type -Namespace Native -Name Ux -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
try { [void][Native.Ux]::SetProcessDPIAware() } catch { }

Add-Type -AssemblyName System.Drawing

function Invoke-Capture {
    param([int]$X, [int]$Y, [int]$W, [int]$H, [string]$Dir, [string]$Name)
    if (-not (Test-Path -LiteralPath $Dir)) { New-Item -ItemType Directory -Path $Dir -Force | Out-Null }
    $bmp = New-Object System.Drawing.Bitmap($W, $H)
    try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
        } finally { $g.Dispose() }
        $file = Join-Path $Dir ('{0}_{1}.jpg' -f $Name, (Get-Date -Format 'yyyyMMdd_HHmmss_fff'))
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
            Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        if (-not $codec) { throw 'JPEG encoder unavailable' }
        $parameters = New-Object System.Drawing.Imaging.EncoderParameters(1)
        try {
            $parameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
                [System.Drawing.Imaging.Encoder]::Quality, [long]__QUALITY__)
            $bmp.Save($file, $codec, $parameters)
        } finally { $parameters.Dispose() }
        return $file
    } finally { $bmp.Dispose() }
}

if (-not (Test-Path -LiteralPath $ConfigPath)) { Write-Output 'ERROR:配置不存在'; exit 1 }
$cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
try {
    $file = Invoke-Capture -X $cfg.x -Y $cfg.y -W $cfg.width -H $cfg.height -Dir $cfg.output_dir -Name $cfg.name
    Write-Output ('SAVED:' + $file)
    exit 0
} catch {
    Write-Output ('ERROR:' + $_.Exception.Message)
    exit 2
}
'''

RUNNER_PS1 = r'''<#
  TRIP 控制面截图适配器 · 单路常驻（由 server/control/screenshot.py 生成，勿手改）
  每路任务一个进程；状态写 state 文件；出现 stop 文件即正常退出。
#>
param([string]$ConfigPath)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

Add-Type -Namespace Native -Name Ux -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
try { [void][Native.Ux]::SetProcessDPIAware() } catch { }

Add-Type -AssemblyName System.Drawing

function Invoke-Capture {
    param([int]$X, [int]$Y, [int]$W, [int]$H, [string]$Dir, [string]$Name)
    if (-not (Test-Path -LiteralPath $Dir)) { New-Item -ItemType Directory -Path $Dir -Force | Out-Null }
    $bmp = New-Object System.Drawing.Bitmap($W, $H)
    try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
        } finally { $g.Dispose() }
        $file = Join-Path $Dir ('{0}_{1}.jpg' -f $Name, (Get-Date -Format 'yyyyMMdd_HHmmss_fff'))
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
            Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        if (-not $codec) { throw 'JPEG encoder unavailable' }
        $parameters = New-Object System.Drawing.Imaging.EncoderParameters(1)
        try {
            $parameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
                [System.Drawing.Imaging.Encoder]::Quality, [long]__QUALITY__)
            $bmp.Save($file, $codec, $parameters)
        } finally { $parameters.Dispose() }
        return $file
    } finally { $bmp.Dispose() }
}

function Write-State {
    param([string]$Path, [hashtable]$Data)
    $Data['heartbeat_at'] = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
    $Data['pid'] = $PID
    [IO.File]::WriteAllText($Path, ($Data | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))
}

if (-not (Test-Path -LiteralPath $ConfigPath)) { exit 1 }
$cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
$count = 0
$startedAt = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
$lastError = $null

while (-not (Test-Path -LiteralPath $cfg.stop_path)) {
    $next = (Get-Date).AddMilliseconds([int]$cfg.interval_ms)
    try {
        $file = Invoke-Capture -X $cfg.x -Y $cfg.y -W $cfg.width -H $cfg.height -Dir $cfg.output_dir -Name $cfg.name
        $count = $count + 1
        $lastError = $null
        Write-State -Path $cfg.state_path -Data @{
            captured_count = $count
            started_at = $startedAt
            last_capture_at = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
            next_capture_at = ($next.ToString('yyyy-MM-dd HH:mm:ss'))
            last_file = $file
            last_error = $null
        }
    } catch {
        $lastError = $_.Exception.Message
        Write-State -Path $cfg.state_path -Data @{
            captured_count = $count
            started_at = $startedAt
            last_capture_at = $null
            next_capture_at = ($next.ToString('yyyy-MM-dd HH:mm:ss'))
            last_file = $null
            last_error = $lastError
        }
    }
    Start-Sleep -Milliseconds ([int]$cfg.interval_ms)
}

Write-State -Path $cfg.state_path -Data @{
    captured_count = $count
    started_at = $startedAt
    last_capture_at = $null
    next_capture_at = $null
    last_file = $null
    last_error = $lastError
    stopped = $true
}
exit 0
'''


NATIVE_SELECT_PS1 = r'''<#
  TRIP 控制面 · 原生框选 / 目录选择会话（由 server/control/screenshot.py 生成，勿手改）
  在同一交互式桌面弹出原生选择层；结果写入 ResultPath；Esc 取消。
  ⚠️ 本脚本不读写部署包任何文件。
#>
param([string]$ResultPath, [string]$Kind)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

Add-Type -Namespace Native -Name Ux -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
try { [void][Native.Ux]::SetProcessDPIAware() } catch { }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

function Write-Result {
    param([hashtable]$Data)
    $parent = Split-Path -Parent $ResultPath
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    [IO.File]::WriteAllText($ResultPath, ($Data | ConvertTo-Json -Compress),
        (New-Object System.Text.UTF8Encoding($false)))
}

if ($Kind -eq 'output_directory') {
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    $dlg.Description = '选择截图输出根目录'
    $dlg.ShowNewFolderButton = $true
    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        Write-Result @{ status = 'succeeded'; path = $dlg.SelectedPath }
    } else {
        Write-Result @{ status = 'cancelled' }
    }
    exit 0
}

# Leave the desktop interactive until the operator has brought the monitor feed forward.
function Confirm-RegionSelection {
    $prompt = New-Object System.Windows.Forms.Form
    try {
        $prompt.Text = '准备框选监控画面'
        $prompt.FormBorderStyle = 'FixedDialog'
        $prompt.ClientSize = New-Object System.Drawing.Size(370, 112)
        $prompt.TopMost = $true
        $prompt.MaximizeBox = $false
        $prompt.MinimizeBox = $false
        $prompt.StartPosition = 'Manual'
        $area = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).WorkingArea
        $prompt.Location = New-Object System.Drawing.Point(($area.Right - $prompt.Width - 16), ($area.Bottom - $prompt.Height - 16))

        $hint = New-Object System.Windows.Forms.Label
        $hint.Text = '请先切到视频监控窗口，检查画面可见，再点击「开始框选」。'
        $hint.SetBounds(16, 14, 338, 42)

        $startButton = New-Object System.Windows.Forms.Button
        $startButton.Text = '开始框选'
        $startButton.DialogResult = [System.Windows.Forms.DialogResult]::OK
        $startButton.SetBounds(156, 68, 94, 30)

        $cancelButton = New-Object System.Windows.Forms.Button
        $cancelButton.Text = '取消'
        $cancelButton.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
        $cancelButton.SetBounds(260, 68, 94, 30)

        $prompt.Controls.AddRange(@($hint, $startButton, $cancelButton))
        $prompt.CancelButton = $cancelButton
        return $prompt.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK
    } finally {
        $prompt.Dispose()
    }
}

if (-not (Confirm-RegionSelection)) {
    Write-Result @{ status = 'cancelled' }
    exit 0
}

$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.TopMost = $true
$form.Bounds = $vs
$form.BackColor = [System.Drawing.Color]::Black
$form.Opacity = 0.35
$form.Cursor = [System.Windows.Forms.Cursors]::Cross
$form.KeyPreview = $true

$script:start = $null
$script:cur = $null

$form.Add_MouseDown({ param($sender, $e) $script:start = $e.Location; $script:cur = $e.Location })
$form.Add_MouseMove({ param($sender, $e) if ($script:start) { $script:cur = $e.Location; $form.Invalidate() } })
$form.Add_MouseUp({
    param($sender, $e)
    if ($script:start) {
        $x = [Math]::Min($script:start.X, $e.X)
        $y = [Math]::Min($script:start.Y, $e.Y)
        $w = [Math]::Abs($e.X - $script:start.X)
        $h = [Math]::Abs($e.Y - $script:start.Y)
        if ($w -ge 5 -and $h -ge 5) {
            Write-Result @{ status = 'succeeded'; x = ($vs.X + $x); y = ($vs.Y + $y); width = $w; height = $h }
            $form.Close()
        } else {
            $script:start = $null
            $form.Invalidate()
        }
    }
})
$form.Add_Paint({
    param($sender, $e)
    if ($script:start -and $script:cur) {
        $x = [Math]::Min($script:start.X, $script:cur.X)
        $y = [Math]::Min($script:start.Y, $script:cur.Y)
        $w = [Math]::Abs($script:cur.X - $script:start.X)
        $h = [Math]::Abs($script:cur.Y - $script:start.Y)
        $e.Graphics.DrawRectangle([System.Drawing.Pens]::Lime, $x, $y, $w, $h)
    }
})
$form.Add_KeyDown({
    param($sender, $e)
    if ($e.KeyCode -eq [System.Windows.Forms.Keys]::Escape) {
        Write-Result @{ status = 'cancelled' }
        $form.Close()
    }
})

[void]$form.ShowDialog()
exit 0
'''


def normalize_region(region: Dict[str, Any], bounds: Optional[Dict[str, int]]) -> Dict[str, Any]:
    """区域校验：x/y 可为负（多屏），宽高必须为正且不小于 5px，且落在虚拟屏幕内。"""
    if not isinstance(region, dict):
        raise ApiError(1001, "请求参数非法", "region 必须是对象。")
    try:
        x = int(region.get("x"))
        y = int(region.get("y"))
        w = int(region.get("width"))
        h = int(region.get("height"))
    except (TypeError, ValueError):
        raise ApiError(1001, "请求参数非法", "region 的 x/y/width/height 必须是整数。")
    if w <= 0 or h <= 0:
        raise ApiError(1001, "请求参数非法", "region 的 width/height 必须为正整数。")
    if w < MIN_REGION_SIZE or h < MIN_REGION_SIZE:
        raise ApiError(1001, "请求参数非法", f"区域宽高不得小于 {MIN_REGION_SIZE}px（原生框选下限）。")
    if bounds:
        if (x < bounds["x"] or y < bounds["y"]
                or x + w > bounds["x"] + bounds["width"]
                or y + h > bounds["y"] + bounds["height"]):
            raise ApiError(1001, "请求参数非法",
                           f"区域超出虚拟屏幕范围（{bounds['x']},{bounds['y']} "
                           f"{bounds['width']}x{bounds['height']}）。")
    return {
        "x": x, "y": y, "width": w, "height": h,
        "virtual_screen": bounds,
        "display_id": region.get("displayId") or region.get("display_id"),
        "dpi": region.get("dpi"),
        "selected_at": region.get("selectedAt") or region.get("selected_at") or now_text(),
    }


class ScreenshotAdapter:
    def __init__(self, runtime_dir: Path):
        self.run_dir = runtime_dir / "run"
        self.run_dir.mkdir(parents=True, exist_ok=True)
        self.registry_path = self.run_dir / "runners.json"
        self._capture_ps1 = self.run_dir / "capture_once.ps1"
        self._runner_ps1 = self.run_dir / "capture_runner.ps1"
        self._select_ps1 = self.run_dir / "native_select.ps1"
        self.dxcam = DXCamEngine(runtime_dir)
        self._write_scripts()

    def _write_scripts(self) -> None:
        # PS 5.1 需要 UTF-8 BOM 才能正确读取脚本里的中文路径
        self._capture_ps1.write_text(CAPTURE_PS1.replace("__QUALITY__", str(JPEG_QUALITY)),
                                     encoding="utf-8-sig", newline="\r\n")
        self._runner_ps1.write_text(RUNNER_PS1.replace("__QUALITY__", str(JPEG_QUALITY)),
                                    encoding="utf-8-sig", newline="\r\n")
        self._select_ps1.write_text(NATIVE_SELECT_PS1, encoding="utf-8-sig", newline="\r\n")

    # ---------------- 原生框选 / 目录选择会话 ----------------
    def start_selection(self, kind: str, selection_id: str) -> Dict[str, Any]:
        """在同一交互式桌面唤起原生选择层；结果写入 runtime/run/<id>.result.json。"""
        self.require_interactive()
        result_path = self.run_dir / f"{selection_id}.result.json"
        if result_path.exists():
            result_path.unlink()
        try:
            proc = subprocess.Popen(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass",
                 "-File", str(self._select_ps1), "-ResultPath", str(result_path), "-Kind", kind],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, shell=False,
            )
        except OSError as exc:
            raise ApiError(6005, "控制动作执行失败", "无法启动原生选择会话：" + str(exc))
        return {"pid": proc.pid, "proc": proc, "result_path": result_path}

    def selection_result(self, result_path: Path) -> Optional[Dict[str, Any]]:
        doc = read_json(result_path, None)
        return doc if isinstance(doc, dict) else None

    def cancel_selection(self, proc: Any) -> None:
        try:
            if proc is not None and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
        except (OSError, ValueError):
            pass

    # ---------------- 能力探测 ----------------
    def capability(self) -> Dict[str, Any]:
        interactive = procs.interactive_desktop_available()
        bounds = procs.virtual_screen()
        displays = procs.enumerate_displays()
        dxcam_info = self.dxcam.probe()
        return {
            "interactive_desktop": interactive,
            "virtual_screen": bounds,
            "displays": displays,
            "session_id": procs.current_session_id(),
            "console_session_id": procs.console_session_id(),
            "dxcam": dxcam_info,
            "default_engine": "dxcam" if dxcam_info.get("available") else "gdi",
            "stream_protocol": "mjpeg",
            "checked_at": now_text(),
        }

    def require_interactive(self) -> None:
        if not procs.interactive_desktop_available():
            raise ApiError(6009, "没有可用的交互桌面",
                           "当前进程不在登录用户的交互桌面会话中，无法截图或唤起原生框选；"
                           "请在值班机上直接启动控制面，或改用前端坐标录入。")

    # ---------------- 运行器登记 ----------------
    def _registry(self) -> Dict[str, Any]:
        return read_json(self.registry_path, {}) or {}

    def _save_registry(self, data: Dict[str, Any]) -> None:
        atomic_write_json(self.registry_path, data)

    def runner_record(self, task_id: str) -> Optional[Dict[str, Any]]:
        return self._registry().get(task_id)

    def _paths_for(self, task_id: str) -> Dict[str, Path]:
        return {
            "config": self.run_dir / f"{task_id}.config.json",
            "state": self.run_dir / f"{task_id}.state.json",
            "stop": self.run_dir / f"{task_id}.stop",
        }

    def _write_config(self, task: Dict[str, Any], output_dir: Path) -> Path:
        paths = self._paths_for(task["task_id"])
        region = task["region"]
        cfg = {
            "x": region["x"], "y": region["y"],
            "width": region["width"], "height": region["height"],
            "output_dir": str(output_dir),
            "name": safe_child_name(task.get("name") or task["channel_folder"]),
            "interval_ms": int(task.get("interval_ms") or FIXED_INTERVAL_MS),
            "state_path": str(paths["state"]),
            "stop_path": str(paths["stop"]),
            "started_at": now_text(),
        }
        atomic_write_json(paths["config"], cfg)
        return paths["config"]

    # ---------------- 单次试拍 ----------------
    def capture_once(self, task: Dict[str, Any], output_dir: Path) -> Dict[str, Any]:
        self.require_interactive()
        if self.dxcam.can_capture(task["region"]):
            try:
                return self.dxcam.capture_once(task, output_dir)
            except Exception:  # noqa: BLE001 - DXGI 异常时无感回退 GDI
                pass
        config = self._write_config(task, output_dir)
        try:
            proc = subprocess.run(
                ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                 "-File", str(self._capture_ps1), "-ConfigPath", str(config)],
                capture_output=True, shell=False, timeout=60,
            )
        except subprocess.TimeoutExpired:
            raise ApiError(6008, "作业超时并已回收", "单次截图超过 60 秒未返回，已回收。")
        except OSError as exc:
            raise ApiError(6005, "控制动作执行失败", "无法启动截图进程：" + str(exc))

        text = procs._decode(proc.stdout or b"")
        line = next((ln for ln in text.splitlines() if ln.strip()), "")
        if proc.returncode != 0 or not line.startswith("SAVED:"):
            detail = line[6:] if line.startswith("ERROR:") else (line or f"退出码 {proc.returncode}")
            # 原截图器退出码语义：0 成功 / 1 无匹配或配置错误 / 2 部分或全部失败
            raise ApiError(6005, "控制动作执行失败",
                           f"单次截图失败（退出码 {proc.returncode}）：{redact(detail)}")
        file_path = line[len("SAVED:"):].strip()
        return {
            "file_path": file_path,
            "file_name": Path(file_path).name,
            "captured_at": now_text(),
            "exit_code": proc.returncode,
            "engine": "gdi",
        }

    # ---------------- 常驻运行器 ----------------
    def start_runner(self, task: Dict[str, Any], output_dir: Path) -> Dict[str, Any]:
        self.require_interactive()
        task_id = task["task_id"]
        paths = self._paths_for(task_id)
        if paths["stop"].exists():
            paths["stop"].unlink()
        config = self._write_config(task, output_dir)
        if self.dxcam.can_capture(task["region"]):
            try:
                dx = self.dxcam.start_task(task, output_dir, paths["state"], paths["stop"])
                created = procs.process_creation_time(dx["pid"])
                record = {
                    "task_id": task_id,
                    "pid": dx["pid"],
                    "engine": "dxcam",
                    "display_id": dx["display_id"],
                    "created_at_epoch": created,
                    "started_at": dx["started_at"],
                    "config_path": str(config),
                    "state_path": str(paths["state"]),
                    "stop_path": str(paths["stop"]),
                    "output_dir": str(output_dir),
                }
                registry = self._registry()
                registry[task_id] = record
                self._save_registry(registry)
                return record
            except Exception:  # noqa: BLE001 - DXGI 启动失败时无感降级到 PowerShell GDI
                pass
        try:
            proc = subprocess.Popen(
                ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                 "-File", str(self._runner_ps1), "-ConfigPath", str(config)],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, shell=False,
            )
        except OSError as exc:
            raise ApiError(6005, "控制动作执行失败", "无法启动截图运行器：" + str(exc))

        created = procs.process_creation_time(proc.pid)
        record = {
            "task_id": task_id,
            "pid": proc.pid,
            "engine": "gdi",
            "created_at_epoch": created,
            "started_at": now_text(),
            "config_path": str(config),
            "state_path": str(paths["state"]),
            "stop_path": str(paths["stop"]),
            "output_dir": str(output_dir),
        }
        registry = self._registry()
        registry[task_id] = record
        self._save_registry(registry)
        return record

    def stop_runner(self, task_id: str, timeout_s: float = 12.0) -> Dict[str, Any]:
        """先请求正常停止（写 stop 文件），超时只终止登记的 PID。"""
        record = self.runner_record(task_id)
        paths = self._paths_for(task_id)
        if (record and record.get("engine") == "dxcam") or self.dxcam.has_task(task_id):
            paths["stop"].write_text("stop", encoding="utf-8")
            self.dxcam.stop_task(task_id)
            registry = self._registry()
            registry.pop(task_id, None)
            self._save_registry(registry)
            return {"stopped": True, "engine": "dxcam", "pid": record.get("pid") if record else None}
        if not record:
            paths["stop"].write_text("stop", encoding="utf-8")
            return {"stopped": True, "reason": "no_runner_record"}
        paths["stop"].write_text("stop", encoding="utf-8")
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            if not procs.process_alive(record["pid"]):
                break
            time.sleep(0.3)
        else:
            procs.terminate_process(record["pid"])
        registry = self._registry()
        registry.pop(task_id, None)
        self._save_registry(registry)
        return {"stopped": True, "pid": record["pid"]}

    def runner_state(self, task_id: str) -> Optional[Dict[str, Any]]:
        paths = self._paths_for(task_id)
        return read_json(paths["state"], None)

    def runner_alive(self, task_id: str) -> bool:
        """身份校验：DXcam 校验内存会话与采集线程存活；GDI 校验 PID + 进程创建时间。"""
        record = self.runner_record(task_id)
        if not record:
            return False
        if record.get("engine") == "dxcam":
            return self.dxcam.task_alive(task_id)
        pid = int(record.get("pid") or 0)
        if not procs.process_alive(pid):
            return False
        expected = record.get("created_at_epoch")
        if expected is None:
            return False
        actual = procs.process_creation_time(pid)
        if actual is None:
            return False
        return abs(actual - float(expected)) < 2.0

    def heartbeat_fresh(self, task_id: str, interval_ms: int) -> bool:
        state = self.runner_state(task_id)
        if not state or not state.get("heartbeat_at"):
            return False
        try:
            from datetime import datetime
            beat = datetime.strptime(state["heartbeat_at"], "%Y-%m-%d %H:%M:%S")
        except (ValueError, TypeError):
            return False
        age = (datetime.now() - beat).total_seconds()
        return age <= (interval_ms / 1000.0) * STALE_FACTOR

    def frame_gaps(self, output_dir: Path, limit: int = 12) -> List[float]:
        """按产物文件名里的时间戳算真实帧间隔（秒），用于时间窗质量判定。

        产物命名：<区域名>_<yyyyMMdd>_<HHmmss>_<fff>.jpg
        """
        if not output_dir.is_dir():
            return []
        import re
        pattern = re.compile(r"_(\d{8})_(\d{6})_(\d{3})$")
        stamps: List[float] = []
        for f in sorted(output_dir.glob("*.jpg"))[-limit:]:
            m = pattern.search(f.stem)
            if not m:
                continue
            try:
                base = time.mktime(time.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S"))
            except ValueError:
                continue
            stamps.append(base + int(m.group(3)) / 1000.0)
        return [round(stamps[i] - stamps[i - 1], 3) for i in range(1, len(stamps))]

    def stream_info(self, task_id: str) -> Dict[str, Any]:
        dx = self.dxcam.task_status(task_id)
        if dx is not None:
            return dx
        record = self.runner_record(task_id) or {}
        state = self.runner_state(task_id) or {}
        engine = state.get("engine") or record.get("engine") or ("dxcam" if self.dxcam.available() else "gdi")
        return {
            "engine": engine,
            "active": self.runner_alive(task_id),
            "fps_actual": state.get("fps_actual"),
            "target_fps": state.get("target_fps"),
            "display_id": state.get("display_id") or record.get("display_id"),
            "encoder": self.dxcam.probe().get("encoder") if engine == "dxcam" else "gdi",
        }

    def mjpeg_stream(self, task_id: str, fps: int = DEFAULT_STREAM_FPS,
                     quality: int = DEFAULT_STREAM_QUALITY):
        paths = self._paths_for(task_id)
        return self.dxcam.mjpeg_stream(
            task_id,
            fps=fps,
            quality=quality,
            fallback_state_path=paths["state"],
        )
