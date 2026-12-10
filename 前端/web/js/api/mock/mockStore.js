/*
 * mock 数据仓库（仅 mockAdapter 使用）。
 *
 * 职责：
 *   1. 读取 window.TRIP_MOCK（由 web/mock/*.js 以 <script> 方式注入，file:// 可用）
 *   2. 写操作落到「内存 + localStorage」，刷新页面后仍在，便于演示「登记下发 → 撤销」全流程
 *   3. 统一调用 TRIP.derive 做六阶段 / 业务状态 / 图片链推导（设计文档 C.5、R1）
 *
 * ⚠️ 真实后端接入后本文件整体退役；httpAdapter 不依赖它。
 */
(function (TRIP) {
  'use strict';

  var STORE_KEY = 'trip.mock.ops.v1';
  var SEQ_KEY = 'trip.mock.seq.v1';

  function M() { return window.TRIP_MOCK || {}; }

  function storage() {
    try {
      if (!TRIP.env.hasLocalStorage) { return null; }
      return window.localStorage;
    } catch (e) { return null; }
  }

  /* ---------------- 基础读取 ---------------- */
  function refNow() {
    var meta = M().meta || {};
    return meta.refNow || '2026-12-07 20:15:03';
  }

  function eventOrder() { return (M().eventOrder || []).slice(); }

  function eventMeta(id) { return (M().eventMeta || {})[id] || null; }

  function rawEvent(id) {
    var events = M().events || {};
    return Object.prototype.hasOwnProperty.call(events, id) ? events[id] : null;
  }

  function schemaResult(raw) {
    if (!raw) { return null; }
    return TRIP.schema.checkEventFiles(raw.files || {}, raw.fileNames || {});
  }

  /* ---------------- 写操作持久化 ---------------- */
  var loaded = false;

  function loadPersisted() {
    if (loaded) { return; }
    loaded = true;
    var ls = storage();
    if (!ls) { return; }
    var text = null;
    try { text = ls.getItem(STORE_KEY); } catch (e) { return; }
    if (!text) { return; }
    var list;
    try { list = JSON.parse(text); } catch (e) { return; }
    if (!Array.isArray(list)) { return; }
    for (var i = 0; i < list.length; i++) {
      var op = list[i];
      if (!op || !op.eventId || !op.action) { continue; }
      appendOp(op, true);
    }
  }

  function persist() {
    var ls = storage();
    if (!ls) { return; }
    try { ls.setItem(STORE_KEY, JSON.stringify(extraOps)); } catch (e) { /* 配额满则忽略 */ }
  }

  var extraOps = [];

  function appendOp(op, skipPersist) {
    var raw = rawEvent(op.eventId);
    if (!raw) { return false; }
    raw.ops = raw.ops || [];
    for (var i = 0; i < raw.ops.length; i++) {
      if (raw.ops[i].operationId === op.operationId) { return false; }
    }
    raw.ops.push(op);
    var ops = M().operations || (M().operations = []);
    ops.unshift(op);
    if (!skipPersist) {
      extraOps.push(op);
      persist();
    }
    return true;
  }

  function nextOperationId() {
    var ls = storage();
    var n = 0;
    if (ls) {
      try { n = Number(ls.getItem(SEQ_KEY)) || 0; } catch (e) { n = 0; }
    }
    /* 种子数据里已经用过 op-0001~op-0004，序号必须跳过它们，否则会与种子记录撞号 */
    var ops = M().operations || [];
    for (var i = 0; i < ops.length; i++) {
      var m = /^op-(\d+)$/.exec((ops[i] && ops[i].operationId) || '');
      if (m && Number(m[1]) > n) { n = Number(m[1]); }
    }
    n += 1;
    if (ls) { try { ls.setItem(SEQ_KEY, String(n)); } catch (e) { /* 忽略 */ } }
    return 'op-' + ('0000' + n).slice(-4);
  }

  function nowText() {
    /* mock 模式下用固定参考时间 + 递增秒，保证演示数据时间单调且可复现 */
    var base = TRIP.format.parseTime(refNow());
    var bump = 0;
    return function () {
      bump += 1;
      var d = base ? new Date(base.getTime() + bump * 1000) : new Date();
      return TRIP.format.time(d);
    };
  }

  var clock = nowText();

  function createOperation(eventId, action, body, result) {
    return {
      operationId: nextOperationId(),
      eventId: eventId,
      action: action,
      operator: body.operator,
      operatedAt: clock(),
      remark: body.remark || body.reason || body.opinion || '',
      result: result || 'success',
      resultMessage: null,
      payload: body.payload || null
    };
  }

  function reset() {
    var ls = storage();
    if (ls) {
      try { ls.removeItem(STORE_KEY); ls.removeItem(SEQ_KEY); } catch (e) { /* 忽略 */ }
    }
    /* 从原始 ops 里剔掉本次会话新增的记录 */
    var ids = {};
    for (var i = 0; i < extraOps.length; i++) { ids[extraOps[i].operationId] = 1; }
    var events = M().events || {};
    Object.keys(events).forEach(function (id) {
      var raw = events[id];
      raw.ops = (raw.ops || []).filter(function (op) { return !ids[op.operationId]; });
    });
    var ops = M().operations || [];
    M().operations = ops.filter(function (op) { return !ids[op.operationId]; });
    extraOps = [];
    clock = nowText();
    TRIP.bus.emit('mock:reset', {});
  }

  function extraOperationCount() { return extraOps.length; }

  /* ---------------- 派生视图 ---------------- */
  function summary(id) {
    var raw = rawEvent(id);
    if (!raw) { return null; }
    return TRIP.derive.deriveSummary(raw, refNow(), schemaResult(raw));
  }

  function detail(id, opts) {
    var raw = rawEvent(id);
    if (!raw) { return null; }
    return TRIP.derive.deriveDetail(raw, refNow(), schemaResult(raw), opts || {});
  }

  function allSummaries() {
    return eventOrder().map(function (id) { return summary(id); }).filter(Boolean);
  }

  TRIP.mockStore = TRIP.register('mockStore', {
    STORE_KEY: STORE_KEY,
    refNow: refNow,
    eventOrder: eventOrder,
    eventMeta: eventMeta,
    rawEvent: rawEvent,
    schemaResult: schemaResult,
    summary: summary,
    detail: detail,
    allSummaries: allSummaries,
    appendOp: appendOp,
    createOperation: createOperation,
    extraOperationCount: extraOperationCount,
    reset: reset,
    load: loadPersisted
  });
})(window.TRIP = window.TRIP || {});
