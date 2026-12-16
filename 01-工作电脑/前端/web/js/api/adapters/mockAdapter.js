/*
 * 模拟数据适配器（设计文档 C.4 / D.1 / D.3）。
 *
 * ★ 与 httpAdapter 实现完全相同的方法签名：唯一入参是 api/index.js 构造的 ctx，
 *   唯一出参是「永不 reject 的 Promise<统一结果对象>」。
 *   页面代码不感知当前用的是哪个 adapter；切换数据源只改 js/config.js 一行。
 *
 * ★ 本文件不做任何网络请求：所有响应都经 TRIP.http.simulate 走同一条
 *   「超时 + 重试 + 统一包解析 + 错误归一」管线，因此 mock 与 live 的错误呈现完全一致。
 *
 * ★ 取数全部来自 window.TRIP_MOCK（web/mock/*.js 以 <script> 注入，file:// 可用），
 *   派生逻辑全部调用 TRIP.derive / TRIP.schema，页面不做推导。
 *
 * ★ 故障注入（仅 mock 生效，见 js/config.js 顶部注释）：
 *     ?fault=NETWORK_ERROR | TIMEOUT | HTTP_500 | HTTP_5XX | HTTP_4XX | BAD_RESPONSE
 *            | AGENT_UNAVAILABLE | SCHEMA_MISMATCH | <业务码数字>
 *     ?scenario=empty   所有列表接口返回空
 */
