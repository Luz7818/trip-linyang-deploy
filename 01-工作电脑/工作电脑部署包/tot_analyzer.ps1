#requires -Version 5.1
<#
  TRIP 拥堵 ToT 分析器
  香橙派 *_交通状态.json + 工作电脑三或四台球机各12帧原图
      -> qwen3.5:4b-q4_K_M 视觉时序判读 + 3个ToT候选
      -> *_ToT候选.json
  香橙派 SUMO *_ToT验证.json
      -> qwen3.5:4b-q4_K_M 按反馈修订
      -> *_ToT修订.json
#>
param(
    [string]$OutputDir = 'D:\TRIP\yolo_output',
    [string]$ScreenshotRoot = 'D:\TRIP\screenshot_inbox',
    [string]$Model = 'qwen3.5:4b-q4_K_M',
    [string]$CandidatePromptFile = (Join-Path $PSScriptRoot 'ToT候选prompt.txt'),
    [string]$RevisionPromptFile = (Join-Path $PSScriptRoot 'ToT修订prompt.txt'),
    [int]$CandidateNumPredict = 2048,
    [int]$RevisionNumPredict = 2048,
    [int]$ContextSize = 8192,
    [int]$TimeoutSec = 360,
    [int]$PollSec = 15,
    [int]$EventQuietMinutes = 30,
    [string]$OllamaUri = 'http://127.0.0.1:11434/api/chat',
    [switch]$Once
)

$ErrorActionPreference = 'Stop'
$StatePath = Join-Path $PSScriptRoot 'tot_analyzer_state.json'
$LogDir = Join-Path $PSScriptRoot 'logs'
$ReplayDir = Join-Path $PSScriptRoot 'tot_test_replay'
$AnalyzerDigest = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$missingImageNotices = @{}
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

function Write-Log([string]$Message) {
    $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Write-Host $line
    try { [IO.File]::AppendAllText((Join-Path $LogDir ('tot_{0}.log' -f (Get-Date -Format 'yyyyMMdd'))), $line + [Environment]::NewLine, $Utf8NoBom) } catch { }
}

function Read-Json([string]$Path) {
    return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Write-JsonAtomic([string]$Path, $Value) {
    $parent = Split-Path -Parent $Path
    if ($parent) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    $temporary = $Path + '.tmp'
    $json = $Value | ConvertTo-Json -Depth 40
    [IO.File]::WriteAllText($temporary, $json, $Utf8NoBom)
    Move-Item -LiteralPath $temporary -Destination $Path -Force
}

function Get-TestReplayPath([string]$Stage, [string]$Prompt, [string]$InputText, $Images) {
    try {
        $uri = [Uri]::new([Uri]$OllamaUri, '/api/tags')
        $entry = (Invoke-RestMethod -Method Get -Uri $uri -TimeoutSec 4).models |
            Where-Object { $_.name -eq $Model -or $_.model -eq $Model } | Select-Object -First 1
        if ([string]$entry.digest -notmatch '^(?:sha256:)?[0-9a-f]{64}$') { throw '无法确定当前模型摘要' }
        $identity = ConvertTo-GroupIdentityJson @{
            stage = $Stage; model = $Model; model_digest = $entry.digest; analyzer = $AnalyzerDigest
            prompt = $Prompt; input = $InputText; images = @($Images)
            candidate_num_predict = $CandidateNumPredict; num_ctx = $ContextSize
        }
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $digest = $sha.ComputeHash($Utf8NoBom.GetBytes($identity)) }
        finally { $sha.Dispose() }
        return Join-Path $ReplayDir ($Stage + '-' + [BitConverter]::ToString($digest).Replace('-', '').ToLowerInvariant() + '.json')
    } catch {
        Write-Log "无法建立测试复现记录，继续正常推理: $($_.Exception.Message)"
    }
}

function Read-TestReplay([string]$Path) {
    if ($Path -and (Test-Path -LiteralPath $Path -PathType Leaf)) {
        try { return Read-Json $Path }
        catch { Write-Log "测试复现记录无法读取: $([IO.Path]::GetFileName($Path))" }
    }
}

function Write-TestReplay([string]$Path, $Value) {
    if ($Path) {
        try { Write-JsonAtomic $Path $Value }
        catch { Write-Log "测试复现记录保存失败: $($_.Exception.Message)" }
    }
}

