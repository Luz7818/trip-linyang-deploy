/*
 * 态势总览（index.html）· 方案 A 极简指挥舱 + 非对称 Bento 六阶段流水线
 *   所有数值来自接口层（S2 / T1 / E1 / L1 / L2），页面不做任何推导。
 */
(function (TRIP) {
  'use strict';

  var ui = TRIP.ui;
  var F = TRIP.format;
  var D = TRIP.dom;
  var esc = D.escapeHtml;
  var page = TRIP.page;
  var api = TRIP.api;

  var regions = {};
  var cachedEvents = [];
  var eventsExpanded = false;
  var activeDeckTab = 'events';

  function laneHtml(corridor, marks) {
    var cams = TRIP.derive.sortCamerasAlongTravel(corridor.cameras || [], corridor.travelDirection);
    var h = '<div class="lane" role="img" aria-label="' + esc(corridor.carriageway + ' ' + corridor.travelDirection) +
      ' 球机分布，共 ' + cams.length + ' 台">' +
      '<div class="lane__rail" aria-hidden="true"></div>';
    for (var i = 0; i < cams.length; i++) {
      var c = cams[i];
      var offline = !!marks.offline[c.cameraId];
      var isIncident = !!marks.incident[c.cameraId];
      var cls = 'lane__node ' + (offline ? 'is-offline' : c.state === 'unknown' ? '' : 'is-online') + (isIncident ? ' is-incident' : '');
      var stateText = offline ? '离线' : F.text('congestionLevel', c.heuristicLevel);
      h += '<div class="' + cls + '">' +
        '<span class="lane__dot"></span>' +
        '<span class="lane__label mono">' + esc(c.stake) + '</span>' +
        '<span class="lane__sub">' + esc(stateText) + ' · ' +
        (c.flowStatus === 'estimated' ? F.num(c.flowVehPerHourPerDirection, 0) + ' veh/h' : '流量未标定') + '</span>' +
        '</div>';
    }
    h += '</div>' +
      '<div class="lane__dir">' + ui.icon('right', 14) +
      '<span>行车方向：' + esc(corridor.travelDirection) + '（桩号' +
      (corridor.travelDirection === '南京方向' ? '递增' : '递减') + '）</span>' + ui.icon('right', 14) + '</div>';
    return h;
  }

  function corridorHtml(corridor, marks) {
    return '<section class="corridor">' +
      '<header class="corridor__head">' +
      '<h2 class="corridor__title">' + esc(corridor.carriageway) + ' · ' + esc(corridor.travelDirection) + '</h2>' +
      ui.badge(corridor.level, { group: 'congestionLevel' }) +
      '<span class="corridor__meta">' + (corridor.onlineCameras == null ? '登记 ' + corridor.totalCameras
        : '在线 ' + corridor.onlineCameras + ' / ' + corridor.totalCameras) + ' 台</span>' +
      '<a class="btn btn--sm btn--ghost" href="cameras.html?corridorId=' + esc(corridor.corridorId) + '">' +
      '查看球机</a>' +
      '</header>' +
      '<div class="corridor__body">' + laneHtml(corridor, marks) + '</div>' +
      '</section>';
  }

  function alertHtml(alerts) {
    if (!alerts || !alerts.length) {
      return ui.emptyState({ title: '当前没有告警', desc: '全部球机在线，流量标定正常。' });
    }
    var h = '<ul class="alert-list">';
    for (var i = 0; i < alerts.length; i++) {
      var a = alerts[i];
      h += '<li class="alert-list__item">' + ui.badge(a.type === 'camera_offline' ? 'offline' : 'unknown', {
        text: a.type === 'camera_offline' ? '球机离线' : '流量未标定',
        tone: a.type === 'camera_offline' ? 'danger' : 'warn',
        icon: a.type === 'camera_offline' ? 'offline' : 'info'
      }) +
        '<div class="alert-list__body"><div class="alert-list__title">' + esc(a.message) + '</div>' +
        '<div class="alert-list__meta mono">' + esc((a.cameraIds || []).join('、')) + '</div></div></li>';
    }
    return h + '</ul>';
  }

  function subsystemHtml(list) {
    var h = '<ul class="subsystem-list">';
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      h += '<li class="subsystem">' + ui.badge(s.state, { group: 'subsystemState' }) +
        '<div class="subsystem__body"><div class="subsystem__name">' + esc(s.name) + '</div>' +
        '<div class="subsystem__meta">' + esc(s.detail || F.DASH) + ' · 最近活跃 ' + esc(s.lastActiveAt || F.DASH) + '</div>' +
        '</div></li>';
    }
    return h + '</ul>';
  }

  function eventRows(items) {
    var rows = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      rows.push({
        attrs: { 'class': 'is-clickable', 'data-event-id': it.eventId, 'tabindex': '0',
                 'aria-label': '查看事件 ' + it.eventId },
        cells: [
          page.cellPrimary(it.groupKey || it.eventId, it.caseId),
          page.cellPrimary(it.occurredAt, F.ago(it.occurredAt)),
          page.cellPrimary(it.camera ? it.camera.stake : F.DASH, it.camera ? it.camera.cameraId : ''),
          it.scene ? ui.badge(it.scene.congestionLevel, { group: 'congestionLevel' }) : F.DASH,
          '<div class="table__primary">' + esc(F.text('stageKey', it.stage)) + '</div>',
          ui.statusBadge(it.status)
        ]
      });
    }
    return rows;
  }

  function renderEventsTable() {
    var limit = eventsExpanded ? cachedEvents.length : Math.min(5, cachedEvents.length);
    var slice = cachedEvents.slice(0, limit);
    regions.events.innerHTML = ui.table({
      caption: '待处置事件',
      head: [{ label: '事件' }, { label: '发生时间' }, { label: '球机 / 桩号' }, { label: '拥堵' },
             { label: '当前阶段' }, { label: '状态' }],
      rows: eventRows(slice),
      empty: '当前没有待处置事件'
    });
    var toggleBtn = document.getElementById('ov-events-toggle');
    if (toggleBtn) {
      if (cachedEvents.length > 5 && activeDeckTab === 'events') {
        toggleBtn.hidden = false;
        toggleBtn.textContent = eventsExpanded ? '收起至 5 起' : '展开全部 ' + cachedEvents.length + ' 起';
      } else {
        toggleBtn.hidden = true;
      }
    }
  }

  /* ================= 单行无框遥测条（替代高大 KPI 卡片） ================= */

  function telemetryHtml(items) {
    var h = '';
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var toneCls = it.tone ? (' is-' + it.tone) : '';
      h += '<button type="button" class="ov-tel-item' + toneCls + '"' +
        (it.action ? ' data-tel-action="' + esc(it.action) + '"' : '') +
        (it.hint ? ' data-tooltip="' + esc(it.hint) + '"' : '') + '>' +
        '<span class="ov-tel-item__k">' + esc(it.label) + '</span>' +
        '<span class="ov-tel-item__v">' + esc(it.value) + '</span>' +
        (it.unit ? '<span class="ov-tel-item__u">' + esc(it.unit) + '</span>' : '') +
      '</button>';
    }
    return h;
  }

  /* ================= 六阶段流水线（L1 非对称 Bento 重构）与异常类型能力卡（L2） ================= */

  var STAGE_HREF = {
    capture: 'capture.html',
    sync: 'system.html#sync',
    recognition: 'events.html#recognition',
    analysis: 'events.html#analysis',
    simulation: 'events.html#validation',
    recommendation: 'plans.html'
  };
  var RUN_STATE_TEXT = {
    idle: '空闲', running: '进行中', blocked: '已阻断', failed: '失败',
    pending: '等待中', unavailable: '未接入'
  };
  var COUNT_LABEL = {
    total: '总数', running: '进行中', failed: '失败', stale: '滞后',
    done: '已完成', blocked: '已阻断', pending: '待处理', skipped: '已跳过',
    runs: '同步次数', succeeded: '已通过', observed: '已有观测', received: '已收到观测'
  };
  var COUNT_ORDER = ['total', 'running', 'done', 'succeeded', 'failed', 'blocked', 'pending', 'stale', 'skipped', 'runs'];

  var STAGE_META = {
    capture:        { num: '01', tag: 'STAGE 01', icon: 'camera',   sub: '固定间隔抓拍' },
    sync:           { num: '02', tag: 'STAGE 02', icon: 'refresh',  sub: '数据同步作业' },
    recognition:    { num: '03', tag: 'STAGE 03', icon: 'eye',      sub: '目标检测完成' },
    analysis:       { num: '04', tag: 'STAGE 04', icon: 'send',     sub: '多模态研判' },
    simulation:     { num: '05', tag: 'STAGE 05', icon: 'activity', sub: '交通流仿真' },
    recommendation: { num: '06', tag: 'STAGE 06', icon: 'file',     sub: '管控方案生成' }
  };

  function countItems(stageKey, counts) {
    var order = COUNT_ORDER;
    if (stageKey === 'sync') { order = ['received', 'succeeded', 'runs', 'skipped']; }
    else if (stageKey === 'capture') { order = ['observed', 'total', 'running', 'failed', 'stale']; }
    else if (stageKey === 'recognition') { order = ['total', 'done', 'blocked', 'pending']; }
    else if (stageKey === 'analysis') { order = ['total', 'done', 'blocked', 'running']; }
    else if (stageKey === 'simulation') { order = ['total', 'running', 'done', 'blocked']; }
    else if (stageKey === 'recommendation') { order = ['total', 'done', 'pending', 'blocked']; }
    var out = [];
    for (var i = 0; i < order.length; i++) {
      var k = order[i];
      if (Object.prototype.hasOwnProperty.call(counts, k)) {
        out.push({ key: k, label: COUNT_LABEL[k] || k, value: counts[k] });
      }
    }
    return out;
  }

  function statToneClass(key, val) {
    if (!val || val <= 0) { return ''; }
    if (key === 'failed' || key === 'blocked') { return ' is-danger'; }
    if (key === 'stale' || key === 'pending') { return ' is-warn'; }
    if (key === 'running') { return ' is-accent'; }
    if (key === 'done' || key === 'succeeded') { return ' is-ok'; }
    return '';
  }

  function bentoTone(stage) {
    if (stage.runState === 'failed') { return 'failed'; }
    if (stage.runState === 'blocked') { return 'blocked'; }
    if (stage.runState === 'running') { return 'running'; }
    if (stage.blockReason || stage.health === 'stale') { return 'degraded'; }
    return 'idle';
  }

  function pillTone(runState) {
    if (runState === 'running') { return 'running'; }
    if (runState === 'blocked') { return 'blocked'; }
    if (runState === 'failed') { return 'failed'; }
    if (runState === 'pending') { return 'pending'; }
    return 'idle';
  }

  function healthText(health) {
    return health === 'normal' ? '正常' : (health === 'stale' ? '滞后' : '未知');
  }

  /* ================= 六阶段专属轻量内联 SVG 微视觉 ================= */

  function vizCapture(stage) {
    var counts = stage.counts || {};
    var hasWarn = Number(counts.failed || 0) > 0 || Number(counts.stale || 0) > 0;
    var isLive = stage.runState === 'running';
    return '<div class="bento-viz bento-viz--capture" aria-hidden="true">' +
      '<svg viewBox="0 0 280 96" fill="none" xmlns="http://www.w3.org/2000/svg">' +
        '<defs>' +
          '<linearGradient id="cap-bg-c" x1="0" y1="0" x2="1" y2="1">' +
            '<stop offset="0%" stop-color="#1E293B"/>' +
            '<stop offset="100%" stop-color="#0F172A"/>' +
          '</linearGradient>' +
          '<linearGradient id="cap-bg-s" x1="0" y1="0" x2="1" y2="1">' +
            '<stop offset="0%" stop-color="#E2E8F0"/>' +
            '<stop offset="100%" stop-color="#CBD5E1"/>' +
          '</linearGradient>' +
          '<pattern id="cap-hazard" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
            '<rect width="3" height="6" fill="#EF4444" fill-opacity="0.78"/>' +
            '<rect x="3" width="3" height="6" fill="#FEE2E2"/>' +
          '</pattern>' +
        '</defs>' +
        '<g class="bento-cap-layer-l">' +
          '<rect x="6" y="18" width="96" height="64" rx="9" fill="url(#cap-bg-s)" stroke="#CBD5E1" stroke-width="1"/>' +
          '<path d="M22 82 L44 34 M86 82 L64 34" stroke="#94A3B8" stroke-width="1.2" stroke-opacity="0.65"/>' +
          '<line x1="54" y1="40" x2="54" y2="76" stroke="#FFFFFF" stroke-width="1.2" stroke-dasharray="4 4" stroke-opacity="0.7"/>' +
          '<rect x="14" y="25" width="24" height="5" rx="2.5" fill="#94A3B8" fill-opacity="0.45"/>' +
        '</g>' +
        '<g class="bento-cap-layer-r">' +
          '<rect x="178" y="18" width="96" height="64" rx="9" fill="url(#cap-bg-s)" stroke="#CBD5E1" stroke-width="1"/>' +
          '<path d="M194 82 L216 34 M258 82 L236 34" stroke="#94A3B8" stroke-width="1.2" stroke-opacity="0.65"/>' +
          '<line x1="226" y1="40" x2="226" y2="76" stroke="#FFFFFF" stroke-width="1.2" stroke-dasharray="4 4" stroke-opacity="0.7"/>' +
          (hasWarn
            ? '<g><rect x="242" y="23" width="26" height="11" rx="3" fill="url(#cap-hazard)" stroke="#EF4444" stroke-width="0.8"/></g>'
            : '<rect x="242" y="25" width="22" height="5" rx="2.5" fill="#94A3B8" fill-opacity="0.45"/>') +
        '</g>' +
        '<g class="bento-cap-layer-c">' +
          '<rect x="68" y="8" width="144" height="80" rx="10" fill="url(#cap-bg-c)" stroke="#38BDF8" stroke-opacity="0.48" stroke-width="1.2"/>' +
          '<path d="M84 87 L124 28 M196 87 L156 28" stroke="#475569" stroke-width="1.4"/>' +
          '<line x1="140" y1="32" x2="140" y2="83" stroke="#94A3B8" stroke-width="1.2" stroke-dasharray="5 5" stroke-opacity="0.65"/>' +
          '<rect x="116" y="48" width="16" height="10" rx="2.5" fill="#38BDF8" fill-opacity="0.22" stroke="#38BDF8" stroke-width="1"/>' +
          '<rect x="148" y="60" width="19" height="12" rx="2.5" fill="#60A5FA" fill-opacity="0.2" stroke="#60A5FA" stroke-width="1"/>' +
          '<path class="bento-cap-reticle" d="M80 24 V18 H88 M200 24 V18 H192 M80 72 V78 H88 M200 72 V78 H192" stroke="#7DD3FC" stroke-width="1.5" stroke-linecap="round" opacity="0.78"/>' +
          (isLive
            ? '<circle class="bento-cap-rec-ring" cx="84" cy="21" r="4" fill="#38BDF8" fill-opacity="0.45"/>' +
              '<circle cx="84" cy="21" r="2.6" fill="#38BDF8"/>'
            : '<circle cx="84" cy="21" r="2.6" fill="#94A3B8"/>') +
          '<text x="93" y="24" fill="#CBD5E1" font-family="var(--font-mono)" font-size="8.5" letter-spacing="0.04em">CH-01 · LIVE</text>' +
        '</g>' +
      '</svg>' +
    '</div>';
  }

  function vizSync(stage) {
    var counts = stage.counts || {};
    var runs = Number(counts.runs || 0);
    var succeeded = Number(counts.succeeded || 0);
    var rateText = runs > 0 ? Math.round((succeeded / runs) * 100) + '%' : F.DASH;
    return '<div class="bento-viz bento-viz--sync">' +
      '<div class="bento-sync-meta">' +
        '<strong>' + esc(rateText) + '</strong><span>通过率</span>' +
        '<span class="bento-sync-meta__sep">|</span>' +
        '<strong>' + esc(runs) + ' 次</strong><span>近期同步</span>' +
      '</div>' +
      '<svg viewBox="0 0 210 68" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
          '<linearGradient id="sync-line" x1="0" y1="0" x2="210" y2="0" gradientUnits="userSpaceOnUse">' +
            '<stop offset="0%" stop-color="#06B6D4"/>' +
            '<stop offset="55%" stop-color="#0EA5E9"/>' +
            '<stop offset="100%" stop-color="#2563EB"/>' +
          '</linearGradient>' +
          '<linearGradient id="sync-area" x1="0" y1="8" x2="0" y2="66" gradientUnits="userSpaceOnUse">' +
            '<stop offset="0%" stop-color="#06B6D4" stop-opacity="0.16"/>' +
            '<stop offset="100%" stop-color="#06B6D4" stop-opacity="0"/>' +
          '</linearGradient>' +
        '</defs>' +
        '<line x1="2" y1="58" x2="208" y2="58" stroke="#E2E8F0" stroke-width="1"/>' +
        '<path d="M4 50 C26 48, 40 44, 62 46 C84 48, 100 38, 122 40 C144 42, 166 47, 206 43" stroke="#BAE6FD" stroke-width="1.3" stroke-linecap="round"/>' +
        '<path d="M4 44 C24 38, 36 42, 56 32 C76 22, 92 38, 112 28 C128 20, 134 10, 146 18 C158 26, 174 30, 206 22 L206 58 L4 58 Z" fill="url(#sync-area)"/>' +
        '<path d="M4 44 C24 38, 36 42, 56 32 C76 22, 92 38, 112 28 C128 20, 134 10, 146 18 C158 26, 174 30, 206 22" stroke="url(#sync-line)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path class="bento-spark-glow" d="M4 44 C24 38, 36 42, 56 32 C76 22, 92 38, 112 28 C128 20, 134 10, 146 18 C158 26, 174 30, 206 22" stroke="#E0F2FE" stroke-width="2.4" stroke-linecap="round"/>' +
        '<circle class="bento-spark-peak" cx="141" cy="14.5" r="3.2" fill="#0EA5E9" stroke="#FFFFFF" stroke-width="1.5"/>' +
      '</svg>' +
    '</div>';
  }

  function vizRecognition(stage) {
    var counts = stage.counts || {};
    var total = Number(counts.total || 0);
    var done = Number(counts.done || 0);
    var pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    var r = 17;
    var circ = Math.round(2 * Math.PI * r * 10) / 10;
    var offset = Math.round(circ * (1 - pct / 100) * 10) / 10;

    return '<div class="bento-viz bento-viz--recognition" aria-hidden="true">' +
      '<svg viewBox="0 0 264 96" fill="none" xmlns="http://www.w3.org/2000/svg">' +
        '<defs>' +
          '<linearGradient id="yolo-road" x1="0" y1="0" x2="0" y2="96" gradientUnits="userSpaceOnUse">' +
            '<stop offset="0%" stop-color="#F8FAFC"/>' +
            '<stop offset="100%" stop-color="#EEF2F8"/>' +
          '</linearGradient>' +
          '<linearGradient id="yolo-ring" x1="0" y1="0" x2="1" y2="1">' +
            '<stop offset="0%" stop-color="#06B6D4"/>' +
            '<stop offset="100%" stop-color="#10B981"/>' +
          '</linearGradient>' +
        '</defs>' +
        '<rect x="1" y="4" width="262" height="88" rx="10" fill="url(#yolo-road)" stroke="#E2E8F0" stroke-width="1"/>' +
        '<path d="M24 91 L88 12 M186 91 L142 12" stroke="#CBD5E1" stroke-width="1.2"/>' +
        '<path d="M68 91 L106 12 M136 91 L124 12" stroke="#CBD5E1" stroke-width="1" stroke-dasharray="4 4"/>' +
        '<line class="bento-yolo-scan" x1="16" y1="18" x2="194" y2="18" stroke="#38BDF8" stroke-width="1.2"/>' +
        '<g class="bento-yolo-box">' +
          '<rect x="44" y="54" width="38" height="24" rx="4" fill="#06B6D4" fill-opacity="0.09" stroke="#06B6D4" stroke-width="1.3"/>' +
          '<rect x="44" y="42" width="38" height="11" rx="3" fill="#0EA5E9"/>' +
          '<text x="48" y="50" fill="#FFFFFF" font-family="var(--font-mono)" font-size="7.5" font-weight="600">Car 98%</text>' +
        '</g>' +
        '<g class="bento-yolo-box">' +
          '<rect x="98" y="34" width="44" height="28" rx="4" fill="#0284C7" fill-opacity="0.09" stroke="#0284C7" stroke-width="1.3"/>' +
          '<rect x="98" y="22" width="48" height="11" rx="3" fill="#0284C7"/>' +
          '<text x="102" y="30" fill="#FFFFFF" font-family="var(--font-mono)" font-size="7.5" font-weight="600">Truck 95%</text>' +
        '</g>' +
        '<g class="bento-yolo-box">' +
          '<rect x="148" y="56" width="36" height="24" rx="4" fill="#10B981" fill-opacity="0.1" stroke="#10B981" stroke-width="1.3"/>' +
          '<rect x="148" y="44" width="36" height="11" rx="3" fill="#059669"/>' +
          '<text x="152" y="52" fill="#FFFFFF" font-family="var(--font-mono)" font-size="7.5" font-weight="600">Bus 97%</text>' +
        '</g>' +
        '<g transform="translate(230, 48)">' +
          '<circle cx="0" cy="0" r="22" fill="#FFFFFF" fill-opacity="0.92" stroke="#E2E8F0" stroke-width="1"/>' +
          '<circle cx="0" cy="0" r="' + r + '" stroke="#E2E8F0" stroke-width="3" fill="none"/>' +
          '<circle class="bento-ring-progress" cx="0" cy="0" r="' + r + '" stroke="url(#yolo-ring)" stroke-width="3" stroke-linecap="round" fill="none"' +
            ' stroke-dasharray="' + circ + '" stroke-dashoffset="' + offset + '" transform="rotate(-90)"/>' +
          '<text x="0" y="2" text-anchor="middle" fill="#0F172A" font-family="var(--font-mono)" font-size="9.5" font-weight="700">' + esc(pct) + '%</text>' +
          '<text x="0" y="10" text-anchor="middle" fill="#64748B" font-size="6.5">完成度</text>' +
        '</g>' +
      '</svg>' +
    '</div>';
  }

  function vizAnalysis(stage) {
    var hasBlock = !!stage.blockReason || stage.runState === 'blocked' || stage.runState === 'failed';
    var codeHtml = hasBlock
      ? '<span class="bento-term__line">{</span>' +
        '<span class="bento-term__line">  <span class="bento-term__k">"status"</span>: <span class="bento-term__s">"error"</span>,</span>' +
        '<span class="bento-term__line bento-term__line--err">  <span class="bento-term__k">"error_type"</span>: <span class="bento-term__s">"json_parse_failure"</span></span>' +
        '<span class="bento-term__line">}</span>'
      : '<span class="bento-term__line">{</span>' +
        '<span class="bento-term__line">  <span class="bento-term__k">"status"</span>: <span class="bento-term__ok">"ready"</span>,</span>' +
        '<span class="bento-term__line">  <span class="bento-term__k">"schema"</span>: <span class="bento-term__ok">"congestion-analysis-v1"</span></span>' +
        '<span class="bento-term__line">}</span>';

    var flowSvg = '<svg class="bento-term-flow" viewBox="0 0 106 76" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<rect x="6" y="8" width="94" height="60" rx="10" fill="#FFFFFF" fill-opacity="0.76" stroke="' + (hasBlock ? '#FECACA' : '#E2E8F0') + '" stroke-width="1"/>' +
      '<rect x="16" y="18" width="26" height="12" rx="4" fill="#F1F5F9" stroke="#CBD5E1" stroke-width="1"/>' +
      '<rect x="16" y="46" width="26" height="12" rx="4" fill="#F1F5F9" stroke="#CBD5E1" stroke-width="1"/>' +
      '<path d="M42 24 C54 24, 52 38, 64 38 M42 52 C54 52, 52 38, 64 38" stroke="' + (hasBlock ? '#F87171' : '#38BDF8') + '" stroke-width="1.3" stroke-dasharray="3 2"/>' +
      (hasBlock
        ? '<path d="M78 27 L89 47 H67 Z" fill="#FEF2F2" stroke="#EF4444" stroke-width="1.6" stroke-linejoin="round"/>' +
          '<line x1="78" y1="34" x2="78" y2="40" stroke="#EF4444" stroke-width="1.6" stroke-linecap="round"/>' +
          '<circle cx="78" cy="43.5" r="1.1" fill="#EF4444"/>'
        : '<circle cx="78" cy="38" r="10" fill="#ECFDF5" stroke="#10B981" stroke-width="1.5"/>' +
          '<path d="M74 38 L77 41 L83 35" stroke="#10B981" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>') +
    '</svg>';

    var alertBlock = '';
    if (stage.blockReason) {
      alertBlock = '<div class="bento-alert bento-alert--glass-danger">' +
        '<span class="bento-alert__ico">' + ui.icon('alert', 14) + '</span>' +
        '<span class="bento-alert__text">' + esc(stage.blockReason) + '</span>' +
      '</div>';
    }

    return '<div class="bento-viz bento-viz--analysis">' +
      '<div class="bento-term-wrap">' +
        '<div class="bento-term">' +
          '<div class="bento-term__bar">' +
            '<span class="bento-term__dot bento-term__dot--r"></span>' +
            '<span class="bento-term__dot bento-term__dot--y"></span>' +
            '<span class="bento-term__dot bento-term__dot--g"></span>' +
            '<span class="bento-term__file">analysis.json</span>' +
          '</div>' +
          '<pre class="bento-term__code">' + codeHtml + '</pre>' +
        '</div>' +
        flowSvg +
      '</div>' +
      alertBlock +
    '</div>';
  }

  function vizSimulation(stage) {
    var alertBlock = '';
    if (stage.blockReason) {
      alertBlock = '<div class="bento-alert bento-alert--warn">' +
        '<span class="bento-alert__ico">' + ui.icon('alert', 14) + '</span>' +
        '<span class="bento-alert__text">' + esc(stage.blockReason) + '</span>' +
      '</div>';
    }

    return '<div class="bento-viz bento-viz--simulation">' +
      '<svg viewBox="0 0 360 98" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<rect x="6" y="33" width="54" height="32" rx="8" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="1.2"/>' +
        '<path d="M16 64 L26 36 M50 64 L40 36" stroke="#94A3B8" stroke-width="1"/>' +
        '<line x1="33" y1="39" x2="33" y2="61" stroke="#CBD5E1" stroke-width="1" stroke-dasharray="3 3"/>' +
        '<circle cx="60" cy="49" r="3" fill="#2563EB"/>' +
        '<path d="M63 49 C84 49, 86 22, 112 22" stroke="#94A3B8" stroke-width="1.3"/>' +
        '<path d="M63 49 L112 49" stroke="#3B82F6" stroke-width="1.5"/>' +
        '<path d="M63 49 C84 49, 86 76, 112 76" stroke="#94A3B8" stroke-width="1.3"/>' +
        '<rect x="112" y="12" width="44" height="20" rx="6" fill="#ECFDF5" stroke="#6EE7B7" stroke-width="1.1"/>' +
        '<line x1="120" y1="22" x2="148" y2="22" stroke="#10B981" stroke-width="2" stroke-linecap="round"/>' +
        '<rect x="112" y="39" width="44" height="20" rx="6" fill="#EFF6FF" stroke="#93C5FD" stroke-width="1.1"/>' +
        '<line x1="120" y1="49" x2="148" y2="49" stroke="#3B82F6" stroke-width="2" stroke-linecap="round"/>' +
        '<rect x="112" y="66" width="44" height="20" rx="6" fill="#FFFBEB" stroke="#FCD34D" stroke-width="1.1"/>' +
        '<line x1="120" y1="76" x2="144" y2="76" stroke="#F59E0B" stroke-width="2" stroke-linecap="round"/>' +
        '<path d="M156 22 C176 22, 180 49, 198 49" stroke="#10B981" stroke-width="1.4"/>' +
        '<path class="bento-tot-flow" d="M156 49 L198 49" stroke="#2563EB" stroke-width="1.6"/>' +
        '<path d="M156 76 C176 76, 180 49, 198 49" stroke="#F59E0B" stroke-width="1.3" stroke-dasharray="3 3"/>' +
        '<circle cx="204" cy="49" r="6" fill="#2563EB" stroke="#DBEAFE" stroke-width="3"/>' +
        '<path d="M210 49 C232 49, 236 20, 266 20 L334 20" stroke="#10B981" stroke-width="1.6"/>' +
        '<path class="bento-tot-flow" d="M210 49 L334 49" stroke="#0EA5E9" stroke-width="1.7"/>' +
        '<path d="M210 49 C232 49, 236 78, 266 78 L314 78" stroke="#F59E0B" stroke-width="1.4" stroke-dasharray="4 3"/>' +
        '<circle class="bento-tot-node bento-tot-node--ok" cx="272" cy="20" r="5.5" fill="#10B981" stroke="#D1FAE5" stroke-width="2.5"/>' +
        '<circle class="bento-tot-node bento-tot-node--ok" cx="338" cy="20" r="5.5" fill="#059669" stroke="#D1FAE5" stroke-width="2.5"/>' +
        '<circle class="bento-tot-node" cx="272" cy="49" r="5.5" fill="#0EA5E9" stroke="#E0F2FE" stroke-width="2.5"/>' +
        '<rect x="304" y="42" width="44" height="14" rx="7" fill="#EFF6FF" stroke="#38BDF8" stroke-width="1.2"/>' +
        '<text x="326" y="51.5" text-anchor="middle" fill="#0369A1" font-family="var(--font-mono)" font-size="7.5" font-weight="600">ToT</text>' +
        '<circle class="bento-tot-warn-pulse" cx="320" cy="78" r="6" fill="#F59E0B" fill-opacity="0.35"/>' +
        '<circle cx="320" cy="78" r="5" fill="#F59E0B" stroke="#FEF3C7" stroke-width="2.5"/>' +
      '</svg>' +
      alertBlock +
    '</div>';
  }

  function vizRecommendation(stage) {
    var counts = stage.counts || {};
    var total = Number(counts.total || 0);
    var done = Number(counts.done || 0);
    var pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    var r = 20;
    var circ = Math.round(2 * Math.PI * r * 10) / 10;
    var offset = Math.round(circ * (1 - pct / 100) * 10) / 10;

    var cards = [
      { title: '路网限速控制建议', done: true,  shift: 'shift-1' },
      { title: '匝道管控优化方案', done: true,  shift: 'shift-2' },
      { title: '拥堵预警响应',     done: done >= 3, shift: 'shift-3' },
      { title: '应急车道开放方案', done: false, shift: 'shift-4' }
    ];
    var stackHtml = '<div class="bento-plan-stack">';
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      var checkMark = c.done
        ? '<span class="bento-plan-check bento-plan-check--ok" aria-hidden="true">' +
            '<svg width="7" height="7" viewBox="0 0 10 10" fill="none"><path d="M2 5.2 L4.2 7.4 L8.2 2.8" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
          '</span>'
        : '<span class="bento-plan-check bento-plan-check--wait" aria-hidden="true"></span>';
      stackHtml += '<div class="bento-plan-item bento-plan-item--' + c.shift + '">' +
        '<div class="bento-plan-item__head">' +
          '<span class="bento-plan-item__title">' + esc(c.title) + '</span>' +
          '<span class="bento-plan-badge ' + (c.done ? 'bento-plan-badge--done' : 'bento-plan-badge--pending') + '">' +
            (c.done ? '已生成' : '待处理') +
          '</span>' +
        '</div>' +
        '<div class="bento-plan-lines" aria-hidden="true">' +
          '<div class="bento-plan-line">' + checkMark + '<span class="bento-plan-bar bento-plan-bar--long"></span></div>' +
          '<div class="bento-plan-line">' + checkMark + '<span class="bento-plan-bar bento-plan-bar--mid"></span></div>' +
        '</div>' +
      '</div>';
    }
    stackHtml += '</div>';

    var ringHtml = '<div class="bento-plan-summary">' +
      '<div class="bento-plan-summary__text">' +
        '<span class="bento-plan-summary__k">方案达成率</span>' +
        '<span class="bento-plan-summary__v">已完成 ' + esc(done) + ' / ' + esc(total) + ' 项</span>' +
      '</div>' +
      '<svg class="bento-plan-ring" viewBox="0 0 54 54" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<defs>' +
          '<linearGradient id="rec-ring" x1="0" y1="0" x2="1" y2="1">' +
            '<stop offset="0%" stop-color="#06B6D4"/>' +
            '<stop offset="100%" stop-color="#10B981"/>' +
          '</linearGradient>' +
        '</defs>' +
        '<circle cx="27" cy="27" r="' + r + '" stroke="#E2E8F0" stroke-width="4" fill="#FFFFFF"/>' +
        '<circle class="bento-ring-progress" cx="27" cy="27" r="' + r + '" stroke="url(#rec-ring)" stroke-width="4" stroke-linecap="round" fill="none"' +
          ' stroke-dasharray="' + circ + '" stroke-dashoffset="' + offset + '" transform="rotate(-90 27 27)"/>' +
        '<text x="27" y="30" text-anchor="middle" fill="#0F172A" font-family="var(--font-mono)" font-size="11.5" font-weight="700">' + esc(pct) + '%</text>' +
      '</svg>' +
    '</div>';

    return '<div class="bento-viz bento-viz--recommendation">' + stackHtml + ringHtml + '</div>';
  }

  function buildStageViz(stage) {
    if (stage.key === 'capture') { return vizCapture(stage); }
    if (stage.key === 'sync') { return vizSync(stage); }
    if (stage.key === 'recognition') { return vizRecognition(stage); }
    if (stage.key === 'analysis') { return vizAnalysis(stage); }
    if (stage.key === 'simulation') { return vizSimulation(stage); }
    if (stage.key === 'recommendation') { return vizRecommendation(stage); }
    return '';
  }

  function stageCard(stage) {
    var counts = stage.counts || {};
    var items = countItems(stage.key, counts);
    var maxMetrics = stage.key === 'sync' ? 2 : 3;
    var shown = items.filter(function (it) { return it.value > 0; }).slice(0, maxMetrics);
    if (!shown.length) { shown = items.slice(0, maxMetrics); }
    var fullText = items.map(function (it) { return it.label + ' ' + it.value; }).join(' · ');
    var meta = STAGE_META[stage.key] || { num: '00', tag: 'STAGE 00', icon: 'activity', sub: '' };
    var tone = bentoTone(stage);
    var pTone = pillTone(stage.runState);

    var metricsHtml = '<div class="bento-metrics" data-tooltip="' + esc(fullText) + '">';
    for (var i = 0; i < shown.length; i++) {
      var it = shown[i];
      metricsHtml += '<div class="bento-metric' + statToneClass(it.key, it.value) + '">' +
        '<span class="bento-metric__v">' + esc(it.value) + '</span>' +
        '<span class="bento-metric__k">' + esc(it.label) + '</span>' +
      '</div>';
    }
    metricsHtml += '</div>';

    var healthCls = stage.health === 'normal' ? 'is-ok' : (stage.health === 'stale' ? 'is-warn' : 'is-muted');
    var healthLabel = healthText(stage.health);
    var lastTime = stage.lastSuccessAt ? String(stage.lastSuccessAt).replace(/^\d{4}-/, '') : '暂无成功记录';

    var footHealthHtml = '';
    if (!stage.blockReason) {
      footHealthHtml = '<span class="bento-foot__health">' +
        '<span class="bento-foot__dot ' + healthCls + '"></span>' +
        '<span>产物新鲜度' + esc(healthLabel) + ' · ' + esc(meta.sub) + '</span>' +
      '</span>';
    } else if (stage.key === 'capture' || stage.key === 'sync') {
      footHealthHtml = '<span class="bento-foot__health">' +
        '<span class="bento-foot__dot is-warn"></span>' +
        '<span>' + esc(stage.blockReason) + '</span>' +
      '</span>';
    }

    return '<button type="button" class="pipeline-card bento-card bento-card--' + esc(tone) + ' bento-card--' + esc(stage.key) + '"' +
      ' data-stage-href="' + esc(STAGE_HREF[stage.key] || 'index.html') + '"' +
      ' data-focus-key="pipeline-' + esc(stage.key) + '">' +
      '<span class="bento-watermark" aria-hidden="true">' + esc(meta.num) + '</span>' +
      '<div class="bento-card__head">' +
        '<div class="bento-card__ident">' +
          '<span class="bento-card__ico">' + ui.icon(meta.icon, 15, 'pipeline-card__ico') + '</span>' +
          '<div class="bento-card__titles">' +
            '<span class="bento-card__stage-tag">' + esc(meta.tag) + '</span>' +
            '<span class="bento-card__name">' + esc(stage.name) + '</span>' +
          '</div>' +
        '</div>' +
        '<span class="bento-pill bento-pill--' + esc(pTone) + '">' +
          '<span class="bento-pill__dot" aria-hidden="true"></span>' +
          esc(RUN_STATE_TEXT[stage.runState] || stage.runState) +
        '</span>' +
      '</div>' +
      metricsHtml +
      (TRIP.config().dataSource === 'live' ? '' : buildStageViz(stage)) +
      '<div class="bento-card__foot">' +
        '<div class="bento-foot__left">' +
          footHealthHtml +
          '<span class="bento-foot__time">' + esc(lastTime) + '</span>' +
        '</div>' +
        '<span class="bento-cta" aria-hidden="true">' +
          '<span class="bento-cta__pill">进入视图<span class="bento-cta__pill-arrow">↗</span></span>' +
          '<span class="bento-cta__ghost">↗</span>' +
        '</span>' +
      '</div>' +
    '</button>';
  }

  function updatePipelineChain(stageByKey) {
    var chainEl = document.getElementById('ov-pipeline-chain');
    if (!chainEl) { return; }
    var order = [
      { key: 'capture', num: '01', name: '截图' },
      { key: 'sync', num: '02', name: '同步' },
      { key: 'recognition', num: '03', name: 'YOLO 识别' },
      { key: 'analysis', num: '04', name: '大模型分析' },
      { key: 'simulation', num: '05', name: '仿真与 ToT' },
      { key: 'recommendation', num: '06', name: '建议' }
    ];
    var parts = [];
    for (var i = 0; i < order.length; i++) {
      var item = order[i];
      var st = stageByKey[item.key];
      var cls = 'pipeline-chain__step';
      if (st) {
        if (st.runState === 'running') { cls += ' is-running'; }
        else if (st.runState === 'blocked') { cls += ' is-blocked'; }
        else if (st.runState === 'failed') { cls += ' is-failed'; }
      }
      parts.push('<span class="' + cls + '"><span class="pipeline-chain__num">' + item.num + '</span>' + esc(item.name) + '</span>');
    }
    chainEl.innerHTML = parts.join('<span class="pipeline-chain__sep" aria-hidden="true">→</span>');
  }

  function updateBacklogPopover(b) {
    b = b || {};
    var sum = (b.awaitingGroup || 0) + (b.awaitingAnalysis || 0) + (b.awaitingValidation || 0) +
      (b.awaitingRevision || 0) + (b.awaitingFinal || 0);
    var btn = document.getElementById('ov-backlog-btn');
    var pop = document.getElementById('ov-backlog-popover');
    if (btn) {
      btn.textContent = '积压与等待 ' + sum + ' ▾';
      btn.className = 'ov-backlog-pill' + (sum > 0 ? '' : ' is-clear');
    }
    if (pop) {
      var cells = [
        { k: '待聚合', v: b.awaitingGroup || 0 },
        { k: '待分析', v: b.awaitingAnalysis || 0 },
        { k: '待验证', v: b.awaitingValidation || 0 },
        { k: '待修订', v: b.awaitingRevision || 0 },
        { k: '待最终', v: b.awaitingFinal || 0 }
      ];
      var g = '<div class="ov-backlog-grid">';
      for (var i = 0; i < cells.length; i++) {
        g += '<div class="ov-backlog-cell' + (cells[i].v > 0 ? ' is-nonzero' : '') + '">' +
          '<span class="ov-backlog-cell__v">' + esc(cells[i].v) + '</span>' +
          '<span class="ov-backlog-cell__k">' + esc(cells[i].k) + '</span>' +
        '</div>';
      }
      g += '</div>';
      pop.innerHTML = '<div class="ov-backlog-popover__title">积压与等待（等待中的事件不会被隐藏）</div>' +
        g +
        '<div class="ov-backlog-popover__note">阻断阶段不会无限转圈：文件闭包推导不出结果时，对应阶段卡片会直接展示具体阻断原因。</div>';
    }
  }

  function renderPipeline(data) {
    var stages = data.stages || [];
    var byKey = {};
    for (var i = 0; i < stages.length; i++) {
      byKey[stages[i].key] = stages[i];
    }
    updatePipelineChain(byKey);
    updateBacklogPopover(data.backlog);

    function slotHtml(key) {
      if (!byKey[key]) { return ''; }
      return '<div class="pipeline-bento__slot" data-fx="1">' + stageCard(byKey[key]) + '</div>';
    }

    var h = '<div class="pipeline-bento">' +
      '<div class="pipeline-bento__left">' +
        '<div class="pipeline-bento__row--top">' +
          slotHtml('capture') +
          slotHtml('sync') +
          slotHtml('recognition') +
        '</div>' +
        '<div class="pipeline-bento__row--bottom">' +
          slotHtml('analysis') +
          slotHtml('simulation') +
        '</div>' +
      '</div>' +
      '<div class="pipeline-bento__right">' +
        slotHtml('recommendation') +
      '</div>' +
    '</div>';

    regions.pipeline.innerHTML = h;
    ui.reveal(regions.pipeline);
    var asOf = document.getElementById('ov-pipeline-asof');
    if (asOf) { asOf.textContent = '数据时间 ' + (data.asOf || F.DASH) + ' · 点击任一阶段进入对应视图'; }
  }

  function renderCaps(data) {
    var types = data.types || [];
    var h = '<div class="cap-grid">';
    for (var i = 0; i < types.length; i++) { h += ui.capabilityCard(types[i]); }
    h += '</div>' +
      '<div class="mt-3">' + ui.callout({
        level: 'info',
        title: '当前链路：拥堵（已接入）｜异常类型切换未开放',
        text: '声明配置里的 pipeline_mode 当前没有读取者，识别侧又硬编码 congestion；' +
          '仅改 JSON 不会改变检测、提示词、候选、SUMO 或最终输出，因此这里不提供任何切换开关。'
      }) + '</div>';
    regions.caps.innerHTML = h;
  }

  function loadPipeline() {
    return Promise.all([api.pipeline.overview({}), api.pipeline.capabilities()]).then(function (rs) {
      var o = rs[0], c = rs[1];
      if (o.ok) { renderPipeline(o.data); }
      else { page.present(o, { region: regions.pipeline, retry: loadPipeline }); }
      if (c.ok) { renderCaps(c.data); }
      else { page.present(c, { region: regions.caps, retry: loadPipeline }); }
    });
  }

  function switchDeckTab(tabName) {
    activeDeckTab = tabName;
    var deck = document.getElementById('ov-deck');
    if (!deck) { return; }
    var btns = deck.querySelectorAll('[data-deck-tab]');
    for (var i = 0; i < btns.length; i++) {
      var isAct = btns[i].getAttribute('data-deck-tab') === tabName;
      btns[i].classList.toggle('is-active', isAct);
      btns[i].setAttribute('aria-selected', isAct ? 'true' : 'false');
    }
    var panels = deck.querySelectorAll('[data-deck-panel]');
    for (var j = 0; j < panels.length; j++) {
      panels[j].hidden = panels[j].getAttribute('data-deck-panel') !== tabName;
    }
    var link = document.getElementById('ov-deck-link');
    if (link) {
      if (tabName === 'events') { link.href = 'events.html?chip=unhandled'; link.textContent = '进入事件中心 →'; }
      else if (tabName === 'corridors') { link.href = 'cameras.html'; link.textContent = '球机与桩号 →'; }
      else { link.href = 'system.html'; link.textContent = '进入系统页 →'; }
    }
    var toggleBtn = document.getElementById('ov-events-toggle');
    if (toggleBtn) {
      toggleBtn.hidden = !(tabName === 'events' && cachedEvents.length > 5);
    }
  }

  function openLayer(id) {
    var el = document.getElementById(id);
    if (el) { el.hidden = false; }
  }
  function closeLayer(id) {
    var el = document.getElementById(id);
    if (el) { el.hidden = true; }
  }

  function loadOverview() {
    return Promise.all([
      api.traffic.overview({}),
      api.system.status({}),
      api.events.list({ onlyUnhandled: true, pageSize: 8, page: 1, sort: 'occurredAt:desc' })
    ]).then(function (rs) {
      var t = rs[0], s = rs[1], e = rs[2];
      var marks = { offline: {}, incident: {} };

      /* 顶部单行无框遥测指标 + 子系统 */
      if (s.ok) {
        var d = s.data;
        var ev = d.events || {};
        var cams = d.cameras || {};
        var unhandled = page.unhandledCount(ev);
        var errCount = page.dataErrorCount(ev);
        for (var k = 0; k < (cams.offlineIds || []).length; k++) { marks.offline[cams.offlineIds[k]] = true; }
        regions.metrics.innerHTML = telemetryHtml([
          { label: '待处置', value: String(unhandled), unit: '起', tone: unhandled ? 'warn' : 'ok',
            action: 'tab-events',
            hint: '共 ' + (ev.total || 0) + ' 起事件' + (errCount ? '，另有 ' + errCount + ' 起数据异常（不计入待处置）' : '') },
          { label: '已下发 / 转人工', value: (ev.dispatched || 0) + ' / ' + (ev.manual || 0), unit: '起',
            action: 'go-plans', hint: '点击进入方案台账' },
          { label: cams.online == null ? '已登记球机' : '球机在线',
            value: cams.online == null ? String(cams.total || 0) : cams.online + ' / ' + cams.total, unit: '台',
            tone: cams.offline ? 'warn' : 'ok', action: 'tab-corridors',
            hint: cams.online == null ? '暂无实时在线状态' : cams.offline ? '离线：' + (cams.offlineIds || []).join('、') : '全部在线' },
          { label: '异常文件', value: String(d.errorFileCount || 0), unit: '个',
            tone: d.errorFileCount ? 'danger' : 'ok', action: 'open-drawer',
            hint: 'schema 不兼容或已损坏，点击查看告警抽屉' }
        ]);
        var subHtml = d.subsystems && d.subsystems.length
          ? subsystemHtml(d.subsystems) : ui.emptyState({ title: '没有子系统信息' });
        regions.subsystems.innerHTML = subHtml;
        var drawerSub = document.getElementById('ov-drawer-subsystems');
        if (drawerSub) { drawerSub.innerHTML = subHtml; }

        var corrBadge = document.getElementById('ov-tab-corridors-badge');
        if (corrBadge) {
          if (cams.offline > 0) { corrBadge.textContent = cams.offline + ' 离线'; corrBadge.hidden = false; }
          else { corrBadge.hidden = true; }
        }
      } else {
        page.present(s, { region: regions.metrics, retry: loadOverview });
        page.present(s, { region: regions.subsystems, retry: loadOverview });
      }

      /* 走廊态势与告警 */
      if (t.ok) {
        if (e.ok) {
          for (var i = 0; i < e.data.items.length; i++) {
            var it = e.data.items[i];
            if (it.camera && it.camera.cameraId) { marks.incident[it.camera.cameraId] = true; }
          }
        }
        var corridors = t.data.corridors || [];
        var h = '';
        for (var c = 0; c < corridors.length; c++) { h += corridorHtml(corridors[c], marks); }
        regions.corridors.innerHTML = h || ui.emptyState({ title: '没有走廊数据' });

        var alHtml = alertHtml(t.data.alerts);
        regions.alerts.innerHTML = alHtml;
        var drawerAl = document.getElementById('ov-drawer-alerts');
        if (drawerAl) { drawerAl.innerHTML = alHtml; }

        var alCount = (t.data.alerts || []).length;
        var healthBadge = document.getElementById('ov-tab-health-badge');
        if (healthBadge) {
          healthBadge.textContent = String(alCount);
          healthBadge.className = 'ov-seg__badge' + (alCount > 0 ? ' is-danger' : '');
          healthBadge.hidden = alCount <= 0;
        }
        var drawerBadge = document.getElementById('ov-drawer-badge');
        if (drawerBadge) {
          drawerBadge.textContent = String(alCount);
          drawerBadge.hidden = alCount <= 0;
        }
        var asOf = document.getElementById('overview-asof');
        if (asOf) { asOf.textContent = '数据时间 ' + (t.data.asOf || F.DASH); }
      } else {
        page.present(t, { region: regions.corridors, retry: loadOverview });
        page.present(t, { region: regions.alerts, retry: loadOverview });
      }

      /* 待处置事件 */
      if (e.ok) {
        cachedEvents = e.data.items || [];
        renderEventsTable();
        var evBadge = document.getElementById('ov-tab-events-badge');
        if (evBadge) { evBadge.textContent = String(cachedEvents.length); }
      } else {
        page.present(e, { region: regions.events, retry: loadOverview });
      }
    });
  }

  function bindCommandInteractions() {
    /* 1. Segmented Tab 切换 */
    var deck = document.getElementById('ov-deck');
    if (deck) {
      page.bindOnce(deck, 'tabs', 'click', '[data-deck-tab]', function (ev, btn) {
        switchDeckTab(btn.getAttribute('data-deck-tab'));
      });
    }

    /* 2. 待处置事件 5行/全部 折叠切换 */
    var toggleBtn = document.getElementById('ov-events-toggle');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', function () {
        eventsExpanded = !eventsExpanded;
        renderEventsTable();
      });
    }

    /* 3. 遥测条快捷点击 */
    page.bindOnce(regions.metrics, 'tel', 'click', '[data-tel-action]', function (ev, btn) {
      var act = btn.getAttribute('data-tel-action');
      if (act === 'tab-events') { switchDeckTab('events'); }
      else if (act === 'tab-corridors') { switchDeckTab('corridors'); }
      else if (act === 'go-plans') { window.location.href = 'plans.html'; }
      else if (act === 'open-drawer') { openLayer('ov-drawer-layer'); }
    });

    /* 4. 积压微胶囊气泡开关 */
    var blBtn = document.getElementById('ov-backlog-btn');
    var blPop = document.getElementById('ov-backlog-popover');
    if (blBtn && blPop) {
      blBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var next = blPop.hidden;
        blPop.hidden = !next;
        blBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
      });
      document.addEventListener('click', function (ev) {
        if (!blPop.hidden && !blPop.contains(ev.target) && ev.target !== blBtn) {
          blPop.hidden = true;
          blBtn.setAttribute('aria-expanded', 'false');
        }
      });
    }

    /* 5. 模式弹窗 & 告警抽屉开关 */
    var modeBtn = document.getElementById('ov-mode-btn');
    if (modeBtn) {
      modeBtn.addEventListener('click', function () { openLayer('ov-caps-layer'); });
    }
    var drawerBtn = document.getElementById('ov-drawer-btn');
    if (drawerBtn) {
      drawerBtn.addEventListener('click', function () { openLayer('ov-drawer-layer'); });
    }
    var capsLayer = document.getElementById('ov-caps-layer');
    var drawerLayer = document.getElementById('ov-drawer-layer');
    if (capsLayer) {
      capsLayer.addEventListener('click', function (ev) {
        if (ev.target === capsLayer || ev.target.closest('[data-ov-close="caps"]')) { closeLayer('ov-caps-layer'); }
      });
    }
    if (drawerLayer) {
      drawerLayer.addEventListener('click', function (ev) {
        if (ev.target === drawerLayer || ev.target.closest('[data-ov-close="drawer"]')) { closeLayer('ov-drawer-layer'); }
      });
    }
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        closeLayer('ov-caps-layer');
        closeLayer('ov-drawer-layer');
        if (blPop && !blPop.hidden) { blPop.hidden = true; if (blBtn) { blBtn.setAttribute('aria-expanded', 'false'); } }
      }
    });
  }

  function init() {
    regions = {
      metrics: document.getElementById('ov-metrics'),
      pipeline: document.getElementById('ov-pipeline'),
      caps: document.getElementById('ov-caps'),
      corridors: document.getElementById('ov-corridors'),
      alerts: document.getElementById('ov-alerts'),
      events: document.getElementById('ov-events'),
      subsystems: document.getElementById('ov-subsystems')
    };
    ['pipeline', 'corridors', 'alerts', 'events', 'subsystems'].forEach(function (k) {
      ui.renderSkeleton(regions[k], { rows: 4 });
    });

    page.bindOnce(regions.events, 'row', 'click', 'tr[data-event-id]', function (ev, node) {
      window.location.href = 'events.html?eventId=' + encodeURIComponent(node.getAttribute('data-event-id'));
    });
    page.bindOnce(regions.events, 'rowkey', 'keydown', 'tr[data-event-id]', function (ev, node) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        window.location.href = 'events.html?eventId=' + encodeURIComponent(node.getAttribute('data-event-id'));
      }
    });

    /* 六阶段可点击：进入对应视图 */
    page.bindOnce(regions.pipeline, 'stage', 'click', '[data-stage-href]', function (ev, node) {
      window.location.href = node.getAttribute('data-stage-href');
    });

    bindCommandInteractions();

    page.boot({ nav: 'index', onRefresh: function () { loadOverview(); loadPipeline(); } });
    loadOverview();
    loadPipeline();
  }

  D.ready(init);
})(window.TRIP = window.TRIP || {});
