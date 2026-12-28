param(
    [ValidateSet('debris','parking','direction','all')]
    [string]$Scenario = 'debris'
)

$ErrorActionPreference = 'Stop'
$runtime = Join-Path $PSScriptRoot '.runtime'
$python = Join-Path $runtime 'venv\Scripts\python.exe'
$weight = Join-Path $runtime 'yolov8x13.pt'
if (-not (Test-Path -LiteralPath $python) -or -not (Test-Path -LiteralPath $weight)) {
    throw 'Run setup.ps1 first.'
}
$env:YOLO_CONFIG_DIR = Join-Path $runtime 'config'
[IO.Directory]::CreateDirectory($env:YOLO_CONFIG_DIR) | Out-Null
$env:YOLO_AUTOINSTALL = 'false'
$env:PYTHONIOENCODING = 'utf-8'
$output = Join-Path (Join-Path $PSScriptRoot 'runs') ('{0}_{1}' -f $Scenario, (Get-Date -Format 'yyyyMMdd_HHmmss'))
if ($Scenario -in 'debris','all') {
    & $python (Join-Path $PSScriptRoot 'run_rtsp.py') $output $Scenario
} else {
    & $python (Join-Path $PSScriptRoot 'run_m4d.py') $output $Scenario
}
if ($LASTEXITCODE -ne 0) { throw "Demo failed. Check the terminal and $output." }
Write-Host "Results: $output"