function Get-CrossingFlow($Frames, $Calibration) {
    if ($Frames.Count -ne 12) {
        return @{ status = 'unknown'; reason = '需要同一球机连续12帧' }
    }
    $axis = $Calibration.axis
    $sign = $Calibration.motion_sign
    $line = $Calibration.count_line_normalized
    if ($axis -cnotin @('x', 'y') -or $sign -notin @(-1, 1) -or
        $null -eq $line -or $line -is [string] -or $line -le 0.1 -or $line -ge 0.9) {
        return @{ status = 'unknown'; reason = '缺少固定球机的计数线与行车图像方向标定' }
    }
    $stamps = @($Frames | ForEach-Object { [double]$_.captured_at_epoch })
    $span = $stamps[-1] - $stamps[0]
    if ($span -lt 50 -or $span -gt 65) {
        return @{ status = 'unknown'; reason = '帧间隔或一分钟观测窗不符合要求' }
    }
    for ($i = 1; $i -lt $stamps.Count; $i++) {
        $gap = $stamps[$i] - $stamps[$i - 1]
        if ($gap -lt 3 -or $gap -gt 7) {
            return @{ status = 'unknown'; reason = '帧间隔或一分钟观测窗不符合要求' }
        }
    }
    foreach ($frame in $Frames) {
        if (-not $frame.Contains('detections')) {
            return @{ status = 'unknown'; reason = 'YOLO逐车检测框缺失' }
        }
    }

    $maxDistance = 0.05
    $minQuality = 0.65
    $minDisplacement = 0.01
    if ($null -ne $Calibration.max_match_distance) { $maxDistance = [double]$Calibration.max_match_distance }
    if ($null -ne $Calibration.min_match_fraction) { $minQuality = [double]$Calibration.min_match_fraction }
    if ($null -ne $Calibration.min_crossing_displacement) { $minDisplacement = [double]$Calibration.min_crossing_displacement }
    if ($maxDistance -lt 0.01 -or $maxDistance -gt 0.2 -or $minQuality -lt 0.5 -or $minQuality -gt 1.0 -or
        $minDisplacement -lt 0.005 -or $minDisplacement -gt $maxDistance) {
        return @{ status = 'unknown'; reason = '计数线匹配参数超出允许范围' }
    }
    $axisIndex = 0
    if ($axis -ceq 'y') { $axisIndex = 1 }
    $signedLine = [double]$line * $sign
    $crossings = 0
    $qualitySum = 0.0
    for ($i = 1; $i -lt $Frames.Count; $i++) {
        $left = $Frames[$i - 1].detections
        $right = $Frames[$i].detections
        $matches = New-Object 'System.Collections.Generic.List[object]'
        for ($a = 0; $a -lt $left.Count; $a++) {
            $center = $left[$a].center_normalized
            for ($b = 0; $b -lt $right.Count; $b++) {
                if ($left[$a].class_name -cne $right[$b].class_name) { continue }
                $other = $right[$b].center_normalized
                $dx = [double]$center[0] - [double]$other[0]
                $dy = [double]$center[1] - [double]$other[1]
                $distance = [Math]::Sqrt($dx * $dx + $dy * $dy)
                if ($distance -le $maxDistance) {
                    $matches.Add([pscustomobject]@{ distance = $distance; left = $a; right = $b })
                }
            }
        }
        $usedLeft = @{}
        $usedRight = @{}
        foreach ($match in ($matches | Sort-Object distance, left, right)) {
            if ($usedLeft.ContainsKey($match.left) -or $usedRight.ContainsKey($match.right)) { continue }
            $usedLeft[$match.left] = $true
            $usedRight[$match.right] = $true
            $start = [double]$left[$match.left].center_normalized[$axisIndex] * $sign
            $end = [double]$right[$match.right].center_normalized[$axisIndex] * $sign
            if ($start -lt $signedLine -and $end -ge $signedLine -and $end - $start -ge $minDisplacement) {
                $crossings++
            }
        }
        $qualitySum += $usedLeft.Count / [Math]::Max(1, [Math]::Min($left.Count, $right.Count))
    }
    $quality = $qualitySum / ($Frames.Count - 1)
    $matchFraction = [Math]::Round($quality, 3)
    if ($quality -lt $minQuality) {
        return @{ status = 'unknown'; reason = '相邻帧车辆匹配率不足，5秒采样可能漏过快车'; match_fraction = $matchFraction }
    }
    if ($crossings -lt 10) {
        return @{
            status = 'unknown'; reason = '一分钟内有效跨线车辆少于10辆，外推每小时流量不稳定'
            crossings = $crossings; match_fraction = $matchFraction
        }
    }
    return @{
        status = 'estimated'; method = 'calibrated_line_crossings_v1'; crossings = $crossings
        observation_span_s = [Math]::Round($span, 3)
        flow_veh_per_hour_per_direction = [Math]::Round($crossings * 3600 / $span, 1)
        forecast_horizon_s = 180; forecast_method = 'recent_flow_persistence'; match_fraction = $matchFraction
        axis = $axis; motion_sign = $sign; count_line_normalized = $line; min_crossing_displacement = $minDisplacement
    }
}

