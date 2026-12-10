#requires -Version 5.1
<#
  TRIP 拥堵 ToT 分析器
  香橙派 *_交通状态.json + 工作电脑三球机各12帧原图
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
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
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

function Invoke-Ollama($Images, [string]$SystemPrompt, [string]$UserText, [int]$NumPredict, [string]$Stage) {
    $message = [ordered]@{ role = 'user'; content = "/no_think`n" + $UserText }
    if (@($Images).Count -gt 0) { $message.images = @($Images) }
    $body = [ordered]@{
        model = $Model
        stream = $false
        think = $false
        format = 'json'
        keep_alive = '30m'
        messages = @(
            [ordered]@{ role = 'system'; content = $SystemPrompt },
            $message
        )
        options = [ordered]@{ temperature = 0.1; num_predict = $NumPredict; num_ctx = $ContextSize }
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

function Get-ImagePayloads($Observation) {
    Add-Type -AssemblyName System.Drawing
    $items = @()
    foreach ($site in @($Observation.spatial_observations)) {
        $source = @($site.source_images | Sort-Object sequence)[-1]
        $folder = [string]$site.camera_folder
        $path = Join-Path (Join-Path $ScreenshotRoot $folder) ([string]$source.file_name)
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "找不到球机原图: $path" }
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
    if ($items.Count -ne 3) { throw "合并事件必须对应上中下游各一张原图，实际=$($items.Count)" }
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
    $groupScript = Join-Path $PSScriptRoot 'group_observations.py'
    if (-not (Test-Path -LiteralPath $groupScript -PathType Leaf)) { throw "缺少三球机分组脚本: $groupScript" }
    & python $groupScript $OutputDir
    if ($LASTEXITCODE -ne 0) { throw '三球机分组失败' }
    $files = @(Get-ChildItem -LiteralPath $OutputDir -Recurse -File -Filter 'group_*_交通状态.json' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
    foreach ($file in $files) {
        $key = Get-FileKey $file
        if ($State.processed.PSObject.Properties[$key]) { continue }
        try {
            $observation = Read-Json $file.FullName
            if ([string]$observation.schema_version -ne 'traffic-observation-group-v1') { throw '不是三球机合并观测' }
            if ([string]$observation.flow_schema_version -ne 'flow-v2') {
                Set-DynamicProperty $State.processed $key (Get-Date).ToString('o')
                Write-JsonAtomic $StatePath $State
                continue
            }
            if (Is-QuietHeuristicDuplicate $State $observation) {
                Set-DynamicProperty $State.processed $key (Get-Date).ToString('o')
                Write-JsonAtomic $StatePath $State
                Write-Log "同类队列观测复用安静期，跳过大模型: $($file.Name)"
                continue
            }
            $images = Get-ImagePayloads $observation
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
                        frame_counts = @($_.frame_metrics | ForEach-Object { $_.vehicle_count })
                    }
                })
            }
            $userText = "以下3张缩略图依次为同方向上游、中间、下游球机的同期图；JSON包含每台球机一分钟内12帧的车辆数、跨线流量质量标记和汇总观测。请综合三处观测判断中间球机拥堵，并生成一组3个候选。camera只能复制中间球机，禁止OCR；不要自行把画面车辆数换算成每小时流量。`nOBSERVATION_JSON:`n" + ($summary | ConvertTo-Json -Depth 15 -Compress)
            Write-Log "开始三球机合并拥堵分析: $($file.Name)"
            $raw = Invoke-Ollama $images $prompt $userText $CandidateNumPredict '拥堵判读与ToT候选'
            $rawPath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_ToT候选_原始响应.txt')
            [IO.File]::WriteAllText($rawPath, $raw, $Utf8NoBom)
            $document = $raw | ConvertFrom-Json
            if ([string]$document.scene_assessment.congestion_level -in @('medium', 'heavy') -and @($document.candidates).Count -ne 3) {
                $followupPrompt = '只输出紧凑JSON：{"candidates":[{"strategy":"conservative_smooth","actions":[{"from_stake":"K...","to_stake":"K...","speed_mps":30.6,"reason":"简短理由"}]},{"strategy":"balanced","actions":[...]},{"strategy":"upstream_metering","actions":[...]}]}。恰好三个不同方案，省略camera、scene_assessment、decision等固定字段，由程序补齐。所有区间必须完全处于上游桩号至事件桩号，严禁越过事件桩号进入下游；区间数值升序且不重叠；速度只能是30.6或27.8，沿行车方向非递增。不要解释或SUMO结论。'
                $followupInput = '上一步你只输出了场景判断，漏掉了候选。现在只补全candidates数组，不要重述场景。camera和scene_assessment逐字段复制输入。上游桩号=' + [string]$observation.spatial_observations[0].camera.stake + '；事件桩号=' + [string]$observation.camera.stake + '；限速区间只能位于上游至事件桩号，合法速度30.6或27.8m/s，沿行车方向非递增，区间不能重叠。输入=' + (([pscustomobject]@{ camera=$observation.camera; scene_assessment=$document.scene_assessment; spatial_observations=$summary.spatial_observations }) | ConvertTo-Json -Depth 12 -Compress)
                $followupRaw = Invoke-Ollama @() $followupPrompt $followupInput 1024 '补全ToT候选'
                $followupPath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_ToT候选_补全响应.txt')
                [IO.File]::WriteAllText($followupPath, $followupRaw, $Utf8NoBom)
                $followup = $followupRaw | ConvertFrom-Json
                if (@($followup.candidates).Count -ne 3) { throw '大模型补全后仍未返回3个候选' }
                $completedCandidates = @()
                $candidateIndex = 0
                foreach ($proposal in @($followup.candidates)) {
                    $candidateIndex++
                    $actions = @($proposal.actions)
                    if ($actions.Count -eq 0) { throw "大模型候选${candidateIndex}缺少actions" }
                    $completedCandidates += [pscustomobject]@{
                        candidate_id = "candidate_$candidateIndex"
                        strategy = [string]$proposal.strategy
                        semantic_evaluation = $proposal.semantic_evaluation
                        decision = [pscustomobject]@{
                            schema_version = 'stake-control-v1'; camera = $observation.camera
                            scene_assessment = $document.scene_assessment
                            control_plan = [pscustomobject]@{
                                plan_id = "tot_candidate_$candidateIndex"; control_interval_s = 180
                                actions = $actions; reasoning = '由大模型生成限速动作，待SUMO验证'
                            }
                        }
                    }
                }
                Set-DynamicProperty $document 'candidates' $completedCandidates
                Set-DynamicProperty $document 'candidate_generation_source' 'llm_text_followup'
                Write-Log '视觉阶段漏候选，纯文本大模型已补全3个候选'
            }
            $document = Normalize-CandidateDocument $document $observation
            $level = [string]$document.scene_assessment.congestion_level
            $analysisPath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_拥堵分析.json')
            Write-JsonAtomic $analysisPath ([pscustomobject]@{
                schema_version = 'congestion-analysis-v1'; case_id = $observation.case_id
                generated_at = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'); camera = $observation.camera
                scene_assessment = $document.scene_assessment; traffic_context = $document.traffic_context
                source_observation = $file.Name
            })
            if ($level -eq 'light') {
                Write-Log "无管控任务: $($file.Name) -> 轻度/畅通"
            } elseif (Is-QuietDuplicate $State $observation $level) {
                $linkPath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_事件关联.json')
                Write-JsonAtomic $linkPath ([pscustomobject]@{
                    schema_version = 'event-link-v1'; case_id = $observation.case_id
                    status = 'suppressed_duplicate'; reason = "同一球机同一拥堵等级在${EventQuietMinutes}分钟安静期内，不重复覆盖前一决策"
                    camera = $observation.camera; congestion_level = $level
                })
                Write-Log "重复事件已抑制: $($file.Name) level=$level"
            } else {
                Test-CandidateDocument $document
                $candidatePath = Join-Path $file.DirectoryName ($file.BaseName.Replace('_交通状态', '') + '_ToT候选.json')
                Write-JsonAtomic $candidatePath $document
                Record-Event $State $observation $level
                Write-Log "ToT候选完成: $($file.Name) -> $([IO.Path]::GetFileName($candidatePath))"
            }
            Set-DynamicProperty $State.processed $key (Get-Date).ToString('o')
            Write-JsonAtomic $StatePath $State
            $count++
        } catch {
            Write-Log "拥堵分析失败 $($file.Name): $($_.Exception.Message)"
        }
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
            Write-Log "开始按SUMO反馈修订: $($file.Name)"
            $raw = Invoke-Ollama @() $revisionPrompt $userText 1024 'ToT修订'
            $rawPath = Join-Path $file.DirectoryName ($base + '_ToT修订_原始响应.txt')
            [IO.File]::WriteAllText($rawPath, $raw, $Utf8NoBom)
            $proposal = $raw | ConvertFrom-Json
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
