$ErrorActionPreference = 'Stop'
try {
    $script = Join-Path $PSScriptRoot 'cleanup_24h.ps1'
    $config = Join-Path $PSScriptRoot 'cleanup_config.json'
    if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { throw "Missing file: $script" }
    if (-not (Test-Path -LiteralPath $config -PathType Leaf)) { throw "Missing file: $config" }
    $taskCommand = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $script + '"'
    & schtasks.exe /Create /F /TN 'TRIP_Cleanup_Daily' /SC MINUTE /MO 10 /TR $taskCommand
    if ($LASTEXITCODE -ne 0) { throw 'Could not create TRIP_Cleanup_Daily.' }
    Write-Host '[OK] Image cleanup task created (runs every 10 minutes).' -ForegroundColor Green
    $answer = Read-Host 'Run cleanup once now? (Y/N)'
    if ($answer -match '^[Yy]$') {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    exit 0
}
catch {
    Write-Host ('[FAILED] ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