function Get-ActiveCameraGroups {
    $capturePath = Join-Path $PSScriptRoot '截图工具\autoscreenshot_pro_config.json'
    $active = @{}
    if (-not (Test-Path -LiteralPath $capturePath -PathType Leaf)) { return $active }
    $capture = Read-Json $capturePath
    $folders = @{}
    foreach ($region in $capture.regions) {
        if ($region.enabled -and $region.dir) {
            $folder = Split-Path -Leaf ([string]$region.dir).TrimEnd('\', '/')
            $folders[$folder] = $true
        }
    }
    if ($folders.Count -eq 0) { return $active }
    $registry = Read-Json (Join-Path $PSScriptRoot 'camera_channels.json')
    foreach ($channel in $registry.channels) {
        if (-not $folders.ContainsKey($channel.folder)) { continue }
        $key = "$($channel.camera_side)|$($channel.travel_direction)"
        if (-not $active.ContainsKey($key)) { $active[$key] = @{} }
        $active[$key][$channel.folder] = $true
        $folders.Remove($channel.folder)
    }
    if ($folders.Count -gt 0) { throw '启用的截图区域包含未登记的球机目录' }
    return $active
}

function Get-CameraMinuteWindow($Rows, [double]$Latest) {
    $recent = @($Rows | Where-Object { $_.stamp -ge $Latest - 65 -and $_.stamp -le $Latest } |
        Sort-Object stamp | Select-Object -Last 4)
    if ($recent.Count -ne 4 -or $recent[-1].stamp - $recent[0].stamp -lt 40) { return }
    $frames = @(
        foreach ($row in $recent) {
            foreach ($frame in $row.doc.frame_metrics) {
                $copy = [ordered]@{}
                foreach ($key in @('vehicle_count', 'box_occupancy', 'captured_at_epoch', 'class_counts', 'detections')) {
                    if ($frame.PSObject.Properties[$key]) { $copy[$key] = $frame.$key }
                }
                $copy
            }
        }
    )
    if ($frames.Count -ne 12 -or [double]$frames[0].captured_at_epoch -le 0) { return }
    $span = [double]$frames[-1].captured_at_epoch - [double]$frames[0].captured_at_epoch
    if ($span -lt 50 -or $span -gt 65) { return }
    for ($i = 1; $i -lt $frames.Count; $i++) {
        $gap = [double]$frames[$i].captured_at_epoch - [double]$frames[$i - 1].captured_at_epoch
        if ($gap -lt 3 -or $gap -gt 7) { return }
    }
    $last = $recent[-1].doc
    $aggregate = @{}
    foreach ($property in $last.aggregate.PSObject.Properties) { $aggregate[$property.Name] = $property.Value }
    foreach ($field in @('mean_vehicle_count', 'mean_box_occupancy', 'stationary_ratio')) {
        $sum = 0.0
        foreach ($row in $recent) { $sum += [double]$row.doc.aggregate.$field }
        $aggregate[$field] = [Math]::Round($sum / 4, 6)
    }
    return @{
        camera = $last.camera; camera_folder = $last.camera_folder
        case_ids = @($recent | ForEach-Object { $_.doc.case_id }); source_images = @($last.source_images)
        frame_metrics = $frames; first_frame_vehicle_count = $frames[0].vehicle_count
        aggregate = $aggregate; capture_span_s = [Math]::Round($span, 3)
    }
}

function ConvertTo-GroupIdentityJson($Value) {
    # Keep the Python version's key order and separators for existing event IDs.
    if ($Value -is [System.Collections.IDictionary] -or $Value -is [pscustomobject]) {
        $keys = if ($Value -is [System.Collections.IDictionary]) { $Value.Keys } else { $Value.PSObject.Properties.Name }
        $keys = [string[]]@($keys | Where-Object { $null -ne $_ })
        [Array]::Sort($keys, [StringComparer]::Ordinal)
        $fields = foreach ($key in $keys) {
            (ConvertTo-Json -InputObject $key -Compress) + ': ' + (ConvertTo-GroupIdentityJson $Value.$key)
        }
        return '{' + ($fields -join ', ') + '}'
    }
    if ($Value -is [array]) {
        $elements = foreach ($element in $Value) { ConvertTo-GroupIdentityJson $element }
        return '[' + ($elements -join ', ') + ']'
    }
    return ConvertTo-Json -InputObject $Value -Compress
}

function Write-GroupedObservations([string]$Directory) {
    $active = Get-ActiveCameraGroups
    $calibrations = [pscustomobject]@{}
    $calibrationPath = Join-Path $PSScriptRoot 'flow_calibration.json'
    if (Test-Path -LiteralPath $calibrationPath -PathType Leaf) { $calibrations = Read-Json $calibrationPath }

    $rows = @(
        foreach ($file in (Get-ChildItem -LiteralPath $Directory -Recurse -File -Filter '*_交通状态.json')) {
            if ($file.Name.StartsWith('group_')) { continue }
            try {
                $doc = Read-Json $file.FullName
                if ($doc.schema_version -ne 'traffic-observation-v1' -or -not $doc.camera.camera_id -or
                    -not $doc.frame_metrics -or $doc.camera.stake -notmatch '^K?(\d+)\+(\d+)$') { continue }
                $stake = [int]$Matches[1] * 1000 + [int]$Matches[2]
                $key = "$($doc.camera.carriageway)|$($doc.camera.travel_direction)"
                if ($active.Count -gt 0 -and (-not $active.ContainsKey($key) -or -not $active[$key].ContainsKey($doc.camera_folder))) {
                    continue
                }
                $stamp = [double]$doc.frame_metrics[-1].captured_at_epoch
                if ($stamp -le 0) { continue }
                [pscustomobject]@{ file = $file; doc = $doc; key = $key; stake = $stake; stamp = $stamp }
            } catch {
                continue
            }
        }
    )
    foreach ($group in ($rows | Group-Object key)) {
        $items = @($group.Group | Sort-Object stamp -Descending)
        $byCamera = @{}
        foreach ($item in $items) {
            $id = $item.doc.camera.camera_id
            if (-not $byCamera.ContainsKey($id)) { $byCamera[$id] = New-Object 'System.Collections.Generic.List[object]' }
            $byCamera[$id].Add($item)
        }
        foreach ($anchor in $items) {
            $nearby = @{}
            foreach ($id in $byCamera.Keys) {
                foreach ($row in $byCamera[$id]) {
                    if ($row.stamp -lt ($anchor.stamp - 6)) { break }
                    if ($row.stamp -le ($anchor.stamp + 6)) {
                        $nearby[$id] = $row
                        break
                    }
                }
            }
            if ($nearby.Count -notin 3,4 -or ($active.Count -gt 0 -and $nearby.Count -ne $active[$group.Name].Count)) {
                continue
            }
            $direction = $anchor.doc.camera.travel_direction
            $ordered = @($nearby.Values | Sort-Object stake -Descending:($direction -eq '杭州方向'))
            if (@($ordered.stake | Sort-Object -Unique).Count -ne $ordered.Count) { continue }
            $stamps = $ordered.stamp | Measure-Object -Minimum -Maximum
            if ($stamps.Maximum - $stamps.Minimum -gt 6) { continue }
            $windows = @(
                foreach ($row in $ordered) {
                    $window = Get-CameraMinuteWindow ($byCamera[$row.doc.camera.camera_id]) $row.stamp
                    if ($null -eq $window) { break }
                    $window
                }
            )
            if ($windows.Count -ne $ordered.Count) { continue }
            $incidentIndex = 0
            for ($i = 1; $i -lt $windows.Count; $i++) {
                $a = $windows[$i].aggregate
                $b = $windows[$incidentIndex].aggregate
                if ($a.stationary_ratio -gt $b.stationary_ratio -or
                    ($a.stationary_ratio -eq $b.stationary_ratio -and $a.mean_box_occupancy -gt $b.mean_box_occupancy)) {
                    $incidentIndex = $i
                }
            }
            if ($incidentIndex -eq 0 -or $incidentIndex -eq $windows.Count - 1) { continue }

            # All 16 triplets must come from the dedicated synthetic sequence.
            # Never apply the rendered test scene's camera geometry to live captures.
            $caseIds = @($windows | ForEach-Object { $_.case_ids })
            $testV1 = @($caseIds | Where-Object { $_ -like '*TRIPTEST_FLOWV1_*' }).Count
            $testV2 = @($caseIds | Where-Object { $_ -like '*TRIPTEST_FLOWV2_*' }).Count
            $isFlowFixture = $windows.Count -eq 4 -and ($testV1 -eq 16 -or $testV2 -eq 16)
            if (($testV1 + $testV2) -gt 0 -and -not $isFlowFixture) { continue }
            $eventCalibrations = @{}
            for ($i = 0; $i -lt $windows.Count; $i++) {
                $window = $windows[$i]
                $id = $window.camera.camera_id
                $calibration = $calibrations.$id
                if ($null -eq $calibration) { $calibration = @{} }
                if ($isFlowFixture) {
                    $calibration = @{}
                    if ($i -eq 0) {
                        $calibration = if ($testV2 -eq 16) {
                            @{ axis = 'y'; motion_sign = 1; count_line_normalized = 0.74; max_match_distance = 0.08; min_crossing_displacement = 0.012 }
                        } else {
                            @{ axis = 'y'; motion_sign = 1; count_line_normalized = 0.70; min_crossing_displacement = 0.012 }
                        }
                    }
                }
                $eventCalibrations[$id] = $calibration
                $window.flow_estimate = Get-CrossingFlow $window.frame_metrics $calibration
                if ($i -lt $incidentIndex) { $window.role = 'upstream' }
                elseif ($i -eq $incidentIndex) { $window.role = 'incident' }
                else { $window.role = 'downstream' }
            }
            $incident = $windows[$incidentIndex]
            $minute = [long][Math]::Floor($stamps.Maximum / 60)
            $identity = ConvertTo-GroupIdentityJson @{
                cameras = @($ordered | ForEach-Object { $_.doc.camera.camera_id })
                capture_minute = $minute; flow_version = 'flow-v2'; calibrations = $eventCalibrations
            }
            $sha = [Security.Cryptography.SHA256]::Create()
            try { $digest = $sha.ComputeHash($Utf8NoBom.GetBytes($identity)) }
            finally { $sha.Dispose() }
            $eventId = 'group_' + ([BitConverter]::ToString($digest, 0, 8).Replace('-', '').ToLowerInvariant())
            $path = Join-Path $ordered[$incidentIndex].file.DirectoryName ($eventId + '_交通状态.json')
            if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
                $generated = [DateTimeOffset]::FromUnixTimeSeconds([long][Math]::Floor($stamps.Maximum))
                Write-JsonAtomic $path @{
                    schema_version = 'traffic-observation-group-v1'; case_id = $eventId; flow_schema_version = 'flow-v2'
                    capture_minute_epoch = $minute; generated_at = $generated.LocalDateTime.ToString('yyyy-MM-dd HH:mm:ss')
                    carriageway = $incident.camera.carriageway; travel_direction = $direction
                    camera = $incident.camera; camera_folder = $incident.camera_folder
                    source_images = $incident.source_images; frame_metrics = $incident.frame_metrics
                    aggregate = $incident.aggregate; capture_span_s = $incident.capture_span_s
                    synthetic_flow_fixture = $isFlowFixture
                    flow_prediction = $windows[0].flow_estimate; spatial_observations = $windows
                    flow_measurements = @{
                        upstream = $windows[0].flow_estimate; incident = $incident.flow_estimate; downstream = $windows[-1].flow_estimate
                    }
                }
                Write-Log "已合并 $($windows.Count) 台球机观测: $eventId"
            }
            break
        }
    }
}

