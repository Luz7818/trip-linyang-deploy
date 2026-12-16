@echo off
setlocal
set "TRIP_REPORT_LAUNCHER=%~f0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$src=[IO.File]::ReadAllText($env:TRIP_REPORT_LAUNCHER,[Text.Encoding]::UTF8); & ([scriptblock]::Create([regex]::Split($src,'(?m)^:TRIP_REPORT_PS\r?$')[1]))"
set "TRIP_REPORT_EXIT=%errorlevel%"
pause
exit /b %TRIP_REPORT_EXIT%
:TRIP_REPORT_PS
$ErrorActionPreference = 'Stop'
$package = 'D:\TRIP\test\01-视频网电脑-部署包'
$data = 'D:\TRIP'
if ($env:TRIP_REPORT_PACKAGE) { $package = $env:TRIP_REPORT_PACKAGE }
if ($env:TRIP_REPORT_DATA) { $data = $env:TRIP_REPORT_DATA }
$report = Join-Path (Split-Path -Parent $env:TRIP_REPORT_LAUNCHER) ('TRIP_PC_' + (Get-Date -Format 'yyyyMMdd_HHmmssfff') + '.txt')
$writer = New-Object IO.StreamWriter($report, $false, (New-Object Text.UTF8Encoding($true)))

function Write-Report([string]$Text) {
    $safe = $Text -replace '(?i)\b(?:https?|s?ftp|scp)://[^\s"<>]+', '[URL]' `
                  -replace '\b(?:\d{1,3}\.){3}\d{1,3}\b', '[IP]' `
                  -replace '(?i)\b(?:password|passwd|token|secret|authorization|hostkey)\s*[:=]\s*.*$', '[凭据字段已省略]'
    if ($safe.Length -gt 480) { $safe = $safe.Substring(0,480) + ' …' }
    $writer.WriteLine($safe)
}
function Read-JsonFile([string]$Path) {
    try { Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json -ErrorAction Stop }
    catch { Write-Report "JSON 无法读取: $([IO.Path]::GetFileName($Path))"; return $null }
}
function Get-TestBatch([string]$Name) {
    if ($Name -match '^(TRIPTEST_(?:FLOWV[12]_)?\d{8}_\d{6}_[a-fA-F0-9]+)_frame_') { return $Matches[1] }
}
function Format-Time($Epoch) {
    if ($null -eq $Epoch -or [double]$Epoch -le 0) { return '-' }
    return [DateTimeOffset]::FromUnixTimeMilliseconds([long]([double]$Epoch * 1000)).ToString('yyyy-MM-dd HH:mm:ss.fff zzz')
}

