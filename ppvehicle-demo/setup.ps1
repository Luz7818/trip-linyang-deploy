$ErrorActionPreference = 'Stop'
$runtime = Join-Path $PSScriptRoot '.runtime'
$downloads = Join-Path $runtime 'downloads'
$python = Join-Path $runtime 'venv\Scripts\python.exe'
[IO.Directory]::CreateDirectory($downloads) | Out-Null

if (-not (Test-Path -LiteralPath $python)) {
    & py -3.11 -m venv (Join-Path $runtime 'venv')
    if ($LASTEXITCODE -ne 0) { throw 'Install 64-bit Python 3.11 and its py launcher, then retry.' }
}
& $python -m pip install --disable-pip-version-check -r (Join-Path $PSScriptRoot 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }

function Install-Archive($name, $url, $destination, $checksum) {
    $archive = Join-Path $downloads $name
    if (-not (Test-Path -LiteralPath $archive)) {
        $partial = "$archive.part"
        & curl.exe --fail --location --continue-at - --retry 2 --max-time 300 --output $partial $url
        if ($LASTEXITCODE -ne 0) { throw "Download failed for $name. Rerun setup to retry." }
        if ($checksum -and (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $checksum) {
            throw "Checksum mismatch for $name. Remove only $partial and retry."
        }
        Move-Item -LiteralPath $partial -Destination $archive
    }
    $unpacked = [IO.Path]::Combine($runtime, $destination)
    & $python -m zipfile -e $archive $unpacked
    if ($LASTEXITCODE -ne 0) { throw "Cannot extract $name." }
}

Install-Archive 'paddledetection.zip' 'https://codeload.github.com/PaddlePaddle/PaddleDetection/zip/b25522a0f4bde8c80603f3ba5e3472059972e3b5' 'upstream' ''
Install-Archive 'vehicles.zip' 'https://bj.bcebos.com/v1/paddledet/models/pipeline/mot_ppyoloe_l_36e_ppvehicle.zip' 'models' '89253E5A46061D726949983B1B5DB4AA10A7E0117C9629A949B6ED57D0EB17D7'
Install-Archive 'lanes.zip' 'https://bj.bcebos.com/v1/paddledet/models/pipeline/pp_lite_stdc2_bdd100k.zip' 'models' '5D05A9FD084BCB75E2B4750DC41828898EA37643A46E8CBCCAD9BD1B44DB50FF'
Install-Archive 'mediamtx.zip' 'https://github.com/bluenviron/mediamtx/releases/download/v1.23.0/mediamtx_v1.23.0_windows_amd64.zip' 'server' '4BD2A2D5347C9644FAA1479AACFB6BD7D376870F4B27A60DE829AC8D3C5A1534'

Write-Host 'Setup complete. Run .\run.ps1 to start the demo.'
