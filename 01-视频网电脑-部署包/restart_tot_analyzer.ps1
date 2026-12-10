#requires -Version 5.1
param(
    [string]$Pkg = $PSScriptRoot,
    [string]$OutputDir = 'D:\TRIP\yolo_output'
)

$ErrorActionPreference = 'Stop'
$analyzer = Join-Path $Pkg 'tot_analyzer.ps1'
if (-not (Test-Path -LiteralPath $analyzer -PathType Leaf)) {
    Write-Host "[FAILED] Missing: $analyzer" -ForegroundColor Red
    exit 1
}

$normalized = [IO.Path]::GetFullPath($analyzer)
$stopped = 0
try {
    $processes = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
        $_.ProcessId -ne $PID -and
        $_.Name -match '^(powershell|pwsh)\.exe$' -and
        $_.CommandLine -and
        $_.CommandLine.IndexOf('tot_analyzer.ps1', [StringComparison]::OrdinalIgnoreCase) -ge 0
    })
    foreach ($process in $processes) {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
        $stopped++
        Write-Host ("[OK] Stopped old analyzer PID={0}" -f $process.ProcessId) -ForegroundColor Green
    }
} catch {
    Write-Host ("[FAILED] Cannot stop old analyzer: {0}" -f $_.Exception.Message) -ForegroundColor Red
    Write-Host 'Open Task Manager > Details, end the powershell.exe whose command line contains tot_analyzer.ps1, then run this file again.' -ForegroundColor Yellow
    exit 1
}

Start-Sleep -Seconds 2
$restartLogDir = Join-Path $Pkg 'logs'
New-Item -ItemType Directory -Path $restartLogDir -Force | Out-Null
$stdoutLog = Join-Path $restartLogDir 'tot_analyzer_restart_stdout.log'
$stderrLog = Join-Path $restartLogDir 'tot_analyzer_restart_stderr.log'
foreach ($path in @($stdoutLog, $stderrLog)) {
    if (Test-Path -LiteralPath $path) { Clear-Content -LiteralPath $path -ErrorAction SilentlyContinue }
}
$arguments = @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', ('"{0}"' -f $normalized),
    '-OutputDir', ('"{0}"' -f $OutputDir)
)
$child = Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog

# 给PowerShell、System.Drawing和状态JSON留出完整初始化时间；互斥锁冲突也会在此期间显现。
Start-Sleep -Seconds 5

$running = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.ProcessId -ne $PID -and
    $_.CommandLine -and
    $_.CommandLine.IndexOf('tot_analyzer.ps1', [StringComparison]::OrdinalIgnoreCase) -ge 0
})
if ($running.Count -eq 0) {
    Write-Host ("[FAILED] New analyzer exited. PID={0}, ExitCode={1}" -f $child.Id, $(if ($child.HasExited) { $child.ExitCode } else { 'unknown' })) -ForegroundColor Red
    if (Test-Path -LiteralPath $stdoutLog) {
        $stdout = @(Get-Content -LiteralPath $stdoutLog -Encoding UTF8 -ErrorAction SilentlyContinue)
        if ($stdout.Count) {
            Write-Host '----- analyzer stdout -----' -ForegroundColor Yellow
            $stdout | Select-Object -Last 40 | ForEach-Object { Write-Host $_ }
        }
    }
    if (Test-Path -LiteralPath $stderrLog) {
        $stderr = @(Get-Content -LiteralPath $stderrLog -Encoding UTF8 -ErrorAction SilentlyContinue)
        if ($stderr.Count) {
            Write-Host '----- analyzer stderr -----' -ForegroundColor Yellow
            $stderr | Select-Object -Last 40 | ForEach-Object { Write-Host $_ }
        }
    }
    Write-Host ("Diagnostic logs: {0}" -f $restartLogDir) -ForegroundColor Yellow
    exit 1
}

Write-Host ("[OK] ToT analyzer restarted. Old instances stopped: {0}" -f $stopped) -ForegroundColor Green
Write-Host ("[OK] Active analyzer process count: {0}" -f $running.Count) -ForegroundColor Green
Write-Host 'The screenshot tool, synchronization loop and other desktop applications were not restarted.'
exit 0
