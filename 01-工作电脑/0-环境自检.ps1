#requires -Version 5.1
$ErrorActionPreference = 'Continue'
# 以 UTF-8 把内嵌 Python 源码通过管道送入原生 python.exe，避免 PowerShell 5.1 默认 ASCII 编码损坏中文路径。
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$root = $PSScriptRoot
$failed = 0
$warned = 0

function Pass([string]$msg) { Write-Host ("  [通过] " + $msg) -ForegroundColor Green }
function Warn([string]$msg) { $script:warned++; Write-Host ("  [提示] " + $msg) -ForegroundColor Yellow }
function Fail([string]$msg) { $script:failed++; Write-Host ("  [失败] " + $msg) -ForegroundColor Red }

Write-Host "=============================================================="
Write-Host "  TRIP Windows 10/11 离线便携部署包 · 环境自检"
Write-Host "=============================================================="
Write-Host ("  当前目录: {0}" -f $root)
Write-Host ("  系统架构: {0}" -f $(if ([Environment]::Is64BitOperatingSystem) { '64位 Windows (支持)' } else { '32位 Windows (不兼容内置64位Python)' }))
Write-Host ""

if (-not [Environment]::Is64BitOperatingSystem) {
    Fail "内置 Python 3.13.17 为 64 位 (amd64)，当前系统为 32 位，无法直接运行。"
} else {
    Pass "64 位操作系统检查通过"
}

if ($env:TEMP -and $root.StartsWith($env:TEMP, [StringComparison]::OrdinalIgnoreCase)) {
    Warn "当前似乎在压缩包临时预览目录中运行！请先右键 ZIP 完整解压到本机硬盘（如 D:\TRIP\部署包）。"
}

Write-Host ""
Write-Host "[1/4] 检查内置 Python 与脚本完整性..."
$pyExe = Join-Path $root 'runtime\python\python.exe'
if (-not (Test-Path -LiteralPath $pyExe -PathType Leaf)) {
    Fail "缺少内置 Python: $pyExe"
} else {
    $ver = (& $pyExe --version 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -eq 0) {
        Pass "内置 Python 可运行: $ver"
        $checkCode = @'
import pathlib, sys
root = pathlib.Path(sys.argv[1])
mods = [
    'argparse', 'base64', 'ctypes', 'dataclasses', 'datetime', 'hashlib',
    'http.server', 'json', 'math', 'mimetypes', 'os', 'pathlib', 're',
    'subprocess', 'threading', 'time', 'typing', 'urllib.parse', 'uuid', 'webbrowser'
]
for m in mods:
    __import__(m)
files = [
    root / '工作电脑部署包' / 'group_observations.py',
    root / '工作电脑部署包' / 'traffic_flow_estimator.py',
    root / '工作电脑部署包' / '本地决策看板' / 'dashboard_server.py',
    root / '前端' / 'server' / 'api_server.py',
]
ctrl_dir = root / '前端' / 'server' / 'control'
files.extend(sorted(ctrl_dir.glob('*.py')))
for f in files:
    if not f.is_file():
        raise FileNotFoundError(str(f))
    compile(f.read_text(encoding='utf-8'), str(f), 'exec')
sys.path.insert(0, str(root / '前端' / 'server'))
import control.router
sys.path.insert(0, str(root / '工作电脑部署包'))
import traffic_flow_estimator
print(f'OK:{len(files)}')
'@
        $pyOut = ($checkCode | & $pyExe - $root 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -eq 0 -and $pyOut -like 'OK:*') {
            Pass ("标准库依赖与 {0} 个 Python 脚本语法/导入校验通过" -f $pyOut.Substring(3))
        } else {
            Fail "Python 模块或脚本校验失败: $pyOut"
        }
    } else {
        Fail "内置 Python 启动失败: $ver（如被安全策略拦截，请右键解压后对文件夹解除锁定）"
    }
}

Write-Host ""
Write-Host "[2/4] 检查内置 WinSCP 便携版与会话..."
$wsCom = Join-Path $root 'runtime\winscp\WinSCP.com'
$wsExe = Join-Path $root 'runtime\winscp\WinSCP.exe'
$wsIni = Join-Path $root 'runtime\winscp\WinSCP.ini'
if ((Test-Path -LiteralPath $wsCom -PathType Leaf) -and (Test-Path -LiteralPath $wsExe -PathType Leaf)) {
    Pass "内置 WinSCP 便携版存在: $wsCom"
    if (Test-Path -LiteralPath $wsIni -PathType Leaf) {
        Pass "已检测到便携配置文件: $wsIni"
    } elseif (Test-Path 'HKCU:\Software\Martin Prikryl\WinSCP 2\Sessions') {
        Pass "检测到当前 Windows 账号已有系统 WinSCP 注册表会话"
    } else {
        Warn "尚未保存香橙派同步会话。如需与香橙派同步，请双击根目录【打开-WinSCP配置会话.bat】保存会话。"
    }
} else {
    Fail "缺少内置 WinSCP 文件: runtime\winscp\WinSCP.com 或 WinSCP.exe"
}

Write-Host ""
Write-Host "[3/4] 检查数据根目录 D:\TRIP..."
if (Test-Path -LiteralPath 'D:\TRIP' -PathType Container) {
    Pass "目录 D:\TRIP 已存在"
} else {
    Warn "目录 D:\TRIP 尚未创建（如电脑无 D 盘，需同步调整脚本中的数据目录参数；首次运行安装脚本时会自动创建）。"
}

Write-Host ""
Write-Host "[4/4] 检查 Ollama 与视觉模型（仅运行 ToT 大模型分析器时需要）..."
$ollamaCands = @(
    (Join-Path $root 'runtime\ollama\ollama.exe')
)
$cmdOllama = Get-Command ollama.exe -ErrorAction SilentlyContinue
if ($cmdOllama -and $cmdOllama.Source) { $ollamaCands += $cmdOllama.Source }
if ($env:LOCALAPPDATA) { $ollamaCands += (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe') }
$ollamaExe = $ollamaCands | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
if (-not $ollamaExe) {
    Warn "未检测到 Ollama（因安装包与模型共约数 GB，未内置于本压缩包；仅使用前端/看板/截图/同步可忽略，需 ToT 分析时请见《Windows离线部署说明.md》）。"
} else {
    Pass "已检测到 Ollama: $ollamaExe"
    $models = (& $ollamaExe list 2>&1 | Out-String)
    if ($LASTEXITCODE -eq 0 -and $models -match '(?im)^qwen3\.5:4b-q4_K_M(?:\s|$)') {
        Pass "所需视觉模型 qwen3.5:4b-q4_K_M 已就绪"
    } elseif ($LASTEXITCODE -ne 0) {
        Warn "Ollama 服务当前未启动，或无法读取模型列表。"
    } else {
        Warn "未检测到模型 qwen3.5:4b-q4_K_M，请按《Windows离线部署说明.md》离线导入 models 目录。"
    }
}

Write-Host ""
Write-Host "=============================================================="
if ($failed -eq 0) {
    Write-Host ("  自检完成：核心内置环境正常（0 失败，{0} 项提示）" -f $warned) -ForegroundColor Green
    exit 0
} else {
    Write-Host ("  自检未通过：{0} 项失败，{1} 项提示，请按上方提示处理。" -f $failed, $warned) -ForegroundColor Red
    exit 1
}