function Read-State {
    if (-not (Test-Path -LiteralPath $StatePath -PathType Leaf)) {
        return [pscustomobject]@{ processed = [pscustomobject]@{}; last_events = [pscustomobject]@{} }
    }
    try {
        $state = Read-Json $StatePath
        if (-not $state.processed) { $state | Add-Member -NotePropertyName processed -NotePropertyValue ([pscustomobject]@{}) }
        if (-not $state.last_events) { $state | Add-Member -NotePropertyName last_events -NotePropertyValue ([pscustomobject]@{}) }
        return $state
    } catch {
        Write-Log "状态文件损坏，重新建立: $($_.Exception.Message)"
        return [pscustomobject]@{ processed = [pscustomobject]@{}; last_events = [pscustomobject]@{} }
    }
}

function Set-DynamicProperty($Object, [string]$Name, $Value) {
    if ($Object.PSObject.Properties[$Name]) { $Object.$Name = $Value }
    else { $Object | Add-Member -NotePropertyName $Name -NotePropertyValue $Value }
}

function Get-FileKey([IO.FileInfo]$File) {
    return '{0}|{1}|{2}' -f $File.FullName, $File.Length, $File.LastWriteTimeUtc.Ticks
}

function Clean-ModelText([string]$Text) {
    if ($null -eq $Text) { return '' }
    $value = $Text.Trim()
    $value = $value -replace '^```(?:json)?\s*', ''
    $value = $value -replace '\s*```$', ''
    $start = $value.IndexOf('{')
    $end = $value.LastIndexOf('}')
    if ($start -ge 0 -and $end -gt $start) { return $value.Substring($start, $end - $start + 1) }
    return $value
}

function Invoke-Ollama($Images, [string]$SystemPrompt, [string]$UserText, [int]$NumPredict, [string]$Stage, $Format = 'json') {
    $message = [ordered]@{ role = 'user'; content = "/no_think`n" + $UserText }
    if (@($Images).Count -gt 0) { $message.images = @($Images) }
    $body = [ordered]@{
        model = $Model
        stream = $false
        think = $false
        format = $Format
        keep_alive = '30m'
        messages = @(
            [ordered]@{ role = 'system'; content = $SystemPrompt },
            $message
        )
        options = [ordered]@{ temperature = 0; seed = 42; num_predict = $NumPredict; num_ctx = $ContextSize }
    }
    Write-Log "Ollama请求: 阶段=$Stage 模型=$Model 图片=$(@($Images).Count) num_predict=$NumPredict num_ctx=$ContextSize"
    $payload = $body | ConvertTo-Json -Depth 30 -Compress
    try {
        $response = Invoke-RestMethod -Uri $OllamaUri -Method Post `
            -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($payload)) `
            -TimeoutSec $TimeoutSec
    } catch {
        $detail = [string]$_.ErrorDetails.Message
        if ([string]::IsNullOrWhiteSpace($detail) -and $_.Exception.Response) {
            try {
                $stream = $_.Exception.Response.GetResponseStream()
                $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)
                $detail = $reader.ReadToEnd()
                $reader.Dispose()
            } catch { }
        }
        if ([string]::IsNullOrWhiteSpace($detail)) { $detail = $_.Exception.Message }
        throw "Ollama请求失败: $detail"
    }
    $content = [string]$response.message.content
    Write-Log "Ollama响应: 阶段=$Stage done_reason=$([string]$response.done_reason) prompt_tokens=$([string]$response.prompt_eval_count) output_tokens=$([string]$response.eval_count) chars=$($content.Length)"
    if ([string]::IsNullOrWhiteSpace($content)) {
        $reason = [string]$response.done_reason
        throw "Ollama返回空内容(done_reason=$reason)"
    }
    return Clean-ModelText $content
}

function Get-ObservationImagePaths($Observation) {
    foreach ($site in @($Observation.spatial_observations)) {
        $source = @($site.source_images | Sort-Object sequence)[-1]
        $folder = [string]$site.camera_folder
        if (-not $folder -or -not $source.file_name) { throw '合并观测缺少球机原图清单' }
        Join-Path (Join-Path $ScreenshotRoot $folder) ([string]$source.file_name)
    }
}

function Get-ImagePayloads($Paths) {
    Add-Type -AssemblyName System.Drawing
    $items = @()
    foreach ($path in $Paths) {
        $image = [System.Drawing.Image]::FromFile($path)
        try {
            $scale = [Math]::Min(1.0, 640.0 / [Math]::Max($image.Width, $image.Height))
            $width = [Math]::Max(1, [int][Math]::Round($image.Width * $scale))
            $height = [Math]::Max(1, [int][Math]::Round($image.Height * $scale))
            $bitmap = New-Object System.Drawing.Bitmap($width, $height)
            try {
                $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
                try { $graphics.DrawImage($image, 0, 0, $width, $height) }
                finally { $graphics.Dispose() }
                $stream = New-Object IO.MemoryStream
                try {
                    $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Jpeg)
                    $items += [Convert]::ToBase64String($stream.ToArray())
                } finally { $stream.Dispose() }
            } finally { $bitmap.Dispose() }
        } finally { $image.Dispose() }
    }
    if ($items.Count -notin 3,4) { throw "合并事件须包含三或四张球机原图，实际=$($items.Count)" }
    return $items
}