(function (TRIP) {
  'use strict';

  TRIP.apiAdapters = TRIP.apiAdapters || {};

  var D = TRIP.derive;
  var F = TRIP.format;

  /* ================= 基础设施 ================= */

  var storeReady = false;
  function S() {
    if (!storeReady) { TRIP.mockStore.load(); storeReady = true; }
    return TRIP.mockStore;
  }
  function M() { return window.TRIP_MOCK || {}; }
  function cfg() { return TRIP.config() || {}; }
  function refNow() { return S().refNow(); }

  function httpStatusOf(code) {
    if (!code) { return 200; }
    var info = TRIP.errors.describe(code);
    return info && info.http ? info.http : 200;
  }

  function envelope(code, message, data, detail) {
    return {
      status: httpStatusOf(code),
      contentType: 'application/json; charset=utf-8',
      text: JSON.stringify({
        code: code,
        message: message,
        data: data === undefined ? null : data,
        detail: detail || '',
        traceId: TRIP.http.localTraceId(),
        timestamp: refNow()
      })
    };
  }

  function ok(data, message) { return envelope(0, message || 'OK', data); }

  function biz(code, message, detail) {
    var info = TRIP.errors.describe(code);
    return envelope(code, message || info.title, null, detail || '');
  }

  /* ---------------- 分页 / 时间 / 文本 ---------------- */

  function paginate(list, q) {
    var pageNo = (q && q.page) || 1;
    var size = (q && q.pageSize) || 20;
    var start = (pageNo - 1) * size;
    return { page: pageNo, pageSize: size, total: list.length, items: list.slice(start, start + size) };
  }

  function ts(text) {
    var d = F.parseTime(text);
    return d ? d.getTime() : null;
  }

  function inRange(value, from, to) {
    if (!from && !to) { return true; }
    var v = ts(value);
    if (v === null) { return false; }
    if (from) { var a = ts(from); if (a !== null && v < a) { return false; } }
    if (to) { var b = ts(to); if (b !== null && v > b) { return false; } }
    return true;
  }

  function contains(haystack, needle) {
    if (!needle) { return true; }
    return String(haystack || '').toLowerCase().indexOf(String(needle).toLowerCase()) >= 0;
  }

  function lastOpOf(raw, action) {
    var ops = (raw && raw.ops) || [];
    var best = null;
    for (var i = 0; i < ops.length; i++) {
      if (ops[i].action !== action) { continue; }
      if (!best || ops[i].operatedAt >= best.operatedAt) { best = ops[i]; }
    }
    return best;
  }

  function isEmptyScenario() {
    return cfg().mock && cfg().mock.scenario === 'empty';
  }

  /* ---------------- 故障注入 ---------------- */

  function injectedFault(ctx) {
    var fi = cfg().mock ? cfg().mock.faultInjection : null;
    if (!fi) { return null; }
    /* 优先级：完整方法名 > 接口编号 > 模块通配（agent.*）> 全站通配（*） */
    var mod = String(ctx.fullName || '').split('.')[0];
    return fi[ctx.fullName] || fi[ctx.id] || fi[mod + '.*'] || fi['*'] || null;
  }

  function applyFault(fault) {
    if (fault === 'NETWORK_ERROR') { throw { code: 'NETWORK_ERROR' }; }
    if (fault === 'TIMEOUT') { throw { code: 'TIMEOUT' }; }
    if (fault === 'HTTP_5XX') { return { status: 500, contentType: 'text/plain; charset=utf-8', text: '' }; }
    if (fault === 'HTTP_4XX') { return { status: 404, contentType: 'text/plain; charset=utf-8', text: '' }; }
    if (fault === 'HTTP_500') { return biz(9001, '服务内部错误', '故障注入：模拟后端 HTTP 500。'); }
    if (fault === 'BAD_RESPONSE') {
      return { status: 200, contentType: 'text/html; charset=utf-8', text: '<html><body>not a json envelope</body></html>' };
    }
    if (fault === 'AGENT_UNAVAILABLE') { return biz(5001, '智能体服务未接入', '故障注入：智能体后端不可用。'); }
    if (fault === 'SCHEMA_MISMATCH') { return biz(2003, '数据版本不兼容', '故障注入：schema_version 不在白名单内。'); }
    if (/^\d+$/.test(String(fault))) { return biz(Number(fault)); }
    return biz(9001, '未知故障注入', 'fault=' + fault + ' 无法识别。');
  }

  /* ================= 事件 ================= */

  function withEvent(eventId, fn) {
    var raw = S().rawEvent(eventId);
    if (!raw) {
      return biz(2001, '事件不存在或已清理', '事件「' + eventId + '」不在数据目录中。');
    }
    return fn(raw);
  }

  function schemaBlock(raw) {
    var res = S().schemaResult(raw);
    if (!res || res.ok) { return null; }
    if (res.corrupted && res.corrupted.length) {
      return {
        code: 2004,
        message: '事件文件已损坏',
        detail: res.corrupted[0].name + '：' + res.corrupted[0].detail
      };
    }
    return {
      code: 2003,
      message: '数据版本不兼容',
      detail: res.mismatches[0].name + '：' + res.mismatches[0].detail
    };
  }

  function decorateEventItem(item, raw) {
    var meta = S().eventMeta(raw.eventId) || {};
    item.scenario = meta.scenario || '';
    item.note = meta.note || '';
    return item;
  }

  function eventItems() {
    var list = [];
    var order = S().eventOrder();
    for (var i = 0; i < order.length; i++) {
      var raw = S().rawEvent(order[i]);
      if (!raw) { continue; }
      var item = S().summary(order[i]);
      if (item) { list.push(decorateEventItem(item, raw)); }
    }
    return list;
  }

  function statusCountKey(status) {
    return status === 'awaiting_confirm' ? 'awaitingConfirm'
      : status === 'no_safe_plan' ? 'noSafePlan'
      : status;
  }

  function countStatuses(list) {
    var stats = {
      total: list.length, pending: 0, processing: 0, blocked: 0, awaitingConfirm: 0,
      dispatched: 0, manual: 0, revoked: 0, suppressed: 0, light: 0, noSafePlan: 0, error: 0
    };
    for (var i = 0; i < list.length; i++) {
      var key = statusCountKey(list[i].status);
      if (Object.prototype.hasOwnProperty.call(stats, key)) { stats[key] += 1; }
    }
    return stats;
  }

  function matchEvent(item, q, skipStatus) {
    if (!skipStatus && q.status && q.status.length && q.status.indexOf(item.status) < 0) { return false; }
    if (q.cameraId && q.cameraId.length) {
      if (!item.camera || q.cameraId.indexOf(item.camera.cameraId) < 0) { return false; }
    }
    if (q.corridorId && (!item.camera || item.camera.corridorId !== q.corridorId)) { return false; }
    if (q.travelDirection && (!item.camera || item.camera.travelDirection !== q.travelDirection)) { return false; }
    if (q.congestionLevel && q.congestionLevel.length) {
      if (!item.scene || q.congestionLevel.indexOf(item.scene.congestionLevel) < 0) { return false; }
    }
    if (!inRange(item.occurredAt, q.from, q.to)) { return false; }
    if (q.onlyUnhandled && !item.unhandled) { return false; }
    if (q.q) {
      var hay = [
        item.eventId, item.caseId, item.scenario, item.note,
        item.camera ? item.camera.cameraId : '',
        item.camera ? item.camera.stake : '',
        item.camera ? item.camera.travelDirection : '',
        item.scene ? F.text('incidentType', item.scene.incidentType) : '',
        item.scene ? item.scene.incidentType : '',
        item.scene ? F.text('severity', item.scene.severity) : '',
        item.scene ? item.scene.severity : '',
        item.blockedReason ? item.blockedReason.message : ''
      ].join(' ');
      if (!contains(hay, q.q)) { return false; }
    }
    return true;
  }

  function sortEvents(list, sort) {
    var key = sort === 'occurredAt:asc' || sort === 'updatedAt:asc' || sort === 'updatedAt:desc'
      ? sort.split(':')[0] : 'occurredAt';
    var desc = sort ? sort.split(':')[1] !== 'asc' : true;
    return list.slice().sort(function (a, b) {
      var av = a[key] || '';
      var bv = b[key] || '';
      if (av === bv) { return a.eventId < b.eventId ? -1 : 1; }
      return desc ? (av < bv ? 1 : -1) : (av < bv ? -1 : 1);
    });
  }

  /* ================= 方案（由事件 + 操作记录推导） ================= */

  function planItemOf(raw, detail) {
    var fin = detail.final;
    var decision = fin ? fin.decision : null;
    var plan = decision ? decision.controlPlan : null;
    var actions = plan ? plan.actions : [];
    var minS = null;
    var maxS = null;
    for (var i = 0; i < actions.length; i++) {
      var s = actions[i].speedMps;
      if (s === null || s === undefined) { continue; }
      if (minS === null || s < minS) { minS = s; }
      if (maxS === null || s > maxS) { maxS = s; }
    }
    var dispatchOp = lastOpOf(raw, 'dispatch');
    return {
      planId: plan ? plan.planId : null,
      eventId: raw.eventId,
      status: detail.status,
      finalStatus: detail.finalStatus,
      cameraId: detail.camera ? detail.camera.cameraId : null,
      stake: detail.camera ? detail.camera.stake : null,
      carriageway: detail.camera ? detail.camera.carriageway : null,
      travelDirection: detail.camera ? detail.camera.travelDirection : null,
      controlIntervalS: plan ? plan.controlIntervalS : null,
      actionCount: actions.length,
      minSpeedMps: minS,
      maxSpeedMps: maxS,
      coveredLengthM: fin && fin.gradient ? fin.gradient.coveredLengthM : 0,
      upstreamRange: fin ? fin.upstreamRange : null,
      scores: fin && fin.selectedScores ? fin.selectedScores : null,
      createdAt: fin ? fin.generatedAt : null,
      dispatchedAt: dispatchOp ? dispatchOp.operatedAt : null,
      operator: dispatchOp ? dispatchOp.operator : null,
      scenario: (S().eventMeta(raw.eventId) || {}).scenario || ''
    };
  }

  function allPlans() {
    var list = [];
    var order = S().eventOrder();
    for (var i = 0; i < order.length; i++) {
      var raw = S().rawEvent(order[i]);
      if (!raw || !raw.files || !raw.files.final) { continue; }
      var detail = S().detail(order[i], {});
      if (!detail) { continue; }
      list.push(planItemOf(raw, detail));
    }
    return list;
  }

  function matchPlan(item, q) {
    if (q.status && q.status.length && q.status.indexOf(item.status) < 0) { return false; }
    if (q.cameraId && item.cameraId !== q.cameraId) { return false; }
    if (q.eventId && item.eventId !== q.eventId) { return false; }
    if (!inRange(item.createdAt, q.from, q.to)) { return false; }
    if (q.q) {
      var hay = [item.planId, item.eventId, item.cameraId, item.stake, item.travelDirection,
                 item.operator, item.scenario].join(' ');
      if (!contains(hay, q.q)) { return false; }
    }
    return true;
  }

  function planStats(list) {
    return {
      total: list.length,
      awaitingConfirm: 0, dispatched: 0, revoked: 0, noSafePlan: 0, manual: 0
    };
  }

  function countPlanStats(list) {
    var stats = planStats(list);
    for (var i = 0; i < list.length; i++) {
      var key = statusCountKey(list[i].status);
      if (Object.prototype.hasOwnProperty.call(stats, key)) { stats[key] += 1; }
    }
    return stats;
  }

  /* 下发 / 撤销的可操作性判定：详情页与 O3/O4 共用同一套规则 */
  function dispatchBlock(raw, detail) {
    var sb = schemaBlock(raw);
    if (sb) { return sb; }
    if (!detail.final) {
      return { code: 2002, message: '事件当前状态不允许该操作',
               detail: '事件尚未形成最终方案，无法登记下发。' };
    }
    if (detail.final.status === 'no_safe_plan') {
      return { code: 4003, message: '方案为「无安全方案」，禁止下发',
               detail: '该事件三个候选全部被拒，未找到安全方案，请转为人工处置。' };
    }
    if (detail.status === 'dispatched') {
      return { code: 4002, message: '该方案已下发，不可重复下发',
               detail: '如需调整请先「撤销下发」。' };
    }
    if (detail.status === 'awaiting_confirm' || detail.status === 'revoked') { return null; }
    return { code: 2002, message: '事件当前状态不允许该操作',
             detail: '当前业务状态为「' + F.text('status', detail.status) + '」，不可登记下发。' };
  }

  function revokeBlock(raw, detail) {
    var sb = schemaBlock(raw);
    if (sb) { return sb; }
    if (detail.status !== 'dispatched') {
      return { code: 4004, message: '方案未下发，不可撤销',
               detail: '当前业务状态为「' + F.text('status', detail.status) + '」。' };
    }
    return null;
  }

  function takeoverBlock(raw, detail) {
    var sb = schemaBlock(raw);
    if (sb) { return sb; }
    if (detail.status === 'suppressed' || detail.status === 'light') {
      return { code: 2002, message: '事件当前状态不允许该操作',
               detail: '当前业务状态为「' + F.text('status', detail.status) + '」，无需转人工处置。' };
    }
    return null;
  }

  /* ================= 球机 ================= */

  function allCameras() {
    return (M().cameras || []).map(function (cam) {
      var role = D.deriveGroupRole(cam, M().cameras || []);
      var copy = {};
      for (var k in cam) {
        if (Object.prototype.hasOwnProperty.call(cam, k)) { copy[k] = cam[k]; }
      }
      copy.groupRole = role.groupRole;
      copy.groupPeers = role.groupPeers;
      return copy;
    });
  }

  function cameraById(cameraId) {
    var list = allCameras();
    for (var i = 0; i < list.length; i++) {
      if (list[i].cameraId === cameraId) { return list[i]; }
    }
    return null;
  }

  function corridorById(corridorId) {
    var items = (M().corridors && M().corridors.items) || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].corridorId === corridorId) { return items[i]; }
    }
    return null;
  }

  /* C3：该球机在各事件三球机分组里的观测摘要（每个 role 4 条 case × 3 帧） */
  function cameraObservations(cameraId) {
    var out = [];
    var order = S().eventOrder();
    for (var e = 0; e < order.length; e++) {
      var raw = S().rawEvent(order[e]);
      var obs = raw && raw.files ? raw.files.observation : null;
      if (!obs || obs.__corrupted || !obs.spatial_observations) { continue; }
      var images = D.deriveImages(raw, refNow());
      for (var s = 0; s < obs.spatial_observations.length; s++) {
        var so = obs.spatial_observations[s];
        if (!so.camera || so.camera.camera_id !== cameraId) { continue; }
        var frames = so.frame_metrics || [];
        var caseIds = so.case_ids || [];
        var annotated = null;
        for (var im = 0; im < images.items.length; im++) {
          if (images.items[im].role === so.role && images.items[im].kind === 'annotated') {
            annotated = images.items[im];
            break;
          }
        }
        for (var c = 0; c < caseIds.length; c++) {
          var slice = frames.slice(c * 3, c * 3 + 3);
          if (!slice.length) { continue; }
          var first = slice[0].captured_at_epoch;
          var last = slice[slice.length - 1].captured_at_epoch;
          out.push({
            caseId: caseIds[c],
            eventId: order[e],
            role: so.role,
            generatedAt: obs.generated_at,
            captureSpanS: (first !== undefined && last !== undefined) ? Math.round((last - first) * 100) / 100 : null,
            frameCount: slice.length,
            vehicleCounts: slice.map(function (f) { return f.vehicle_count; }),
            aggregate: D.mapAggregate(so.aggregate),
            annotatedImageAvailable: !!(annotated && annotated.available)
          });
        }
      }
    }
    out.sort(function (a, b) { return a.generatedAt < b.generatedAt ? 1 : -1; });
    return out;
  }

  /* ================= 候选 / 验证（跨事件） ================= */

  function candidateRows() {
    var rows = [];
    var order = S().eventOrder();
    for (var e = 0; e < order.length; e++) {
      var raw = S().rawEvent(order[e]);
      if (!raw) { continue; }
      var detail = S().detail(order[e], {});
      var val = D.deriveValidation(raw, refNow(), {});
      var selectedId = detail.final ? detail.final.selectedCandidateId : null;

      var metaById = {};
      for (var c = 0; c < detail.candidates.length; c++) {
        metaById[detail.candidates[c].candidateId] = detail.candidates[c];
      }

      var all = (val.initial || []).concat(val.revised || []);
      for (var i = 0; i < all.length; i++) {
        var r = all[i];
        var meta = metaById[r.candidateId] || {};
        var actions = r.decision && r.decision.controlPlan ? r.decision.controlPlan.actions : [];
        var minS = null;
        var maxS = null;
        for (var a = 0; a < actions.length; a++) {
          var sp = actions[a].speedMps;
          if (sp === null || sp === undefined) { continue; }
          if (minS === null || sp < minS) { minS = sp; }
          if (maxS === null || sp > maxS) { maxS = sp; }
        }
        rows.push({
          candidateId: r.candidateId,
          eventId: order[e],
          round: r.round,
          revisionOf: meta.revisionOf || null,
          strategy: meta.strategy || null,
          verdict: r.verdict,
          semanticScore: r.semanticScore,
          simulationScore: r.simulationScore,
          combinedScore: r.combinedScore,
          actionCount: actions.length,
          minSpeedMps: minS,
          maxSpeedMps: maxS,
          isSelected: !!selectedId && r.candidateId === selectedId
        });
      }
    }
    return rows;
  }

  function candidateFull(eventId, candidateId) {
    var raw = S().rawEvent(eventId);
    if (!raw) { return null; }
    var detail = S().detail(eventId, {});
    var val = D.deriveValidation(raw, refNow(), {});
    var all = (val.initial || []).concat(val.revised || []);
    var row = null;
    for (var i = 0; i < all.length; i++) {
      if (all[i].candidateId === candidateId) { row = all[i]; break; }
    }
    if (!row) { return null; }
    var meta = null;
    for (var c = 0; c < detail.candidates.length; c++) {
      if (detail.candidates[c].candidateId === candidateId) { meta = detail.candidates[c]; break; }
    }
    return {
      candidateId: row.candidateId,
      eventId: eventId,
      round: row.round,
      revisionOf: meta ? meta.revisionOf : null,
      strategy: meta ? meta.strategy : null,
      verdict: row.verdict,
      semanticScore: row.semanticScore,
      simulationScore: row.simulationScore,
      combinedScore: row.combinedScore,
      feedback: row.feedback,
      decision: row.decision,
      semanticEvaluation: meta ? meta.semanticEvaluation : null,
      scenarioResults: row.scenarioResults,
      isSelected: !!(detail.final && detail.final.selectedCandidateId === candidateId)
    };
  }

  function validationRows() {
    var rows = [];
    var order = S().eventOrder();
    for (var e = 0; e < order.length; e++) {
      var raw = S().rawEvent(order[e]);
      var v = raw && raw.files ? raw.files.validation : null;
      if (!v || v.__corrupted) { continue; }
      var counts = { pass: 0, revise: 0, reject: 0 };
      var results = v.results || [];
      for (var i = 0; i < results.length; i++) {
        var verdict = results[i].verdict;
        if (Object.prototype.hasOwnProperty.call(counts, verdict)) { counts[verdict] += 1; }
      }
      var reqs = v.revision_requests || [];
      var reasons = [];
      for (var r = 0; r < reqs.length; r++) {
        if (reqs[r].request_reason && reasons.indexOf(reqs[r].request_reason) < 0) {
          reasons.push(reqs[r].request_reason);
        }
      }
      rows.push({
        eventId: order[e],
        generatedAt: v.generated_at || (raw.mtimes && raw.mtimes.validation) || null,
        sourceCandidates: (raw.fileNames && raw.fileNames.candidates) || null,
        counts: counts,
        revisionRequestCount: reqs.length,
        requestReasons: reasons,
        finalStatus: raw.files.final && !raw.files.final.__corrupted ? raw.files.final.status : null
      });
    }
    return rows;
  }

  /* ================= 智能体（脚本化回放） ================= */

  var agentSessions = null;
  var agentSeq = 100;

  function sessions() {
    if (agentSessions) { return agentSessions; }
    var seed = (M().agent && M().agent.sessions) || [];
    agentSessions = seed.map(function (s) {
      return {
        sessionId: s.sessionId,
        eventId: s.eventId || null,
        title: s.title || '',
        createdAt: s.createdAt,
        state: s.state || 'active',
        messages: (s.messages || []).map(function (m) { return clone(m); }),
        pollsLeft: 0
      };
    });
    return agentSessions;
  }

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function sessionById(sessionId) {
    var list = sessions();
    for (var i = 0; i < list.length; i++) {
      if (list[i].sessionId === sessionId) { return list[i]; }
    }
    return null;
  }

  function nextMessageId() {
    agentSeq += 1;
    return 'msg-' + agentSeq;
  }

  function agentTime() {
    /* 会话时间从参考时间往后排，保持演示数据单调 */
    var base = ts(refNow());
    return F.time(new Date(base + agentSeq * 1000));
  }

  function acceptedCard() {
    return {
      title: '事件已受理',
      intro: '已收到您提交的路网安全事件信息，系统正在调用 TRIP 路网安全智能体开展分析。',
      conclusion: '',
      metrics: [],
      gradient: null,
      steps: [
        { stepNo: 1, title: '根据异常图片给出管控建议', state: 'done', defaultOpen: false,
          summary: '已读取事件上下文', detail: '正在基于三球机观测与拥堵分析生成候选限速方案。' },
        { stepNo: 2, title: 'SUMO 仿真模拟管控，并给出反馈', state: 'running', defaultOpen: false,
          summary: '验证进行中', detail: '正在基于同一父快照做 180 秒 SUMO 验证。' },
        { stepNo: 3, title: '根据反馈，给出最终管控建议', state: 'pending', defaultOpen: true,
          summary: '等待验证结果', detail: '' }
      ]
    };
  }

  function finalCard(eventId) {
    var raw = eventId ? S().rawEvent(eventId) : null;
    var detail = raw ? S().detail(eventId, {}) : null;
    var fin = detail ? detail.final : null;

    if (!fin || !fin.decision || !fin.decision.controlPlan) {
      return {
        title: '分析中止',
        intro: '该事件尚未形成可用的最终管控方案。',
        conclusion: fin && fin.status === 'no_safe_plan'
          ? '三个候选方案全部被 SUMO 验证拒绝，未找到安全方案，建议转人工处置。'
          : '当前事件尚未产生最终结果，请稍后在事件详情页查看六阶段进度。',
        metrics: [],
        gradient: null,
        steps: [
          { stepNo: 1, title: '根据异常图片给出管控建议', state: 'done', defaultOpen: false,
            summary: '已读取事件上下文', detail: '' },
          { stepNo: 2, title: 'SUMO 仿真模拟管控，并给出反馈', state: 'failed', defaultOpen: false,
            summary: '未获得可用验证结果', detail: '该事件没有可用的 SUMO 验证结论。' },
          { stepNo: 3, title: '根据反馈，给出最终管控建议', state: 'pending', defaultOpen: true,
            summary: '无最终建议', detail: '' }
        ]
      };
    }

    var plan = fin.decision.controlPlan;
    var gradient = fin.gradient;
    var segs = gradient ? gradient.segments : [];
    var first = segs.length ? segs[0] : null;
    var minSpeed = null;
    for (var i = 0; i < segs.length; i++) {
      if (minSpeed === null || segs[i].speedMps < minSpeed) { minSpeed = segs[i].speedMps; }
    }
    return {
      title: '最终管控建议',
      intro: '已根据 SUMO 反馈完成选优，方案编号 ' + plan.planId + '。',
      conclusion: plan.reasoning || '',
      metrics: [
        { label: '初始限速', value: first ? F.speedText(first.speedMps) : F.DASH },
        { label: '瓶颈区限速', value: minSpeed === null ? F.DASH : F.speedText(minSpeed) },
        { label: '约等于车速', value: minSpeed === null ? F.DASH : F.speedKmh(minSpeed) + ' km/h' },
        { label: '关键瓶颈位置', value: gradient ? gradient.incidentStake : F.DASH },
        { label: '桩号区间数', value: plan.actions.length + ' 段' }
      ],
      gradient: first && minSpeed !== null
        ? { from: String(first.speedMps), to: String(minSpeed), unit: 'm/s' } : null,
      steps: [
        { stepNo: 1, title: '根据异常图片给出管控建议', state: 'done', defaultOpen: false,
          summary: '已生成候选限速方案', detail: '候选方案已生成并进入验证。' },
        { stepNo: 2, title: 'SUMO 仿真模拟管控，并给出反馈', state: 'done', defaultOpen: false,
          summary: '验证完成', detail: '已按同一父快照完成 180 秒 SUMO 验证。' },
        { stepNo: 3, title: '根据反馈，给出最终管控建议', state: 'done', defaultOpen: true,
          summary: '已选出 ' + plan.planId,
          detail: '综合得分 ' + (fin.selectedScores ? F.combinedScore(fin.selectedScores.combinedScore) : F.DASH) + '。' }
      ]
    };
  }

  /* ================= 导出 ================= */

  function csvCell(v) {
    if (v === null || v === undefined) { return ''; }
    var s = String(v);
    if (/[",\r\n]/.test(s)) { return '"' + s.split('"').join('""') + '"'; }
    return s;
  }

  function exportRows(list) {
    var cols = (M().plans && M().plans.exportColumns) || [];
    return list.map(function (item) {
      var row = {};
      for (var i = 0; i < cols.length; i++) {
        var key = cols[i].key;
        var v = item[key];
        if (key === 'minSpeedKmh') { v = item.minSpeedMps === null ? null : F.speedKmh(item.minSpeedMps); }
        else if (key === 'maxSpeedKmh') { v = item.maxSpeedMps === null ? null : F.speedKmh(item.maxSpeedMps); }
        else if (key === 'combinedScore') { v = item.scores ? item.scores.combinedScore : null; }
        else if (key === 'status') { v = F.text('status', item.status); }
        row[key] = v === undefined ? null : v;
      }
      return row;
    });
  }

  /* ================= 处理器注册 ================= */

  var HANDLERS = {};
  function def(name, fn) { HANDLERS[name] = fn; }

  /* ---------- S1~S3 系统 ---------- */

  def('system.health', function () {
    var sys = M().system || {};
    return ok({
      ok: true,
      mode: cfg().dataSource === 'live' ? 'live' : 'mock',
      dataRoot: sys.dataRoot || '',
      serverTime: refNow(),
      version: TRIP.VERSION
    });
  });

  def('system.status', function (ctx) {
    var sys = M().system || {};
    var q = ctx.query || {};
    /* 空场景下事件计数也要归零，否则顶栏会显示「待处置 N / 12 起」而列表是空的（验收 P3-15） */
    var items = isEmptyScenario() ? [] : eventItems().filter(function (it) { return inRange(it.occurredAt, q.from, q.to); });
    var errors = errorRows();
    return ok({
      mode: cfg().dataSource === 'live' ? 'live' : 'mock',
      dataRoot: sys.dataRoot || '',
      serverTime: refNow(),
      subsystems: sys.subsystems || [],
      cameras: sys.cameras || { total: 0, online: 0, offline: 0, offlineIds: [] },
      events: countStatuses(items),
      sync: sys.sync || null,
      errorFileCount: errors.length
    });
  });

  function errorRows() {
    var rows = [];
    var order = S().eventOrder();
    for (var i = 0; i < order.length; i++) {
      var raw = S().rawEvent(order[i]);
      if (!raw) { continue; }
      var res = S().schemaResult(raw);
      if (!res || res.ok) { continue; }
      var folder = raw.cameraFolder || '';
      var detectedAt = (raw.mtimes && raw.mtimes.final) || (raw.mtimes && raw.mtimes.observation) || refNow();
      for (var c = 0; c < res.corrupted.length; c++) {
        rows.push({
          file: folder + '/' + res.corrupted[c].name,
          type: 'corrupted',
          detail: 'JSON 解析失败：' + res.corrupted[c].detail,
          detectedAt: detectedAt,
          eventId: order[i]
        });
      }
      for (var m = 0; m < res.mismatches.length; m++) {
        rows.push({
          file: folder + '/' + res.mismatches[m].name,
          type: 'schema_mismatch',
          detail: 'schema_version 不是 ' + res.mismatches[m].expected + '（实际 ' + res.mismatches[m].version + '）',
          detectedAt: detectedAt,
          eventId: order[i]
        });
      }
    }
    return rows;
  }

  def('system.errors', function (ctx) {
    var q = ctx.query || {};
    var rows = errorRows();
    if (q.type) {
      rows = rows.filter(function (r) { return r.type === q.type; });
    }
    if (isEmptyScenario()) { rows = []; }
    var page = paginate(rows, q);
    return ok(page);
  });

  /* ---------- E1~E9 事件 ---------- */

  def('events.list', function (ctx) {
    var q = ctx.query || {};
    var all = isEmptyScenario() ? [] : eventItems();
    var base = all.filter(function (it) { return matchEvent(it, q, true); });
    var filtered = base.filter(function (it) { return matchEvent(it, q, false); });
    var sorted = sortEvents(filtered, q.sort);
    var page = paginate(sorted, q);
    page.stats = countStatuses(base);
    return ok(page);
  });

  def('events.detail', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var detail = S().detail(raw.eventId, { includeRaw: !!(ctx.query && ctx.query.includeRaw) });
      decorateEventItem(detail, raw);
      /* 抑制事件：补上「关联到前一事件」（关联文件本身不带 previous_case_id） */
      if (detail.linkInfo) {
        var others = [];
        var order = S().eventOrder();
        for (var i = 0; i < order.length; i++) {
          var o = S().rawEvent(order[i]);
          if (o) { others.push({ eventId: order[i], files: o.files }); }
        }
        var prev = D.findLinkedEvent({ eventId: raw.eventId, files: raw.files }, others);
        if (prev) {
          detail.linkInfo.previousEventId = prev.eventId;
          detail.linkInfo.previousCaseId = prev.caseId;
          detail.linkInfo.previousOccurredAt = prev.occurredAt;
        }
      }
      return ok(detail);
    });
  });

  def('events.validation', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      return ok(D.deriveValidation(raw, refNow(), { round: (ctx.query && ctx.query.round) || '' }));
    });
  });

  def('events.images', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var q = ctx.query || {};
      var res = D.deriveImages(raw, refNow());
      var items = res.items.filter(function (it) {
        if (q.role && it.role !== q.role) { return false; }
        if (q.kind && it.kind !== q.kind) { return false; }
        return true;
      });
      return ok({ eventId: raw.eventId, items: items });
    });
  });

  def('events.imageBlob', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var res = D.deriveImages(raw, refNow());
      var hit = null;
      for (var i = 0; i < res.items.length; i++) {
        if (res.items[i].imageId === ctx.pathValues.imageId) { hit = res.items[i]; break; }
      }
      if (!hit) {
        return biz(2001, '图片不存在或已清理', '图片「' + ctx.pathValues.imageId + '」不在该事件的取图清单中。');
      }
      if (!hit.available || !hit.url) {
        return biz(2001, '图片不可用', hit.unavailableReason || '图片文件不存在。');
      }
      /*
       * mock 模式没有二进制通道：E4 已经给出可直接用于 <img src> 的本地资源路径，
       * 这里把同一路径以文本形式回传，页面优先用 E4 的 url，E5 仅在 live 模式下载二进制。
       */
      return { status: 200, contentType: 'text/plain; charset=utf-8', text: hit.url, fileName: hit.fileName };
    });
  });

  def('events.observation', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var f = raw.files && raw.files.observation;
      if (!f) {
        return biz(2001, '该阶段文件不存在',
          '事件「' + raw.eventId + '」没有 ' + ((raw.fileNames && raw.fileNames.observation) || 'group_*_交通状态.json') + '。');
      }
      if (f.__corrupted) { return biz(2004, '事件文件已损坏', f.__corruptedReason || 'JSON 解析失败'); }
      return ok(f);
    });
  });

  def('events.analysis', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var f = raw.files && raw.files.analysis;
      if (!f) {
        return biz(2001, '该阶段文件不存在',
          '事件「' + raw.eventId + '」没有 ' + ((raw.fileNames && raw.fileNames.analysis) || 'group_*_拥堵分析.json') + '。');
      }
      if (f.__corrupted) { return biz(2004, '事件文件已损坏', f.__corruptedReason || 'JSON 解析失败'); }
      return ok(f);
    });
  });

  def('events.link', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var f = raw.files && raw.files.link;
      if (!f) {
        return biz(2001, '该事件不是抑制事件', '只有被判定为「重复抑制」的事件才有 group_*_事件关联.json。');
      }
      if (f.__corrupted) { return biz(2004, '事件文件已损坏', f.__corruptedReason || 'JSON 解析失败'); }
      return ok(f);
    });
  });

  def('events.operations', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var ops = (raw.ops || []).slice().sort(function (a, b) {
        return a.operatedAt < b.operatedAt ? 1 : -1;
      });
      if (isEmptyScenario()) { ops = []; }
      return ok(paginate(ops, ctx.query));
    });
  });

  /* ---------- C1~C5 球机与桩号 ---------- */

  def('cameras.list', function (ctx) {
    var q = ctx.query || {};
    var list = isEmptyScenario() ? [] : allCameras();
    list = list.filter(function (cam) {
      if (q.corridorId && cam.corridorId !== q.corridorId) { return false; }
      if (q.travelDirection && cam.travelDirection !== q.travelDirection) { return false; }
      if (q.state && cam.state !== q.state) { return false; }
      if (q.q && !contains([cam.cameraId, cam.stake, cam.channel, cam.carriageway, cam.travelDirection].join(' '), q.q)) {
        return false;
      }
      return true;
    });
    return ok({ total: list.length, items: list });
  });

  def('cameras.detail', function (ctx) {
    var cameraId = ctx.pathValues.cameraId;
    var cam = cameraById(cameraId);
    if (!cam) { return biz(3001, '球机未登记', '球机「' + cameraId + '」不在 camera_channels.json 中。'); }

    var recentEvents = eventItems().filter(function (it) {
      return it.camera && it.camera.cameraId === cameraId;
    }).slice(0, 5);

    var peers = allCameras().filter(function (c) { return c.corridorId === cam.corridorId; });
    var sorted = D.sortCamerasAlongTravel(peers, cam.travelDirection);
    var idx = -1;
    for (var i = 0; i < sorted.length; i++) {
      if (sorted[i].cameraId === cameraId) { idx = i; break; }
    }
    var neighbors = {
      previous: idx > 0 ? pickCameraBrief(sorted[idx - 1]) : null,
      next: idx >= 0 && idx < sorted.length - 1 ? pickCameraBrief(sorted[idx + 1]) : null
    };

    var out = {};
    for (var k in cam) {
      if (Object.prototype.hasOwnProperty.call(cam, k)) { out[k] = cam[k]; }
    }
    out.recentEvents = recentEvents;
    out.neighbors = neighbors;
    out.triplets = D.deriveTriplets(allCameras(), cam.corridorId);
    return ok(out);
  });

  function pickCameraBrief(cam) {
    return { cameraId: cam.cameraId, stake: cam.stake, state: cam.state };
  }

  def('cameras.observations', function (ctx) {
    var cameraId = ctx.pathValues.cameraId;
    if (!cameraById(cameraId)) {
      return biz(3001, '球机未登记', '球机「' + cameraId + '」不在 camera_channels.json 中。');
    }
    var q = ctx.query || {};
    var list = isEmptyScenario() ? [] : cameraObservations(cameraId);
    list = list.filter(function (it) { return inRange(it.generatedAt, q.from, q.to); });
    return ok(paginate(list, q));
  });

  def('cameras.corridors', function () {
    return ok(M().corridors || { schemaVersion: 'stake-map-v2', road: '', coordinateCalibration: null, items: [] });
  });

  def('cameras.stakes', function (ctx) {
    var corridorId = ctx.pathValues.corridorId;
    var corridor = corridorById(corridorId);
    if (!corridor) {
      return biz(1001, '请求参数非法', '走廊「' + corridorId + '」未登记。');
    }
    var q = ctx.query || {};
    var cams = allCameras().filter(function (c) { return c.corridorId === corridorId; });
    if (q.fromStake || q.toStake) {
      var fromM = q.fromStake ? F.stakeToMetre(q.fromStake) : null;
      var toM = q.toStake ? F.stakeToMetre(q.toStake) : null;
      cams = cams.filter(function (c) {
        if (fromM !== null && c.stakeMetre < fromM) { return false; }
        if (toM !== null && c.stakeMetre > toM) { return false; }
        return true;
      });
    }
    var sorted = D.sortCamerasAlongTravel(cams, corridor.travelDirection);
    return ok({
      corridorId: corridorId,
      travelDirection: corridor.travelDirection,
      carriageway: corridor.carriageway,
      stakeRange: corridor.stakeRange,
      totalLengthM: corridor.totalLengthM,
      cameras: sorted.map(function (c) {
        var role = D.deriveGroupRole(c, allCameras());
        return {
          cameraId: c.cameraId,
          stake: c.stake,
          stakeMetre: c.stakeMetre,
          state: c.state,
          role: role.groupRole
        };
      }),
      triplets: D.deriveTriplets(allCameras(), corridorId)
    });
  });

  /* ---------- T1~T4 交通态势 ---------- */

  def('traffic.overview', function (ctx) {
    var q = ctx.query || {};
    var ov = M().traffic ? M().traffic.overview : null;
    if (!ov) { return biz(9003, '数据源未就绪', '交通态势快照尚未生成。'); }
    var corridors = (ov.corridors || []).filter(function (c) {
      return !q.corridorId || c.corridorId === q.corridorId;
    });
    return ok({ asOf: ov.asOf, corridors: corridors, alerts: ov.alerts || [] });
  });

  def('traffic.observations', function (ctx) {
    var q = ctx.query || {};
    var list = isEmptyScenario() ? [] : ((M().traffic && M().traffic.observations) || []).slice();
    list = list.filter(function (it) {
      if (q.cameraId && it.camera && it.camera.cameraId !== q.cameraId) { return false; }
      if (q.corridorId) {
        var cam = cameraById(it.camera ? it.camera.cameraId : '');
        if (!cam || cam.corridorId !== q.corridorId) { return false; }
      }
      return inRange(it.generatedAt, q.from, q.to);
    });
    list.sort(function (a, b) { return a.generatedAt < b.generatedAt ? 1 : -1; });
    return ok(paginate(list, q));
  });

  def('traffic.observationDetail', function (ctx) {
    var caseId = ctx.pathValues.caseId;
    var order = S().eventOrder();
    for (var i = 0; i < order.length; i++) {
      var raw = S().rawEvent(order[i]);
      var obs = raw && raw.files ? raw.files.observation : null;
      if (!obs) { continue; }
      if (obs.case_id !== caseId) { continue; }
      if (obs.__corrupted) { return biz(2004, '事件文件已损坏', obs.__corruptedReason || 'JSON 解析失败'); }
      return ok(obs);
    }
    /* 未产生合并事件的观测（如球机离线）没有原文可读 */
    var list = (M().traffic && M().traffic.observations) || [];
    for (var j = 0; j < list.length; j++) {
      if (list[j].caseId === caseId) {
        return biz(2001, '该观测没有合并原文',
          list[j].outcomeReason || '该次观测未产生 traffic-observation-group-v1 文件。');
      }
    }
    return biz(2001, '观测不存在或已清理', 'case_id「' + caseId + '」不在数据目录中。');
  });

  def('traffic.flow', function (ctx) {
    var q = ctx.query || {};
    var list = isEmptyScenario() ? [] : ((M().traffic && M().traffic.flows) || []).slice();
    list = list.filter(function (it) {
      if (q.cameraId && it.cameraId !== q.cameraId) { return false; }
      if (q.status && it.status !== q.status) { return false; }
      return true;
    });
    list.sort(function (a, b) { return a.capturedAt < b.capturedAt ? 1 : -1; });
    return ok(paginate(list, q));
  });

  /* ---------- V1~V6 候选与验证 ---------- */

  def('tot.candidates', function (ctx) {
    var q = ctx.query || {};
    var rows = isEmptyScenario() ? [] : candidateRows();
    rows = rows.filter(function (r) {
      if (q.eventId && r.eventId !== q.eventId) { return false; }
      if (q.verdict && r.verdict !== q.verdict) { return false; }
      if (q.round && r.round !== q.round) { return false; }
      if (q.strategy && r.strategy !== q.strategy) { return false; }
      return true;
    });
    return ok(paginate(rows, q));
  });

  def('tot.candidateDetail', function (ctx) {
    var candidateId = ctx.pathValues.candidateId;
    var q = ctx.query || {};
    var scope = q.eventId ? [q.eventId] : S().eventOrder();
    for (var i = 0; i < scope.length; i++) {
      var full = candidateFull(scope[i], candidateId);
      if (full) { return ok(full); }
    }
    return biz(4001, '方案不存在', '候选「' + candidateId + '」未找到' + (q.eventId ? '（事件 ' + q.eventId + '）' : '') + '。');
  });

  def('tot.validations', function (ctx) {
    var q = ctx.query || {};
    var rows = isEmptyScenario() ? [] : validationRows();
    rows = rows.filter(function (r) {
      if (q.eventId && r.eventId !== q.eventId) { return false; }
      if (q.hasRevisionRequest !== undefined && (r.revisionRequestCount > 0) !== q.hasRevisionRequest) { return false; }
      return inRange(r.generatedAt, q.from, q.to);
    });
    rows.sort(function (a, b) { return a.generatedAt < b.generatedAt ? 1 : -1; });
    return ok(paginate(rows, q));
  });

  def('tot.revisions', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      return ok(D.deriveRevisions(raw));
    });
  });

  def('tot.config', function () {
    var t = M().tot || {};
    return ok(t.config || null, t.note || 'OK');
  });

  /* ---------- P1~P4 管控方案 ---------- */

  def('plans.list', function (ctx) {
    var q = ctx.query || {};
    var all = isEmptyScenario() ? [] : allPlans();
    var base = all.filter(function (it) { return matchPlan(it, { from: q.from, to: q.to, cameraId: q.cameraId, eventId: q.eventId, q: q.q }); });
    var filtered = base.filter(function (it) { return matchPlan(it, q); });
    filtered.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
    var page = paginate(filtered, q);
    page.stats = countPlanStats(base);
    return ok(page);
  });

  def('plans.detail', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      if (!raw.files || !raw.files.final) {
        return biz(4001, '方案不存在', '事件「' + raw.eventId + '」尚未形成最终方案。');
      }
      var detail = S().detail(raw.eventId, {});
      var item = planItemOf(raw, detail);
      var dBlock = dispatchBlock(raw, detail);
      var rBlock = revokeBlock(raw, detail);
      return ok({
        plan: item,
        decision: detail.final ? detail.final.decision : null,
        gradient: detail.final ? detail.final.gradient : null,
        ranking: detail.ranking,
        event: {
          eventId: detail.eventId,
          caseId: detail.caseId,
          status: detail.status,
          finalStatus: detail.finalStatus,
          occurredAt: detail.occurredAt,
          camera: detail.camera,
          scene: detail.scene,
          stages: detail.stages,
          /* 数据异常时台账页同样要禁用处置按钮 */
          schemaOk: detail.schemaOk,
          errorType: detail.errorType,
          errorDetail: detail.errorDetail,
          scenario: (S().eventMeta(raw.eventId) || {}).scenario || ''
        },
        operations: (raw.ops || []).slice().sort(function (a, b) {
          return a.operatedAt < b.operatedAt ? 1 : -1;
        }),
        canDispatch: !dBlock,
        canRevoke: !rBlock,
        blockReason: dBlock || rBlock || null
      });
    });
  });

  def('plans.gradient', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var detail = S().detail(raw.eventId, {});
      if (!detail.final) {
        return biz(4001, '方案不存在', '事件「' + raw.eventId + '」尚未形成最终方案。');
      }
      if (!detail.final.gradient) {
        return biz(4001, '方案不存在', '该事件没有可用的限速动作（' + F.text('finalStatus', detail.final.status) + '）。');
      }
      return ok(detail.final.gradient);
    });
  });

  def('plans.export', function (ctx) {
    var q = ctx.query || {};
    var all = isEmptyScenario() ? [] : allPlans();
    var list = all.filter(function (it) { return matchPlan(it, q); });
    list.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
    var rows = exportRows(list);
    var stamp = refNow().replace(/[-: ]/g, '').slice(0, 12);

    if (q.format === 'json') {
      return {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        text: JSON.stringify(rows, null, 2),
        fileName: 'TRIP_管控方案台账_' + stamp + '.json'
      };
    }

    var cols = (M().plans && M().plans.exportColumns) || [];
    var lines = [];
    lines.push(cols.map(function (c) { return csvCell(c.label); }).join(','));
    for (var i = 0; i < rows.length; i++) {
      lines.push(cols.map(function (c) { return csvCell(rows[i][c.key]); }).join(','));
    }
    return {
      status: 200,
      contentType: 'text/csv; charset=utf-8',
      /* 带 BOM，Excel 直接双击可正确识别中文 */
      text: '\uFEFF' + lines.join('\r\n') + '\r\n',
      fileName: 'TRIP_管控方案台账_' + stamp + '.csv'
    };
  });

  /* ---------- A1~A6 智能体 ---------- */

  def('agent.sessions', function (ctx) {
    var q = ctx.query || {};
    var list = sessions().filter(function (s) {
      return !q.eventId || s.eventId === q.eventId;
    });
    list.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
    return ok({
      total: list.length,
      items: list.map(function (s) {
        var last = s.messages.length ? s.messages[s.messages.length - 1] : null;
        return {
          sessionId: s.sessionId,
          eventId: s.eventId,
          title: s.title,
          createdAt: s.createdAt,
          state: s.state,
          messageCount: s.messages.length,
          lastMessageAt: last ? last.createdAt : s.createdAt
        };
      })
    });
  });

  def('agent.createSession', function (ctx) {
    var body = ctx.body || {};
    if (body.eventId && !S().rawEvent(body.eventId)) {
      return biz(2001, '事件不存在或已清理', '事件「' + body.eventId + '」不在数据目录中。');
    }
    var id = 'sess-' + ('0000' + (sessions().length + 1)).slice(-4);
    var title = body.title || (body.eventId ? body.eventId + ' · 管控研判会话' : '新建研判会话');
    var session = {
      sessionId: id,
      eventId: body.eventId || null,
      title: title,
      createdAt: agentTime(),
      state: 'active',
      messages: [],
      pollsLeft: 0
    };
    sessions().unshift(session);
    return ok({
      sessionId: session.sessionId,
      eventId: session.eventId,
      title: session.title,
      createdAt: session.createdAt,
      state: session.state
    });
  });

  def('agent.sessionDetail', function (ctx) {
    var s = sessionById(ctx.pathValues.sessionId);
    if (!s) { return biz(9001, '会话不存在', '会话「' + ctx.pathValues.sessionId + '」不存在或已关闭。'); }
    return ok({
      sessionId: s.sessionId,
      eventId: s.eventId,
      title: s.title,
      createdAt: s.createdAt,
      state: s.state,
      latestSeq: s.messages.length ? s.messages[s.messages.length - 1].seq : 0,
      messages: s.messages
    });
  });

  def('agent.sendMessage', function (ctx) {
    var s = sessionById(ctx.pathValues.sessionId);
    if (!s) { return biz(9001, '会话不存在', '会话「' + ctx.pathValues.sessionId + '」不存在或已关闭。'); }
    if (s.state !== 'active') {
      return biz(5002, '智能体请求过于频繁，请稍后再试', '会话已关闭，无法继续发送消息。');
    }
    var body = ctx.body || {};
    var seq = s.messages.length ? s.messages[s.messages.length - 1].seq : 0;

    /* 幂等：同一 clientMessageId 重发时不重复入库 */
    for (var i = 0; i < s.messages.length; i++) {
      if (s.messages[i].clientMessageId === body.clientMessageId) {
        return ok({
          messageId: s.messages[i].messageId,
          seq: s.messages[i].seq,
          role: 'user',
          content: s.messages[i].content,
          createdAt: s.messages[i].createdAt,
          duplicated: true
        });
      }
    }

    seq += 1;
    var userMsg = {
      messageId: nextMessageId(),
      seq: seq,
      role: 'user',
      createdAt: agentTime(),
      content: body.content,
      clientMessageId: body.clientMessageId,
      attachments: body.attachments || []
    };
    s.messages.push(userMsg);

    seq += 1;
    s.messages.push({
      messageId: nextMessageId(),
      seq: seq,
      role: 'assistant',
      createdAt: agentTime(),
      card: acceptedCard()
    });
    /* 脚本化回放：再轮询 2 次后给出结论（页面按 2s 轮询，约 4 秒） */
    s.pollsLeft = 2;

    return ok({
      messageId: userMsg.messageId,
      seq: userMsg.seq,
      role: 'user',
      content: userMsg.content,
      createdAt: userMsg.createdAt
    });
  });

  def('agent.messages', function (ctx) {
    var s = sessionById(ctx.pathValues.sessionId);
    if (!s) { return biz(9001, '会话不存在', '会话「' + ctx.pathValues.sessionId + '」不存在或已关闭。'); }

    if (s.pollsLeft > 0) {
      s.pollsLeft -= 1;
      if (s.pollsLeft === 0) {
        var seq = s.messages.length ? s.messages[s.messages.length - 1].seq : 0;
        s.messages.push({
          messageId: nextMessageId(),
          seq: seq + 1,
          role: 'assistant',
          createdAt: agentTime(),
          card: finalCard(s.eventId)
        });
      }
    }

    var afterSeq = (ctx.query && ctx.query.afterSeq) || 0;
    var items = s.messages.filter(function (m) { return m.seq > afterSeq; });
    return ok({
      sessionId: s.sessionId,
      latestSeq: s.messages.length ? s.messages[s.messages.length - 1].seq : 0,
      hasMore: false,
      items: items
    });
  });

  def('agent.closeSession', function (ctx) {
    var s = sessionById(ctx.pathValues.sessionId);
    if (!s) { return biz(9001, '会话不存在', '会话「' + ctx.pathValues.sessionId + '」不存在。'); }
    s.state = 'closed';
    s.pollsLeft = 0;
    return ok({ sessionId: s.sessionId, state: 'closed', closedAt: agentTime() });
  });

  /* ---------- O1~O5 人工处置与下发 ---------- */

  def('operations.list', function (ctx) {
    var q = ctx.query || {};
    var list = ((M().operations) || []).slice();
    if (isEmptyScenario()) { list = []; }
    list = list.filter(function (op) {
      if (q.eventId && op.eventId !== q.eventId) { return false; }
      if (q.action && op.action !== q.action) { return false; }
      if (q.operator && op.operator !== q.operator) { return false; }
      return inRange(op.operatedAt, q.from, q.to);
    });
    list.sort(function (a, b) { return a.operatedAt < b.operatedAt ? 1 : -1; });
    return ok(paginate(list, q));
  });

  def('operations.ack', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var sb = schemaBlock(raw);
      if (sb) { return biz(sb.code, sb.message, sb.detail); }
      var detail = S().detail(raw.eventId, {});
      if (detail.status === 'suppressed' || detail.status === 'light') {
        return biz(2002, '事件当前状态不允许该操作',
          '当前业务状态为「' + F.text('status', detail.status) + '」，无需受理确认。');
      }
      var op = S().createOperation(raw.eventId, 'ack', ctx.body || {}, 'success');
      S().appendOp(op);
      return ok({ operationId: op.operationId, eventId: raw.eventId, status: 'acknowledged', operatedAt: op.operatedAt });
    });
  });

  def('operations.dispatch', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var detail = S().detail(raw.eventId, {});
      var block = dispatchBlock(raw, detail);
      if (block) { return biz(block.code, block.message, block.detail); }

      var body = ctx.body || {};
      var plan = detail.final.decision.controlPlan;
      if (body.planId !== plan.planId) {
        return biz(4001, '方案不存在',
          'planId「' + body.planId + '」与该事件最终方案的 plan_id「' + plan.planId + '」不一致。');
      }

      /* 服务端逐条比对前端回显的区间清单，防止「看到的」和「提交的」不一致 */
      var confirmed = body.confirmedActions || [];
      var actions = plan.actions;
      if (confirmed.length !== actions.length) {
        return biz(1001, '请求参数非法',
          'confirmedActions 共 ' + confirmed.length + ' 条，与方案实际区间数 ' + actions.length + ' 条不一致。');
      }
      for (var i = 0; i < actions.length; i++) {
        var c = confirmed[i] || {};
        if (c.fromStake !== actions[i].fromStake || c.toStake !== actions[i].toStake ||
            Number(c.speedMps) !== Number(actions[i].speedMps)) {
          return biz(1001, '请求参数非法',
            '第 ' + (i + 1) + ' 条区间与方案不一致：提交 ' + c.fromStake + '→' + c.toStake + ' @' + c.speedMps +
            '，方案为 ' + actions[i].fromStake + '→' + actions[i].toStake + ' @' + actions[i].speedMps + '。');
        }
      }

      var op = S().createOperation(raw.eventId, 'dispatch', {
        operator: body.operator,
        remark: body.remark,
        payload: { planId: plan.planId, actionCount: actions.length, acknowledgeMock: true }
      }, 'success');
      S().appendOp(op);
      return ok({
        operationId: op.operationId,
        eventId: raw.eventId,
        planId: plan.planId,
        status: 'dispatched',
        dispatchedAt: op.operatedAt,
        operator: op.operator
      });
    });
  });

  def('operations.revoke', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var detail = S().detail(raw.eventId, {});
      var block = revokeBlock(raw, detail);
      if (block) { return biz(block.code, block.message, block.detail); }

      var body = ctx.body || {};
      var op = S().createOperation(raw.eventId, 'revoke', {
        operator: body.operator,
        remark: body.reason,
        payload: { reason: body.reason }
      }, 'success');
      S().appendOp(op);
      return ok({ operationId: op.operationId, eventId: raw.eventId, status: 'revoked', revokedAt: op.operatedAt });
    });
  });

  def('operations.takeover', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var detail = S().detail(raw.eventId, {});
      var block = takeoverBlock(raw, detail);
      if (block) { return biz(block.code, block.message, block.detail); }

      var body = ctx.body || {};
      var op = S().createOperation(raw.eventId, 'takeover', {
        operator: body.operator,
        remark: body.opinion,
        payload: {
          opinion: body.opinion,
          measures: body.measures || [],
          priority: body.priority || 'normal'
        }
      }, 'success');
      S().appendOp(op);
      return ok({ operationId: op.operationId, eventId: raw.eventId, status: 'manual', operatedAt: op.operatedAt });
    });
  });

  /* ================= 控制面：通道 / 截图 / 运行 / 流水线 ================= */
  /*
   * 新增 35 条接口（重构规格 6.3~6.5）。
   * 业务规则在 api/mock/controlStore.js，纯推导在 api/derive.js，
   * 这里只做「取参数 → 调仓库 → 包统一响应」。
   */
  function C() {
    if (!TRIP.mockControl) { throw new Error('controlStore 未加载'); }
    return TRIP.mockControl;
  }

  function fromResult(res) {
    if (!res) { return biz(9001, '服务内部错误', 'mock 控制面仓库没有返回结果。'); }
    if (res.code === 0) { return ok(res.data, res.message); }
    return biz(res.code, res.message, res.detail);
  }

  /* C6 通道目录（只读真源 camera_channels.json，14 路） */
  def('cameras.channelCatalog', function (ctx) {
    var q = ctx.query || {};
    var all = C().channels();
    var tasks = C().listTasks({ page: 1, pageSize: 100 }).data.items;
    var byFolder = {};
    for (var i = 0; i < tasks.length; i++) {
      byFolder[tasks[i].channelFolder] = (byFolder[tasks[i].channelFolder] || 0) + 1;
    }
    var base = all.filter(function (ch) {
      if (q.travelDirection && ch.travelDirection !== q.travelDirection) { return false; }
      if (q.q && !contains([ch.folder, ch.stake, ch.cameraSide, ch.travelDirection].join(' '), q.q)) { return false; }
      return true;
    });
    var items = base.map(function (ch) {
      var n = byFolder[ch.folder] || 0;
      return {
        folder: ch.folder,
        stake: ch.stake,
        cameraSide: ch.cameraSide,
        travelDirection: ch.travelDirection,
        bindingStatus: n === 0 ? 'unbound' : (n === 1 ? 'bound' : 'conflict'),
        boundTaskCount: n
      };
    });
    var filtered = items.filter(function (it) {
      return !q.bound || it.bindingStatus === q.bound;
    });
    var page = paginate(filtered, q);
    page.stats = D.deriveBindingCoverage(
      tasks.map(function (t) { return { taskId: t.taskId, channelFolder: t.channelFolder }; }),
      all
    );
    page.schemaVersion = 'camera-channel-v1';
    page.version = 1;
    return ok(page);
  });

  /* ---------- K1~K16 截图任务中心 ---------- */
  def('capture.list', function (ctx) { return fromResult(C().listTasks(ctx.query || {})); });
  def('capture.create', function (ctx) { return fromResult(C().createTask(ctx.body || {})); });
  def('capture.detail', function (ctx) { return fromResult(C().detail(ctx.pathValues.taskId)); });
  def('capture.update', function (ctx) { return fromResult(C().updateTask(ctx.pathValues.taskId, ctx.body || {})); });
  def('capture.remove', function (ctx) { return fromResult(C().removeTask(ctx.pathValues.taskId, ctx.query || {})); });
  def('capture.start', function (ctx) { return fromResult(C().startTask(ctx.pathValues.taskId, ctx.body || {})); });
  def('capture.pause', function (ctx) { return fromResult(C().pauseTask(ctx.pathValues.taskId, ctx.body || {})); });
  def('capture.stop', function (ctx) { return fromResult(C().stopTask(ctx.pathValues.taskId, ctx.body || {})); });
  def('capture.captureOnce', function (ctx) { return fromResult(C().captureOnce(ctx.pathValues.taskId, ctx.body || {})); });
  def('capture.logs', function (ctx) { return fromResult(C().taskLogs(ctx.pathValues.taskId, ctx.query || {})); });
  def('capture.config', function () { return fromResult(C().getConfig()); });
  def('capture.updateConfig', function (ctx) { return fromResult(C().updateConfig(ctx.body || {})); });
  def('capture.validateBinding', function (ctx) { return fromResult(C().validateBinding(ctx.body || {})); });
  def('capture.startNativeSelection', function (ctx) { return fromResult(C().startSelection(ctx.body || {})); });
  def('capture.nativeSelection', function (ctx) { return fromResult(C().getSelection(ctx.pathValues.selectionId)); });
  def('capture.cancelNativeSelection', function (ctx) {
    return fromResult(C().cancelSelection(ctx.pathValues.selectionId, ctx.query || {}));
  });

  /* ---------- R1~R9 运行控制 ---------- */
  def('runtime.syncNow', function (ctx) { return fromResult(C().syncNow(ctx.body || {})); });
  def('runtime.syncStatus', function (ctx) { return fromResult(C().syncStatus(ctx.pathValues.jobId)); });
  def('runtime.cleanup', function (ctx) { return fromResult(C().cleanup(ctx.body || {})); });
  def('runtime.cleanupStatus', function (ctx) { return fromResult(C().cleanupStatus(ctx.pathValues.jobId)); });
  def('runtime.analyzerStart', function (ctx) { return fromResult(C().analyzerStart(ctx.body || {})); });
  def('runtime.analyzerStop', function (ctx) { return fromResult(C().analyzerStop(ctx.body || {})); });
  def('runtime.analyzerStatus', function () { return fromResult(C().analyzerStatus()); });
  def('runtime.jobLogs', function (ctx) { return fromResult(C().jobLogs(ctx.pathValues.jobId, ctx.query || {})); });
  def('runtime.cancelJob', function (ctx) { return fromResult(C().cancelJob(ctx.pathValues.jobId, ctx.body || {})); });

  /* ---------- L1~L9 流水线与结果 ---------- */

  function pipelineEvents() {
    var out = [];
    var order = S().eventOrder();
    for (var i = 0; i < order.length; i++) {
      var raw = S().rawEvent(order[i]);
      if (!raw) { continue; }
      var detail = S().detail(order[i], {});
      if (!detail) { continue; }
      out.push({ raw: raw, detail: detail, summary: S().summary(order[i]) });
    }
    return out;
  }

  function isEmpty() { return isEmptyScenario(); }

  def('pipeline.overview', function (ctx) {
    var q = ctx.query || {};
    var caps = (M().pipeline && M().pipeline.capabilities) || { types: [] };
    if (q.anomalyType && q.anomalyType !== 'congestion') {
      return biz(6006, '该能力尚未接入',
        '异常类型「' + q.anomalyType + '」四端（识别/分析/验证/建议）尚未全部接入，当前只提供拥堵链路。');
    }
    var events = isEmpty() ? [] : pipelineEvents().map(function (e) { return e.detail; });
    var tasks = C().listTasks({ page: 1, pageSize: 100 }).data.items;
    var syncJobs = C().allJobs().filter(function (j) { return j.kind === 'sync'; });
    var stages = D.derivePipelineStages({ tasks: tasks, syncJobs: syncJobs, events: events });
    /* 积压：等待聚合 / 等待验证 / 等待修订的事件数，必须可见而不是从队列隐藏 */
    var backlog = {
      awaitingGroup: 0, awaitingAnalysis: 0, awaitingValidation: 0, awaitingRevision: 0, awaitingFinal: 0
    };
    for (var i = 0; i < events.length; i++) {
      var st = events[i].stages || [];
      for (var s = 0; s < st.length; s++) {
        if (st[s].key === 'screenshot' && st[s].state !== 'done') { backlog.awaitingGroup += 1; }
        if (st[s].key === 'analysis' && (st[s].state === 'running' || st[s].state === 'pending')) { backlog.awaitingAnalysis += 1; }
        if (st[s].key === 'validation' && (st[s].state === 'running' || st[s].state === 'pending')) { backlog.awaitingValidation += 1; }
        if (st[s].key === 'revision' && (st[s].state === 'running' || st[s].state === 'pending')) { backlog.awaitingRevision += 1; }
        if (st[s].key === 'final' && (st[s].state === 'running' || st[s].state === 'pending')) { backlog.awaitingFinal += 1; }
      }
    }
    return ok({
      asOf: refNow(),
      activeMode: (M().pipeline && M().pipeline.activeMode) || 'congestion',
      stages: stages,
      backlog: backlog,
      backlogTotal: backlog.awaitingGroup + backlog.awaitingAnalysis + backlog.awaitingValidation +
                    backlog.awaitingRevision + backlog.awaitingFinal
    });
  });

  def('pipeline.capabilities', function () {
    var p = M().pipeline || {};
    var caps = p.capabilities || { types: [] };
    return ok({
      version: p.version || 1,
      activeMode: p.activeMode || 'congestion',
      types: D.deriveCapabilityCards(caps),
      declared: caps.declared || null,
      effective: caps.effective || null,
      differences: caps.differences || []
    });
  });

  def('pipeline.setMode', function (ctx) {
    var body = ctx.body || {};
    var p = M().pipeline || {};
    if (body.mode !== 'congestion') {
      return biz(6006, '该能力尚未接入',
        '异常类型「' + body.mode + '」未接入：识别、分析、验证、建议四端任一缺失即保持禁用；当前只有拥堵可用。');
    }
    if (Number(body.expectedVersion) !== Number(p.version || 1)) {
      return biz(6012, '配置版本已变化，请刷新后重试',
        '提交 expectedVersion=' + body.expectedVersion + '，服务端当前 version=' + (p.version || 1) + '。');
    }
    /* 拥堵本身不需要切换：返回当前模式与生效范围，不产生任何写操作 */
    return ok({ mode: 'congestion', changed: false, scope: '仅影响切换后新产生的事件；进行中与历史事件保持原类型。' });
  });

  def('pipeline.recognitionList', function (ctx) {
    var q = ctx.query || {};
    if (q.anomalyType && q.anomalyType !== 'congestion') {
      return biz(6006, '该能力尚未接入', '异常类型「' + q.anomalyType + '」未接入识别器。');
    }
    var rows = [];
    /* 已聚合观测（group） */
    var events = isEmpty() ? [] : pipelineEvents();
    for (var i = 0; i < events.length; i++) {
      var d = events[i].detail;
      var folder = events[i].raw.cameraFolder || null;
      if (!d.traffic) { continue; }
      if (q.cameraFolder && folder !== q.cameraFolder) { continue; }
      var flow = d.traffic.flowPrediction || {};
      if (q.flowStatus && flow.status !== q.flowStatus) { continue; }
      if (!inRange(d.traffic.generatedAt, q.from, q.to)) { continue; }
      rows.push({
        observationId: d.eventId,
        kind: 'group',
        cameraFolder: folder,
        cameraId: d.camera ? d.camera.cameraId : null,
        stake: d.camera ? d.camera.stake : null,
        travelDirection: d.camera ? d.camera.travelDirection : null,
        generatedAt: d.traffic.generatedAt,
        frameCount: d.traffic.frameCount,
        spatialCount: (d.traffic.spatial || []).length,
        flowStatus: flow.status || null,
        flowReason: flow.reason || null,
        flowVehPerHourPerDirection: flow.flowVehPerHourPerDirection === undefined ? null : flow.flowVehPerHourPerDirection,
        grouped: true,
        outcomeReason: null
      });
    }
    /* 未聚合的单球机观测 */
    var singles = isEmpty() ? [] : ((M().pipeline && M().pipeline.singleObservations) || []);
    for (var j = 0; j < singles.length; j++) {
      var s = singles[j];
      if (q.cameraFolder && s.cameraFolder !== q.cameraFolder) { continue; }
      if (q.flowStatus && s.flowStatus !== q.flowStatus) { continue; }
      if (!inRange(s.generatedAt, q.from, q.to)) { continue; }
      rows.push({
        observationId: s.observationId,
        kind: 'single',
        cameraFolder: s.cameraFolder,
        cameraId: s.cameraId,
        stake: s.stake,
        travelDirection: s.travelDirection,
        generatedAt: s.generatedAt,
        frameCount: s.frameCount,
        spatialCount: 1,
        flowStatus: s.flowStatus,
        flowReason: s.flowReason,
        flowVehPerHourPerDirection: null,
        grouped: false,
        outcomeReason: s.outcomeReason
      });
    }
    rows.sort(function (a, b) { return a.generatedAt < b.generatedAt ? 1 : -1; });
    var page = paginate(rows, q);
    page.stats = {
      total: rows.length,
      grouped: rows.filter(function (r) { return r.grouped; }).length,
      ungrouped: rows.filter(function (r) { return !r.grouped; }).length,
      flowEstimated: rows.filter(function (r) { return r.flowStatus === 'estimated'; }).length,
      flowUnknown: rows.filter(function (r) { return r.flowStatus === 'unknown'; }).length
    };
    return ok(page);
  });

  def('pipeline.recognitionDetail', function (ctx) {
    var id = ctx.pathValues.observationId;
    var events = pipelineEvents();
    for (var i = 0; i < events.length; i++) {
      if (events[i].detail.eventId !== id) { continue; }
      var d = events[i].detail;
      if (!d.traffic) { return biz(2001, '该阶段文件不存在', '观测「' + id + '」没有 traffic-observation-group-v1 文件。'); }
      if (!d.schemaOk) {
        return biz(d.errorType === 'corrupted' ? 2004 : 2003, '数据版本不兼容', d.errorDetail || '');
      }
      var images = D.deriveImages(events[i].raw, refNow());
      var annotated = images.items.filter(function (it) { return it.kind === 'annotated'; });
      return ok({
        observationId: id,
        schemaVersion: 'traffic-observation-group-v1',
        camera: d.camera,
        traffic: d.traffic,
        timeWindow: D.deriveTimeWindowQuality((d.traffic.frameMetrics || []).map(function (f) {
          return { capturedAtEpoch: f.capturedAtEpoch };
        })),
        images: annotated,
        raw: events[i].raw.files.observation || null
      });
    }
    var singles = (M().pipeline && M().pipeline.singleObservations) || [];
    for (var j = 0; j < singles.length; j++) {
      if (singles[j].observationId !== id) { continue; }
      return ok({
        observationId: id,
        schemaVersion: 'traffic-observation-v1',
        camera: { cameraId: singles[j].cameraId, channel: singles[j].cameraFolder, stake: singles[j].stake,
                  travelDirection: singles[j].travelDirection },
        traffic: { generatedAt: singles[j].generatedAt, frameCount: singles[j].frameCount,
                   aggregate: singles[j].aggregate, flowPrediction: { status: singles[j].flowStatus, reason: singles[j].flowReason } },
        timeWindow: D.deriveTimeWindowQuality([]),
        images: [{ available: false, unavailableReason: singles[j].annotatedImage.reason }],
        raw: null
      });
    }
    return biz(2001, '观测不存在或已清理', '观测「' + id + '」不在数据目录中。');
  });

  def('pipeline.analysisDetail', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var sb = schemaBlock(raw);
      if (sb) { return biz(sb.code, sb.message, sb.detail); }
      var f = raw.files && raw.files.analysis;
      var d = S().detail(raw.eventId, {});
      return ok({
        eventId: raw.eventId,
        caseId: d.caseId,
        scene: d.scene,
        level: d.scene ? d.scene.congestionLevel : null,
        evidence: d.scene ? d.scene.evidence : null,
        trafficContext: d.traffic ? { flowPrediction: d.traffic.flowPrediction, generatedAt: d.traffic.generatedAt } : null,
        candidates: d.candidates,
        suppression: d.linkInfo ? { status: d.linkInfo.status, reason: d.linkInfo.reason } : null,
        light: d.status === 'light',
        model: { declared: ((M().pipeline || {}).capabilities || {}).declared, effective: ((M().pipeline || {}).capabilities || {}).effective },
        rawResponseRef: f ? ((raw.fileNames && raw.fileNames.analysis) || 'group_*_拥堵分析.json') : null,
        generatedAt: f ? f.generated_at : null
      });
    });
  });

  def('pipeline.simulationDetail', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      var sb = schemaBlock(raw);
      if (sb) { return biz(sb.code, sb.message, sb.detail); }
      var val = D.deriveValidation(raw, refNow(), {});
      var d = S().detail(raw.eventId, {});
      var fin = d.final;
      var state = fin ? (fin.status === 'selected' ? 'completed' : 'no_safe_plan')
        : (d.candidates.length && !(raw.files && raw.files.validation) ? 'awaiting_validation'
          : (val.revisionRequests && val.revisionRequests.length ? 'awaiting_revision' : 'pending'));
      return ok({
        eventId: raw.eventId,
        caseId: d.caseId,
        state: state,
        /* scenario_count 只表示选中候选，不是所有候选场景总和 */
        scenarioCount: fin && fin.selectedScores ? 1 : 0,
        ranking: d.ranking,
        verdict: val.initial && val.initial.length ? val.initial[0].verdict : null,
        metrics: val.initial && val.initial.length ? val.initial[0].scenarioResults : [],
        parentSnapshot: (val.initial && val.initial.length ? val.initial[0].parentSnapshot : null) ||
          (d.final && d.final.decision ? d.final.decision.parentSnapshot : null) || null,
        revisionDiff: d.revisionRequests && d.revisionRequests.length ? val.revised : [],
        blockedReason: d.blockedReason,
        generatedAt: fin ? fin.generatedAt : null
      });
    });
  });

  def('pipeline.recommendationList', function (ctx) {
    var q = ctx.query || {};
    if (q.anomalyType && q.anomalyType !== 'congestion') {
      return biz(6006, '该能力尚未接入', '异常类型「' + q.anomalyType + '」未接入建议规则。');
    }
    var all = isEmpty() ? [] : allPlans();
    var base = all.filter(function (it) {
      if (!q.cameraFolder) { return true; }
      var cam = cameraById(it.cameraId);
      return !!cam && cam.channel === q.cameraFolder;
    });
    var filtered = base.filter(function (it) {
      if (q.status && q.status.length && q.status.indexOf(it.status) < 0) { return false; }
      return true;
    });
    filtered.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
    var page = paginate(filtered, q);
    page.stats = countPlanStats(base);
    page.selected = base.filter(function (it) { return it.finalStatus === 'selected'; }).length;
    page.noSafePlan = base.filter(function (it) { return it.finalStatus === 'no_safe_plan'; }).length;
    return ok(page);
  });

  def('pipeline.recommendationDetail', function (ctx) {
    return withEvent(ctx.pathValues.eventId, function (raw) {
      if (!raw.files || !raw.files.final) {
        return biz(4001, '方案不存在', '事件「' + raw.eventId + '」尚未形成最终方案。');
      }
      var d = S().detail(raw.eventId, {});
      var dBlock = dispatchBlock(raw, d);
      var rBlock = revokeBlock(raw, d);
      return ok({
        eventId: raw.eventId,
        caseId: d.caseId,
        status: d.status,
        finalStatus: d.finalStatus,
        controlPlan: d.final ? d.final.decision ? d.final.decision.controlPlan : null : null,
        gradient: d.final ? d.final.gradient : null,
        humanRecommendations: (raw.ops || []).filter(function (op) { return op.action === 'takeover'; }),
        canDispatch: !dBlock,
        canRevoke: !rBlock,
        blockReason: dBlock || rBlock || null,
        audit: (raw.ops || []).slice().sort(function (a, b) { return a.operatedAt < b.operatedAt ? 1 : -1; })
      });
    });
  });

  /* ================= 对外入口 ================= */

  TRIP.apiAdapters.mock = {
    name: 'mock',

    call: function (ctx) {
      var opts = ctx.opts || {};
      var c = cfg();
      /*
       * ★ 与 httpAdapter 完全对齐的 spec：取消令牌 / 超时 / 操作人。
       *   缺了这三项，mock 通路既无法被 token.abort() 取消，也不会走统一的 X-Operator 编码，
       *   两个 adapter 的行为就不一致了（评审意见）。
       */
      var spec = {
        method: ctx.http,
        url: ctx.url,
        query: ctx.query,
        body: ctx.body,
        responseType: ctx.responseType,
        token: opts.token || null,
        timeoutMs: opts.timeoutMs,
        operator: opts.operator || c.operator || ''
      };

      return TRIP.http.simulate(spec, function () {
        var fault = injectedFault(ctx);
        if (fault && fault !== 'EMPTY') { return applyFault(fault); }

        var handlerName = (ctx.def && ctx.def.sameAs) || ctx.fullName;
        var handler = HANDLERS[handlerName];
        if (!handler) {
          return biz(9001, '服务内部错误', 'mockAdapter 未实现接口「' + handlerName + '」。');
        }
        try {
          return handler(ctx);
        } catch (e) {
          if (window.console && console.error) { console.error('[TRIP.mockAdapter] ' + handlerName, e); }
          return biz(9001, '服务内部错误', 'mock 处理异常：' + (e && e.message ? e.message : String(e)));
        }
      });
    },

    /* 供系统页「重置演示数据」按钮调用 */
    reset: function () {
      agentSessions = null;
      agentSeq = 100;
      S().reset();
      if (TRIP.mockControl) { TRIP.mockControl.reset(); }
    },

    handlers: function () { return Object.keys(HANDLERS); }
  };
})(window.TRIP = window.TRIP || {});
