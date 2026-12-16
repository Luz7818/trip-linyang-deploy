#requires -Version 5.1
<#
  TRIP 同步/清理/守护 总控（登录启动版 · 无需管理员）
  ============================================================
  常驻循环，一台机器上统一完成：
    ① 每 1 分钟：WinSCP 同步（推原图 + 拉回YOLO与SUMO结果 + 上传ToT候选/修订）
    ② 每 10 分钟：按时间和数量上限清理图片（执行 cleanup_24h.ps1）
    ③ 守护ToT分析器：三或四台同向球机各12帧观测 -> 拥堵判断 -> 候选/修订决策
    ④ 截图器由“1-安装-截图自启.bat”单独登录自启，每个区域直接保存到桩号目录
  日志: 部署包\logs\agent_YYYYMMDD.log
  由登录启动项 TRIP-同步分析总控.vbs 调用；重复启动会自动退出(互斥锁)。

  手工用法:
    powershell -File agent_loop.ps1                  # 正常常驻
    powershell -File agent_loop.ps1 -Once            # 只跑一轮(联调)
    powershell -File agent_loop.ps1 -Once -DryRun    # 只打日志不执行(联调)
#>
param(
    [string]$Pkg = $PSScriptRoot,
    [string]$Root = 'D:\TRIP',
    [int]$SyncIntervalMin = 1,
    [int]$CleanupIntervalMin = 10,
    [int]$LoopSec = 60,
    [int]$SyncTimeoutSec = 600,
    [switch]$DryRun,
    [switch]$Once,
    [switch]$NoSupervise
)

$ErrorActionPreference = 'Continue'
$LogDir = Join-Path $Pkg 'logs'
if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }

function Write-Log([string]$Msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Msg
    Write-Host $line
    try {
        Add-Content -LiteralPath (Join-Path $LogDir ('agent_{0}.log' -f (Get-Date -Format 'yyyyMMdd'))) `
            -Value $line -Encoding UTF8
    } catch { }
}

# 单实例互斥: 登录重复触发/手工误启时不会跑出两个总控
$mutex = New-Object System.Threading.Mutex($false, 'Local\TRIP_Agent')
if (-not $mutex.WaitOne(0)) { Write-Log '已有总控实例在运行,本实例退出'; exit 0 }

function Find-WinScp {
    foreach ($c in @(
            (Join-Path $env:LOCALAPPDATA 'Programs\WinSCP\WinSCP.com'),
            'C:\Program Files (x86)\WinSCP\WinSCP.com',
            'C:\Program Files\WinSCP\WinSCP.com')) {
        if (Test-Path -LiteralPath $c) { return $c }
    }
    return $null
}

function Test-Proc([string]$pattern) {
    try {
        return @(Get-CimInstance Win32_Process -ErrorAction Stop |
            Where-Object { $_.CommandLine -and $_.CommandLine -like "*$pattern*" }).Count -gt 0
    } catch { return $false }
}

function Invoke-Sync {
    if ($DryRun) { Write-Log '[DryRun] 将执行WinSCP同步'; return }
    $syncScript = Join-Path $Pkg 'sync_once.ps1'
    if (-not (Test-Path -LiteralPath $syncScript -PathType Leaf)) { Write-Log '同步跳过: 找不到sync_once.ps1'; return }
    $t0 = Get-Date
    try {
        $p = Start-Process -FilePath 'powershell.exe' `
            -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$syncScript`"") `
            -WindowStyle Hidden -PassThru
        if (-not $p.WaitForExit($SyncTimeoutSec * 1000)) {
            try { $p.Kill() } catch { }
            Write-Log ("同步超时(超过{0}秒),已终止,下轮重试" -f $SyncTimeoutSec)
            return
        }
        $sec = [int](New-TimeSpan -Start $t0 -End (Get-Date)).TotalSeconds
        if ($p.ExitCode -eq 0) { Write-Log "同步完成(耗时${sec}秒)" }
        else { Write-Log ("同步失败: WinSCP退出码 {0}(详情见 logs\winscp_sync.log),下轮重试" -f $p.ExitCode) }
    } catch { Write-Log "同步异常: $($_.Exception.Message)" }
}

function Invoke-Cleanup {
    if ($DryRun) { Write-Log '[DryRun] 将执行图片清理(cleanup_24h.ps1)'; return }
    $cd = Join-Path $Pkg 'cleanup_24h.ps1'
    if (-not (Test-Path -LiteralPath $cd)) { Write-Log "清理跳过: 找不到 $cd"; return }
    try {
        $p = Start-Process -FilePath 'powershell.exe' `
            -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$cd`"") `
            -WindowStyle Hidden -PassThru
        $p.WaitForExit(300000) | Out-Null
        Write-Log ("每日清理完成(退出码 {0})" -f $p.ExitCode)
    } catch { Write-Log "清理异常: $($_.Exception.Message)" }
}

function Start-Analyzer {
    if ($DryRun) { Write-Log '[DryRun] 将启动分析器'; return }
    $a = Join-Path $Pkg 'tot_analyzer.ps1'
    if (-not (Test-Path -LiteralPath $a)) { Write-Log '分析器脚本缺失,跳过'; return }
    try {
        Start-Process -FilePath 'powershell.exe' `
            -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$a`"") `
            -WindowStyle Hidden | Out-Null
        Write-Log '已拉起拥堵ToT分析器(隐藏后台)'
    } catch { Write-Log "拉起分析器失败: $($_.Exception.Message)" }
}

function Start-Screenshot {
    if ($DryRun) { Write-Log '[DryRun] 将启动截图器'; return }
    $b = Join-Path $Pkg '截图工具\多开截图器.bat'
    if (-not (Test-Path -LiteralPath $b)) { Write-Log '截图器启动器缺失,跳过'; return }
    try {
        Start-Process -FilePath $b -WindowStyle Hidden | Out-Null
        Write-Log '已拉起截图器(托盘运行,请勿关闭)'
    } catch { Write-Log "拉起截图器失败: $($_.Exception.Message)" }
}

function Invoke-Supervise {
    if ($NoSupervise) { return }
    if (-not (Test-Proc 'tot_analyzer.ps1')) {
        Write-Log '发现分析器未运行'
        Start-Analyzer
    }
}

$lastSync = (Get-Date).AddMinutes(-$SyncIntervalMin)   # 启动后立即同步一次
$lastCleanup = (Get-Date).AddMinutes(-$CleanupIntervalMin)
$nextHeartbeat = (Get-Date).AddMinutes(30)

Write-Log ("总控启动: Pkg={0} Root={1} 同步间隔={2}分钟 Loop={3}秒 DryRun={4} Once={5}" -f `
    $Pkg, $Root, $SyncIntervalMin, $LoopSec, $DryRun, $Once)

try {
    while ($true) {
        try {
            $now = Get-Date
            if (($now - $lastCleanup).TotalMinutes -ge $CleanupIntervalMin) {
                Invoke-Cleanup
                $lastCleanup = $now
            }
            if (($now - $lastSync).TotalMinutes -ge $SyncIntervalMin) {
                Invoke-Sync
                $lastSync = Get-Date
            }
            Invoke-Supervise
            if ((Get-Date) -ge $nextHeartbeat) {
                Write-Log '心跳: 总控运行中'
                $nextHeartbeat = (Get-Date).AddMinutes(30)
            }
        } catch { Write-Log "总控循环异常: $($_.Exception.Message)" }
        if ($Once) { break }
        Start-Sleep -Seconds $LoopSec
    }
} finally {
    $mutex.ReleaseMutex()
}
if ($Once) { Write-Log '单轮模式结束' }
exit 0
