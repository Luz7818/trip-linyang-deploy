$ErrorActionPreference = 'Stop'
try {
    $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
    $names = @(
        'TRIP-Screenshot.lnk',
        'TRIP-Camera-Router.lnk',
        'TRIP-Local-Dashboard.lnk'
    )
    foreach ($name in $names) {
        $path = Join-Path $startup $name
        if (Test-Path -LiteralPath $path) {
            Remove-Item -LiteralPath $path -Force
            Write-Host "Removed: $path"
        }
    }
    Write-Host '[OK] Image files, decisions and logs were not deleted.' -ForegroundColor Green
    exit 0
}
catch {
    Write-Host ('[FAILED] ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
