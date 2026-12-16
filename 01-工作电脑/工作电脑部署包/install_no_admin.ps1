$ErrorActionPreference = 'Stop'
try {
    $installer = Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1' -File |
        Where-Object { $_.Length -gt 4000 -and (Select-String -LiteralPath $_.FullName -SimpleMatch 'TRIP-同步分析总控.vbs' -Quiet) } |
        Select-Object -First 1
    if (-not $installer) { throw 'The no-admin installer script was not found.' }
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer.FullName
    exit $LASTEXITCODE
} catch {
    Write-Host ('[FAILED] ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
