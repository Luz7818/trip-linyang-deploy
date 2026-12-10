#requires -Version 5.1
<#
  TRIP 无管理员权限安装（登录启动版）
  ============================================================
  适用场景: 视频网电脑上普通用户没有管理员权限,无法创建计划任务
            (运行 1~4 安装bat 报"拒绝访问")。

  本脚本完全不需要管理员权限,把后台总控挂到【当前用户的登录启动项】:
    TRIP-同步分析总控.vbs  登录后拉起 agent_loop.ps1:
        每1分钟WinSCP同步 + 定期按时间/数量上限清理图片
        + 守护ToT分析器(挂了自动拉起)
  登录启动 = 只要该账号登录着, 功能与计划任务方式完全等价。

  由 0-首次安装-无管理员权限.bat 调用; 也可手工:
    powershell -File 安装-无管理员权限.ps1
  卸载: 双击 卸载-无管理员权限版.bat
#>
param(
    [string]$Pkg = $PSScriptRoot,
    [string]$Root = 'D:\TRIP',
    [string]$StartupDir = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'),
    [switch]$SkipChecks,
    [switch]$NoPrompt
)

$ErrorActionPreference = 'Continue'

# 路径统一为反斜杠(避免正斜杠混入生成的启动项)
$Pkg        = $Pkg        -replace '/', '\'
$Root       = $Root       -replace '/', '\'
$StartupDir = $StartupDir -replace '/', '\'

function OK([string]$m)   { Write-Host ("  [通过] " + $m) -ForegroundColor Green }
function BAD([string]$m)  { Write-Host ("  [失败] " + $m) -ForegroundColor Red }
function HINT([string]$m) { Write-Host ("         → " + $m) -ForegroundColor Yellow }

Write-Host "==================== TRIP 安装(登录启动版·无需管理员) ===================="
Write-Host ("  当前Windows账号: {0}\{1}" -f $env:USERDOMAIN, $env:USERNAME)
Write-Host ("  部署包: {0}" -f $Pkg)
Write-Host ("  登录启动项目录: {0}" -f $StartupDir)
Write-Host ""

# ---------- 1. 目录 ----------
$dirsOk = $true
foreach ($d in @(
    (Join-Path $Root 'output'),
    (Join-Path $Root 'output_inbox'),
    (Join-Path $Root 'screenshot'),
    (Join-Path $Root 'screenshot_inbox'),
    (Join-Path $Root 'camera_review'),
    (Join-Path $Root 'yolo_output'),
    (Join-Path $Pkg 'logs'))) {
    try {
        New-Item -ItemType Directory -Path $d -Force -ErrorAction Stop | Out-Null
        OK "目录就绪: $d"
    } catch {
        BAD ("目录不可创建: {0} ({1})" -f $d, $_.Exception.Message)
        HINT "请运行 诊断-拒绝访问.bat 定位;或请IT创建并开放写权限"
        $dirsOk = $false
    }
}
if (-not $dirsOk) { exit 1 }

# ---------- 2. 必要文件 ----------
$need = @('agent_loop.ps1', 'tot_analyzer.ps1', 'group_observations.py', 'traffic_flow_estimator.py', 'cleanup_24h.ps1', 'winscp_sync.txt', 'ToT候选prompt.txt', 'ToT修订prompt.txt')
$miss = @($need | Where-Object { -not (Test-Path -LiteralPath (Join-Path $Pkg $_)) })
if ($miss.Count -gt 0) {
    BAD ("缺少文件: {0}" -f ($miss -join ', '))
    HINT "请确认部署包完整拷贝到本机硬盘后重试"
    exit 1
}
OK "部署包文件完整"

# ---------- 3. WinSCP 依赖与会话预检 ----------
if (-not (Test-Path -LiteralPath (Join-Path $StartupDir ''))) {
    New-Item -ItemType Directory -Path $StartupDir -Force | Out-Null
}

if (-not $SkipChecks) {
    Write-Host ""
    Write-Host "  [预检] WinSCP 会话与连通性:"
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Pkg 'winscp_preflight.ps1') -Pkg $Pkg
    $pf = $LASTEXITCODE
    Write-Host ""
    if ($pf -ne 0) {
        Write-Host "  [警告] WinSCP 预检未通过(不影响安装,但同步会一直失败)" -ForegroundColor Yellow
        HINT "建议先双击 检查-WinSCP会话.bat 修好(它会告诉你怎么改)"
        if (-not $NoPrompt) {
            $go = Read-Host "  仍要继续安装吗? (Y/N)"
            if ($go -notmatch '^[Yy]') { Write-Host "已取消"; exit 1 }
        }
    } else {
        OK "WinSCP 预检通过"
    }
}

# ---------- 4. 生成登录启动项(VBS写为GBK,中文路径正常) ----------
function Write-VbsFile([string]$Path, [string]$Body) {
    $enc = [System.Text.Encoding]::GetEncoding(936)
    [System.IO.File]::WriteAllText($Path, $Body, $enc)
}

$vbsAgent = Join-Path $StartupDir 'TRIP-同步分析总控.vbs'
Write-VbsFile $vbsAgent @"
' TRIP 同步/清理/守护 总控 登录自启 - 由 安装-无管理员权限.ps1 生成,勿手改
Set sh = CreateObject("WScript.Shell")
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""$Pkg\agent_loop.ps1""", 0, False
"@
OK "已创建登录启动项: TRIP-同步分析总控.vbs"

# ---------- 5. 立即启动 ----------
Write-Host ""
$startNow = 'Y'
if (-not $NoPrompt) { $startNow = Read-Host "  现在立即启动(不用等下次登录)? (Y/N)" }
if ($startNow -match '^[Yy]') {
    & wscript.exe $vbsAgent
    Start-Sleep -Seconds 2
    OK "已启动同步与分析总控"
}

Write-Host ""
Write-Host "==================== 安装完成 ===================="
Write-Host "  三球机截图器: 另双击 1-安装-截图自启.bat，分别框选上中下游三个球机画面"
Write-Host "  人工事故图: 请直接放入 $Root\screenshot_inbox\桩号_球机所在侧_监控方向"
Write-Host "  日志: $Pkg\logs\agent_YYYYMMDD.log、analyzer_YYYYMMDD.log"
Write-Host "  卸载: 双击 卸载-无管理员权限版.bat"
HINT "部署包位置不要移动,移动后需在新位置重新运行本安装"
exit 0
