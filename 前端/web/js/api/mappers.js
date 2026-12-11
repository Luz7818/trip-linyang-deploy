/*
 * 数据接口层 · 数据结构定义、字段映射与跨端数据归一化（api/mappers.js）
 * ---------------------------------------------------------------------------
 * 职责：
 *   1. 声明前端标准领域模型（SCHEMAS），明确前后端契约边界；
 *   2. 维护字段别名与命名风格映射表（FIELD_ALIASES），统一 snake_case / camelCase；
 *   3. 提供双向转换函数（normalizeResponse / serializeRequest），接入真实后端时页面零改动；
 *   4. 封装两套部署包既有协议的适配函数：
 *      - 本地看板服务 GET /api/cases → 前端事件列表标准结构（fromDashboardCases）
 *      - 边缘决策网关 POST /v1/decision 请求体构建（toGatewayDecisionPayload）
 *      - 交通数据接口 traffic-input-v1 四级流量优先级计算（resolveTrafficFlow）
 *
 * 严格遵循 Chromium 80+ ES5 基线：无箭头函数、无可选链、无 ES Module。
 */
(function (TRIP) {
  'use strict';

  /* ================= 1. 命名风格深层转换工具 ================= */
  function toCamelKey(key) {
    return String(key).replace(/_([a-z0-9])/g, function (_, ch) { return ch.toUpperCase(); });
  }

  function toSnakeKey(key) {
    return String(key).replace(/([A-Z])/g, function (_, ch) { return '_' + ch.toLowerCase(); });
  }

  function isPlainObject(val) {
    return !!val && typeof val === 'object' && Object.prototype.toString.call(val) === '[object Object]';
  }

  function transformKeys(input, keyFn, aliasMap) {
    if (Array.isArray(input)) {
      var arr = [];
      for (var i = 0; i < input.length; i++) {
        arr.push(transformKeys(input[i], keyFn, aliasMap));
      }
      return arr;
    }
    if (!isPlainObject(input)) { return input; }
    var out = {};
    for (var k in input) {
      if (!Object.prototype.hasOwnProperty.call(input, k)) { continue; }
      var mapped = (aliasMap && Object.prototype.hasOwnProperty.call(aliasMap, k)) ? aliasMap[k] : keyFn(k);
      /* 若目标对象已存在标准键（避免覆盖已规范字段），仅在未定义时写入 */
      if (!Object.prototype.hasOwnProperty.call(out, mapped)) {
        out[mapped] = transformKeys(input[k], keyFn, aliasMap);
      }
    }
    return out;
  }

  function camelize(input, aliasMap) {
    return transformKeys(input, toCamelKey, aliasMap || null);
  }

  function snakeize(input, aliasMap) {
    return transformKeys(input, toSnakeKey, aliasMap || null);
  }

  /* ================= 2. 标准领域数据结构声明（供联调与校验参考） ================= */
  var SCHEMAS = {
    EventSummary: {
      eventId: 'string',
      caseId: 'string',
      occurredAt: 'string (YYYY-MM-DD HH:mm:ss)',
      corridorId: 'string',
      cameraId: 'string',
      stake: 'string (K####+###)',
      travelDirection: 'string',
      congestionLevel: 'light | medium | heavy',
      severity: 'none | medium | high',
      currentStage: 'number (1..6)',
      status: 'pending | processing | blocked | awaiting_confirm | dispatched | manual | revoked | suppressed | light | error | no_safe_plan',
      candidateCount: 'number',
      hasImages: 'boolean',
      schemaOk: 'boolean'
    },
    ControlAction: {
      startStake: 'string (K####+###)',
      endStake: 'string (K####+###)',
      speedLimitMps: 'number (27.8 | 30.6)',
      speedLimitKmh: 'number (100 | 110)',
      laneScope: 'string'
    },
    TrafficContext: {
      interfaceVersion: 'string (traffic-input-v1)',
      source: 'realtime | estimated | preset',
      timestamp: 'string',
      flowVehPerHourPerDirection: 'number | null',
      laneMetrics: 'Array<{ laneId, flowVehPerHour, meanSpeedMps, occupancyPercent, densityVehPerKm, haltingVehicles }>'
    },
    CameraItem: {
      cameraId: 'string',
      stake: 'string',
      side: 'string',
      travelDirection: 'string',
      corridorId: 'string',
      online: 'boolean',
      status: 'online | offline | degraded',
      lastSeenAt: 'string | null'
    },
    CaptureTask: {
      taskId: 'string',
      channelId: 'string',
      stake: 'string',
      status: 'not_started | running | paused | failed | completed',
      region: '{ x, y, width, height }',
      outputRoot: 'string',
      subDir: 'string',
      intervalSec: 'number',
      capturedCount: 'number',
      lastCapturedAt: 'string | null'
    },
    GatewayDecisionRequest: {
      case_id: 'string',
      event_id: 'string',
      corridor_id: 'string',
      incident_stake: 'string',
      congestion_level: 'string',
      traffic_context: 'object',
      candidates: 'array'
    }
  };

  /* ================= 3. 跨端字段别名映射表 ================= */
  var RESPONSE_ALIASES = {
    event_id: 'eventId',
    case_id: 'caseId',
    camera_id: 'cameraId',
    corridor_id: 'corridorId',
    channel_id: 'channelId',
    task_id: 'taskId',
    plan_id: 'planId',
    candidate_id: 'candidateId',
    session_id: 'sessionId',
    operation_id: 'operationId',
    occurred_at: 'occurredAt',
    generated_at: 'generatedAt',
    dispatched_at: 'dispatchedAt',
    travel_direction: 'travelDirection',
    congestion_level: 'congestionLevel',
    current_stage: 'currentStage',
    combined_score: 'combinedScore',
    simulation_score: 'simulationScore',
    semantic_score: 'semanticScore',
    performance_score: 'performanceScore',
    schema_version: 'schemaVersion',
    schema_ok: 'schemaOk',
    flow_veh_per_hour_per_direction: 'flowVehPerHourPerDirection',
    flow_veh_per_hour: 'flowVehPerHour',
    mean_speed_mps: 'meanSpeedMps',
    occupancy_percent: 'occupancyPercent',
    density_veh_per_km: 'densityVehPerKm',
    halting_vehicles: 'haltingVehicles',
    lane_metrics: 'laneMetrics',
    traffic_context: 'trafficContext',
    scenario_results: 'scenarioResults',
    scenario_count: 'scenarioCount',
    confirmed_actions: 'confirmedActions',
    acknowledge_mock: 'acknowledgeMock',
    image_url: 'imageUrl',
    server_time: 'serverTime',
    page_size: 'pageSize'
  };

  var REQUEST_ALIASES = {
    eventId: 'event_id',
    caseId: 'case_id',
    cameraId: 'camera_id',
    corridorId: 'corridor_id',
    channelId: 'channel_id',
    taskId: 'task_id',
    planId: 'plan_id',
    sessionId: 'session_id',
    pageSize: 'page_size',
    onlyUnhandled: 'only_unhandled',
    includeRaw: 'include_raw',
    confirmedActions: 'confirmed_actions',
    acknowledgeMock: 'acknowledge_mock',
    requestId: 'request_id'
  };

  /* 需保留原始字段名（raw 文件预览与校验依赖真实 schema 键名）的键白名单 */
  var PRESERVE_RAW_KEYS = {
    raw: true,
    rawFiles: true,
    raw_files: true,
    schemaVersions: true,
    schema_versions: true
  };

  /* ================= 4. 统一请求/响应归一化入口 ================= */
  function normalizeObjectSafe(input) {
    if (Array.isArray(input)) {
      var arr = [];
      for (var i = 0; i < input.length; i++) { arr.push(normalizeObjectSafe(input[i])); }
      return arr;
    }
    if (!isPlainObject(input)) { return input; }
    var out = {};
    for (var k in input) {
      if (!Object.prototype.hasOwnProperty.call(input, k)) { continue; }
      var val = input[k];
      if (PRESERVE_RAW_KEYS[k]) {
        out[toCamelKey(k)] = val;
        continue;
      }
      var mapped = Object.prototype.hasOwnProperty.call(RESPONSE_ALIASES, k)
        ? RESPONSE_ALIASES[k]
        : (k.indexOf('_') > 0 ? toCamelKey(k) : k);
      if (!Object.prototype.hasOwnProperty.call(out, mapped)) {
        out[mapped] = normalizeObjectSafe(val);
      }
    }
    return out;
  }

  function normalizeResponse(endpointId, rawData, opts) {
    opts = opts || {};
    var mode = opts.mode || 'auto';
    if (mode === 'passthrough' || rawData === null || rawData === undefined) {
      return rawData;
    }
    if (typeof rawData !== 'object') { return rawData; }
    /* 对控制面（C6/K/R/L）或显式 strict 模式做完整归一化；auto 模式仅转换含下划线键的真实后端载荷 */
    return normalizeObjectSafe(rawData);
  }

  function serializeRequest(endpointId, payload, opts) {
    opts = opts || {};
    if (!payload || typeof payload !== 'object') { return payload; }
    if (opts.requestCase === 'snake') {
      return snakeize(payload, REQUEST_ALIASES);
    }
    return payload;
  }

  /* ================= 5. 两套部署包既有接口适配器 ================= */

  /*
   * 本地看板服务（GET /api/cases）→ 前端标准事件列表结构（E1）
   * 便于直接对接既有看板接口或混合部署过渡期。
   */
  function fromDashboardCases(rawPayload) {
    var list = Array.isArray(rawPayload) ? rawPayload
      : (rawPayload && Array.isArray(rawPayload.cases) ? rawPayload.cases
        : (rawPayload && Array.isArray(rawPayload.items) ? rawPayload.items : []));
    var items = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i] || {};
      var cid = c.case_id || c.caseId || c.id || ('CASE-' + (i + 1));
      items.push({
        eventId: c.event_id || c.eventId || cid,
        caseId: cid,
        occurredAt: c.occurred_at || c.generated_at || c.timestamp || '',
        corridorId: c.corridor_id || c.corridorId || '',
        cameraId: c.camera_id || c.cameraId || '',
        stake: c.stake || c.incident_stake || '',
        travelDirection: c.travel_direction || c.travelDirection || '',
        congestionLevel: c.congestion_level || c.congestionLevel || 'medium',
        severity: c.severity || 'medium',
        status: c.status || 'pending',
        imageUrl: c.image_url || c.imageUrl || null,
        schemaOk: c.schema_ok !== false
      });
    }
    return {
      items: items,
      total: items.length,
      page: 1,
      pageSize: Math.max(items.length, 20),
      sourceFormat: 'dashboard_cases'
    };
  }

  /*
   * 交通数据接口（traffic-input-v1）四级流量优先级计算：
   *   1. 有 flow_veh_per_hour_per_direction 时直接使用；
   *   2. 无总流量但有 lane_metrics[].flow_veh_per_hour 时自动求和；
   *   3. 仅有密度(veh/km)与平均速度(m/s)时按 q = k * (v * 3.6) 估算；
   *   4. 均缺失时回落至三档预设 [600, 1200, 1800] veh/h/方向。
   */
  function resolveTrafficFlow(trafficContext) {
    var tc = trafficContext || {};
    var direct = tc.flow_veh_per_hour_per_direction !== undefined
      ? tc.flow_veh_per_hour_per_direction
      : tc.flowVehPerHourPerDirection;
    if (typeof direct === 'number' && isFinite(direct) && direct > 0) {
      return { mode: 'direct', flows: [Math.round(direct)], unit: 'veh/h/direction', source: tc.source || 'realtime' };
    }

    var lanes = tc.lane_metrics || tc.laneMetrics || [];
    if (Array.isArray(lanes) && lanes.length) {
      var sumFlow = 0;
      var hasLaneFlow = false;
      var estFlow = 0;
      var hasEst = false;
      for (var i = 0; i < lanes.length; i++) {
        var ln = lanes[i] || {};
        var lf = ln.flow_veh_per_hour !== undefined ? ln.flow_veh_per_hour : ln.flowVehPerHour;
        if (typeof lf === 'number' && isFinite(lf) && lf > 0) {
          sumFlow += lf;
          hasLaneFlow = true;
        }
        var k = ln.density_veh_per_km !== undefined ? ln.density_veh_per_km : ln.densityVehPerKm;
        var v = ln.mean_speed_mps !== undefined ? ln.mean_speed_mps : ln.meanSpeedMps;
        if (typeof k === 'number' && typeof v === 'number' && isFinite(k) && isFinite(v) && k > 0 && v > 0) {
          estFlow += k * (v * 3.6);
          hasEst = true;
        }
      }
      if (hasLaneFlow) {
        return { mode: 'lane_sum', flows: [Math.round(sumFlow)], unit: 'veh/h/direction', source: tc.source || 'realtime' };
      }
      if (hasEst) {
        return { mode: 'kv_estimated', flows: [Math.round(estFlow)], unit: 'veh/h/direction', source: tc.source || 'estimated' };
      }
    }

    return { mode: 'preset_3tier', flows: [600, 1200, 1800], unit: 'veh/h/direction', source: 'preset' };
  }

  /*
   * 边缘决策网关（POST /v1/decision）请求体构造器
   */
  function toGatewayDecisionPayload(eventDetail, trafficContext) {
    var ev = eventDetail || {};
    var tc = trafficContext || ev.trafficContext || ev.traffic_context || null;
    return {
      case_id: ev.caseId || ev.case_id || '',
      event_id: ev.eventId || ev.event_id || '',
      corridor_id: ev.corridorId || ev.corridor_id || '',
      incident_stake: ev.stake || (ev.camera && ev.camera.stake) || '',
      congestion_level: ev.congestionLevel || ev.congestion_level || 'medium',
      traffic_context: tc,
      resolved_flow: resolveTrafficFlow(tc),
      candidates: ev.candidates || []
    };
  }

  TRIP.apiMappers = TRIP.register('apiMappers', {
    SCHEMAS: SCHEMAS,
    RESPONSE_ALIASES: RESPONSE_ALIASES,
    REQUEST_ALIASES: REQUEST_ALIASES,
    toCamelKey: toCamelKey,
    toSnakeKey: toSnakeKey,
    camelize: camelize,
    snakeize: snakeize,
    normalizeResponse: normalizeResponse,
    serializeRequest: serializeRequest,
    fromDashboardCases: fromDashboardCases,
    resolveTrafficFlow: resolveTrafficFlow,
    toGatewayDecisionPayload: toGatewayDecisionPayload
  });
})(window.TRIP = window.TRIP || {});
