/*
 * ★ 接口层派生逻辑（设计文档 C.5 / C.3 / E4 取图规则 / P3 梯度 / V5 diff / C5 三球机分组）。
 *
 * 这里做的是「后端该做但当前没有后端」的事：
 *   - 根据各阶段文件是否存在，推导六阶段状态 / 阶段耗时 / 在途或阻塞
 *   - 推导前端业务状态 status（≠ tot-final-v1.status）
 *   - 按 R1 规则解析事件图片
 *   - 计算限速梯度、修订 diff、三球机分组、上游范围、km/h 换算
 *
 * ★ 页面只渲染本模块的产出，绝不自己推导。切换到真实数据源时，
 *   这些逻辑由后端实现并返回同样结构（见 README「接入真实数据」）。
 *
 * 输入：raw = {
 *   eventId, cameraFolder, files: {observation, analysis, link, candidates,
 *          validation, revisions, final, finalDecision}, mtimes: {role: 'YYYY-MM-DD HH:mm:ss'},
 *   fileNames: {role: 'group_xxx_ToT最终.json'}, imageMap: {...}, ops: [...], refNow
 * }
 */
(function (TRIP) {
  'use strict';

  var F = TRIP.format;

  var STAGE_KEYS = ['screenshot', 'yolo', 'analysis', 'validation', 'revision', 'final'];
  var STAGE_NAMES = {
    screenshot: '原始截图', yolo: 'YOLO 识别', analysis: '研判与候选',
    validation: 'SUMO 验证', revision: '大模型修订', final: '最终方案'
  };

  var UPSTREAM_NJ_FROM = 'K2097+291';   /* 南京方向上游起点 */
  var UPSTREAM_HZ_TO = 'K2112+116';     /* 杭州方向上游终点 */
  var REFERENCE_SPEED_MPS = 33.33;      /* 当前默认限速（≈120 km/h） */
  var MAX_DELTA_MPS = 5.6;              /* 单周期最大降幅 */
  var ALLOWED_SPEEDS = [13.9, 16.7, 19.4, 22.2, 25.0, 27.8, 30.6, 33.33];
  var FIRST_CYCLE_SPEEDS = [27.8, 30.6];
  var ORIGINAL_IMAGE_KEEP_MIN = 30;     /* 原图保留 30 分钟 */
  var VALIDATION_BLOCK_MIN = 10;        /* 候选生成后无验证文件超 10 分钟 → 阻塞 */
  var REVISION_BLOCK_MIN = 15;          /* 请求修订后无修订文件超 15 分钟 → 阻塞 */

  /* ================= 基础映射（snake_case → 契约 camelCase） ================= */

  function mapCamera(cam) {
    if (!cam) { return null; }
    return {
      cameraId: cam.camera_id || null,
      stake: cam.stake || null,
      road: cam.road || null,
      carriageway: cam.carriageway || null,
      travelDirection: cam.travel_direction || null,
      corridorId: cam.corridor_id || null
    };
  }

  function mapScene(sa) {
    if (!sa) { return null; }
    return {
      hasIncident: !!sa.has_incident,
      incidentType: sa.incident_type || null,
      congestionLevel: sa.congestion_level || null,
      confidence: sa.confidence || null,
      incidentStake: sa.incident_stake === undefined ? null : sa.incident_stake,
      affectedLanes: sa.affected_lanes || [],
      blockedLaneCount: sa.blocked_lane_count || 0,
      blockingDegree: sa.blocking_degree || 'none',
      severity: sa.severity || null,
      evidence: sa.evidence || '',
      additionalRisks: sa.additional_risks || '',
      humanRecommendations: sa.human_recommendations || ''
    };
  }

  function mapFlow(f) {
    if (!f) { return null; }
    var out = { status: f.status || 'unknown' };
    if (f.status === 'estimated') {
      out.method = f.method || null;
      out.crossings = f.crossings === undefined ? null : f.crossings;
      out.observationSpanS = f.observation_span_s === undefined ? null : f.observation_span_s;
      out.flowVehPerHourPerDirection = f.flow_veh_per_hour_per_direction === undefined ? null : f.flow_veh_per_hour_per_direction;
      out.forecastHorizonS = f.forecast_horizon_s === undefined ? null : f.forecast_horizon_s;
      out.forecastMethod = f.forecast_method || null;
      out.matchFraction = f.match_fraction === undefined ? null : f.match_fraction;
      out.axis = f.axis || null;
      out.motionSign = f.motion_sign === undefined ? null : f.motion_sign;
      out.countLineNormalized = f.count_line_normalized === undefined ? null : f.count_line_normalized;
      out.minCrossingDisplacement = f.min_crossing_displacement === undefined ? null : f.min_crossing_displacement;
      out.reason = null;
    } else {
      out.reason = f.reason || '跨线流量估计不可用';
      out.matchFraction = f.match_fraction === undefined ? null : f.match_fraction;
      out.crossings = f.crossings === undefined ? null : f.crossings;
    }
    return out;
  }

  function mapAggregate(agg) {
    if (!agg) { return null; }
    return {
      meanVehicleCount: agg.mean_vehicle_count === undefined ? null : agg.mean_vehicle_count,
      maxVehicleCount: agg.max_vehicle_count === undefined ? null : agg.max_vehicle_count,
      meanBoxOccupancy: agg.mean_box_occupancy === undefined ? null : agg.mean_box_occupancy,
      medianCenterDisplacement: agg.median_center_displacement === undefined ? null : agg.median_center_displacement,
      matchedVehiclePairs: agg.matched_vehicle_pairs === undefined ? null : agg.matched_vehicle_pairs,
      stationaryRatio: agg.stationary_ratio === undefined ? null : agg.stationary_ratio,
      meanDetectionConfidence: agg.mean_detection_confidence === undefined ? null : agg.mean_detection_confidence,
      heuristicLevel: agg.heuristic_level || null,
      methodNote: agg.method_note || ''
    };
  }

  function mapAction(a) {
    if (!a) { return null; }
    return {
      fromStake: a.from_stake || null,
      toStake: a.to_stake || null,
      speedMps: a.speed_mps === undefined ? null : a.speed_mps,
      speedKmh: F.speedKmh(a.speed_mps),
      reason: a.reason || ''
    };
  }

  function mapActions(list) {
    var out = [];
    for (var i = 0; i < (list || []).length; i++) { out.push(mapAction(list[i])); }
    return out;
  }

  function mapSemantic(se) {
    if (!se) { return null; }
    var g = se.goal_alignment, s = se.state_consistency, c = se.causal_logic, f = se.field_completeness;
    var score = null;
    if (isFinite(g) && isFinite(s) && isFinite(c) && isFinite(f)) {
      score = 0.35 * g / 4 + 0.25 * s / 4 + 0.20 * c / 4 + 0.20 * f / 4;
    }
    return {
      goalAlignment: g === undefined ? null : g,
      stateConsistency: s === undefined ? null : s,
      causalLogic: c === undefined ? null : c,
      fieldCompleteness: f === undefined ? null : f,
      score: score,
      evidence: se.evidence || {}
    };
  }

  function mapDecision(d) {
    if (!d) { return null; }
    var plan = d.control_plan || {};
    return {
      schemaVersion: d.schema_version || null,
      camera: mapCamera(d.camera),
      sceneAssessment: mapScene(d.scene_assessment),
      controlPlan: {
        planId: plan.plan_id || null,
        controlIntervalS: plan.control_interval_s === undefined ? null : plan.control_interval_s,
        actions: mapActions(plan.actions),
        reasoning: plan.reasoning || ''
      }
    };
  }

  function mapCandidate(c, round) {
    if (!c) { return null; }
    var decision = c.decision || {};
    var plan = decision.control_plan || {};
    return {
      candidateId: c.candidate_id || null,
      strategy: c.strategy || null,
      round: round || 'initial',
      revisionOf: c.revision_of || null,
      planId: plan.plan_id || null,
      controlIntervalS: plan.control_interval_s === undefined ? null : plan.control_interval_s,
      actions: mapActions(plan.actions),
      reasoning: plan.reasoning || '',
      semanticEvaluation: mapSemantic(c.semantic_evaluation)
    };
  }

  var METRIC_KEYS = ['steps', 'time_loss_area_s', 'time_loss_area_per_step', 'mean_speed_mps', 'mean_speed_ratio',
    'mean_occupancy_percent', 'mean_halting_vehicles', 'max_halting_vehicles', 'queue_growth_vehicles',
    'throughput_vehicles', 'arrived', 'departed', 'collisions', 'teleports', 'emergency_stops'];
  var METRIC_CAMEL = {
    steps: 'steps', time_loss_area_s: 'timeLossAreaS', time_loss_area_per_step: 'timeLossAreaPerStep',
    mean_speed_mps: 'meanSpeedMps', mean_speed_ratio: 'meanSpeedRatio',
    mean_occupancy_percent: 'meanOccupancyPercent', mean_halting_vehicles: 'meanHaltingVehicles',
    max_halting_vehicles: 'maxHaltingVehicles', queue_growth_vehicles: 'queueGrowthVehicles',
    throughput_vehicles: 'throughputVehicles', arrived: 'arrived', departed: 'departed',
    collisions: 'collisions', teleports: 'teleports', emergency_stops: 'emergencyStops'
  };
  /* 指标中文名与单位（15 项） */
  var METRIC_META = {
    steps: { label: '仿真步数', unit: '步', digits: 0 },
    timeLossAreaS: { label: '时间损失面积', unit: 's', digits: 1 },
    timeLossAreaPerStep: { label: '单位步时间损失', unit: 's/步', digits: 2 },
    meanSpeedMps: { label: '平均速度', unit: 'm/s', digits: 2 },
    meanSpeedRatio: { label: '速度/允许速度', unit: '', digits: 3 },
    meanOccupancyPercent: { label: '平均占有率', unit: '%', digits: 2 },
    meanHaltingVehicles: { label: '平均停车车辆', unit: '辆', digits: 2 },
    maxHaltingVehicles: { label: '最大排队车辆', unit: '辆', digits: 0 },
    queueGrowthVehicles: { label: '排队增长', unit: '辆', digits: 2 },
    throughputVehicles: { label: '下游断面通过', unit: '辆', digits: 0 },
    arrived: { label: '到达终点', unit: '辆', digits: 0 },
    departed: { label: '出发车辆', unit: '辆', digits: 0 },
    collisions: { label: '碰撞数', unit: '次', digits: 0 },
    teleports: { label: '传送数', unit: '次', digits: 0 },
    emergencyStops: { label: '紧急停车/急减速', unit: '次', digits: 0 }
  };

  function mapMetrics(m) {
    if (!m) { return null; }
    var out = {};
    for (var i = 0; i < METRIC_KEYS.length; i++) {
      var k = METRIC_KEYS[i];
      out[METRIC_CAMEL[k]] = m[k] === undefined ? null : m[k];
    }
    return out;
  }

  function mapParentSnapshot(ps) {
    if (!ps) { return null; }
    return {
      mode: ps.mode || null,
      cameraStake: ps.camera_stake || null,
      meanVehicleCount: ps.mean_vehicle_count === undefined ? null : ps.mean_vehicle_count,
      firstFrameVehicleCount: ps.first_frame_vehicle_count === undefined ? null : ps.first_frame_vehicle_count,
      spatialObservations: (ps.spatial_observations || []).map(function (so) {
        return { role: so.role || null, stake: so.stake || null,
                 firstFrameVehicleCount: so.first_frame_vehicle_count === undefined ? null : so.first_frame_vehicle_count,
                 stationaryRatio: so.stationary_ratio === undefined ? null : so.stationary_ratio };
      }),
      stationaryRatio: ps.stationary_ratio === undefined ? null : ps.stationary_ratio,
      medianCenterDisplacement: ps.median_center_displacement === undefined ? null : ps.median_center_displacement,
      targetVisibleVehicles: ps.target_visible_vehicles === undefined ? null : ps.target_visible_vehicles,
      targetHaltingVehicles: ps.target_halting_vehicles === undefined ? null : ps.target_halting_vehicles,
      actualHaltingVehicles: ps.actual_halting_vehicles === undefined ? null : ps.actual_halting_vehicles,
      queueSpeedMps: ps.queue_speed_mps === undefined ? null : ps.queue_speed_mps,
      reconstructionSteps: ps.reconstruction_steps === undefined ? null : ps.reconstruction_steps,
      reconstructionReachedTarget: ps.reconstruction_reached_target === undefined ? null : !!ps.reconstruction_reached_target,
      bottleneckLanes: ps.bottleneck_lanes || [],
      bottleneckZones: ps.bottleneck_zones || [],
      heldBottleneckLeads: ps.held_bottleneck_leads || {},
      branchBottleneckSteps: ps.branch_bottleneck_steps === undefined ? null : ps.branch_bottleneck_steps
    };
  }

  function mapScenarioResult(sr) {
    if (!sr) { return null; }
    var p = sr.profile || {};
    return {
      candidateId: sr.candidate_id || null,
      profile: {
        profileId: p.profile_id || null,
        weight: p.weight === undefined ? null : p.weight,
        flowVehPerHourPerDirection: p.flow_veh_per_hour_per_direction === undefined ? null : p.flow_veh_per_hour_per_direction,
        source: p.source || null
      },
      verdict: sr.verdict || null,
      performanceScore: sr.performance_score === undefined ? null : sr.performance_score,
      reasons: sr.reasons || [],
      metrics: mapMetrics(sr.metrics),
      baselineMetrics: mapMetrics(sr.baseline_metrics),
      relativeComponents: {
        timeLoss: sr.relative_components ? sr.relative_components.time_loss : null,
        queueGrowth: sr.relative_components ? sr.relative_components.queue_growth : null,
        throughput: sr.relative_components ? sr.relative_components.throughput : null,
        occupancy: sr.relative_components ? sr.relative_components.occupancy : null,
        halting: sr.relative_components ? sr.relative_components.halting : null
      },
      parentSnapshot: mapParentSnapshot(sr.parent_snapshot)
    };
  }

  function mapAggregateResult(r, round) {
    if (!r) { return null; }
    return {
      candidateId: r.candidate_id || null,
      round: round || 'initial',
      verdict: r.verdict || null,
      semanticScore: r.semantic_score === undefined ? null : r.semantic_score,
      simulationScore: r.simulation_score === undefined ? null : r.simulation_score,
      combinedScore: r.combined_score === undefined ? null : r.combined_score,
      feedback: r.feedback || [],
      decision: mapDecision(r.decision),
      scenarioResults: (r.scenario_results || []).map(mapScenarioResult)
    };
  }

  function mapRankingItem(r, selectedId) {
    return {
      candidateId: r.candidate_id || null,
      verdict: r.verdict || null,
      semanticScore: r.semantic_score === undefined ? null : r.semantic_score,
      simulationScore: r.simulation_score === undefined ? null : r.simulation_score,
      combinedScore: r.combined_score === undefined ? null : r.combined_score,
      feedback: r.feedback || [],
      isSelected: !!selectedId && r.candidate_id === selectedId
    };
  }

  /* ================= 文件时间 ================= */
  function fileTime(raw, role) {
    var files = raw.files || {};
    var payload = files[role];
    if (payload && payload.generated_at) { return payload.generated_at; }
    return (raw.mtimes && raw.mtimes[role]) || null;
  }

  /*
   * 观测内容兜底：合并观测文件缺失时，候选/最终文件里的 traffic_context
   * 带着同一份三球机观测（decision_watcher.py:112,154），可作为图片来源与交通上下文。
   * 注意：六阶段状态仍严格按「文件是否存在」推导（设计文档 C.5），不使用本兜底。
   */
  function observationOf(raw) {
    var files = raw.files || {};
    if (files.observation && !files.observation.__corrupted) { return files.observation; }
    var sources = [files.candidates, files.final, files.analysis];
    for (var i = 0; i < sources.length; i++) {
      var src = sources[i];
      if (src && !src.__corrupted && src.traffic_context && src.traffic_context.spatial_observations) {
        return src.traffic_context;
      }
    }
    return null;
  }

  /* 候选是否真的存在：light 事件的 _ToT候选.json 里 candidates 为空数组（设计文档 A.2.6） */
  function hasCandidates(raw) {
    var c = raw.files ? raw.files.candidates : null;
    return !!c && !c.__corrupted && (c.candidates || []).length > 0;
  }

  function caseIdOf(raw) {
    var files = raw.files || {};
    var order = ['final', 'candidates', 'validation', 'analysis', 'link', 'observation'];
    for (var i = 0; i < order.length; i++) {
      var p = files[order[i]];
      if (p && !p.__corrupted && p.case_id) { return p.case_id; }
    }
    return raw.caseId || null;
  }

  function minEpoch(obs) {
    var best = null;
    function scan(list) {
      for (var i = 0; i < (list || []).length; i++) {
        var e = list[i].captured_at_epoch;
        if (isFinite(e) && (best === null || e < best)) { best = e; }
      }
    }
    if (obs) {
      scan(obs.frame_metrics);
      for (var j = 0; j < (obs.spatial_observations || []).length; j++) { scan(obs.spatial_observations[j].frame_metrics); }
    }
    return best;
  }

  function maxEpoch(obs) {
    var best = null;
    function scan(list) {
      for (var i = 0; i < (list || []).length; i++) {
        var e = list[i].captured_at_epoch;
        if (isFinite(e) && (best === null || e > best)) { best = e; }
      }
    }
    if (obs) {
      scan(obs.frame_metrics);
      for (var j = 0; j < (obs.spatial_observations || []).length; j++) { scan(obs.spatial_observations[j].frame_metrics); }
    }
    return best;
  }

  function epochToText(epoch) {
    if (!isFinite(epoch)) { return null; }
    var d = new Date(epoch * 1000);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
           p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function minutesBetween(from, to) {
    var a = F.parseTime(from), b = F.parseTime(to);
    if (!a || !b) { return null; }
    return (b.getTime() - a.getTime()) / 60000;
  }

  /* ================= 阻塞原因 ================= */
  function deriveBlockedReason(raw, refNow) {
    var files = raw.files || {};
    var obs = observationOf(raw);
    if (!hasCandidates(raw) || files.validation) { return null; }

    var flow = obs ? obs.flow_prediction : null;
    if (flow && flow.status !== 'estimated') {
      return { code: 'FLOW_UNCALIBRATED', message: F.text('blockedCode', 'FLOW_UNCALIBRATED'),
               detail: flow.reason || '', advice: F.BLOCKED_ADVICE.FLOW_UNCALIBRATED };
    }
    if (flow && flow.status === 'estimated') {
      var v = Number(flow.flow_veh_per_hour_per_direction);
      if (isFinite(v) && (v < 60 || v > 3600)) {
        return { code: 'FLOW_OUT_OF_RANGE', message: F.text('blockedCode', 'FLOW_OUT_OF_RANGE'),
                 detail: '预测流量 ' + v + ' veh/h/方向。', advice: F.BLOCKED_ADVICE.FLOW_OUT_OF_RANGE };
      }
    }
    var age = minutesBetween(fileTime(raw, 'candidates'), refNow);
    if (age !== null && age > VALIDATION_BLOCK_MIN) {
      return { code: 'VALIDATION_TIMEOUT', message: F.text('blockedCode', 'VALIDATION_TIMEOUT'),
               detail: '候选生成后 ' + Math.round(age) + ' 分钟仍无验证结果文件。',
               advice: F.BLOCKED_ADVICE.VALIDATION_TIMEOUT };
    }
    return null;
  }

  /* ================= 六阶段状态推导（C.5） ================= */
  function stage(key, state, startedAt, finishedAt, detail, blockers) {
    return { key: key, name: STAGE_NAMES[key], state: state,
             startedAt: startedAt || null, finishedAt: finishedAt || null,
             detail: detail || '', blockers: blockers || [] };
  }

  function deriveStages(raw, refNow) {
    var files = raw.files || {};
    var obs = files.observation;
    var analysis = files.analysis;
    var link = files.link;
    var candidates = files.candidates;
    var validation = files.validation;
    var revisions = files.revisions;
    var fin = files.final;

    var tObs = fileTime(raw, 'observation');
    var tAnalysis = fileTime(raw, 'analysis');
    var tCandidates = fileTime(raw, 'candidates');
    var tValidation = fileTime(raw, 'validation');
    var tRevisions = fileTime(raw, 'revisions');
    var tFinal = fileTime(raw, 'final');

    var stages = [];

    /* ---------- ① 原始截图：spatial_observations 存在且 3 个 role 齐备 ---------- */
    var spatial = obs ? (obs.spatial_observations || []) : null;
    var roles = {};
    if (spatial) { for (var i = 0; i < spatial.length; i++) { roles[spatial[i].role] = true; } }
    var roleCount = spatial ? spatial.length : 0;
    var rolesComplete = !!roles.upstream && !!roles.incident && !!roles.downstream;
    var firstEpoch = minEpoch(obs), lastEpoch = maxEpoch(obs);
    var s1Start = epochToText(firstEpoch), s1End = epochToText(lastEpoch);

    if (!obs) {
      stages.push(stage('screenshot', 'pending', null, null, '未找到合并观测文件', []));
    } else if (!rolesComplete || roleCount !== 3) {
      stages.push(stage('screenshot', 'blocked', s1Start, s1End,
        '三球机不成组（仅 ' + roleCount + ' 个 role）',
        [{ code: 3001, message: '三球机上中下游不齐备', detail: '缺少 role：' +
          ['upstream', 'incident', 'downstream'].filter(function (r) { return !roles[r]; }).join('、') }]));
    } else {
      stages.push(stage('screenshot', 'done', s1Start, s1End, '3 台球机各 12 帧', []));
    }

    /* ---------- ② YOLO 识别：frame_metrics 长度 12 × 3 = 36 ---------- */
    var frameTotal = 0;
    if (obs) {
      var spatialList = obs.spatial_observations || [];
      if (spatialList.length) {
        /* 顶层 frame_metrics 就是事件点那一份，spatial_observations 里已包含它，不能重复计数 */
        for (var j = 0; j < spatialList.length; j++) {
          frameTotal += (spatialList[j].frame_metrics || []).length;
        }
      } else {
        frameTotal += (obs.frame_metrics || []).length;
      }
    }
    if (!obs) {
      stages.push(stage('yolo', 'pending', null, null, '', []));
    } else if (frameTotal !== 36) {
      stages.push(stage('yolo', 'blocked', s1End, tObs,
        '帧数 ' + frameTotal + ' ≠ 36',
        [{ code: 2004, message: 'YOLO 帧数不足', detail: '期望 12 帧 × 3 台球机 = 36，实际 ' + frameTotal + ' 帧。' }]));
    } else {
      stages.push(stage('yolo', 'done', s1End, tObs, '3 台球机，36 帧', []));
    }

    /* ---------- ③ 研判与候选 ---------- */
    var analysisScene = analysis && !analysis.__corrupted ? analysis.scene_assessment : null;
    var candScene = candidates && !candidates.__corrupted ? candidates.scene_assessment : null;
    var level = analysisScene ? analysisScene.congestion_level : (candScene ? candScene.congestion_level : null);
    var candidatesPresent = hasCandidates(raw);
    var noCandidates = !candidatesPresent;
    var s3State = 'pending', s3Detail = '', s3Blockers = [];
    if (candidates && candidates.__corrupted) {
      s3State = 'blocked';
      s3Detail = '候选文件无法解析';
      s3Blockers = [{ code: 2004, message: '候选文件 JSON 解析失败',
                      detail: candidates.__corruptedReason || '文件内容不是合法 JSON' }];
    } else if (link) {
      s3State = 'done';
      s3Detail = '重复抑制，未生成候选';
    } else if (analysisScene && level === 'light') {
      s3State = 'done';
      s3Detail = '轻度拥堵，无需管控';
    } else if (candidatesPresent) {
      s3State = 'done';
      s3Detail = F.text('congestionLevel', level) + ' · ' + (candidates.candidates || []).length + ' 个候选';
    } else if (analysis) {
      s3State = 'running';
      s3Detail = '大模型正在生成候选';
    }
    stages.push(stage('analysis', s3State, tObs, tAnalysis || tCandidates, s3Detail, s3Blockers));

    /* ③ 未产出候选（轻度 / 抑制）→ ④⑤⑥ 全部 skipped */
    var skippedAfterAnalysis = (s3State === 'done' && noCandidates);

    /* ---------- ④ SUMO 验证 ---------- */
    var s4State, s4Detail = '', s4Blockers = [];
    if (skippedAfterAnalysis) {
      s4State = 'skipped'; s4Detail = '无候选，跳过';
    } else if (validation) {
      s4State = 'done';
      var counts = { pass: 0, revise: 0, reject: 0 };
      for (var v = 0; v < (validation.results || []).length; v++) {
        var vd = validation.results[v].verdict;
        if (counts[vd] !== undefined) { counts[vd] += 1; }
      }
      s4Detail = 'PASS ' + counts.pass + ' / REVISE ' + counts.revise + ' / REJECT ' + counts.reject;
    } else if (candidatesPresent) {
      var blocked = deriveBlockedReason(raw, refNow);
      if (blocked) {
        s4State = 'blocked';
        s4Detail = blocked.message;
        /* 阻塞码用 C.3 的 8 个业务阻塞码（FLOW_UNCALIBRATED 等），不是 C.1.3 的错误码 */
        s4Blockers = [{ code: blocked.code, message: blocked.message, detail: blocked.detail }];
      } else {
        s4State = 'running';
        s4Detail = 'SUMO 验证进行中';
      }
    } else {
      s4State = 'pending';
    }
    stages.push(stage('validation', s4State, tCandidates, tValidation, s4Detail, s4Blockers));

    /* ---------- ⑤ 大模型修订 ---------- */
    var reqCount = validation ? (validation.revision_requests || []).length : 0;
    var revisedResults = fin ? (fin.revised_validation_results || []) : [];
    var s5State, s5Detail = '';
    if (skippedAfterAnalysis) {
      s5State = 'skipped'; s5Detail = '无候选，跳过';
    } else if (revisedResults.length) {
      s5State = 'done'; s5Detail = revisedResults.length + ' 个方案已修订并复验';
    } else if (validation && reqCount === 0) {
      s5State = 'done'; s5Detail = '无需修订，首轮即形成结果';
    } else if (validation && reqCount > 0 && revisions) {
      s5State = 'done'; s5Detail = (revisions.revisions || []).length + ' 个方案已修订';
    } else if (validation && reqCount > 0) {
      var revAge = minutesBetween(tValidation, refNow);
      if (revAge !== null && revAge > REVISION_BLOCK_MIN) {
        s5State = 'blocked';
        s5Detail = '已请求修订 ' + reqCount + ' 个方案，但无修订结果';
      } else {
        s5State = 'running';
        s5Detail = '大模型正在修订 ' + reqCount + ' 个方案';
      }
    } else if (s4State === 'blocked') {
      s5State = 'pending'; s5Detail = '等待验证完成';
    } else {
      s5State = 'pending';
    }
    stages.push(stage('revision', s5State, tValidation, tRevisions, s5Detail, []));

    /* ---------- ⑥ 最终方案 ---------- */
    var s6State, s6Detail = '';
    if (skippedAfterAnalysis) {
      s6State = 'skipped'; s6Detail = '无候选，跳过';
    } else if (fin && fin.__corrupted) {
      s6State = 'blocked'; s6Detail = '最终结果文件无法解析';
    } else if (fin) {
      s6State = 'done';
      s6Detail = fin.status === 'selected'
        ? '已选出 ' + (fin.selected_candidate_id || F.DASH)
        : '未找到安全方案';
    } else if (s4State === 'blocked') {
      s6State = 'pending'; s6Detail = '验证阻塞，暂无最终结果';
    } else {
      s6State = 'pending';
    }
    stages.push(stage('final', s6State, tRevisions || tValidation, tFinal, s6Detail, []));

    return stages;
  }

  /*
   * 当前走到第几阶段：
   *   - 第一个「未完成且未跳过」的阶段（pending / running / blocked / failed）
   *   - 全部完成或跳过后，取最后一个 done 的阶段
   *
   * ★ skipped 不等于 done：已抑制 / 无需管控事件的流水线止于 ③，
   *   若把 skipped 当 done 会兜底返回「最终方案」，与 D.3「阶段条止于③」冲突。
   */
  function currentStageKey(stages) {
    var lastDone = null;
    for (var i = 0; i < stages.length; i++) {
      var st = stages[i].state;
      if (st === 'done') { lastDone = stages[i].key; continue; }
      if (st === 'skipped') { continue; }
      return stages[i].key;
    }
    return lastDone || 'final';
  }

  /* ================= 业务状态推导（C.3） ================= */
  function opsOf(raw) { return raw.ops || []; }

  function lastOp(raw, action) {
    var list = opsOf(raw);
    var found = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].action === action && list[i].result === 'success') { found = list[i]; }
    }
    return found;
  }

  function deriveStatus(raw, refNow, schemaResult) {
    var files = raw.files || {};
    var fin = files.final;
    var analysis = files.analysis && !files.analysis.__corrupted ? files.analysis : null;
    var validation = files.validation;
    var link = files.link;
    var candidatesPresent = hasCandidates(raw);

    if (schemaResult && !schemaResult.ok) { return 'error'; }
    if (lastOp(raw, 'takeover')) { return 'manual'; }
    if (link) { return 'suppressed'; }
    if (analysis && !candidatesPresent && analysis.scene_assessment &&
        analysis.scene_assessment.congestion_level === 'light') { return 'light'; }

    if (fin && !fin.__corrupted) {
      if (fin.status === 'no_safe_plan') { return 'no_safe_plan'; }
      var revoked = lastOp(raw, 'revoke');
      var dispatched = lastOp(raw, 'dispatch');
      if (revoked && (!dispatched || revoked.operatedAt >= dispatched.operatedAt)) { return 'revoked'; }
      if (dispatched) { return 'dispatched'; }
      return 'awaiting_confirm';
    }

    if (candidatesPresent) {
      if (validation) { return 'processing'; }
      if (deriveBlockedReason(raw, refNow)) { return 'blocked'; }
      var age = minutesBetween(fileTime(raw, 'candidates'), refNow);
      if (age !== null && age > VALIDATION_BLOCK_MIN) { return 'blocked'; }
      return 'pending';
    }
    return 'pending';
  }

  var UNHANDLED = { pending: 1, processing: 1, blocked: 1, awaiting_confirm: 1, no_safe_plan: 1 };

  /* ================= 上游范围 / 梯度 ================= */
  function upstreamRange(camera) {
    if (!camera || !camera.stake) { return null; }
    if (camera.travelDirection === '南京方向') {
      return { fromStake: UPSTREAM_NJ_FROM, toStake: camera.stake };
    }
    return { fromStake: camera.stake, toStake: UPSTREAM_HZ_TO };
  }

  function isAscending(direction) { return direction !== '杭州方向'; }

  /* 沿行车方向的入口桩号：南京方向入口 = fromStake，杭州方向入口 = toStake */
  function entryStakeOf(action, asc) { return asc ? action.fromStake : action.toStake; }
  function exitStakeOf(action, asc) { return asc ? action.toStake : action.fromStake; }

  /*
   * 沿行车方向排序：南京方向桩号升序，杭州方向桩号降序。
   * ★ 排序键是「入口桩号」而不是 fromStake —— actions 一律按桩号升序存储（from < to），
   *   杭州方向的入口在 toStake 上，用 fromStake 排会把区间顺序判反（验收 P2-4）。
   */
  function sortAlongTravel(actions, direction) {
    var list = (actions || []).slice();
    var asc = isAscending(direction);
    list.sort(function (a, b) {
      var ma = F.stakeToMetre(entryStakeOf(a, asc));
      var mb = F.stakeToMetre(entryStakeOf(b, asc));
      if (ma === null || mb === null) { return 0; }
      return asc ? (ma - mb) : (mb - ma);
    });
    return list;
  }

  /*
   * 限速梯度（P3）。segments 按沿行车方向排序；gaps 列出上游未覆盖空档；
   * warnings 列出与硬校验规则的偏差。
   */
  function deriveGradient(eventId, decision, camera) {
    var plan = decision ? decision.controlPlan : null;
    var actions = plan ? plan.actions : [];
    var direction = camera ? camera.travelDirection : null;
    var range = upstreamRange(camera);
    var ref = { mps: REFERENCE_SPEED_MPS, kmh: F.speedKmh(REFERENCE_SPEED_MPS) };

    if (!actions || !actions.length) {
      return { eventId: eventId, travelDirection: direction, referenceSpeedMps: ref.mps, referenceSpeedKmh: ref.kmh,
               incidentStake: camera ? camera.stake : null, upstreamRange: range,
               segments: [], axisTicks: [], gaps: [], warnings: [], coveredLengthM: 0 };
    }

    var sorted = sortAlongTravel(actions, direction);
    var asc = isAscending(direction);
    var segments = [];
    var warnings = [];
    var covered = 0;
    var axisTicks = [];

    for (var i = 0; i < sorted.length; i++) {
      var a = sorted[i];
      var fromM = F.stakeToMetre(a.fromStake), toM = F.stakeToMetre(a.toStake);
      var lengthM = (fromM !== null && toM !== null) ? Math.abs(toM - fromM) : null;
      if (lengthM !== null) { covered += lengthM; }
      var entryStake = entryStakeOf(a, asc), exitStake = exitStakeOf(a, asc);
      axisTicks.push(entryStake);
      segments.push({
        order: i + 1,
        fromStake: a.fromStake, toStake: a.toStake,
        fromMetre: fromM, toMetre: toM, lengthM: lengthM,
        /* 沿行车方向的入口 / 出口：坐标轴、空档、方向校验都以它为准 */
        entryStake: entryStake, exitStake: exitStake,
        entryMetre: F.stakeToMetre(entryStake), exitMetre: F.stakeToMetre(exitStake),
        speedMps: a.speedMps, speedKmh: a.speedKmh,
        dropFromReferenceMps: isFinite(a.speedMps) ? Math.round((ref.mps - a.speedMps) * 100) / 100 : null,
        reason: a.reason || ''
      });
    }
    axisTicks.push(segments[segments.length - 1].exitStake);

    /*
     * ★ 梯度方向规则：沿行车方向限速必须「非递增」（设计文档 :436 / traci_vsl_runner.py），
     *   两个方向一致 —— 越靠近瓶颈限速越低。之前这里按方向分了两条相反的规则，
     *   与 tools/check-mock.js 的桩号升序口径打架，导致自检通过而 UI 误报（验收 P2-4）。
     */
    for (var j = 1; j < segments.length; j++) {
      var prev = segments[j - 1], cur = segments[j];
      if (!isFinite(prev.speedMps) || !isFinite(cur.speedMps)) { continue; }
      var delta = Math.abs(prev.speedMps - cur.speedMps);
      if (delta > MAX_DELTA_MPS + 1e-9) {
        warnings.push('区间 ' + prev.entryStake + '→' + prev.exitStake + ' 与 ' + cur.entryStake + '→' + cur.exitStake +
          ' 之间限速变化 ' + delta.toFixed(2) + ' m/s，超过单周期最大降幅 ' + MAX_DELTA_MPS + ' m/s。');
      }
      if (cur.speedMps > prev.speedMps + 1e-9) {
        warnings.push('沿行车方向（' + (direction || '未知方向') + '）限速应非递增，但 ' +
          cur.entryStake + '→' + cur.exitStake + '（' + cur.speedMps + ' m/s）高于上游 ' + prev.speedMps + ' m/s。');
      }
    }

    /* 速度档位与首周期限制 */
    for (var k = 0; k < segments.length; k++) {
      var sp = segments[k].speedMps;
      if (!isFinite(sp)) { continue; }
      if (ALLOWED_SPEEDS.indexOf(sp) < 0) {
        warnings.push('区间 ' + segments[k].fromStake + '→' + segments[k].toStake + ' 限速 ' + sp +
          ' m/s 不在合法档位 ' + ALLOWED_SPEEDS.join(' / ') + ' 内。');
      } else if (FIRST_CYCLE_SPEEDS.indexOf(sp) < 0) {
        warnings.push('区间 ' + segments[k].fromStake + '→' + segments[k].toStake + ' 限速 ' + sp +
          ' m/s 不在首个 180 秒周期允许档位（27.8 / 30.6）内。');
      }
    }

    /* 上游未覆盖空档：按沿行车方向的入口 / 出口比对，而不是按 fromStake / toStake */
    var gaps = [];
    if (range && segments.length) {
      var rangeEntryStake = asc ? range.fromStake : range.toStake;
      var rangeExitStake = asc ? range.toStake : range.fromStake;
      var rangeEntryM = F.stakeToMetre(rangeEntryStake), rangeExitM = F.stakeToMetre(rangeExitStake);
      var first = segments[0], last = segments[segments.length - 1];
      if (rangeEntryM !== null && first.entryMetre !== null &&
          Math.abs(first.entryMetre - rangeEntryM) > 1) {
        gaps.push(rangeEntryStake + ' → ' + first.entryStake + '（' +
          Math.abs(first.entryMetre - rangeEntryM).toFixed(0) + ' m 未限速）');
      }
      if (rangeExitM !== null && last.exitMetre !== null &&
          Math.abs(rangeExitM - last.exitMetre) > 1) {
        gaps.push(last.exitStake + ' → ' + rangeExitStake + '（' +
          Math.abs(rangeExitM - last.exitMetre).toFixed(0) + ' m 未限速）');
      }
    }

    return {
      eventId: eventId,
      travelDirection: direction,
      referenceSpeedMps: ref.mps,
      referenceSpeedKmh: ref.kmh,
      incidentStake: camera ? camera.stake : null,
      upstreamRange: range,
      segments: segments,
      axisTicks: axisTicks,
      gaps: gaps,
      warnings: warnings,
      coveredLengthM: covered
    };
  }

  /* ================= 修订 diff（V5，接口层计算） ================= */
  function actionSig(a) {
    return (a.from_stake || a.fromStake || '') + '→' + (a.to_stake || a.toStake || '');
  }
  function actionSpeed(a) {
    return a.speed_mps !== undefined ? a.speed_mps : a.speedMps;
  }
  function actionText(a) {
    var sp = actionSpeed(a);
    return actionSig(a) + ' @' + (sp === undefined || sp === null ? '—' : sp) + ' m/s';
  }

  function deriveDiff(originalActions, revisedActions) {
    var before = originalActions || [];
    var after = revisedActions || [];
    var beforeMap = {};
    var i;
    for (i = 0; i < before.length; i++) { beforeMap[actionSig(before[i])] = before[i]; }

    var diff = [];
    var usedBefore = {};
    for (i = 0; i < after.length; i++) {
      var sig = actionSig(after[i]);
      var b = beforeMap[sig];
      if (b) {
        usedBefore[sig] = true;
        var bs = actionSpeed(b), as = actionSpeed(after[i]);
        diff.push({
          type: (bs === as) ? 'same' : 'changed',
          field: 'actions',
          before: actionText(b),
          after: actionText(after[i])
        });
      } else {
        /* 区间变了：按位置再匹配一次，判断是「改了区间」还是「新增」 */
        var positional = before[i];
        if (positional) {
          /* ★ 必须标记：否则下面的「删除」循环会把已被位置匹配消费掉的原区间再报一次 removed */
          usedBefore[actionSig(positional)] = true;
          diff.push({ type: 'changed', field: 'actions', before: actionText(positional), after: actionText(after[i]) });
        } else {
          diff.push({ type: 'added', field: 'actions', before: F.DASH, after: actionText(after[i]) });
        }
      }
    }
    for (i = 0; i < before.length; i++) {
      var s2 = actionSig(before[i]);
      if (!usedBefore[s2]) {
        var stillPositional = after[i] && actionSig(after[i]) === s2;
        if (!stillPositional) {
          diff.push({ type: 'removed', field: 'actions', before: actionText(before[i]), after: F.DASH });
        }
      }
    }
    return diff;
  }

  /* ================= 图片解析规则（R1） ================= */
  function stripExt(name) {
    var s = String(name || '');
    var idx = s.lastIndexOf('.');
    return idx > 0 ? s.slice(0, idx) : s;
  }

  /*
   * 取图规则：
   *   标注图：spatial_observations[i].source_images 按 sequence 升序取最后一项
   *           → file_name 去后缀 + "_YOLO车辆标注.jpg"，位于 yolo_output\<camera_folder>\
   *   原图：  spatial_observations[i].source_images[*].file_name，位于 screenshot_inbox\<camera_folder>\
   *   原图仅 30 分钟内可用，超期 → available:false + unavailableReason（R6）
   */
  function deriveImages(raw, refNow) {
    var obs = observationOf(raw);
    var items = [];
    if (!obs || !obs.spatial_observations) { return { eventId: raw.eventId, items: items }; }

    var imageMap = raw.imageMap || {};
    var roles = obs.spatial_observations;
    for (var i = 0; i < roles.length; i++) {
      var so = roles[i];
      var cam = so.camera || {};
      var folder = so.camera_folder || '';
      var srcs = (so.source_images || []).slice().sort(function (a, b) { return (a.sequence || 0) - (b.sequence || 0); });
      if (!srcs.length) { continue; }

      /* 标注图：最后一张 */
      var lastSrc = srcs[srcs.length - 1];
      var annotatedName = stripExt(lastSrc.file_name) + '_YOLO车辆标注.jpg';
      var annotatedKey = 'annotated|' + folder + '|' + annotatedName;
      var annotatedEntry = imageMap[annotatedKey];
      items.push({
        imageId: 'img-' + so.role + '-annotated-' + (lastSrc.sequence || srcs.length),
        role: so.role,
        kind: 'annotated',
        cameraId: cam.camera_id || null,
        stake: cam.stake || null,
        fileName: annotatedName,
        cameraFolder: folder,
        url: annotatedEntry && annotatedEntry.asset ? annotatedEntry.asset : null,
        width: annotatedEntry && annotatedEntry.width ? annotatedEntry.width : 1920,
        height: annotatedEntry && annotatedEntry.height ? annotatedEntry.height : 1080,
        capturedAt: epochToText(lastSrc.captured_at_epoch) || obs.generated_at || null,
        available: !!(annotatedEntry && annotatedEntry.asset),
        unavailableReason: (annotatedEntry && annotatedEntry.asset) ? null
          : (annotatedEntry && annotatedEntry.reason ? annotatedEntry.reason
             : '按取图规则推导出的标注图文件名「' + annotatedName + '」在 yolo_output\\' + folder + '\\ 下不存在')
      });

      /* 原图：逐张 */
      for (var j = 0; j < srcs.length; j++) {
        var src = srcs[j];
        var origKey = 'original|' + folder + '|' + src.file_name;
        var origEntry = imageMap[origKey];
        var capturedAt = epochToText(src.captured_at_epoch) || obs.generated_at || null;
        var ageMin = minutesBetween(capturedAt, refNow);
        var expired = ageMin !== null && ageMin > ORIGINAL_IMAGE_KEEP_MIN;
        var available = !!(origEntry && origEntry.asset) && !expired;
        var reason = null;
        if (!available) {
          if (expired) { reason = '原图已超过 ' + ORIGINAL_IMAGE_KEEP_MIN + ' 分钟保留期被清理'; }
          else if (origEntry && origEntry.reason) { reason = origEntry.reason; }
          else { reason = '按取图规则推导出的原图「' + src.file_name + '」在 screenshot_inbox\\' + folder + '\\ 下不存在'; }
        }
        items.push({
          imageId: 'img-' + so.role + '-original-' + (src.sequence || (j + 1)),
          role: so.role,
          kind: 'original',
          cameraId: cam.camera_id || null,
          stake: cam.stake || null,
          fileName: src.file_name,
          cameraFolder: folder,
          url: available ? origEntry.asset : null,
          width: origEntry && origEntry.width ? origEntry.width : 1920,
          height: origEntry && origEntry.height ? origEntry.height : 1080,
          capturedAt: capturedAt,
          available: available,
          unavailableReason: reason
        });
      }
    }
    return { eventId: raw.eventId, items: items };
  }

  function coverImageId(images) {
    var items = images && images.items ? images.items : [];
    var best = null;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.kind !== 'annotated' || !it.available) { continue; }
      if (it.role === 'incident') { return it.imageId; }
      if (!best) { best = it; }
    }
    return best ? best.imageId : null;
  }

  /* ================= 事件概要（E1 item） ================= */
  function firstReadable(files, roles) {
    for (var i = 0; i < roles.length; i++) {
      var p = files[roles[i]];
      if (p && !p.__corrupted) { return p; }
    }
    return null;
  }

  function summaryCamera(raw) {
    var files = raw.files || {};
    var src = firstReadable(files, ['observation', 'final', 'candidates', 'analysis', 'link']);
    return mapCamera(src ? src.camera : null);
  }

  function summaryScene(raw) {
    var files = raw.files || {};
    var src = firstReadable(files, ['final', 'candidates', 'analysis', 'link']);
    if (!src) { return null; }
    var sa = mapScene(src.scene_assessment);
    if (sa) {
      sa.evidenceSummary = sa.evidence ? String(sa.evidence).slice(0, 60) : '';
    }
    return sa;
  }

  function occurredAt(raw) {
    var obs = raw.files ? raw.files.observation : null;
    if (obs && obs.generated_at) { return obs.generated_at; }
    return raw.occurredAt || null;
  }

  function updatedAt(raw) {
    var best = null;
    var roles = ['observation', 'analysis', 'link', 'candidates', 'validation', 'revisions', 'final'];
    for (var i = 0; i < roles.length; i++) {
      var t = fileTime(raw, roles[i]);
      if (t && (!best || t > best)) { best = t; }
    }
    if (raw.ops && raw.ops.length) {
      var last = raw.ops[raw.ops.length - 1].operatedAt;
      if (last && (!best || last > best)) { best = last; }
    }
    return best;
  }

  function deriveSummary(raw, refNow, schemaResult) {
    var files = raw.files || {};
    var stages = deriveStages(raw, refNow);
    var status = deriveStatus(raw, refNow, schemaResult);
    var fin = files.final && !files.final.__corrupted ? files.final : null;
    var images = deriveImages(raw, refNow);
    var blocked = deriveBlockedReason(raw, refNow);
    var candidateCount = hasCandidates(raw) ? (files.candidates.candidates || []).length : 0;
    var camera = summaryCamera(raw);

    var item = {
      eventId: raw.eventId,
      caseId: caseIdOf(raw),
      status: status,
      finalStatus: fin ? fin.status : null,
      stage: currentStageKey(stages),
      occurredAt: occurredAt(raw),
      updatedAt: updatedAt(raw),
      camera: camera,
      scene: summaryScene(raw),
      candidateCount: candidateCount,
      selectedCandidateId: fin ? fin.selected_candidate_id : null,
      selectedScores: fin && fin.selected_scores ? {
        semanticScore: fin.selected_scores.semantic_score,
        simulationScore: fin.selected_scores.simulation_score,
        combinedScore: fin.selected_scores.combined_score
      } : null,
      hasImage: !!coverImageId(images),
      coverImageId: coverImageId(images),
      operationCount: (raw.ops || []).length,
      blockedReason: blocked,
      unhandled: !!UNHANDLED[status],
      fileCount: countFiles(raw),
      schemaOk: !schemaResult || schemaResult.ok,
      errorType: errorTypeOf(schemaResult),
      errorDetail: schemaResult && !schemaResult.ok ? describeSchemaProblem(schemaResult) : null
    };
    return item;
  }

  function countFiles(raw) {
    var n = 0;
    var files = raw.files || {};
    for (var k in files) {
      if (Object.prototype.hasOwnProperty.call(files, k) && files[k]) { n += 1; }
    }
    return n;
  }

  function describeSchemaProblem(schemaResult) {
    var parts = [];
    for (var i = 0; i < (schemaResult.mismatches || []).length; i++) {
      parts.push(schemaResult.mismatches[i].name + '：' + schemaResult.mismatches[i].detail);
    }
    for (var j = 0; j < (schemaResult.corrupted || []).length; j++) {
      parts.push(schemaResult.corrupted[j].name + '：' + schemaResult.corrupted[j].detail);
    }
    return parts.join('；');
  }

  /* 数据异常的细分类型：版本不兼容优先于文件损坏（列表行标要能区分「数据版本不兼容」） */
  function errorTypeOf(schemaResult) {
    if (!schemaResult || schemaResult.ok) { return null; }
    if ((schemaResult.mismatches || []).length) { return 'schema_mismatch'; }
    if ((schemaResult.corrupted || []).length) { return 'corrupted'; }
    return null;
  }

  /*
   * 事件关联抑制（event-link-v1）指向的「前一事件」：
   * 同一球机、同一拥堵等级、发生时间早于本事件的最近一次事件。
   * 关联文件本身不带 previous_case_id，由接口层在有全量事件时补齐。
   */
  function findLinkedEvent(raw, others) {
    var link = raw && raw.files ? raw.files.link : null;
    if (!link) { return null; }
    var camId = link.camera ? link.camera.camera_id : null;
    var level = link.congestion_level || null;
    var selfAt = raw.files.observation ? raw.files.observation.generated_at : null;
    var best = null;
    for (var i = 0; i < (others || []).length; i++) {
      var o = others[i];
      if (!o || o.eventId === raw.eventId) { continue; }
      var obs = o.files ? o.files.observation : null;
      if (!obs || !obs.camera || obs.camera.camera_id !== camId) { continue; }
      var scene = null;
      if (o.files.analysis && o.files.analysis.scene_assessment) { scene = o.files.analysis.scene_assessment; }
      else if (o.files.candidates && o.files.candidates.scene_assessment) { scene = o.files.candidates.scene_assessment; }
      if (level && scene && scene.congestion_level !== level) { continue; }
      var at = obs.generated_at;
      if (selfAt && at && at >= selfAt) { continue; }
      if (!best || (at && at > best.occurredAt)) {
        best = { eventId: o.eventId, caseId: obs.case_id || null, occurredAt: at || null };
      }
    }
    return best;
  }

  /* ================= 事件详情（E2） ================= */
  function deriveDetail(raw, refNow, schemaResult, opts) {
    opts = opts || {};
    var files = raw.files || {};
    var stages = deriveStages(raw, refNow);
    var status = deriveStatus(raw, refNow, schemaResult);
    var fin = files.final && !files.final.__corrupted ? files.final : null;
    var camera = summaryCamera(raw);
    var obs = observationOf(raw);
    var candidatesDoc = files.candidates && !files.candidates.__corrupted ? files.candidates : null;
    var validation = files.validation && !files.validation.__corrupted ? files.validation : null;
    var revisions = files.revisions && !files.revisions.__corrupted ? files.revisions : null;

    /* 候选：首轮 + 修订轮 */
    var candidates = [];
    if (candidatesDoc) {
      for (var i = 0; i < (candidatesDoc.candidates || []).length; i++) {
        candidates.push(mapCandidate(candidatesDoc.candidates[i], 'initial'));
      }
    }
    if (revisions) {
      for (var r = 0; r < (revisions.revisions || []).length; r++) {
        var rev = revisions.revisions[r];
        candidates.push(mapCandidate({
          candidate_id: rev.candidate_id,
          strategy: rev.strategy,
          revision_of: rev.revision_of,
          decision: rev.decision,
          semantic_evaluation: rev.semantic_evaluation
        }, 'revised'));
      }
    }

    /* 排名：长度 = len(initial) + len(revised)，排序 (pass, simulation_score) 降序 */
    var ranking = [];
    if (fin && fin.ranking) {
      for (var k = 0; k < fin.ranking.length; k++) {
        ranking.push(mapRankingItem(fin.ranking[k], fin.selected_candidate_id));
      }
    }

    /* 修订请求 */
    var revisionRequests = [];
    if (validation) {
      for (var v = 0; v < (validation.revision_requests || []).length; v++) {
        var rr = validation.revision_requests[v];
        revisionRequests.push({
          candidateId: rr.candidate_id || null,
          simulationScore: rr.simulation_score === undefined ? null : rr.simulation_score,
          feedback: rr.feedback || [],
          requestReason: rr.request_reason || null,
          requestReasonText: F.text('requestReason', rr.request_reason)
        });
      }
    }

    /* 交通上下文 */
    var traffic = null;
    if (obs) {
      var spatial = [];
      for (var s = 0; s < (obs.spatial_observations || []).length; s++) {
        var so = obs.spatial_observations[s];
        spatial.push({
          role: so.role,
          camera: mapCamera(so.camera),
          cameraFolder: so.camera_folder || null,
          firstFrameVehicleCount: so.first_frame_vehicle_count === undefined ? null : so.first_frame_vehicle_count,
          captureSpanS: so.capture_span_s === undefined ? null : so.capture_span_s,
          aggregate: mapAggregate(so.aggregate),
          flowEstimate: mapFlow(so.flow_estimate),
          flowStatus: so.flow_estimate ? so.flow_estimate.status : null,
          sourceImages: (so.source_images || []).map(function (si) {
            return { fileName: si.file_name, cameraFolder: si.camera_folder, sequence: si.sequence };
          }),
          caseIds: so.case_ids || [],
          frameCount: (so.frame_metrics || []).length,
          frameMetrics: (so.frame_metrics || []).map(function (fm) {
            return {
              vehicleCount: fm.vehicle_count === undefined ? null : fm.vehicle_count,
              boxOccupancy: fm.box_occupancy === undefined ? null : fm.box_occupancy,
              capturedAtEpoch: fm.captured_at_epoch === undefined ? null : fm.captured_at_epoch,
              capturedAt: epochToText(fm.captured_at_epoch),
              classCounts: fm.class_counts || {},
              detectionCount: (fm.detections || []).length
            };
          })
        });
      }
      traffic = {
        source: 'yolo_three_frame_observation',
        captureSpanS: obs.capture_span_s === undefined ? null : obs.capture_span_s,
        generatedAt: obs.generated_at || null,
        captureMinuteEpoch: obs.capture_minute_epoch === undefined ? null : obs.capture_minute_epoch,
        flowPrediction: mapFlow(obs.flow_prediction),
        flowMeasurements: {
          upstream: mapFlow(obs.flow_measurements ? obs.flow_measurements.upstream : null),
          incident: mapFlow(obs.flow_measurements ? obs.flow_measurements.incident : null),
          downstream: mapFlow(obs.flow_measurements ? obs.flow_measurements.downstream : null)
        },
        aggregate: mapAggregate(obs.aggregate),
        frameCount: (obs.frame_metrics || []).length,
        frameMetrics: (obs.frame_metrics || []).map(function (fm) {
          return {
            vehicleCount: fm.vehicle_count === undefined ? null : fm.vehicle_count,
            boxOccupancy: fm.box_occupancy === undefined ? null : fm.box_occupancy,
            capturedAtEpoch: fm.captured_at_epoch === undefined ? null : fm.captured_at_epoch,
            capturedAt: epochToText(fm.captured_at_epoch),
            classCounts: fm.class_counts || {},
            detectionCount: (fm.detections || []).length
          };
        }),
        spatial: spatial
      };
    }

    /* 最终结果 */
    var finalBlock = null;
    if (fin) {
      finalBlock = {
        status: fin.status,
        selectedCandidateId: fin.selected_candidate_id || null,
        selectedScores: fin.selected_scores ? {
          semanticScore: fin.selected_scores.semantic_score,
          simulationScore: fin.selected_scores.simulation_score,
          combinedScore: fin.selected_scores.combined_score
        } : null,
        decision: mapDecision(fin.selected_decision),
        upstreamRange: upstreamRange(camera),
        generatedAt: fin.generated_at || null,
        hasFinalDecisionFile: !!files.finalDecision
      };
      if (finalBlock.decision) {
        finalBlock.gradient = deriveGradient(raw.eventId, finalBlock.decision, camera);
      }
    }

    /* 文件清单 */
    var fileList = [];
    var roleLabel = {
      observation: 'group_observation', analysis: 'congestion_analysis', link: 'event_link',
      candidates: 'tot_candidates', validation: 'tot_validation', revisions: 'tot_revisions',
      final: 'tot_final', finalDecision: 'final_decision'
    };
    for (var role in roleLabel) {
      if (!Object.prototype.hasOwnProperty.call(roleLabel, role)) { continue; }
      if (!files[role]) { continue; }
      fileList.push({
        role: roleLabel[role],
        name: (raw.fileNames && raw.fileNames[role]) || role,
        schemaVersion: files[role].schema_version || null,
        generatedAt: fileTime(raw, role),
        corrupted: !!files[role].__corrupted
      });
    }

    var detail = {
      eventId: raw.eventId,
      caseId: caseIdOf(raw),
      status: status,
      finalStatus: fin ? fin.status : null,
      occurredAt: occurredAt(raw),
      generatedAt: fileTime(raw, 'final') || updatedAt(raw),
      camera: camera,
      scene: (function () {
        var src = firstReadable(files, ['final', 'candidates', 'analysis', 'link']);
        return src ? mapScene(src.scene_assessment) : null;
      })(),
      stages: stages,
      traffic: traffic,
      candidates: candidates,
      revisionRequests: revisionRequests,
      ranking: ranking,
      final: finalBlock,
      blockedReason: deriveBlockedReason(raw, refNow),
      files: fileList,
      operations: (raw.ops || []).slice(),
      schemaOk: !schemaResult || schemaResult.ok,
      schemaProblem: schemaResult && !schemaResult.ok ? schemaResult : null,
      errorType: errorTypeOf(schemaResult),
      errorDetail: schemaResult && !schemaResult.ok ? describeSchemaProblem(schemaResult) : null,
      linkInfo: files.link ? {
        status: files.link.status,
        reason: files.link.reason || '',
        congestionLevel: files.link.congestion_level || null,
        camera: mapCamera(files.link.camera),
        /* previousEventId 由调用方（能拿到全量事件的适配器）用 findLinkedEvent 补齐 */
        previousEventId: null,
        previousCaseId: null,
        previousOccurredAt: null
      } : null,
      raw: null
    };

    if (opts.includeRaw) {
      detail.raw = {
        observation: files.observation || null,
        analysis: files.analysis || null,
        link: files.link || null,
        candidates: files.candidates || null,
        validation: files.validation || null,
        revisions: files.revisions || null,
        final: files.final || null,
        finalDecision: files.finalDecision || null
      };
    }
    return detail;
  }

  /* ================= 验证结果（E3 / V4） ================= */
  function deriveValidation(raw, refNow, opts) {
    opts = opts || {};
    var files = raw.files || {};
    var validation = files.validation && !files.validation.__corrupted ? files.validation : null;
    var fin = files.final && !files.final.__corrupted ? files.final : null;

    var initial = [];
    var revised = [];
    if (validation) {
      for (var i = 0; i < (validation.results || []).length; i++) {
        initial.push(mapAggregateResult(validation.results[i], 'initial'));
      }
    }
    if (fin && fin.revised_validation_results) {
      for (var j = 0; j < fin.revised_validation_results.length; j++) {
        revised.push(mapAggregateResult(fin.revised_validation_results[j], 'revised'));
      }
    }
    if (fin && fin.initial_validation_results && !initial.length) {
      for (var k = 0; k < fin.initial_validation_results.length; k++) {
        initial.push(mapAggregateResult(fin.initial_validation_results[k], 'initial'));
      }
    }

    var round = opts.round || '';
    return {
      eventId: raw.eventId,
      scoringConfig: {
        semanticWeight: 0.15, simulationWeight: 0.8, stabilityWeight: 0.05,
        passScore: 0.52, reviseScore: 0.35,
        componentWeights: { timeLoss: 0.30, queueGrowth: 0.25, throughput: 0.25, occupancy: 0.10, halting: 0.10 },
        hardReject: { maxCollisions: 0, maxTeleports: 0, maxEmergencyStops: 10 }
      },
      initial: (round === 'revised') ? [] : initial,
      revised: (round === 'initial') ? [] : revised,
      revisionRequests: validation ? (validation.revision_requests || []).map(function (rr) {
        return { candidateId: rr.candidate_id, simulationScore: rr.simulation_score,
                 feedback: rr.feedback || [], requestReason: rr.request_reason };
      }) : [],
      validationFile: validation ? {
        name: (raw.fileNames && raw.fileNames.validation) || null,
        schemaVersion: validation.schema_version || null,
        generatedAt: validation.generated_at || fileTime(raw, 'validation')
      } : null,
      note: '修订轮结果仅存在于 *_ToT最终.json，*_ToT验证.json 不含修订轮'
    };
  }

  /* ================= 修订记录（V5） ================= */
  function deriveRevisions(raw) {
    var files = raw.files || {};
    var revisions = files.revisions && !files.revisions.__corrupted ? files.revisions : null;
    var validation = files.validation && !files.validation.__corrupted ? files.validation : null;
    var fin = files.final && !files.final.__corrupted ? files.final : null;
    if (!revisions) {
      return { eventId: raw.eventId, schemaVersion: null, items: [] };
    }

    var reqMap = {};
    if (validation) {
      for (var i = 0; i < (validation.revision_requests || []).length; i++) {
        var rr = validation.revision_requests[i];
        reqMap[rr.candidate_id] = rr;
      }
    }
    var revalMap = {};
    if (fin && fin.revised_validation_results) {
      for (var j = 0; j < fin.revised_validation_results.length; j++) {
        var rv = fin.revised_validation_results[j];
        revalMap[rv.candidate_id] = rv;
      }
    }
    /* 找到原候选的 decision（用于 diff） */
    var originalMap = {};
    if (files.candidates && !files.candidates.__corrupted) {
      for (var c = 0; c < (files.candidates.candidates || []).length; c++) {
        var cd = files.candidates.candidates[c];
        originalMap[cd.candidate_id] = cd.decision;
      }
    }

    var items = [];
    for (var r = 0; r < (revisions.revisions || []).length; r++) {
      var rev = revisions.revisions[r];
      var origDecision = originalMap[rev.revision_of] || (reqMap[rev.revision_of] ? reqMap[rev.revision_of].original_decision : null);
      var origActions = origDecision && origDecision.control_plan ? origDecision.control_plan.actions : [];
      var newActions = rev.decision && rev.decision.control_plan ? rev.decision.control_plan.actions : [];
      var reval = revalMap[rev.candidate_id];
      items.push({
        revisionId: rev.revision_id || null,
        revisionOf: rev.revision_of || null,
        candidateId: rev.candidate_id || null,
        strategy: rev.strategy || null,
        original: { actions: mapActions(origActions) },
        revised: { actions: mapActions(newActions) },
        diff: deriveDiff(origActions, newActions),
        semanticEvaluation: mapSemantic(rev.semantic_evaluation),
        revalidation: reval ? {
          verdict: reval.verdict || null,
          semanticScore: reval.semantic_score === undefined ? null : reval.semantic_score,
          simulationScore: reval.simulation_score === undefined ? null : reval.simulation_score,
          combinedScore: reval.combined_score === undefined ? null : reval.combined_score,
          feedback: reval.feedback || []
        } : null,
        requestReason: reqMap[rev.revision_of] ? reqMap[rev.revision_of].request_reason : null,
        requestReasonText: reqMap[rev.revision_of] ? F.text('requestReason', reqMap[rev.revision_of].request_reason) : null
      });
    }
    return { eventId: raw.eventId, schemaVersion: revisions.schema_version || null, items: items };
  }

  /* ================= 三球机分组（C5，穷举仅供展示） ================= */
  function sortCamerasAlongTravel(cameras, direction) {
    var list = cameras.slice();
    var asc = isAscending(direction);
    list.sort(function (a, b) {
      var ma = F.stakeToMetre(a.stake), mb = F.stakeToMetre(b.stake);
      if (ma === null || mb === null) { return 0; }
      return asc ? (ma - mb) : (mb - ma);
    });
    return list;
  }

  function deriveTriplets(cameras, corridorId) {
    var pool = [];
    for (var i = 0; i < cameras.length; i++) {
      if (!corridorId || cameras[i].corridorId === corridorId) { pool.push(cameras[i]); }
    }
    if (!pool.length) { return []; }
    var direction = pool[0].travelDirection;
    var sorted = sortCamerasAlongTravel(pool, direction);
    var triplets = [];
    for (var j = 0; j + 2 < sorted.length; j++) {
      triplets.push({
        upstream: sorted[j].cameraId,
        incident: sorted[j + 1].cameraId,
        downstream: sorted[j + 2].cameraId,
        upstreamStake: sorted[j].stake,
        incidentStake: sorted[j + 1].stake,
        downstreamStake: sorted[j + 2].stake,
        available: sorted[j].state === 'online' && sorted[j + 1].state === 'online' && sorted[j + 2].state === 'online',
        unavailableReason: (sorted[j].state !== 'online' || sorted[j + 1].state !== 'online' || sorted[j + 2].state !== 'online')
          ? '三球机中有离线设备，无法成组' : null
      });
    }
    return triplets;
  }

  /* 每台球机在「展示用分组」中的角色与同伴 */
  function deriveGroupRole(camera, allCameras) {
    var triplets = deriveTriplets(allCameras, camera.corridorId);
    var i;
    for (i = 0; i < triplets.length; i++) {
      if (triplets[i].incident === camera.cameraId) {
        return { groupRole: 'incident', groupPeers: [triplets[i].upstream, triplets[i].downstream] };
      }
    }
    for (i = 0; i < triplets.length; i++) {
      if (triplets[i].upstream === camera.cameraId) {
        return { groupRole: 'upstream', groupPeers: [triplets[i].incident, triplets[i].downstream] };
      }
      if (triplets[i].downstream === camera.cameraId) {
        return { groupRole: 'downstream', groupPeers: [triplets[i].upstream, triplets[i].incident] };
      }
    }
    return { groupRole: null, groupPeers: [] };
  }

  /* ======================================================================
   * 控制面推导（重构规格 4.2 / 4.4 / 4.5 / 6.4 / 6.5）
   * 页面与适配器都不得自行推断「完成」「运行中」「新鲜」——统一走这里。
   * ====================================================================== */

  var CAPTURE_STATES = ['not_started', 'running', 'paused', 'failed', 'completed'];
  var CAPTURE_STATE_NAMES = {
    not_started: '未启动', running: '运行中', paused: '已暂停',
    failed: '失败', completed: '已完成'
  };
  var NATIVE_MIN_SIZE = 5;          /* 原生框选最小 5px */
  var CAPTURE_STALE_FACTOR = 3;     /* 超过 3 个间隔无新图 → 产出滞后 */
  var FIXED_INTERVAL_MS = 5000;     /* 真实脚本固定 5 秒，R1 只接受 5000 */
  var FRAME_GAP_MIN_S = 3;
  var FRAME_GAP_MAX_S = 7;
  var FRAME_SPAN_MIN_S = 50;
  var FRAME_SPAN_MAX_S = 65;
  var FRAME_COUNT = 12;

  function epochOf(text) {
    var d = F.parseTime(text);
    return d ? d.getTime() : null;
  }

  /* 虚拟屏幕并集（多屏负坐标）：所有显示器 bounds 的外接矩形 */
  function virtualScreenBounds(screens) {
    var list = screens || [];
    if (!list.length) { return null; }
    var minX = null, minY = null, maxX = null, maxY = null;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var x = Number(s.x), y = Number(s.y), w = Number(s.width), h = Number(s.height);
      if (!isFinite(x) || !isFinite(y) || !isFinite(w) || !isFinite(h)) { continue; }
      if (minX === null || x < minX) { minX = x; }
      if (minY === null || y < minY) { minY = y; }
      if (maxX === null || x + w > maxX) { maxX = x + w; }
      if (maxY === null || y + h > maxY) { maxY = y + h; }
    }
    if (minX === null) { return null; }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  /*
   * 区域合法性：x/y 可为负（多屏），width/height 必须为正且不小于原生框选最小尺寸，
   * 并且必须落在虚拟屏幕并集内。返回 { ok, value, errors }。
   */
  function normalizeRegion(region, screens) {
    var errors = [];
    if (!region || typeof region !== 'object') {
      return { ok: false, value: null, errors: [{ code: 1001, message: '请求参数非法', detail: 'region 必须是对象。' }] };
    }
    var x = Number(region.x), y = Number(region.y);
    var w = Number(region.width), h = Number(region.height);
    if (!isFinite(x) || Math.floor(x) !== x) { errors.push({ code: 1001, message: '请求参数非法', detail: 'region.x 必须是整数。' }); }
    if (!isFinite(y) || Math.floor(y) !== y) { errors.push({ code: 1001, message: '请求参数非法', detail: 'region.y 必须是整数。' }); }
    if (!isFinite(w) || Math.floor(w) !== w || w <= 0) { errors.push({ code: 1001, message: '请求参数非法', detail: 'region.width 必须是正整数。' }); }
    if (!isFinite(h) || Math.floor(h) !== h || h <= 0) { errors.push({ code: 1001, message: '请求参数非法', detail: 'region.height 必须是正整数。' }); }
    if (errors.length) { return { ok: false, value: null, errors: errors }; }
    if (w < NATIVE_MIN_SIZE || h < NATIVE_MIN_SIZE) {
      errors.push({ code: 1001, message: '请求参数非法',
        detail: '区域宽高不得小于 ' + NATIVE_MIN_SIZE + 'px（原生框选下限）。' });
    }
    var bounds = virtualScreenBounds(screens);
    if (bounds) {
      if (x < bounds.x || y < bounds.y || x + w > bounds.x + bounds.width || y + h > bounds.y + bounds.height) {
        errors.push({ code: 1001, message: '请求参数非法',
          detail: '区域超出虚拟屏幕范围（' + bounds.x + ',' + bounds.y + ' ' +
                  bounds.width + '×' + bounds.height + '）。' });
      }
    }
    if (errors.length) { return { ok: false, value: null, errors: errors }; }
    return {
      ok: true,
      errors: [],
      value: {
        x: x, y: y, width: w, height: h,
        virtualScreen: bounds,
        displayId: region.displayId === undefined ? null : region.displayId,
        dpi: region.dpi === undefined ? null : region.dpi,
        selectedAt: region.selectedAt || null
      }
    };
  }

  /*
   * 产物新鲜度（health）与进程状态（state）必须分开：
   *   running 只说明受管进程在跑；health 说明最近是否有新图。
   */
  function deriveCaptureHealth(task, refNow) {
    var interval = Number(task.intervalMs) || FIXED_INTERVAL_MS;
    var threshold = interval * CAPTURE_STALE_FACTOR;
    var last = epochOf(task.lastCaptureAt);
    var now = epochOf(refNow);
    if (task.state !== 'running') {
      return { health: 'unknown', reason: '任务未在运行，无法判断产物新鲜度。', ageMs: null, thresholdMs: threshold };
    }
    if (last === null || now === null) {
      return { health: 'unknown', reason: '尚无成功截图记录。', ageMs: null, thresholdMs: threshold };
    }
    var age = now - last;
    if (age < 0) {
      return { health: 'unknown', reason: '最近截图时间晚于参考时间，无法判断新鲜度。', ageMs: age, thresholdMs: threshold };
    }
    if (age > threshold) {
      return { health: 'stale', reason: '已 ' + Math.round(age / 1000) + ' 秒没有新图（阈值 ' +
        Math.round(threshold / 1000) + ' 秒），进程在跑但产出滞后。', ageMs: age, thresholdMs: threshold };
    }
    return { health: 'normal', reason: '', ageMs: age, thresholdMs: threshold };
  }

  /* 连续任务：只有计数与心跳，percent 恒为 null（不伪造总进度） */
  function deriveCaptureProgress(task, refNow) {
    var health = deriveCaptureHealth(task, refNow);
    return {
      mode: 'continuous',
      percent: null,
      completed: task.capturedCount === undefined ? 0 : task.capturedCount,
      total: null,
      capturedCount: task.capturedCount === undefined ? 0 : task.capturedCount,
      intervalMs: Number(task.intervalMs) || FIXED_INTERVAL_MS,
      lastCaptureAt: task.lastCaptureAt || null,
      nextCaptureAt: task.nextCaptureAt || null,
      health: health.health,
      healthReason: health.reason,
      staleThresholdMs: health.thresholdMs
    };
  }

  /* 五态状态机允许的动作（规格 4.4）；desiredState 与本地按钮 busy 都不是业务状态 */
  function deriveTaskActions(task) {
    var s = task.state;
    var running = s === 'running';
    var paused = s === 'paused';
    var blocked = running || paused ? '运行中或暂停中的任务必须先正常停止，才能改绑、改目录或删除。' : '';
    return {
      canStart: s === 'not_started' || s === 'paused' || s === 'failed' || s === 'completed',
      canPause: running,
      canStop: running || paused || s === 'failed',
      canEdit: !(running || paused),
      canDelete: !(running || paused),
      canCaptureOnce: true,
      blockedReason: blocked
    };
  }

  function mapChannelSnapshot(channel) {
    if (!channel) { return null; }
    return {
      folder: channel.folder,
      stake: channel.stake,
      cameraSide: channel.cameraSide === undefined ? channel.camera_side : channel.cameraSide,
      travelDirection: channel.travelDirection === undefined ? channel.travel_direction : channel.travelDirection
    };
  }

  /* 对外任务视图（camelCase），所有状态与进度都来自本文件的推导 */
  function deriveCaptureItem(task, channel, refNow) {
    return {
      taskId: task.taskId,
      name: task.name,
      version: task.version,
      channelFolder: task.channelFolder,
      channel: mapChannelSnapshot(channel),
      region: task.region,
      outputRoot: task.outputRoot,
      outputSubdir: task.outputSubdir,
      intervalMs: Number(task.intervalMs) || FIXED_INTERVAL_MS,
      state: task.state,
      stateText: CAPTURE_STATE_NAMES[task.state] || task.state,
      desiredState: task.desiredState || null,
      endReason: task.endReason || null,
      progress: deriveCaptureProgress(task, refNow),
      latestCapture: task.latestCapture || null,
      lastError: task.lastError || null,
      lastJobId: task.lastJobId || null,
      actions: deriveTaskActions(task),
      bindingStatus: task.bindingStatus || 'bound',
      createdAt: task.createdAt || null,
      updatedAt: task.updatedAt || null
    };
  }

  /* 绑定覆盖率：任务表与通道覆盖视图必须用同一统计源 */
  function deriveBindingCoverage(tasks, channels) {
    var live = (tasks || []).filter(function (t) { return !t.deleted; });
    var byFolder = {};
    for (var i = 0; i < live.length; i++) {
      var f = live[i].channelFolder;
      byFolder[f] = (byFolder[f] || 0) + 1;
    }
    var total = (channels || []).length;
    var bound = 0;
    var conflict = 0;
    for (var c = 0; c < (channels || []).length; c++) {
      var n = byFolder[channels[c].folder] || 0;
      if (n === 1) { bound += 1; }
      if (n > 1) { conflict += 1; }
    }
    return {
      total: total,
      bound: bound,
      unbound: total - bound - conflict,
      conflict: conflict,
      coverage: total ? Math.round((bound / total) * 1000) / 10 : null
    };
  }

  /*
   * 绑定校验（规格 4.3 第 3 条）：通道存在、唯一绑定、目录精确一致、区域合法、
   * 间隔受支持。业务校验失败可以以 ok:true + valid:false 返回，由调用方决定呈现。
   * ctx: { channels, tasks, config, taskId }
   */
  function deriveBindingValidation(input, ctx) {
    ctx = ctx || {};
    var errors = [];
    var warnings = [];
    var channels = ctx.channels || [];
    var config = ctx.config || {};
    var channel = null;
    for (var i = 0; i < channels.length; i++) {
      if (channels[i].folder === input.channelFolder) { channel = channels[i]; break; }
    }
    if (!channel) {
      errors.push({ code: 3001, field: 'channelFolder', message: '通道未登记',
        detail: '通道目录「' + input.channelFolder + '」不在 camera_channels.json 中。' });
    }

    /* 唯一绑定：排除自身 */
    var live = (ctx.tasks || []).filter(function (t) { return !t.deleted && t.taskId !== input.taskId; });
    for (var t = 0; t < live.length; t++) {
      if (live[t].channelFolder === input.channelFolder) {
        errors.push({ code: 6003, field: 'channelFolder', message: '通道已绑定其他任务',
          detail: '通道「' + input.channelFolder + '」已绑定任务「' + live[t].name + '」，一个通道全系统最多一个未删除任务。' });
        break;
      }
    }

    /* 目录精确一致：outputSubdir 只能等于 channelFolder */
    var outputRoot = input.outputRoot || config.outputRoot || '';
    if (input.outputSubdir !== undefined && input.outputSubdir !== null && input.outputSubdir !== '' &&
        input.outputSubdir !== input.channelFolder) {
      errors.push({ code: 6003, field: 'outputSubdir', message: '输出子目录必须等于通道目录',
        detail: 'outputSubdir「' + input.outputSubdir + '」与通道目录「' + input.channelFolder + '」不一致。' });
    }

    /* 区域 */
    var region = normalizeRegion(input.region, config.virtualScreens || []);
    for (var e = 0; e < region.errors.length; e++) {
      errors.push({ code: region.errors[e].code, field: 'region', message: region.errors[e].message, detail: region.errors[e].detail });
    }

    /* 间隔：当前链路固定 5 秒 */
    var intervalMs = Number(input.intervalMs) || config.defaultIntervalMs || FIXED_INTERVAL_MS;
    if (intervalMs !== FIXED_INTERVAL_MS) {
      errors.push({ code: 6006, field: 'intervalMs', message: '截图间隔暂不支持自定义',
        detail: '当前链路固定 ' + (FIXED_INTERVAL_MS / 1000) + ' 秒；' + intervalMs +
          'ms 只有在新适配器同时满足三帧 3~7 秒与 12 帧 50~65 秒时间窗后才可开放。' });
    }

    /* 输出根：只有默认根是全链路可用根（同步/清理仍硬编码 D:\TRIP） */
    if (outputRoot && config.approvedRoots && config.approvedRoots.indexOf(outputRoot) < 0) {
      errors.push({ code: 6004, field: 'outputRoot', message: '输出根目录不在允许范围内',
        detail: '「' + outputRoot + '」不在控制面批准根目录内。' });
    } else if (outputRoot && config.coordinatedRoots && config.coordinatedRoots.indexOf(outputRoot) < 0) {
      warnings.push({ code: 6006, field: 'outputRoot', message: '非全链路协调根目录',
        detail: '同步与清理仍硬编码默认根目录，切换到「' + outputRoot + '」需要三处协调支持，当前不可生效。' });
    }

    return {
      valid: errors.length === 0,
      errors: errors,
      warnings: warnings,
      normalizedBinding: {
        channelFolder: input.channelFolder,
        outputRoot: outputRoot,
        outputSubdir: input.channelFolder,
        intervalMs: intervalMs,
        region: region.ok ? region.value : null,
        channel: mapChannelSnapshot(channel)
      },
      /* 连续全链路「就绪」必须有经业务确认的三机组合，本期不自动猜测 */
      pipelineReady: false,
      pipelineReadyReason: '单路绑定不等于三机组合就绪：需业务确认同 carriageway + travel_direction 的三个不同 camera_id，且事件点为空间中间球机。'
    };
  }

  /*
   * 时间窗质量（规格 4.5）：文件数量足够 ≠ 有效观测。
   * frames: [{capturedAtEpoch}]；opts: {requireCount}
   */
  function deriveTimeWindowQuality(frames, opts) {
    opts = opts || {};
    var need = opts.requireCount === undefined ? FRAME_COUNT : opts.requireCount;
    var list = (frames || []).filter(function (f) { return f && isFinite(Number(f.capturedAtEpoch)); });
    var reasons = [];
    var gaps = [];
    for (var i = 1; i < list.length; i++) {
      gaps.push(Number(list[i].capturedAtEpoch) - Number(list[i - 1].capturedAtEpoch));
    }
    var minGap = gaps.length ? Math.min.apply(null, gaps) : null;
    var maxGap = gaps.length ? Math.max.apply(null, gaps) : null;
    var span = list.length > 1
      ? Number(list[list.length - 1].capturedAtEpoch) - Number(list[0].capturedAtEpoch) : null;

    if (list.length !== need) {
      reasons.push({ code: 'FRAME_COUNT', message: '帧数不足',
        detail: '期望 ' + need + ' 帧，实际 ' + list.length + ' 帧。' });
    }
    if (minGap !== null && (minGap < FRAME_GAP_MIN_S || maxGap > FRAME_GAP_MAX_S)) {
      reasons.push({ code: 'FRAME_GAP', message: '帧间隔超出 3~7 秒',
        detail: '最小间隔 ' + minGap.toFixed(2) + 's，最大间隔 ' + maxGap.toFixed(2) + 's。' });
    }
    if (span !== null && (span < FRAME_SPAN_MIN_S || span > FRAME_SPAN_MAX_S)) {
      reasons.push({ code: 'FRAME_SPAN', message: '12 帧跨度超出 50~65 秒',
        detail: '实际跨度 ' + span.toFixed(2) + 's。' });
    }
    return {
      valid: reasons.length === 0,
      frameCount: list.length,
      minGapS: minGap,
      maxGapS: maxGap,
      spanS: span,
      reasons: reasons
    };
  }

  /* 有限作业进度：只有已知 completed/total 才给百分比 */
  function deriveJobProgress(job) {
    var p = (job && job.progress) || {};
    var completed = p.completed === undefined ? null : p.completed;
    var total = p.total === undefined ? null : p.total;
    var percent = null;
    if (total !== null && total > 0 && completed !== null) {
      percent = Math.round((completed / total) * 1000) / 10;
    }
    return {
      mode: p.mode || (total === null ? 'unknown' : 'steps'),
      percent: percent,
      completed: completed,
      total: total,
      currentStep: job && job.currentStep ? job.currentStep : null
    };
  }

  /*
   * 同步结果语义（规格 2.4 第 8 条）：其他实例持锁退出 0 属于 skipped_already_running，
   * 不得记一次成功同步。
   */
  function deriveSyncOutcome(job) {
    var outcome = (job && job.outcome) || null;
    if (!outcome) {
      if (job && job.state === 'succeeded') { outcome = 'succeeded'; }
      else if (job && job.state === 'failed') { outcome = 'failed'; }
      else { outcome = 'running'; }
    }
    return {
      outcome: outcome,
      succeeded: outcome === 'succeeded',
      reason: outcome === 'skipped_already_running'
        ? '检测到另一个同步实例持锁，本次未执行任何传输；不计为成功同步。'
        : (outcome === 'failed' ? ((job && job.lastError && job.lastError.message) || '同步失败。') : '')
    };
  }

  /*
   * 流水线六阶段（规格 3.1 导航主线）：
   *   截图 / 同步 / YOLO 识别 / 大模型分析 / 仿真与 ToT / 建议
   * snapshot: { tasks, syncJobs, events:[{summary,detail}], analyzer, capabilities, refNow }
   */
  var PIPELINE_STAGES = [
    { key: 'capture', name: '截图' },
    { key: 'sync', name: '同步' },
    { key: 'recognition', name: 'YOLO 识别' },
    { key: 'analysis', name: '大模型分析' },
    { key: 'simulation', name: '仿真与 ToT' },
    { key: 'recommendation', name: '建议' }
  ];

  function stageBlock(key, name, o) {
    return {
      key: key,
      name: name,
      runState: o.runState,
      health: o.health,
      progress: o.progress,
      counts: o.counts || {},
      lastSuccessAt: o.lastSuccessAt || null,
      blockCode: o.blockCode || null,
      blockReason: o.blockReason || null
    };
  }

  function derivePipelineStages(snapshot) {
    snapshot = snapshot || {};
    var tasks = (snapshot.tasks || []).filter(function (t) { return !t.deleted; });
    var events = snapshot.events || [];
    var out = [];

    /* ① 截图：进程状态与产物新鲜度分开 */
    var running = tasks.filter(function (t) { return t.state === 'running'; });
    var failed = tasks.filter(function (t) { return t.state === 'failed'; });
    var stale = running.filter(function (t) { return t.progress && t.progress.health === 'stale'; });
    var lastCapture = null;
    for (var i = 0; i < tasks.length; i++) {
      var at = tasks[i].lastCaptureAt;
      if (at && (!lastCapture || at > lastCapture)) { lastCapture = at; }
    }
    out.push(stageBlock('capture', '截图', {
      runState: running.length ? 'running' : (failed.length ? 'failed' : (tasks.length ? 'idle' : 'unavailable')),
      health: !tasks.length ? 'unknown' : (stale.length ? 'stale' : 'normal'),
      progress: { mode: 'continuous', percent: null, completed: tasks.reduce(function (a, t) {
        return a + (t.progress ? (t.progress.capturedCount || 0) : 0);
      }, 0), total: null },
      counts: { total: tasks.length, running: running.length, failed: failed.length, stale: stale.length },
      lastSuccessAt: lastCapture,
      blockCode: stale.length ? 'CAPTURE_STALE' : (failed.length ? 'CAPTURE_FAILED' : null),
      blockReason: stale.length ? '有任务进程在跑但产出滞后。' : (failed.length ? '有任务处于失败态。' : null)
    }));

    /* ② 同步：最近一次作业的结果语义 */
    var jobs = (snapshot.syncJobs || []).slice().sort(function (a, b) {
      return (a.queuedAt || '') < (b.queuedAt || '') ? 1 : -1;
    });
    var latest = jobs[0] || null;
    var outcome = latest ? deriveSyncOutcome(latest) : null;
    out.push(stageBlock('sync', '同步', {
      runState: !latest ? 'unavailable' : (latest.state === 'running' || latest.state === 'queued' ? 'running'
        : (outcome.outcome === 'failed' ? 'failed' : (outcome.outcome === 'skipped_already_running' ? 'blocked' : 'idle'))),
      health: !latest ? 'unknown' : (outcome.succeeded ? 'normal' : 'unknown'),
      progress: latest ? deriveJobProgress(latest) : { mode: 'none', percent: null, completed: null, total: null },
      counts: { runs: jobs.length, succeeded: jobs.filter(function (j) { return deriveSyncOutcome(j).succeeded; }).length,
                skipped: jobs.filter(function (j) { return (j.outcome || '') === 'skipped_already_running'; }).length },
      lastSuccessAt: jobs.filter(function (j) { return deriveSyncOutcome(j).succeeded; })
        .map(function (j) { return j.endedAt; })[0] || null,
      blockCode: latest && outcome.outcome === 'skipped_already_running' ? 'SYNC_SKIPPED' : null,
      blockReason: latest ? outcome.reason : '尚未执行过同步。'
    }));

    /* ③~⑥ 由事件文件闭包推导（复用 deriveStages，不另存一套状态） */
    function stageStat(key) {
      var done = 0, blocked = 0, running = 0, pending = 0, skipped = 0, last = null;
      for (var e = 0; e < events.length; e++) {
        var st = events[e].stages || [];
        for (var s = 0; s < st.length; s++) {
          if (st[s].key !== key) { continue; }
          if (st[s].state === 'done') { done += 1; if (st[s].finishedAt && (!last || st[s].finishedAt > last)) { last = st[s].finishedAt; } }
          else if (st[s].state === 'blocked') { blocked += 1; }
          else if (st[s].state === 'running') { running += 1; }
          else if (st[s].state === 'skipped') { skipped += 1; }
          else { pending += 1; }
        }
      }
      return { done: done, blocked: blocked, running: running, pending: pending, skipped: skipped, last: last };
    }

    var map = [
      { key: 'recognition', src: 'yolo', name: 'YOLO 识别' },
      { key: 'analysis', src: 'analysis', name: '大模型分析' },
      { key: 'simulation', src: 'validation', name: '仿真与 ToT' },
      { key: 'recommendation', src: 'final', name: '建议' }
    ];
    for (var m = 0; m < map.length; m++) {
      var stat = stageStat(map[m].src);
      var blocker = null;
      for (var b = 0; b < events.length && !blocker; b++) {
        var stages = events[b].stages || [];
        for (var k = 0; k < stages.length; k++) {
          if (stages[k].key === map[m].src && stages[k].state === 'blocked' && stages[k].blockers && stages[k].blockers.length) {
            blocker = stages[k].blockers[0];
            break;
          }
        }
      }
      out.push(stageBlock(map[m].key, map[m].name, {
        runState: stat.running ? 'running' : (stat.blocked ? 'blocked' : (stat.done ? 'idle' : (stat.pending ? 'pending' : 'idle'))),
        health: stat.blocked ? 'unknown' : (stat.done ? 'normal' : 'unknown'),
        progress: { mode: 'continuous', percent: null, completed: stat.done, total: events.length || null },
        counts: { total: events.length, done: stat.done, blocked: stat.blocked, running: stat.running,
                  pending: stat.pending, skipped: stat.skipped },
        lastSuccessAt: stat.last,
        blockCode: blocker ? String(blocker.code) : null,
        blockReason: blocker ? (blocker.message + '：' + (blocker.detail || '')) : null
      }));
    }
    return out;
  }

  /* 异常类型能力卡（规格 5.2）：未接入必须是静态禁用卡，不给假数量/趋势/启动按钮 */
  function deriveCapabilityCards(caps) {
    var list = (caps && caps.types) || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      var available = !!t.available;
      out.push({
        anomalyType: t.anomalyType,
        label: t.label,
        available: available,
        enabled: available && !!t.enabled,
        reasons: t.reasons || [],
        schemaVersions: t.schemaVersions || {},
        /* 未接入时不给任何数量，避免「0 事件」被误读为「运行正常」 */
        counts: available ? (t.counts || null) : null
      });
    }
    return out;
  }

  /*
   * snake_case → camelCase。
   * 规格 6.1：HTTP data 沿用 snake_case，由 adapter/derive 转 camelCase 后供页面使用；
   * mock 直接产出 camelCase，因此 live 通路必须做同一转换，两条通路才对页面等价。
   */
  function camelizeKeys(value) {
    if (Array.isArray(value)) {
      var arr = [];
      for (var i = 0; i < value.length; i++) { arr.push(camelizeKeys(value[i])); }
      return arr;
    }
    if (value && typeof value === 'object') {
      var out = {};
      var keys = Object.keys(value);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        var camel = key.replace(/_([a-z0-9])/g, function (_m, c) { return c.toUpperCase(); });
        out[camel] = camelizeKeys(value[key]);
      }
      return out;
    }
    return value;
  }

  TRIP.derive = TRIP.register('derive', {
    STAGE_KEYS: STAGE_KEYS,
    STAGE_NAMES: STAGE_NAMES,
    UPSTREAM_NJ_FROM: UPSTREAM_NJ_FROM,
    UPSTREAM_HZ_TO: UPSTREAM_HZ_TO,
    REFERENCE_SPEED_MPS: REFERENCE_SPEED_MPS,
    MAX_DELTA_MPS: MAX_DELTA_MPS,
    ALLOWED_SPEEDS: ALLOWED_SPEEDS,
    FIRST_CYCLE_SPEEDS: FIRST_CYCLE_SPEEDS,
    ORIGINAL_IMAGE_KEEP_MIN: ORIGINAL_IMAGE_KEEP_MIN,
    METRIC_META: METRIC_META,
    METRIC_CAMEL: METRIC_CAMEL,
    UNHANDLED: UNHANDLED,

    mapCamera: mapCamera,
    mapScene: mapScene,
    mapFlow: mapFlow,
    mapAggregate: mapAggregate,
    mapAction: mapAction,
    mapActions: mapActions,
    mapSemantic: mapSemantic,
    mapDecision: mapDecision,
    mapCandidate: mapCandidate,
    mapMetrics: mapMetrics,
    mapScenarioResult: mapScenarioResult,
    mapAggregateResult: mapAggregateResult,
    mapRankingItem: mapRankingItem,
    mapParentSnapshot: mapParentSnapshot,

    fileTime: fileTime,
    observationOf: observationOf,
    hasCandidates: hasCandidates,
    caseIdOf: caseIdOf,
    occurredAt: occurredAt,
    updatedAt: updatedAt,
    deriveStages: deriveStages,
    currentStageKey: currentStageKey,
    errorTypeOf: errorTypeOf,
    findLinkedEvent: findLinkedEvent,
    deriveStatus: deriveStatus,
    deriveBlockedReason: deriveBlockedReason,
    deriveSummary: deriveSummary,
    deriveDetail: deriveDetail,
    deriveValidation: deriveValidation,
    deriveRevisions: deriveRevisions,
    deriveImages: deriveImages,
    coverImageId: coverImageId,
    deriveGradient: deriveGradient,
    upstreamRange: upstreamRange,
    sortAlongTravel: sortAlongTravel,
    isAscending: isAscending,
    deriveDiff: deriveDiff,
    deriveTriplets: deriveTriplets,
    deriveGroupRole: deriveGroupRole,
    sortCamerasAlongTravel: sortCamerasAlongTravel,

    /* 控制面（截图任务 / 作业 / 流水线） */
    CAPTURE_STATES: CAPTURE_STATES,
    CAPTURE_STATE_NAMES: CAPTURE_STATE_NAMES,
    FIXED_INTERVAL_MS: FIXED_INTERVAL_MS,
    PIPELINE_STAGES: PIPELINE_STAGES,
    virtualScreenBounds: virtualScreenBounds,
    normalizeRegion: normalizeRegion,
    deriveCaptureHealth: deriveCaptureHealth,
    deriveCaptureProgress: deriveCaptureProgress,
    deriveTaskActions: deriveTaskActions,
    deriveCaptureItem: deriveCaptureItem,
    deriveBindingCoverage: deriveBindingCoverage,
    deriveBindingValidation: deriveBindingValidation,
    deriveTimeWindowQuality: deriveTimeWindowQuality,
    deriveJobProgress: deriveJobProgress,
    deriveSyncOutcome: deriveSyncOutcome,
    derivePipelineStages: derivePipelineStages,
    deriveCapabilityCards: deriveCapabilityCards,
    camelizeKeys: camelizeKeys
  });
})(window.TRIP = window.TRIP || {});