function Test-CandidateDocument($Document) {
    if ([string]$Document.schema_version -ne 'tot-candidates-v1') { throw 'schema_version必须为tot-candidates-v1' }
    if (@($Document.candidates).Count -ne 3) { throw '中度/重度拥堵必须恰好生成3个候选' }
    $signatures = @()
    foreach ($candidate in @($Document.candidates)) {
        if (-not $candidate.candidate_id) { throw '候选缺少candidate_id' }
        if ([string]$candidate.decision.schema_version -ne 'stake-control-v1') { throw '候选decision.schema_version错误' }
        if ([int]$candidate.decision.control_plan.control_interval_s -ne 180) { throw 'control_interval_s必须为180' }
        if (@($candidate.decision.control_plan.actions).Count -eq 0) { throw '拥堵候选actions不得为空' }
        $incident = [string]$Document.camera.stake
        if ($incident -notmatch '^K(\d+)\+(\d{3})$') { throw '事件桩号非法' }
        $incidentNumber = [int]$Matches[1] * 1000 + [int]$Matches[2]
        $previousEnd = $null
        $previousSpeed = $null
        foreach ($action in @($candidate.decision.control_plan.actions)) {
            $from = [string]$action.from_stake; $to = [string]$action.to_stake
            if ($from -notmatch '^K(\d+)\+(\d{3})$') { throw "候选起点桩号非法: $from" }
            $a = [int]$Matches[1] * 1000 + [int]$Matches[2]
            if ($to -notmatch '^K(\d+)\+(\d{3})$') { throw "候选终点桩号非法: $to" }
            $b = [int]$Matches[1] * 1000 + [int]$Matches[2]
            if ($a -ge $b -or ($null -ne $previousEnd -and $a -lt $previousEnd)) { throw '候选区间逆序或重叠' }
            if ([string]$Document.camera.travel_direction -eq '南京方向' -and $b -gt $incidentNumber) { throw "候选限速越过事件点: $to" }
            if ([string]$Document.camera.travel_direction -eq '杭州方向' -and $a -lt $incidentNumber) { throw "候选限速越过事件点: $from" }
            $speed = [double]$action.speed_mps
            if ($speed -notin @(30.6, 27.8)) { throw "候选速度档位非法: $speed" }
            if ($null -ne $previousSpeed) {
                if ([string]$Document.camera.travel_direction -eq '南京方向' -and $speed -gt $previousSpeed) { throw '南京方向限速梯度错误' }
                if ([string]$Document.camera.travel_direction -eq '杭州方向' -and $speed -lt $previousSpeed) { throw '杭州方向限速梯度错误' }
            }
            $previousEnd = $b; $previousSpeed = $speed
        }
        $signatures += ((@($candidate.decision.control_plan.actions | ForEach-Object { "$($_.from_stake)-$($_.to_stake)-$($_.speed_mps)" })) -join '|')
    }
    if (@($signatures | Select-Object -Unique).Count -ne 3) { throw '三个候选限速方案重复' }
}

function Get-CandidateValidationError($Document) {
    try { Test-CandidateDocument $Document }
    catch { return $_.Exception.Message }
}

function Normalize-CandidateDocument($Document, $Observation) {
    $level = [string]$Document.scene_assessment.congestion_level
    if ($level -notin @('light', 'medium', 'heavy')) { throw "拥堵等级非法: $level" }
    $camera = $Observation.camera
    $hasCongestion = $level -in @('medium', 'heavy')
    $scene = [pscustomobject][ordered]@{
        has_incident = $hasCongestion
        incident_type = $(if ($hasCongestion) { 'congestion' } else { 'none' })
        congestion_level = $level
        confidence = $(if ($Document.scene_assessment.confidence) { [string]$Document.scene_assessment.confidence } else { 'medium' })
        incident_stake = $(if ($hasCongestion) { [string]$camera.stake } else { $null })
        affected_lanes = @()
        blocked_lane_count = 0
        blocking_degree = 'none'
        severity = $(if ($level -eq 'heavy') { 'high' } elseif ($level -eq 'medium') { 'medium' } else { 'none' })
        evidence = [string]$Document.scene_assessment.evidence
        additional_risks = [string]$Document.scene_assessment.additional_risks
        human_recommendations = [string]$Document.scene_assessment.human_recommendations
    }
    $traffic = [pscustomobject][ordered]@{
        source = 'yolo_three_frame_observation'
        observation = $Observation.aggregate
        first_frame_vehicle_count = [int]$Observation.frame_metrics[0].vehicle_count
        spatial_observations = $Observation.spatial_observations
        capture_span_s = $Observation.capture_span_s
        flow_prediction = $Observation.flow_prediction
        flow_measurements = $Observation.flow_measurements
        synthetic_flow_fixture = [bool]$Observation.synthetic_flow_fixture
    }
    if ([string]$Observation.flow_prediction.status -eq 'estimated') {
        $predictedFlow = [double]$Observation.flow_prediction.flow_veh_per_hour_per_direction
        if ($predictedFlow -ge 60 -and $predictedFlow -le 3600) {
            Set-DynamicProperty $traffic 'profiles' @([pscustomobject]@{
                profile_id = 'observed_short_window'; weight = 1.0
                flow_veh_per_hour_per_direction = $predictedFlow
                source = 'calibrated_line_crossings_v1'
            })
        }
    }
    Set-DynamicProperty $Document 'schema_version' 'tot-candidates-v1'
    Set-DynamicProperty $Document 'case_id' ([string]$Observation.case_id)
    Set-DynamicProperty $Document 'camera' $camera
    Set-DynamicProperty $Document 'scene_assessment' $scene
    Set-DynamicProperty $Document 'traffic_context' $traffic
    if (-not $hasCongestion) { Set-DynamicProperty $Document 'candidates' @(); return $Document }
    $index = 0
    foreach ($candidate in @($Document.candidates)) {
        $index++
        if ($null -eq $candidate -or $null -eq $candidate.decision -or
            $null -eq $candidate.decision.control_plan) { continue }
        Set-DynamicProperty $candidate 'candidate_id' "candidate_$index"
        Set-DynamicProperty $candidate.decision 'schema_version' 'stake-control-v1'
        Set-DynamicProperty $candidate.decision 'camera' $camera
        Set-DynamicProperty $candidate.decision 'scene_assessment' $scene
        Set-DynamicProperty $candidate.decision.control_plan 'plan_id' "tot_candidate_$index"
        Set-DynamicProperty $candidate.decision.control_plan 'control_interval_s' 180
    }
    return $Document
}

