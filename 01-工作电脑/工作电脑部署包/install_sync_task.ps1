param([switch]$RunNow)
$ErrorActionPreference = 'Stop'

try {
    $syncVbs = Join-Path $PSScriptRoot 'run_sync.vbs'
    $preflight = Join-Path $PSScriptRoot 'winscp_preflight.ps1'
    $syncOnce = Join-Path $PSScriptRoot 'sync_once.ps1'
    foreach ($required in @($syncVbs, $preflight, $syncOnce, (Join-Path $PSScriptRoot 'winscp_sync.txt'))) {
        if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Missing file: $required" }
    }
    Write-Host '[1/3] Checking the saved WinSCP session...'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $preflight
    if ($LASTEXITCODE -ne 0) { throw 'WinSCP preflight failed. Run the WinSCP session checker first.' }
    $doRun = $RunNow
    if ($RunNow) {
        Write-Host '[2/3] Running the first sync now...'
    } else {
        $answer = Read-Host '[2/3] Run one sync now? (Y/N)'
        $doRun = $answer -match '^[Yy]$'
    }
    if ($doRun) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $syncOnce
        if ($LASTEXITCODE -ne 0) { throw "The immediate sync failed with exit code $LASTEXITCODE. See logs\winscp_sync.log." }
    }

    Write-Host '[3/3] Creating the one-minute sync task...'
    $taskCommand = 'wscript.exe "' + $syncVbs + '"'
    & schtasks.exe /Create /F /TN 'TRIP_Sync_5min' /SC MINUTE /MO 1 /TR $taskCommand
    if ($LASTEXITCODE -ne 0) {
        Write-Host '[WARN] Windows denied the scheduled task. Installing current-user startup fallback.' -ForegroundColor Yellow
        $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
        New-Item -ItemType Directory -Path $startup -Force | Out-Null
        $fallback = Join-Path $startup 'TRIP-Sync-Agent.vbs'
        $agent = Join-Path $PSScriptRoot 'agent_loop.ps1'
        $body = @"
Set sh = CreateObject("WScript.Shell")
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""$agent""", 0, False
"@
        [System.IO.File]::WriteAllText($fallback, $body, [System.Text.Encoding]::GetEncoding(936))
        Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + $fallback + '"') -WindowStyle Hidden
        Write-Host "[OK] Startup fallback installed and started: $fallback" -ForegroundColor Green
    }
    exit 0
}
catch {
    Write-Host ('[FAILED] ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
