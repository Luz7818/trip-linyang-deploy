/*
 * 态势总览（index.html）
 *   一屏看清：待处置事件、两条走廊的球机态势、告警、子系统健康。
 *   所有数值来自接口层（S2 / T1 / E1），页面不做任何推导。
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

  function laneHtml(corridor, marks) {
    var cams = TRIP.derive.sortCamerasAlongTravel(corridor.cameras || [], corridor.travelDirection);
    var h = '<div class="lane" role="img" aria-label="' + esc(corridor.carriageway + ' ' + corridor.travelDirection) +
      ' 球机分布，共 ' + cams.length + ' 台">' +
      '<div class="lane__rail" aria-hidden="true"></div>';
    for (var i = 0; i < cams.length; i++) {
      var c = cams[i];
      var offline = !!marks.offline[c.cameraId];
      var isIncident = !!marks.incident[c.cameraId];
      var cls = 'lane__node ' + (offline ? 'is-offline' : 'is-online') + (isIncident ? ' is-incident' : '');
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
      '<span class="corridor__meta">在线 ' + corridor.onlineCameras + ' / ' + corridor.totalCameras + ' 台</span>' +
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
          page.cellPrimary(it.eventId, it.caseId),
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

  /* ================= 六阶段流水线（L1）与异常类型能力卡（L2） ================= */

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
  var RUN_STATE_TONE = {
    idle: 'neutral', running: 'accent', blocked: 'warn', failed: 'danger',
    pending: 'info', unavailable: 'neutral'
  };

  /*
   * 计数标签：只给 L1 返回的字段配中文短标签，不自行编造统计口径。
   * 卡片内最多显示 3 个关键计数，完整计数放在 title 里。
   */
  var COUNT_LABEL = {
    total: '总数', running: '进行中', failed: '失败', stale: '滞后',
    done: '已完成', blocked: '已阻断', pending: '待处理', skipped: '已跳过', runs: '同步次数'
  };
  var COUNT_ORDER = ['total', 'running', 'failed', 'stale', 'done', 'blocked', 'pending', 'skipped', 'runs'];

  function countItems(counts) {
    var out = [];
    for (var i = 0; i < COUNT_ORDER.length; i++) {
      var k = COUNT_ORDER[i];
      if (Object.prototype.hasOwnProperty.call(counts, k)) {
        out.push({ key: k, label: COUNT_LABEL[k] || k, value: counts[k] });
      }
    }
    return out;
  }

  /*
   * 阶段卡片：分区必须明确 —— 标题 + 状态徽标 / 键值行（运行状态、产物新鲜度、计数、最近成功）/
   * 阻断原因（独立成块，绝不覆盖正文）/ 入口。
   * 所有行都是真正的块级或键值行，避免行内元素连续排版造成的挤压与遮挡。
   */
  function stageCard(stage) {
    var counts = stage.counts || {};
    var items = countItems(counts);
    /* 关键计数：优先展示非零项，最多 3 个；完整清单放 title */
    var shown = items.filter(function (it) { return it.value > 0; }).slice(0, 3);
    if (!shown.length) { shown = items.slice(0, 3); }
    var fullText = items.map(function (it) { return it.label + ' ' + it.value; }).join(' · ');
    var countHtml = shown.map(function (it) {
      return '<span class="pipeline-card__stat"><span class="pipeline-card__stat-k">' + esc(it.label) +
        '</span><span class="pipeline-card__stat-v">' + esc(it.value) + '</span></span>';
    }).join('');
    var p = stage.progress || {};
    var h = '<button type="button" class="pipeline-card" data-stage-href="' + esc(STAGE_HREF[stage.key] || 'index.html') +
      '" data-focus-key="pipeline-' + esc(stage.key) + '">' +
      '<span class="pipeline-card__head"><span class="pipeline-card__name">' + esc(stage.name) + '</span>' +
      ui.badge(stage.runState, {
        text: RUN_STATE_TEXT[stage.runState] || stage.runState,
        tone: RUN_STATE_TONE[stage.runState] || 'neutral',
        icon: stage.runState === 'running' ? 'activity' : (stage.runState === 'failed' || stage.runState === 'blocked' ? 'alert' : 'minus')
      }) + '</span>' +
      kvRow('运行状态', RUN_STATE_TEXT[stage.runState] || stage.runState) +
      kvRow('产物新鲜度', healthText(stage.health)) +
      '<span class="pipeline-card__row pipeline-card__row--counts" title="' + esc(fullText) + '">' +
        '<span class="pipeline-card__k">计数</span>' +
        '<span class="pipeline-card__stats">' + countHtml + '</span></span>' +
      kvRow('最近成功', stage.lastSuccessAt || F.DASH);
    if (p.percent === null || p.percent === undefined) {
      h += '<span class="pipeline-card__row pipeline-card__row--muted">进度未知（不给百分比）</span>';
    }
    if (stage.blockReason) {
      h += '<span class="pipeline-card__block' + (stage.runState === 'failed' ? ' pipeline-card__block--danger' : '') +
        '" title="' + esc(stage.blockReason) + '">' + esc(stage.blockReason) + '</span>';
    }
    return h + '<span class="pipeline-card__meta">进入「' + esc(stage.name) + '」视图 ›</span></button>';
  }

  /* 键值行：标签左、值右，各自独立成行，绝不与相邻内容挤在一起 */
  function kvRow(label, value) {
    return '<span class="pipeline-card__row"><span class="pipeline-card__k">' + esc(label) +
      '</span><span class="pipeline-card__v">' + esc(value === null || value === undefined ? F.DASH : value) + '</span></span>';
  }

  function healthText(health) {
    return health === 'normal' ? '正常' : (health === 'stale' ? '滞后' : '未知');
  }

  function renderPipeline(data) {
    var stages = data.stages || [];
    var h = '<div class="pipeline">';
    for (var i = 0; i < stages.length; i++) {
      h += '<div class="pipeline__stage" data-fx="1">' + stageCard(stages[i]) + '</div>';
    }
    h += '</div>';
    var b = data.backlog || {};
    h += '<div class="mt-3">' + ui.callout({
      level: b && (b.awaitingGroup + b.awaitingAnalysis + b.awaitingValidation + b.awaitingRevision + b.awaitingFinal) > 0 ? 'warn' : 'info',
      title: '积压与等待（等待中的事件不会被隐藏）',
      text: '等待聚合 ' + (b.awaitingGroup || 0) + ' · 等待分析 ' + (b.awaitingAnalysis || 0) +
        ' · 等待验证 ' + (b.awaitingValidation || 0) + ' · 等待修订 ' + (b.awaitingRevision || 0) +
        ' · 等待最终 ' + (b.awaitingFinal || 0) + '。阻断阶段不会无限转圈：文件闭包推导不出结果时显示具体阻断原因。'
    }) + '</div>';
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
    ui.reveal(regions.caps);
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

  function loadOverview() {
    return Promise.all([
      api.traffic.overview({}),
      api.system.status({}),
      api.events.list({ onlyUnhandled: true, pageSize: 8, page: 1, sort: 'occurredAt:desc' })
    ]).then(function (rs) {
      var t = rs[0], s = rs[1], e = rs[2];
      var marks = { offline: {}, incident: {} };

      /* 顶部指标 */
      if (s.ok) {
        var d = s.data;
        var ev = d.events || {};
        var cams = d.cameras || {};
        /* 与顶栏、事件中心 chip、队列完全同一口径：待处置 = 五个未闭环状态，不含数据异常 */
        var unhandled = page.unhandledCount(ev);
        var errCount = page.dataErrorCount(ev);
        for (var k = 0; k < (cams.offlineIds || []).length; k++) { marks.offline[cams.offlineIds[k]] = true; }
        regions.metrics.innerHTML = ui.metricGrid([
          { label: '待处置事件', value: String(unhandled), unit: '起', tone: unhandled ? 'warn' : 'ok',
            hint: '共 ' + (ev.total || 0) + ' 起事件' +
                  (errCount ? '，另有 ' + errCount + ' 起数据异常（不计入待处置）' : '') },
          { label: '已下发 / 转人工', value: (ev.dispatched || 0) + ' / ' + (ev.manual || 0), unit: '起' },
          { label: '球机在线', value: cams.online + ' / ' + cams.total, unit: '台',
            tone: cams.offline ? 'warn' : 'ok',
            hint: cams.offline ? '离线：' + (cams.offlineIds || []).join('、') : '全部在线' },
          { label: '异常文件', value: String(d.errorFileCount || 0), unit: '个',
            tone: d.errorFileCount ? 'danger' : 'ok', hint: 'schema 不兼容或已损坏' }
        ]);
        regions.subsystems.innerHTML = d.subsystems && d.subsystems.length
          ? subsystemHtml(d.subsystems) : ui.emptyState({ title: '没有子系统信息' });
      } else {
        page.present(s, { region: regions.metrics, retry: loadOverview });
        /* 子系统区只在 s.ok 时渲染，失败时必须一起接管，否则会留下永久骨架屏 */
        page.present(s, { region: regions.subsystems, retry: loadOverview });
      }

      /* 走廊态势 */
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
        regions.alerts.innerHTML = alertHtml(t.data.alerts);
        var asOf = document.getElementById('overview-asof');
        if (asOf) { asOf.textContent = '数据时间 ' + (t.data.asOf || F.DASH); }
      } else {
        page.present(t, { region: regions.corridors, retry: loadOverview });
        /* 告警区同样给重试入口，与其余四个区保持一致（复测 R-3） */
        page.present(t, { region: regions.alerts, retry: loadOverview });
      }

      /* 待处置事件 */
      if (e.ok) {
        regions.events.innerHTML = ui.table({
          caption: '待处置事件',
          head: [{ label: '事件' }, { label: '发生时间' }, { label: '球机 / 桩号' }, { label: '拥堵' },
                 { label: '当前阶段' }, { label: '状态' }],
          rows: eventRows(e.data.items),
          empty: '当前没有待处置事件'
        }) + '<div class="mt-3"><a class="btn btn--ghost btn--sm" href="events.html?chip=unhandled">' +
          '进入事件中心</a></div>';
      } else {
        page.present(e, { region: regions.events, retry: loadOverview });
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
    ['metrics', 'pipeline', 'caps', 'corridors', 'alerts', 'events', 'subsystems'].forEach(function (k) {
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

    page.boot({ nav: 'index', onRefresh: function () { loadOverview(); loadPipeline(); } });
    loadOverview();
    loadPipeline();
  }

  D.ready(init);
})(window.TRIP = window.TRIP || {});