function Is-QuietDuplicate($State, $Observation, [string]$Level) {
    if ($Level -notin @('medium', 'heavy')) { return $false }
    $cameraId = [string]$Observation.camera.camera_id
    $property = $State.last_events.PSObject.Properties[$cameraId]
    if (-not $property) { return $false }
    $last = $property.Value
    try { $age = ((Get-Date) - [datetime]$last.time).TotalMinutes } catch { return $false }
    $flowNow = [string]$Observation.flow_prediction.status
    $flowBefore = [string]$last.flow_status
    if ($flowBefore -ne 'estimated' -and $flowNow -eq 'estimated') { return $false }
    return ([string]$last.level -eq $Level -and $age -lt $EventQuietMinutes)
}

function Is-QuietHeuristicDuplicate($State, $Observation) {
    if ([string]::IsNullOrWhiteSpace([string]$Observation.aggregate.heuristic_level)) { return $false }
    $cameraId = [string]$Observation.camera.camera_id
    $property = $State.last_events.PSObject.Properties[$cameraId]
    if (-not $property) { return $false }
    $last = $property.Value
    try { $age = ((Get-Date) - [datetime]$last.time).TotalMinutes } catch { return $false }
    if ([string]$Observation.flow_prediction.status -eq 'estimated') {
        $previousFlow = [double]$last.flow_veh_per_hour_per_direction
        $currentFlow = [double]$Observation.flow_prediction.flow_veh_per_hour_per_direction
        if ($previousFlow -le 0 -or [Math]::Abs($currentFlow - $previousFlow) / $previousFlow -gt 0.20) { return $false }
    }
    return ($age -ge 0 -and $age -lt $EventQuietMinutes -and
        [string]$last.heuristic_level -eq [string]$Observation.aggregate.heuristic_level -and
        [string]$last.flow_status -eq [string]$Observation.flow_prediction.status)
}

function Record-Event($State, $Observation, [string]$Level) {
    $cameraId = [string]$Observation.camera.camera_id
    Set-DynamicProperty $State.last_events $cameraId ([pscustomobject]@{
        time = (Get-Date).ToString('o'); level = $Level; case_id = [string]$Observation.case_id
        flow_status = [string]$Observation.flow_prediction.status
        flow_veh_per_hour_per_direction = [double]$Observation.flow_prediction.flow_veh_per_hour_per_direction
        heuristic_level = [string]$Observation.aggregate.heuristic_level
    })
}

