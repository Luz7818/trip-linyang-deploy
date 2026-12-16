$ErrorActionPreference = 'Stop'

try {
    $tripRoot = 'D:\TRIP'
    foreach ($folderName in @('screenshot_inbox', 'yolo_output')) {
        $folderPath = Join-Path $tripRoot $folderName
        New-Item -ItemType Directory -Path $folderPath -Force | Out-Null
    }
    $channelConfig = Join-Path $PSScriptRoot 'camera_channels.json'
    if (-not (Test-Path -LiteralPath $channelConfig -PathType Leaf)) {
        throw "Missing camera channel registry: $channelConfig"
    }
    $channels = @((Get-Content -LiteralPath $channelConfig -Raw -Encoding UTF8 | ConvertFrom-Json).channels)
    if ($channels.Count -eq 0) { throw 'The camera channel registry is empty.' }
    foreach ($channel in $channels) {
        $folder = [string]$channel.folder
        if ([string]::IsNullOrWhiteSpace($folder)) { throw 'A camera channel is missing folder.' }
        New-Item -ItemType Directory -Path (Join-Path 'D:\TRIP\screenshot_inbox' $folder) -Force | Out-Null
    }

    $screenshotTool = Get-ChildItem -LiteralPath $PSScriptRoot -Filter 'AutoScreenshotPro.ps1' -File -Recurse |
        Select-Object -First 1
    if (-not $screenshotTool) {
        throw "AutoScreenshotPro.ps1 was not found under $PSScriptRoot"
    }

    $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
    New-Item -ItemType Directory -Path $startup -Force | Out-Null
    $shell = New-Object -ComObject WScript.Shell
    $wscript = Join-Path $env:WINDIR 'System32\wscript.exe'

    $screenshotVbs = Join-Path $screenshotTool.DirectoryName 'run_screenshot.vbs'
    if (-not (Test-Path -LiteralPath $screenshotVbs -PathType Leaf)) {
        throw "Missing file: $screenshotVbs"
    }

    $screenshotShortcut = $shell.CreateShortcut((Join-Path $startup 'TRIP-Screenshot.lnk'))
    $screenshotShortcut.TargetPath = $wscript
    $screenshotShortcut.Arguments = '"' + $screenshotVbs + '"'
    $screenshotShortcut.WorkingDirectory = $screenshotTool.DirectoryName
    $screenshotShortcut.Save()

    Remove-Item -LiteralPath (Join-Path $startup 'TRIP-Camera-Router.lnk') -Force -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'agent_loop\.ps1' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'camera_router\.py' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'AutoScreenshotPro\.ps1' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    $agentLoop = Join-Path $PSScriptRoot 'agent_loop.ps1'
    if (Test-Path -LiteralPath $agentLoop -PathType Leaf) {
        Start-Process -FilePath 'powershell.exe' -ArgumentList @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
            '-File', ('"' + $agentLoop + '"')
        ) -WindowStyle Hidden
    }
    Start-Process -FilePath 'powershell.exe' -ArgumentList @(
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-STA',
        '-File', ('"' + $screenshotTool.FullName + '"')
    )

    Write-Host '[OK] Screenshot startup shortcut was created.' -ForegroundColor Green
    Write-Host '[OK] Ollama stake router was disabled.' -ForegroundColor Green
    Write-Host '[OK] Screenshot configuration window was opened.' -ForegroundColor Green
    Write-Host ('[OK] Created {0} direction-specific camera folders.' -f $channels.Count) -ForegroundColor Green
    Write-Host 'Select three or four regions and assign each row to its D:\TRIP\screenshot_inbox\桩号_球机所在侧_监控方向 folder. Capture interval is fixed at 5 seconds.'
    exit 0
}
catch {
    Write-Host ('[FAILED] ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
