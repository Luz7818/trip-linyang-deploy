$ErrorActionPreference = 'Stop'
try {
    $analyzer = Join-Path $PSScriptRoot 'tot_analyzer.ps1'
    if (-not (Test-Path -LiteralPath $analyzer -PathType Leaf)) { throw "Missing file: $analyzer" }
    $promptFiles = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter 'ToT*prompt.txt' -File)
    if ($promptFiles.Count -lt 2) { throw 'Two ToT prompt files are required.' }
    $ollama = Get-Command ollama.exe -ErrorAction SilentlyContinue
    if (-not $ollama) { throw 'Ollama is not installed or is not in PATH.' }
    $modelList = (& $ollama.Source list 2>&1 | Out-String)
    if ($LASTEXITCODE -ne 0) { throw 'Could not query Ollama models. Make sure Ollama is running.' }
    if ($modelList -notmatch '(?im)^qwen3\.5:4b-q4_K_M(?:\s|$)') {
        throw 'Required vision model qwen3.5:4b-q4_K_M is missing. Run: ollama pull --insecure qwen3.5:4b-q4_K_M'
    }
    $modelInfo = (& $ollama.Source show 'qwen3.5:4b-q4_K_M' 2>&1 | Out-String)
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect qwen3.5:4b-q4_K_M.' }
    if ($modelInfo -notmatch '(?im)^\s*vision\s*$') {
        throw 'qwen3.5:4b-q4_K_M is present but has no vision capability. Install the official Ollama model instead of a text-only conversion.'
    }
    & schtasks.exe /End /TN 'TRIP_Ollama_Analyzer' 2>$null | Out-Null
    $taskCommand = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $analyzer + '"'
    & schtasks.exe /Create /F /TN 'TRIP_Ollama_Analyzer' /SC ONLOGON /TR $taskCommand
    if ($LASTEXITCODE -ne 0) { throw 'Could not create TRIP_Ollama_Analyzer.' }
    Write-Host '[OK] ToT analyzer logon task created.' -ForegroundColor Green
    $answer = Read-Host 'Start the ToT analyzer now? (Y/N)'
    if ($answer -match '^[Yy]$') {
        & schtasks.exe /Run /TN 'TRIP_Ollama_Analyzer'
        if ($LASTEXITCODE -ne 0) { throw 'Task was installed but could not be started.' }
    }
    exit 0
}
catch {
    Write-Host ('[FAILED] ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