function Process-Observations($State) {
    $count = 0
    $prompt = Get-Content -LiteralPath $CandidatePromptFile -Raw -Encoding UTF8
    Write-GroupedObservations $OutputDir
    $files = @(Get-ChildItem -LiteralPath $OutputDir -Recurse -File -Filter 'group_*_交通状态.json' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending)
    foreach ($file in $files) {
        $key = Get-FileKey $file
        if ($State.processed.PSObject.Properties[$key]) { continue }
        try {
            $observation = Read-Json $file.FullName
            if ([string]$observation.schema_version -ne 'traffic-observation-group-v1') { throw '需要球机合并观测' }
            if ([string]$observation.flow_schema_version -ne 'flow-v2') {
                Set-DynamicProperty $State.processed $key (Get-Date).ToString('o')
                Write-JsonAtomic $StatePath $State
                continue
            }
            $isTest = [bool]$observation.synthetic_flow_fixture
            if (-not $isTest -and (Is-QuietHeuristicDuplicate $State $observation)) {
                Set-DynamicProperty $State.processed $key (Get-Date).ToString('o')
                Write-JsonAtomic $StatePath $State
                Write-Log "同类队列观测复用安静期，跳过大模型: $($file.Name)"
                continue
            }
            $paths = @(Get-ObservationImagePaths $observation)
            $missing = $paths | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
            if ($missing) {
                if (-not $missingImageNotices.ContainsKey($key)) {
                    Write-Log "暂跳过缺原图的事件，继续检查其他批次: $($file.Name) 缺少 $missing"
                    $missingImageNotices[$key] = $true
                }
                continue
            }
            $missingImageNotices.Remove($key)
            $images = Get-ImagePayloads $paths
            $summary = [pscustomobject]@{
                camera = $observation.camera
                capture_span_s = $observation.capture_span_s
                flow_prediction = $observation.flow_prediction
                flow_measurements = $observation.flow_measurements
                spatial_observations = @($observation.spatial_observations | ForEach-Object {
                    [pscustomobject]@{
                        role = $_.role; camera = $_.camera
                        first_frame_vehicle_count = $_.first_frame_vehicle_count
                        aggregate = $_.aggregate
                        flow_estimate = $_.flow_estimate
                        frame_counts = @($_.frame_metrics | ForEach-Object { $_.vehicle_count })
                    }
                })
            }
            $upstreamStake = [string]$observation.spatial_observations[0].camera.stake
            $incidentStake = [string]$observation.camera.stake
            $limits = @($upstreamStake, $incidentStake | Sort-Object)
            $bounds = "行车方向 $($observation.camera.travel_direction)，最上游 $upstreamStake，事件点 $incidentStake。所有限速区间的 from_stake 和 to_stake 都必须落在 $($limits[0]) 至 $($limits[1]) 内；禁止使用下游球机作为端点。"
            $observationJson = $summary | ConvertTo-Json -Depth 15 -Compress
            if ($isTest) { $observationJson = ConvertTo-GroupIdentityJson $summary }
            $userText = "以下 $($images.Count) 张同期缩略图按行车方向排序，与 spatial_observations 逐项对应。请结合所有观测判读 role=incident 的球机；达到管控条件时生成一组3个候选。$bounds camera须从顶层输入复制，禁止OCR或由画面车辆数自行换算小时流量。输出紧凑JSON，顶层证据至多50字，候选内的证据和理由只写简短区别，避免重复整段判读。`nOBSERVATION_JSON:`n$observationJson"
            $replayPath = if ($isTest) { Get-TestReplayPath 'candidate' $prompt $userText $images }
            $record = Read-TestReplay $replayPath
            $document = $null
            $candidateError = $null
            if ($record) {
                try {
                    $document = Normalize-CandidateDocument $record $observation
                    if ($document.scene_assessment.congestion_level -ne 'light') {
                        Test-CandidateDocument $document
                    }
                    Write-Log "复用已校验的测试候选: $([IO.Path]::GetFileName($replayPath))"
                } catch {
                    $document = $null
                    Write-Log '测试候选记录未通过当前校验，重新推理'
                }
            }
            if (-not $document) {
                if ($replayPath) { Write-Log "首次计算测试候选: $([IO.Path]::GetFileName($replayPath))" }
                Write-Log "开始 $($images.Count) 台球机合并拥堵分析: $($file.Name)"
                $raw = Invoke-Ollama $images $prompt $userText $CandidateNumPredict '拥堵判读与ToT候选'
                $rawPath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_ToT候选_原始响应.txt')
                [IO.File]::WriteAllText($rawPath, $raw, $Utf8NoBom)
                try {
                    $responseDocument = $raw | ConvertFrom-Json
                } catch {
                    Write-Log "视觉响应的JSON不完整，重新获取简短的拥堵判断: $($file.Name)"
                    $sceneFormat = @{
                        type = 'object'; required = @('scene_assessment')
                        properties = @{ scene_assessment = @{
                            type = 'object'; required = @('congestion_level', 'confidence', 'evidence')
                            properties = @{
                                congestion_level = @{ type = 'string'; enum = @('light', 'medium', 'heavy') }
                                confidence = @{ type = 'string'; enum = @('low', 'medium', 'high') }
                                evidence = @{ type = 'string' }
                            }
                        } }
                    }
                    $scenePrompt = '只判断事件球机拥堵等级与置信度。证据最多50字，只返回指定结构的JSON，不生成限速候选。'
                    $sceneInput = "同期图像与 spatial_observations 逐项对应。请判读 role=incident 的球机。`nOBSERVATION_JSON:`n$observationJson"
                    $sceneRaw = Invoke-Ollama $images $scenePrompt $sceneInput 512 '补取拥堵判断' $sceneFormat
                    $scenePath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_拥堵判断_补取响应.txt')
                    [IO.File]::WriteAllText($scenePath, $sceneRaw, $Utf8NoBom)
                    try {
                        $responseDocument = $sceneRaw | ConvertFrom-Json
                        if ($responseDocument.scene_assessment.congestion_level -notin @('light', 'medium', 'heavy')) {
                            throw '补取响应缺少合法拥堵等级'
                        }
                    } catch {
                        Write-Log "补取拥堵判断仍不完整，本事件停止自动重试: $($file.Name)"
                        Set-DynamicProperty $State.processed $key (Get-Date).ToString('o')
                        Write-JsonAtomic $StatePath $State
                        break
                    }
                }
                $document = Normalize-CandidateDocument $responseDocument $observation
                $level = [string]$document.scene_assessment.congestion_level
                $candidateError = if ($level -ne 'light') { Get-CandidateValidationError $document }
                if ($candidateError) {
                    Write-Log "首轮候选无效，按具体桩号范围修正一次: $candidateError"
                    $followupPrompt = '只输出紧凑JSON：{"candidates":[{"strategy":"conservative_smooth","actions":[{"from_stake":"K...","to_stake":"K...","speed_mps":30.6,"reason":"简短理由"}]},{"strategy":"balanced","actions":[...]},{"strategy":"upstream_metering","actions":[...]}]}。恰好三个不同方案，省略camera、scene_assessment、decision等固定字段，由程序补齐。所有区间必须完全处于上游桩号至事件桩号，严禁越过事件桩号进入下游；区间数值升序且不重叠；速度只能是30.6或27.8，沿行车方向非递增。不要解释或SUMO结论。'
                    $followupInput = "首轮校验未通过：$candidateError。$bounds 请只返回修正后的 candidates 数组。场景判断保持原样。"
                    $followupRaw = Invoke-Ollama @() $followupPrompt $followupInput 1024 '修正ToT候选'
                    $followupPath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_ToT候选_补全响应.txt')
                    [IO.File]::WriteAllText($followupPath, $followupRaw, $Utf8NoBom)
                    try {
                        $followup = $followupRaw | ConvertFrom-Json
                        $completedCandidates = @(
                            foreach ($proposal in ($followup.candidates | Where-Object { $_ })) {
                                [pscustomobject]@{
                                    strategy = [string]$proposal.strategy
                                    semantic_evaluation = $proposal.semantic_evaluation
                                    decision = [pscustomobject]@{
                                        control_plan = [pscustomobject]@{
                                            actions = @($proposal.actions | Where-Object { $_ })
                                            reasoning = '由大模型修正限速动作，待SUMO验证'
                                        }
                                    }
                                }
                            }
                        )
                        Set-DynamicProperty $document 'candidates' $completedCandidates
                        Set-DynamicProperty $document 'candidate_generation_source' 'llm_text_followup'
                        $document = Normalize-CandidateDocument $document $observation
                        $candidateError = Get-CandidateValidationError $document
                    } catch {
                        $candidateError = $_.Exception.Message
                    }
                }
                if (-not $candidateError) {
                    Write-TestReplay $replayPath ([pscustomobject]@{
                        scene_assessment = $document.scene_assessment
                        candidates = $document.candidates
                        candidate_generation_source = $document.candidate_generation_source
                    })
                }
            }
            $level = [string]$document.scene_assessment.congestion_level
            $analysisPath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_拥堵分析.json')
            Write-JsonAtomic $analysisPath ([pscustomobject]@{
                schema_version = 'congestion-analysis-v1'; case_id = $observation.case_id
                generated_at = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'); camera = $observation.camera
                scene_assessment = $document.scene_assessment; traffic_context = $document.traffic_context
                source_observation = $file.Name
                candidate_validation_error = $candidateError
            })
            if ($level -eq 'light') {
                Write-Log "无管控任务: $($file.Name) -> 轻度/畅通"
            } elseif ($candidateError) {
                Write-Log "候选修正后仍未通过校验，本事件不提交SUMO: $candidateError"
            } elseif (-not $isTest -and (Is-QuietDuplicate $State $observation $level)) {
                $linkPath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_事件关联.json')
                Write-JsonAtomic $linkPath ([pscustomobject]@{
                    schema_version = 'event-link-v1'; case_id = $observation.case_id
                    status = 'suppressed_duplicate'; reason = "同一球机同一拥堵等级在${EventQuietMinutes}分钟安静期内，不重复覆盖前一决策"
                    camera = $observation.camera; congestion_level = $level
                })
                Write-Log "重复事件已抑制: $($file.Name) level=$level"
            } else {
                $candidatePath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_ToT候选.json')
                Write-JsonAtomic $candidatePath $document
                if (-not $isTest) { Record-Event $State $observation $level }
                Write-Log "ToT候选完成: $($file.Name) -> $([IO.Path]::GetFileName($candidatePath))"
            }
            Set-DynamicProperty $State.processed $key (Get-Date).ToString('o')
            Write-JsonAtomic $StatePath $State
            $count++
        } catch {
            Write-Log "拥堵分析失败 $($file.Name): $($_.Exception.Message)"
        }
        break
    }
    return $count
}

