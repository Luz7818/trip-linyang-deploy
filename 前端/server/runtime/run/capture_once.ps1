<#
  TRIP 控制面截图适配器 · 单次截图（由 server/control/screenshot.py 生成，勿手改）
#>
param([string]$ConfigPath)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

Add-Type -Namespace Native -Name Ux -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
try { [void][Native.Ux]::SetProcessDPIAware() } catch { }

Add-Type -AssemblyName System.Drawing

function Invoke-Capture {
    param([int]$X, [int]$Y, [int]$W, [int]$H, [string]$Dir, [string]$Name)
    if (-not (Test-Path -LiteralPath $Dir)) { New-Item -ItemType Directory -Path $Dir -Force | Out-Null }
    $bmp = New-Object System.Drawing.Bitmap($W, $H)
    try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
        } finally { $g.Dispose() }
        $file = Join-Path $Dir ('{0}_{1}.jpg' -f $Name, (Get-Date -Format 'yyyyMMdd_HHmmss_fff'))
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
            Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        if (-not $codec) { throw 'JPEG encoder unavailable' }
        $parameters = New-Object System.Drawing.Imaging.EncoderParameters(1)
        try {
            $parameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
                [System.Drawing.Imaging.Encoder]::Quality, [long]88)
            $bmp.Save($file, $codec, $parameters)
        } finally { $parameters.Dispose() }
        return $file
    } finally { $bmp.Dispose() }
}

if (-not (Test-Path -LiteralPath $ConfigPath)) { Write-Output 'ERROR:配置不存在'; exit 1 }
$cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
try {
    $file = Invoke-Capture -X $cfg.x -Y $cfg.y -W $cfg.width -H $cfg.height -Dir $cfg.output_dir -Name $cfg.name
    Write-Output ('SAVED:' + $file)
    exit 0
} catch {
    Write-Output ('ERROR:' + $_.Exception.Message)
    exit 2
}