try {
    Write-Report "TRIP 工作电脑诊断 | $((Get-Date).ToString('yyyy-MM-dd HH:mm:ss zzz'))"
    $analyzer = Join-Path $package 'tot_analyzer.ps1'
    if (Test-Path -LiteralPath $analyzer -PathType Leaf) {
        Write-Report "分析器文件修改: $((Get-Item -LiteralPath $analyzer).LastWriteTime.ToString('o'))"
        Write-Report "分析器 SHA256: $((Get-FileHash -LiteralPath $analyzer).Hash)"
    } else { Write-Report "未找到部署包路径: $package" }
    try {
        $procs = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" -ErrorAction Stop)
        Write-Report "分析器进程数: $(@($procs | Where-Object { $_.CommandLine -match '-File\s+.*tot_analyzer\.ps1' }).Count)"
    } catch { Write-Report '未能读取进程列表。' }
    $capture = Join-Path $package '截图工具\autoscreenshot_pro_config.json'
    if (Test-Path -LiteralPath $capture) {
        $enabled = (Read-JsonFile $capture).regions | Where-Object enabled
        Write-Report ('启用通道: ' + (@($enabled | ForEach-Object { [IO.Path]::GetFileName(([string]$_.dir).TrimEnd('\','/')) }) -join ' | '))
    }
    $raw = @(Get-ChildItem -LiteralPath (Join-Path $data 'screenshot_inbox') -Recurse -File -Filter 'TRIPTEST_*' -ErrorAction SilentlyContinue)
    $result = @(Get-ChildItem -LiteralPath (Join-Path $data 'yolo_output') -Recurse -File -Filter '*.json' -ErrorAction SilentlyContinue)
    $tests = @($raw) + @($result | Where-Object { $_.Name -like 'TRIPTEST_*' })
    $batches = @($tests | ForEach-Object { Get-TestBatch $_.Name } | Sort-Object -Unique |
        Sort-Object { $_ -replace '^TRIPTEST_(?:FLOWV[12]_)?','' } -Descending | Select-Object -First 3)
    Write-Report '=== 最近测试批次：工作电脑原图与传回的 YOLO 结果 ==='
    if ($batches.Count -eq 0) { Write-Report '未找到带 TRIPTEST 前缀的原图或观测。' }
    foreach ($batch in $batches) {
        Write-Report $batch
        $rawSet = @($raw | Where-Object { (Get-TestBatch $_.Name) -eq $batch -and $_.Extension -in '.png','.jpg','.jpeg' })
        $obsSet = @($result | Where-Object { (Get-TestBatch $_.Name) -eq $batch -and $_.Name.EndsWith('_交通状态.json') })
        foreach ($group in ($rawSet | Group-Object DirectoryName)) {
            $files = @($group.Group | Sort-Object Name)
            Write-Report "原图 $([IO.Path]::GetFileName($group.Name)): $($files.Count) 张"
            foreach ($file in $files) { Write-Report "  $($file.LastWriteTime.ToString('HH:mm:ss.fff')) $($file.Length) $($file.Name)" }
        }
        foreach ($group in ($obsSet | Group-Object DirectoryName)) {
            Write-Report "YOLO $([IO.Path]::GetFileName($group.Name)): $($group.Count) 份"
            foreach ($file in ($group.Group | Sort-Object Name)) {
                $doc = Read-JsonFile $file.FullName
                $stamps = @($doc.frame_metrics | ForEach-Object { Format-Time $_.captured_at_epoch }) -join ' / '
                Write-Report "  $($file.Name) id=$($doc.camera.camera_id) 帧时间=$stamps"
            }
        }
    }
    Write-Report '=== 最近合并事件与阶段文件 ==='
    foreach ($file in ($result | Where-Object { $_.Name -like 'group_*_交通状态.json' } |
        Sort-Object LastWriteTime -Descending | Select-Object -First 12)) {
        $doc = Read-JsonFile $file.FullName
        if (-not $doc) { continue }
        $peers = $result | Where-Object { $_.DirectoryName -eq $file.DirectoryName -and $_.Name.StartsWith([string]$doc.case_id + '_') }
        Write-Report "$($doc.case_id) $($doc.generated_at) 球机=$($doc.camera.camera_id) 点位数=$(@($doc.spatial_observations).Count) 流量=$($doc.flow_prediction.status) 跨线=$($doc.flow_prediction.crossings) 原因=$($doc.flow_prediction.reason)"
        foreach ($site in $doc.spatial_observations) {
            $last = @($site.source_images | Sort-Object sequence | Select-Object -Last 1)
            $exists = $false
            if ($last.Count -and $site.camera_folder) {
                $exists = Test-Path -LiteralPath (Join-Path (Join-Path (Join-Path $data 'screenshot_inbox') $site.camera_folder) $last[0].file_name) -PathType Leaf
            }
            Write-Report "  $($site.role) $($site.camera_folder) 帧数=$(@($site.frame_metrics).Count) 最新原图=$exists $($last.file_name)"
        }
        Write-Report ('  文件: ' + (@($peers | ForEach-Object Name) -join ' | '))
    }
    Write-Report '=== 工作电脑分析、总控、清理日志 ==='
    $logs = Join-Path $package 'logs'
    foreach ($filter in @('tot_*.log','agent_*.log','cleanup_*.log','tot_analyzer_restart_*.log')) {
        foreach ($log in (Get-ChildItem -LiteralPath $logs -Filter $filter -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending | Select-Object -First 2)) {
            Write-Report "--- $($log.Name) ---"
            Get-Content -LiteralPath $log.FullName -Tail 280 -Encoding UTF8 |
                Where-Object { $_ -match '^\[\d{4}-|^\[(?:FAILED|OK|INFO)\]|Error|Exception' } |
                Select-Object -Last 150 | ForEach-Object { Write-Report $_ }
        }
    }
    $syncLog = Join-Path $logs 'winscp_sync.log'
    Write-Report '=== WinSCP 最近转输结果和报错 ==='
    if (Test-Path -LiteralPath $syncLog) {
        Get-Content -LiteralPath $syncLog -Tail 24000 -Encoding UTF8 |
            Where-Object { $_ -match '(?i)Script: (?:Exit code:|Error|Failed|Cannot|Can.t|No such|Permission|Connecting)|Error code:|Access denied|Permission denied|No such file|Lost connection|Network error|Copying finished|Transfer done:.*TRIPTEST_' } |
            Select-Object -Last 170 | ForEach-Object { Write-Report $_ }
    } else { Write-Report '未找到 winscp_sync.log。' }
} finally { $writer.Dispose() }
Write-Host "报告已生成: $report"
