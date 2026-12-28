$ErrorActionPreference = 'Stop'
$runtime = Join-Path $PSScriptRoot '.runtime'
$python = Join-Path $runtime 'venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python) -or -not (Test-Path -LiteralPath (Join-Path $runtime 'server\mediamtx.exe'))) {
    throw 'Run setup.ps1 first.'
}
$env:MPLCONFIGDIR = Join-Path $runtime 'matplotlib_config'
$run = Join-Path (Join-Path $PSScriptRoot 'runs') ('demo_' + (Get-Date -Format 'yyyyMMdd_HHmmss'))
& $python (Join-Path $PSScriptRoot 'run_loopback.py') $run 3
if ($LASTEXITCODE -ne 0) { throw "PP-Vehicle run failed. See $run\official.log." }
& $python (Join-Path $PSScriptRoot 'summarize_run.py') $run
if ($LASTEXITCODE -ne 0) { throw "No valid event summary. See $run\official.log." }
Invoke-Item -LiteralPath (Join-Path $run 'synthetic_t00_rtsp.mp4')
