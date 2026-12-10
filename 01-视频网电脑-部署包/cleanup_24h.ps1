#requires -Version 5.1
param(
    [string]$Config = (Join-Path $PSScriptRoot 'cleanup_config.json'),
    [string]$LogDir = (Join-Path $PSScriptRoot 'logs')
)

$ErrorActionPreference = 'Continue'
$imageExtensions = @('.jpg', '.jpeg', '.png', '.bmp', '.tif', '.tiff', '.webp')
$removedCount = 0
$freedBytes = [int64]0

function Remove-ImageFile {
    param([System.IO.FileInfo]$File)
    if (-not $File -or -not (Test-Path -LiteralPath $File.FullName -PathType Leaf)) { return }
    try {
        $script:freedBytes += $File.Length
        Remove-Item -LiteralPath $File.FullName -Force -ErrorAction Stop
        $script:removedCount++
    } catch {
        Write-Warning ("Could not remove {0}: {1}" -f $File.FullName, $_.Exception.Message)
    }
}

try {
    if (-not (Test-Path -LiteralPath $Config -PathType Leaf)) { throw "Missing cleanup config: $Config" }
    $settings = Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($rule in @($settings.roots)) {
        $root = [string]$rule.path
        if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        $keepHours = [double]$rule.keep_hours
        $maxPerFolder = [int]$rule.max_images_per_folder
        $maxPerRoot = [int]$rule.max_images
        $cutoff = (Get-Date).AddHours(-$keepHours)

        $images = @(Get-ChildItem -LiteralPath $root -Recurse -File -ErrorAction SilentlyContinue |
            Where-Object { $imageExtensions -contains $_.Extension.ToLowerInvariant() })
        foreach ($file in @($images | Where-Object { $_.LastWriteTime -lt $cutoff })) {
            Remove-ImageFile -File $file
        }

        $remaining = @($images | Where-Object { Test-Path -LiteralPath $_.FullName -PathType Leaf })
        foreach ($group in @($remaining | Group-Object DirectoryName)) {
            $ordered = @($group.Group | Sort-Object LastWriteTime -Descending)
            if ($maxPerFolder -gt 0 -and $ordered.Count -gt $maxPerFolder) {
                foreach ($file in @($ordered | Select-Object -Skip $maxPerFolder)) {
                    Remove-ImageFile -File $file
                }
            }
        }

        $remaining = @($remaining | Where-Object { Test-Path -LiteralPath $_.FullName -PathType Leaf } |
            Sort-Object LastWriteTime -Descending)
        if ($maxPerRoot -gt 0 -and $remaining.Count -gt $maxPerRoot) {
            foreach ($file in @($remaining | Select-Object -Skip $maxPerRoot)) {
                Remove-ImageFile -File $file
            }
        }

        # 球机通道目录是长期配置，不得因为暂时没有图片而删除。
        # 清理任务只删除满足保留规则的图片文件。
    }

    New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
    $line = '[{0}] removed_images={1}, freed_mb={2:N1}' -f `
        (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $removedCount, ($freedBytes / 1MB)
    Write-Host $line
    Add-Content -LiteralPath (Join-Path $LogDir ('cleanup_{0}.log' -f (Get-Date -Format 'yyyyMMdd'))) `
        -Value $line -Encoding UTF8
    exit 0
}
catch {
    Write-Host ('[FAILED] ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
