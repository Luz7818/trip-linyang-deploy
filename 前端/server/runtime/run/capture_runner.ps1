<#
  TRIP 控制面截图适配器 · 单路常驻（由 server/control/screenshot.py 生成，勿手改）
  每路任务一个进程；状态写 state 文件；出现 stop 文件即正常退出。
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

function Write-State {
    param([string]$Path, [hashtable]$Data)
    $Data['heartbeat_at'] = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
    $Data['pid'] = $PID
    [IO.File]::WriteAllText($Path, ($Data | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))
}

if (-not (Test-Path -LiteralPath $ConfigPath)) { exit 1 }
$cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
$count = 0
$startedAt = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
$lastError = $null

while (-not (Test-Path -LiteralPath $cfg.stop_path)) {
    $next = (Get-Date).AddMilliseconds([int]$cfg.interval_ms)
    try {
        $file = Invoke-Capture -X $cfg.x -Y $cfg.y -W $cfg.width -H $cfg.height -Dir $cfg.output_dir -Name $cfg.name
        $count = $count + 1
        $lastError = $null
        Write-State -Path $cfg.state_path -Data @{
            captured_count = $count
            started_at = $startedAt
            last_capture_at = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
            next_capture_at = ($next.ToString('yyyy-MM-dd HH:mm:ss'))
            last_file = $file
            last_error = $null
        }
    } catch {
        $lastError = $_.Exception.Message
        Write-State -Path $cfg.state_path -Data @{
            captured_count = $count
            started_at = $startedAt
            last_capture_at = $null
            next_capture_at = ($next.ToString('yyyy-MM-dd HH:mm:ss'))
            last_file = $null
            last_error = $lastError
        }
    }
    Start-Sleep -Milliseconds ([int]$cfg.interval_ms)
}

Write-State -Path $cfg.state_path -Data @{
    captured_count = $count
    started_at = $startedAt
    last_capture_at = $null
    next_capture_at = $null
    last_file = $null
    last_error = $lastError
    stopped = $true
}
exit 0
