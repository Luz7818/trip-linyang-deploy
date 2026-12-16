@echo off
setlocal
cd /d "%~dp0"
set "TRIP_TEST_LAUNCHER=%~f0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$source=[IO.File]::ReadAllText($env:TRIP_TEST_LAUNCHER,[Text.Encoding]::UTF8); & ([scriptblock]::Create([regex]::Split($source,'(?m)^:TRIP_POWERSHELL\r?$')[1]))"
set "TRIP_TEST_EXIT=%errorlevel%"
pause
exit /b %TRIP_TEST_EXIT%
:TRIP_POWERSHELL
$ErrorActionPreference = 'Stop'
$sourceRoot = Split-Path -Parent $env:TRIP_TEST_LAUNCHER
$package = 'D:\TRIP\test\01-视频网电脑-部署包'
$inbox = 'D:\TRIP\screenshot_inbox'
if ($env:TRIP_TEST_PACKAGE) { $package = $env:TRIP_TEST_PACKAGE }
if ($env:TRIP_TEST_INBOX) { $inbox = $env:TRIP_TEST_INBOX }
$inbox = [IO.Path]::GetFullPath($inbox).TrimEnd('\')
$config = Get-Content -LiteralPath (Join-Path $package '截图工具\autoscreenshot_pro_config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$channels = (Get-Content -LiteralPath (Join-Path $package 'camera_channels.json') -Raw -Encoding UTF8 | ConvertFrom-Json).channels
$enabled = @($config.regions | Where-Object enabled)
if ($enabled.Count -ne 4) { throw '截图配置须保留四个已启用且已绑定目录的球机。测试时点击停止截图即可。' }
$targets = @(
    foreach ($region in $enabled) {
        if (-not $region.dir) { throw '球机区域缺少保存目录。' }
        $directory = [IO.Path]::GetFullPath([string]$region.dir).TrimEnd('\')
        if ((Split-Path -Parent $directory) -ine $inbox) { throw "球机目录不在截图收件箱：$directory" }
        $folder = Split-Path -Leaf $directory
        $channel = $channels | Where-Object folder -eq $folder | Select-Object -First 1
        if (-not $channel -or $channel.stake -notmatch '^K(\d+)\+(\d{3})$') { throw "未登记球机桩号：$folder" }
        [pscustomobject]@{ path = $directory; channel = $channel; position = [int]$Matches[1] * 1000 + [int]$Matches[2] }
    }
)
if (@($targets.path | Sort-Object -Unique).Count -ne 4 -or
    @($targets.channel.travel_direction | Sort-Object -Unique).Count -ne 1 -or
    @($targets.channel.camera_side | Sort-Object -Unique).Count -ne 1) {
    throw '请选择四个不同且同方向的球机目录。'
}
$targets = @($targets | Sort-Object position -Descending:($targets[0].channel.travel_direction -eq '杭州方向'))
$incidentIndex = 2
if ($targets[1].channel.stake -eq 'K2105+735') { $incidentIndex = 1 }
$congested = Join-Path $sourceRoot '01_拥堵'
$free = Join-Path $sourceRoot '02_畅通'
$inlet = Join-Path $sourceRoot '03_连续过线'
for ($frame = 1; $frame -le 12; $frame++) {
    $name = 'frame_{0:00}.png' -f $frame
    foreach ($folder in @($congested, $free, $inlet)) {
        if (-not (Test-Path -LiteralPath (Join-Path $folder $name) -PathType Leaf)) {
            throw "少了 $name。请将这个 BAT 放在解压后的 01_拥堵 和 02_畅通 文件夹旁边。"
        }
    }
}

# Keep the new sequence separate from any recently captured or imported images.
$newest = Get-ChildItem -LiteralPath $targets.path -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Extension -in '.png', '.jpg', '.jpeg', '.bmp', '.webp' } |
    Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
$start = [datetime]::UtcNow.AddSeconds(-60)
if ($newest -and $newest.LastWriteTimeUtc -gt $start.AddSeconds(-8)) {
    $delay = [int][Math]::Ceiling(($newest.LastWriteTimeUtc.AddSeconds(68) - [datetime]::UtcNow).TotalSeconds)
    if ($delay -gt 75) { throw '原图时间晚于当前系统时钟，请先核对 Windows 时间。' }
    if ($delay -gt 0) {
        Write-Host "等待 $delay 秒，与刚才的现场截图错开……"
        Start-Sleep -Seconds $delay
    }
    $start = [datetime]::UtcNow.AddSeconds(-60)
}
$prefix = 'TRIPTEST_FLOWV2_' + (Get-Date -Format 'yyyyMMdd_HHmmss') + '_' + [guid]::NewGuid().ToString('N').Substring(0, 6)
for ($i = 0; $i -lt 4; $i++) {
    $directory = $targets[$i].path
    [void][IO.Directory]::CreateDirectory($directory)
    $inputFolder = $free
    $label = '畅通'
    if ($i -eq 0) { $inputFolder = $inlet; $label = '连续过线' }
    if ($i -eq $incidentIndex) { $inputFolder = $congested; $label = '拥堵' }
    for ($frame = 1; $frame -le 12; $frame++) {
        $name = 'frame_{0:00}.png' -f $frame
        $destination = Join-Path $directory ("${prefix}_" + $name)
        $pending = $destination + '.part'
        [IO.File]::Copy((Join-Path $inputFolder $name), $pending)
        [IO.File]::SetLastWriteTimeUtc($pending, $start.AddSeconds(5 * ($frame - 1)))
        [IO.File]::Move($pending, $destination)
    }
    Write-Host "[OK] $($targets[$i].channel.folder) $label 12 张"
}
Write-Host "48 张已投放，批次 $prefix。现在可以运行 2A-立即同步一次.bat。"