function Process-Revisions($State) {
    $count = 0
    $prompt = Get-Content -LiteralPath $RevisionPromptFile -Raw -Encoding UTF8
    $validations = @(Get-ChildItem -LiteralPath $OutputDir -Recurse -File -Filter '*_ToT验证.json' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime)
    foreach ($file in $validations) {
        $base = $file.Name.Substring(0, $file.Name.Length - '_ToT验证.json'.Length)
        $revisionPath = Join-Path $file.DirectoryName ($base + '_ToT修订.json')
        $finalPath = Join-Path $file.DirectoryName ($base + '_ToT最终.json')
        if ((Test-Path -LiteralPath $revisionPath) -or (Test-Path -LiteralPath $finalPath)) { continue }
        try {
            $validation = Read-Json $file.FullName
            if (@($validation.revision_requests).Count -eq 0) { continue }
            $candidatePath = Join-Path $file.DirectoryName ($base + '_ToT候选.json')
            if (-not (Test-Path -LiteralPath $candidatePath -PathType Leaf)) { continue }
            $candidate = Read-Json $candidatePath
            $requests = @($validation.revision_requests)
            $compact = @($requests | ForEach-Object {
                [pscustomobject]@{
                    candidate_id = $_.candidate_id
                    original_actions = $_.original_decision.control_plan.actions
                    feedback = $_.feedback
                    scenarios = @($_.scenario_results | ForEach-Object {
                        [pscustomobject]@{
                            profile = $_.profile.profile_id; verdict = $_.verdict
                            score = $_.performance_score; reasons = $_.reasons
                            throughput = $_.metrics.throughput_vehicles
                            baseline_throughput = $_.baseline_metrics.throughput_vehicles
                            delay = $_.metrics.time_loss_area_per_step
                            baseline_delay = $_.baseline_metrics.time_loss_area_per_step
                        }
                    })
                }
            })
            $revisionPrompt = '只输出紧凑JSON：{"revisions":[{"revision_of":"原候选ID","actions":[{"from_stake":"K...","to_stake":"K...","speed_mps":30.6,"reason":"简短理由"}]}]}。只修订请求中的方案，数量必须相同。限速仅能在上游桩号至拥堵事件桩号之间；区间不重叠，按桩号升序；速度只能30.6或27.8。请依据SUMO相对基准的通过量与延误调整，不能声称已通过仿真。不要复制camera、scene_assessment等固定字段。'
            $userText = "上游桩号=$([string]$candidate.traffic_context.spatial_observations[0].camera.stake)；事件桩号=$([string]$candidate.camera.stake)；行车方向=$([string]$candidate.camera.travel_direction)。SUMO反馈=" + ($compact | ConvertTo-Json -Depth 12 -Compress)
            $replayPath = if ($candidate.traffic_context.synthetic_flow_fixture) {
                Get-TestReplayPath 'revision' $revisionPrompt $userText @()
            }
            $record = Read-TestReplay $replayPath
            Write-Log "开始按SUMO反馈修订: $($file.Name)"
            $proposal = if ($record) {
                Write-Log "复用测试修订: $([IO.Path]::GetFileName($replayPath))"
                $record
            } else {
                $raw = Invoke-Ollama @() $revisionPrompt $userText 1024 'ToT修订'
                $rawPath = Join-Path $file.DirectoryName ($base + '_ToT修订_原始响应.txt')
                [IO.File]::WriteAllText($rawPath, $raw, $Utf8NoBom)
                $raw | ConvertFrom-Json
            }
            $document = [pscustomobject]@{
                schema_version = 'tot-revisions-v1'; case_id = $candidate.case_id
                camera = $candidate.camera; revisions = @()
            }
            $index = 0
            foreach ($revision in @($proposal.revisions)) {
                $index++
                $requested = $requests[$index - 1]
                $revisionId = ([string]$requested.candidate_id) + '_rev1'
                if (@($revision.actions).Count -eq 0) { throw "大模型修订${index}缺少actions" }
                $document.revisions += [pscustomobject]@{
                    revision_of = [string]$requested.candidate_id
                    revision_id = $revisionId; candidate_id = $revisionId
                    strategy = 'llm_revision'; semantic_evaluation = $revision.semantic_evaluation
                    decision = [pscustomobject]@{
                        schema_version = 'stake-control-v1'; camera = $candidate.camera
                        scene_assessment = $candidate.scene_assessment
                        control_plan = [pscustomobject]@{
                            plan_id = $revisionId; control_interval_s = 180
                            actions = @($revision.actions); reasoning = '根据SUMO反馈由大模型修订，待复验'
                        }
                    }
                }
            }
            if (@($document.revisions).Count -ne @($validation.revision_requests).Count) { throw '修订数量与SUMO请求数量不一致' }
            Write-JsonAtomic $revisionPath $document
            if (-not $record) { Write-TestReplay $replayPath $proposal }
            Write-Log "ToT修订完成: $([IO.Path]::GetFileName($revisionPath))"
            $count++
        } catch {
            Write-Log "ToT修订失败 $($file.Name): $($_.Exception.Message)"
        }
    }
    return $count
}

$mutex = New-Object System.Threading.Mutex($false, 'Local\TRIP_ToT_Analyzer')
if (-not $mutex.WaitOne(0)) { Write-Log '已有ToT分析器在运行，本实例退出'; exit 0 }
Write-Log "拥堵ToT分析器启动: OutputDir=$OutputDir ScreenshotRoot=$ScreenshotRoot Model=$Model（无独立复核阶段）"
try {
    do {
        $state = Read-State
        $handled = (Process-Observations $state) + (Process-Revisions $state)
        Write-JsonAtomic $StatePath $state
        if ($Once) {
            if ($handled -eq 0) { Write-Log '本轮没有新交通状态或修订任务' }
            break
        }
        Start-Sleep -Seconds ([Math]::Max(2, $PollSec))
    } while ($true)
} finally {
    try { $mutex.ReleaseMutex() } catch { }
}
Write-Log 'ToT分析器退出'
exit 0
