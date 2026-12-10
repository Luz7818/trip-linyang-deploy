$ErrorActionPreference = 'Stop'

$syncMutex = New-Object System.Threading.Mutex($false, 'Local\TRIP_Sync_Once')
if (-not $syncMutex.WaitOne(0)) {
    Write-Host '[INFO] Another TRIP sync is running; this invocation exits.'
    exit 0
}

function Find-WinScp {
    $paths = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\WinSCP\WinSCP.com'),
        'C:\Program Files (x86)\WinSCP\WinSCP.com',
        'C:\Program Files\WinSCP\WinSCP.com'
    )
    foreach ($path in $paths) {
        if (Test-Path -LiteralPath $path -PathType Leaf) { return $path }
    }
    throw 'WinSCP.com was not found. Install WinSCP and save the server session first.'
}

try {
    $winScp = Find-WinScp
    $script = Join-Path $PSScriptRoot 'winscp_sync.txt'
    $logDir = Join-Path $PSScriptRoot 'logs'
    $log = Join-Path $logDir 'winscp_sync.log'
    $runtimeScript = Join-Path $logDir 'winscp_sync_runtime.txt'
    if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { throw "Missing file: $script" }
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    foreach ($folder in @('D:\TRIP\screenshot_inbox', 'D:\TRIP\yolo_output')) {
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
    }
    $cleanup = Join-Path $PSScriptRoot 'cleanup_24h.ps1'
    if (Test-Path -LiteralPath $cleanup -PathType Leaf) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $cleanup
        if ($LASTEXITCODE -ne 0) { throw 'Pre-sync image cleanup failed.' }
    }
    $sourceImages = @(Get-ChildItem -LiteralPath 'D:\TRIP\screenshot_inbox' -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension.ToLowerInvariant() -in @('.jpg','.jpeg','.png','.bmp','.tif','.tiff','.webp') })
    Write-Host ("Local screenshot source: D:\TRIP\screenshot_inbox ({0} image files)" -f $sourceImages.Count)
    if ($sourceImages.Count -eq 0) {
        Write-Warning 'No image file is present under D:\TRIP\screenshot_inbox. Empty camera folders alone do not prove image synchronization.'
    }
    $uploadCutoff = (Get-Date).AddMinutes(-30)
    $totUploads = @(Get-ChildItem -LiteralPath 'D:\TRIP\yolo_output' -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -ge $uploadCutoff -and
            ($_.Name -like '*_ToT候选.json' -or $_.Name -like '*_ToT修订.json') })
    Write-Host ("Local ToT upload files: {0}" -f $totUploads.Count)
    foreach ($item in $totUploads) { Write-Host ("  [UPLOAD] {0}" -f $item.FullName) }

    # 不再使用递归通配符 + 中文 filemask。WinSCP 的通配符即使一个文件也没匹配，
    # 默认仍可能返回成功，容易出现“退出码 0、实际没上传”。这里把每个本地文件
    # 展开成明确的 put，并用远端 stat 逐个验证。
    $template = Get-Content -LiteralPath $script -Raw -Encoding UTF8
    $marker = '# __TOT_UPLOAD_COMMANDS__'
    if ($template.IndexOf($marker, [StringComparison]::Ordinal) -lt 0) {
        throw "Sync script marker is missing: $marker"
    }
    $outputRoot = [IO.Path]::GetFullPath('D:\TRIP\yolo_output').TrimEnd('\')
    $commands = New-Object 'System.Collections.Generic.List[string]'
    foreach ($item in $totUploads) {
        $fullPath = [IO.Path]::GetFullPath($item.FullName)
        if (-not $fullPath.StartsWith($outputRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw "ToT upload escaped output root: $fullPath"
        }
        $relativeDir = $item.DirectoryName.Substring($outputRoot.Length).TrimStart('\')
        $remoteDir = '/home/HwHiAiUser/deploy/yolo_output'
        if ($relativeDir) { $remoteDir += '/' + ($relativeDir -replace '\\', '/') }
        $localQuoted = $fullPath.Replace('"', '""')
        $remoteDirQuoted = ($remoteDir + '/').Replace('"', '""')
        $remoteFileQuoted = ($remoteDir + '/' + $item.Name).Replace('"', '""')
        $commands.Add(('put -nopreservetime -resumesupport=off "{0}" "{1}"' -f $localQuoted, $remoteDirQuoted))
        $commands.Add(('stat "{0}"' -f $remoteFileQuoted))
    }
    $runtimeText = $template.Replace($marker, ($commands -join [Environment]::NewLine))
    [IO.File]::WriteAllText($runtimeScript, $runtimeText, (New-Object Text.UTF8Encoding($false)))

    Write-Host "WinSCP: $winScp"
    Write-Host "Script template: $script"
    Write-Host "Runtime script: $runtimeScript"
    & $winScp "/script=$runtimeScript" "/log=$log" '/loglevel=2'
    $code = $LASTEXITCODE
    Write-Host "WinSCP exit code: $code"
    if ($code -ne 0) {
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 80 }
        exit $code
    }
    Write-Host '[OK] WinSCP completed. Remote screenshot listing is recorded in logs\winscp_sync.log.' -ForegroundColor Green
    Get-ChildItem -LiteralPath 'D:\TRIP\yolo_output' -Recurse -File -ErrorAction SilentlyContinue |
        Select-Object FullName, Length, LastWriteTime
    exit 0
}
catch {
    Write-Host ('[FAILED] ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
finally {
    $syncMutex.ReleaseMutex()
    $syncMutex.Dispose()
}
