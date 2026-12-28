$ErrorActionPreference = 'Stop'
$runtime = Join-Path $PSScriptRoot '.runtime'
$downloads = Join-Path $runtime 'downloads'
$python = Join-Path $runtime 'venv\Scripts\python.exe'
$sourceCommit = '49cca653cee99ed4c65b7612223c80a57e55622a'
[IO.Directory]::CreateDirectory($downloads) | Out-Null

if (-not (Test-Path -LiteralPath $python)) {
    & py -3.11 -m venv (Join-Path $runtime 'venv')
    if ($LASTEXITCODE -ne 0) { throw 'Install 64-bit Python 3.11 with its py launcher, then retry.' }
}
& $python -m pip install --disable-pip-version-check --index-url https://download.pytorch.org/whl/cpu 'torch==2.6.0' 'torchvision==0.21.0'
if ($LASTEXITCODE -ne 0) { throw 'PyTorch CPU installation failed.' }
& $python -m pip install --disable-pip-version-check -r (Join-Path $PSScriptRoot 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }

function Get-DemoFile($destination, $url, $checksum) {
    if (Test-Path -LiteralPath $destination) {
        if ($checksum -and (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -ne $checksum) {
            throw "Checksum mismatch for $destination."
        }
        return
    }
    $partial = "$destination.part"
    & curl.exe --fail --location --continue-at - --retry 2 --max-time 300 --output $partial $url
    if ($LASTEXITCODE -ne 0) { throw "Download failed for $destination. Rerun setup to retry." }
    if ($checksum -and (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $checksum) {
        throw "Checksum mismatch. Remove only $partial and retry."
    }
    Move-Item -LiteralPath $partial -Destination $destination
}

function Install-DemoZip($name, $url, $destination, $checksum) {
    $archive = Join-Path $downloads $name
    Get-DemoFile $archive $url $checksum
    & $python -m zipfile -e $archive (Join-Path $runtime $destination)
    if ($LASTEXITCODE -ne 0) { throw "Cannot extract $name." }
}

Install-DemoZip 'm4d-source.zip' "https://codeload.github.com/M4D-AI/Highway-Incident-Detection/zip/$sourceCommit" 'upstream' ''
Install-DemoZip 'mediamtx.zip' 'https://github.com/bluenviron/mediamtx/releases/download/v1.23.0/mediamtx_v1.23.0_windows_amd64.zip' 'server' '4BD2A2D5347C9644FAA1479AACFB6BD7D376870F4B27A60DE829AC8D3C5A1534'
Get-DemoFile (Join-Path $runtime 'yolov8x13.pt') "https://media.githubusercontent.com/media/M4D-AI/Highway-Incident-Detection/$sourceCommit/yolov8x13.pt" 'C8EE0AB641847EE25F4159EC537740978DA200B7CDA9039EEA0C3C38E95FF308'
Write-Host 'Setup complete. Run .\run.ps1 to start the demo.'
