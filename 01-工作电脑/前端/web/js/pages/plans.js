/*
 * 方案台账（plans.html）
 *   P1 列表 + 统计 chip + 筛选；P2 详情抽屉（限速梯度 / 候选排名 / 操作记录）；
 *   P4 导出 CSV / JSON；写操作复用 shared.js 的登记下发 / 撤销下发 / 转人工流程。
 */
(function (TRIP) {
  'use strict';

  var ui = TRIP.ui;
  var F = TRIP.format;
  var D = TRIP.dom;
  var esc = D.escapeHtml;
  var page = TRIP.page;
  var api = TRIP.api;

  var PAGE_SIZE = 20;

  var CHIPS = [
    { key: '', label: '全部', stat: 'total' },
    { key: 'awaiting_confirm', label: '待确认', stat: 'awaitingConfirm' },
    { key: 'dispatched', label: '已下发', stat: 'dispatched' },
    { key: 'revoked', label: '已撤销', stat: 'revoked' },
    { key: 'no_safe_plan', label: '无安全方案', stat: 'noSafePlan' },
    { key: 'manual', label: '转人工', stat: 'manual' }
  ];

  var filter = { status: '', cameraId: '', q: '', from: '', to: '', page: 1 };
  var listRegion = null;
  var chipsRegion = null;
  var cameraOptions = [];
  var drawerApi = null;
  var currentEventId = '';

  /* ================= 筛选状态 ================= */

  function readQuery() {
    var q = page.query();
    filter.status = q.status || '';
    filter.cameraId = q.cameraId || '';
    filter.q = q.q || '';
    filter.from = q.from || '';
    filter.to = q.to || '';
    filter.page = Math.max(1, parseInt(q.page, 10) || 1);
  }

  function writeQuery() {
    page.setQuery({
      status: filter.status, cameraId: filter.cameraId, q: filter.q,
      from: filter.from, to: filter.to, page: filter.page > 1 ? filter.page : ''
    });
  }

  function syncForm() {
    D.$('#f-status').value = filter.status;
    D.$('#f-camera').value = filter.cameraId;
    D.$('#f-q').value = filter.q;
    D.$('#f-from').value = filter.from;
    D.$('#f-to').value = filter.to;
  }

  function params() {
    var p = { page: filter.page, pageSize: PAGE_SIZE };
    if (filter.status) { p.status = filter.status; }
    if (filter.cameraId) { p.cameraId = filter.cameraId; }
    if (filter.q) { p.q = filter.q; }
    if (filter.from) { p.from = filter.from; }
    if (filter.to) { p.to = filter.to; }
    return p;
  }

  /* ================= 统计 chip ================= */

  function renderChips(stats) {
    if (!chipsRegion) { return; }
    var h = '';
    for (var i = 0; i < CHIPS.length; i++) {
      var c = CHIPS[i];
      var n = stats ? (stats[c.stat] || 0) : null;
      var on = filter.status === c.key;
      h += '<button type="button" class="chip' + (on ? ' is-active' : '') + '" data-chip="' + esc(c.key) + '"' +
        ' aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(c.label) +
        (n === null ? '' : '<span class="chip__count">' + n + '</span>') + '</button>';
    }
    chipsRegion.innerHTML = h;
  }

  /* ================= 列表 ================= */

  function speedRange(it) {
    if (it.minSpeedMps === null || it.minSpeedMps === undefined) { return F.DASH; }
    if (it.minSpeedMps === it.maxSpeedMps) { return F.num(it.minSpeedMps, 2) + ' m/s'; }
    return F.num(it.minSpeedMps, 2) + ' – ' + F.num(it.maxSpeedMps, 2) + ' m/s';
  }

  function renderList(data) {
    var rows = [];
    for (var i = 0; i < data.items.length; i++) {
      var it = data.items[i];
      rows.push({
        attrs: { 'class': 'is-clickable', 'data-event-id': it.eventId, 'tabindex': '0',
                 'aria-label': '查看方案 ' + (it.planId || it.eventId) },
        cells: [
          page.cellPrimary(it.planId || F.DASH, it.eventId),
          page.cellPrimary(it.stake || F.DASH, it.cameraId || ''),
          '<span class="nowrap">' + esc(it.carriageway || F.DASH) + ' · ' + esc(it.travelDirection || F.DASH) + '</span>',
          '<span class="table__num nowrap">' + it.actionCount + ' 段</span>',
          '<span class="table__num nowrap">' + esc(speedRange(it)) + '</span>',
          '<span class="table__num nowrap">' + F.num(it.coveredLengthM, 0) + ' m</span>',
          it.scores
            ? '<span class="table__num nowrap">' + esc(F.combinedScore(it.scores.combinedScore,
                it.finalStatus === 'no_safe_plan' ? 'reject' : 'pass')) + '</span>'
            : F.DASH,
          ui.statusBadge(it.status),
          page.cellPrimary(it.createdAt || F.DASH, it.operator ? '下发人 ' + it.operator : ''),
          '<span class="table__primary nowrap">' + (it.dispatchedAt ? esc(it.dispatchedAt) : F.DASH) + '</span>'
        ]
      });
    }

    listRegion.innerHTML = ui.table({
      caption: '管控方案台账',
      head: [
        { label: '方案 / 事件' }, { label: '球机 · 桩号' }, { label: '幅面 · 方向' },
        { label: '区间', align: 'right' }, { label: '限速范围', align: 'right' },
        { label: '覆盖长度', align: 'right' }, { label: '综合得分', align: 'right' },
        { label: '状态' }, { label: '生成时间' }, { label: '下发时间' }
      ],
      rows: rows,
      empty: '没有符合条件的方案'
    }) + page.pagerHtml(data.page, data.pageSize, data.total);
  }

  function loadList() {
    ui.renderSkeleton(listRegion, { table: true, rows: 6, cols: 10 });
    return page.request(api.plans.list(params()), {
      region: listRegion,
      retry: loadList,
      onOk: function (data) {
        renderChips(data.stats);
        renderList(data);
      },
      onErr: function (res) {
        renderChips(null);
        page.present(res, { region: listRegion, retry: loadList });
      }
    });
  }

  /* ================= 详情抽屉（P2） ================= */

  function actionsTable(actions) {
    var rows = [];
    for (var i = 0; i < (actions || []).length; i++) {
      var a = actions[i];
      rows.push({
        cells: [
          '<span class="table__num">' + (i + 1) + '</span>',
          '<span class="mono">' + esc(a.fromStake || F.DASH) + ' → ' + esc(a.toStake || F.DASH) + '</span>',
          '<span class="table__num">' + F.num(a.speedMps, 2) + ' m/s</span>',
          '<span class="table__num">' + (a.speedKmh === null || a.speedKmh === undefined ? F.DASH : a.speedKmh) + ' km/h</span>',
          esc(a.reason || F.DASH)
        ]
      });
    }
    return ui.table({
      head: [
        { label: '序', align: 'right', width: '48px' }, { label: '区间' },
        { label: '限速', align: 'right' }, { label: '约合', align: 'right' }, { label: '依据' }
      ],
      rows: rows,
      empty: '无自动限速动作'
    });
  }

  function rankingTable(ranking) {
    return ui.table({
      head: [
        { label: '名次', align: 'right', width: '56px' }, { label: '候选' }, { label: '分档' },
        { label: '语义', align: 'right' }, { label: '仿真', align: 'right' }, { label: '综合', align: 'right' },
        { label: '是否选中' }
      ],
      rows: (ranking || []).map(function (r, i) {
        return {
          attrs: r.isSelected ? { 'class': 'is-selected' } : null,
          cells: [
            '<span class="table__num">' + (i + 1) + '</span>',
            '<span class="mono">' + esc(r.candidateId) + '</span>',
            ui.badge(r.verdict, { group: 'verdict' }),
            '<span class="table__num">' + F.fixed(r.semanticScore, 4) + '</span>',
            '<span class="table__num">' + F.fixed(r.simulationScore, 4) + '</span>',
            '<span class="table__num">' + F.combinedScore(r.combinedScore, r.verdict) + '</span>',
            r.isSelected ? ui.badge('selected', { text: '已选中', tone: 'ok', icon: 'check' }) : F.DASH
          ]
        };
      }),
      empty: '没有排名数据'
    });
  }

  function detailHtml(d) {
    var p = d.plan;
    var h = '';

    /* 概要 */
    h += ui.kvList([
      { label: '方案编号', value: p.planId || F.DASH, mono: true },
      { label: '事件', value: d.event.eventId + '（' + (d.event.caseId || F.DASH) + '）', mono: true },
      { label: '业务状态', html: ui.statusBadge(d.event.status) },
      { label: '方案结论', html: ui.badge(d.event.finalStatus, { group: 'finalStatus' }) },
      { label: '球机 · 桩号', value: page.cameraText(d.event.camera), mono: true },
      { label: '幅面 · 方向', value: (p.carriageway || F.DASH) + ' · ' + (p.travelDirection || F.DASH) },
      { label: '控制周期', value: p.controlIntervalS === null ? F.DASH : p.controlIntervalS + ' 秒' },
      { label: '上游范围', value: p.upstreamRange ? p.upstreamRange.fromStake + ' → ' + p.upstreamRange.toStake : F.DASH, mono: true },
      { label: '生成时间', value: p.createdAt || F.DASH },
      { label: '下发时间', value: p.dispatchedAt || F.DASH },
      { label: '下发人', value: p.operator || F.DASH }
    ]);

    if (d.event.finalStatus === 'no_safe_plan') {
      h += '<div class="mt-4">' + ui.dangerBlock('未找到安全方案', [
        '三个候选方案全部被 SUMO 验证拒绝。',
        '按业务规则禁止登记下发，请转为人工处置。'
      ], '') + '</div>';
    }

    /* 处置操作 */
    if ((TRIP.config() || {}).dataSource === 'live') {
      h += '<div class="ledger-actions">' +
        page.linkButton('events.html?eventId=' + encodeURIComponent(d.event.eventId), '查看六阶段详情') + '</div>';
    } else {
      h += '<h4 class="sub-title">处置操作</h4><div class="ledger-actions">' + actionButtons(d) + '</div>';
    }
    if (!d.canDispatch && d.blockReason) {
      h += '<div class="mt-3">' + ui.callout({
        level: d.blockReason.code === 4003 ? 'danger' : 'warn',
        title: d.blockReason.message,
        text: d.blockReason.detail || ''
      }) + '</div>';
    }

    /* 限速梯度 */
    if (d.gradient) {
      h += '<h4 class="sub-title">限速梯度</h4>' + ui.speedGradient(d.gradient);
    }

    /* 限速区间 */
    var plan = d.decision ? d.decision.controlPlan : null;
    h += '<h4 class="sub-title">限速区间（' + (plan ? (plan.actions || []).length : 0) + ' 段）</h4>' +
      actionsTable(plan ? plan.actions : []);

    if (plan && plan.reasoning) {
      h += '<h4 class="sub-title">决策理由</h4><div class="muted">' + esc(plan.reasoning) + '</div>';
    }

    /* 排名 */
    h += '<h4 class="sub-title">候选排名（' + (d.ranking || []).length + ' 个）</h4>' + rankingTable(d.ranking);

    /* 操作记录 */
    var ops = d.operations || [];
    h += '<h4 class="sub-title">操作记录（' + ops.length + ' 条）</h4>';
    h += ops.length ? '<ul class="op-list">' + ops.map(function (op) {
      return '<li class="op-list__item">' +
        '<div class="op-list__head">' + ui.badge(op.action, { group: 'action' }) +
        '<span class="op-list__time">' + esc(op.operatedAt) + '</span></div>' +
        '<div class="op-list__meta">' + esc(op.operator || F.DASH) + ' · ' + esc(op.operationId) + '</div>' +
        (op.remark ? '<div class="op-list__remark">' + esc(op.remark) + '</div>' : '') +
        '</li>';
    }).join('') + '</ul>' : ui.emptyState({ title: '暂无操作记录' });

    return h;
  }

  /* 禁用按钮必须写明原因（键盘 / 读屏可达性，验收 P3-13） */
  function disAttr(off, label, reason) {
    if (!off) { return ''; }
    var tip = label + '已禁用：' + reason;
    return ' disabled title="' + esc(tip) + '" aria-label="' + esc(tip) + '"';
  }

  function blockTextOf(d) {
    if (d.blockReason) { return d.blockReason.message + '：' + (d.blockReason.detail || ''); }
    return '当前状态不可执行该操作';
  }

  function actionButtons(d) {
    /* 数据异常（版本不兼容 / 文件损坏）时全部处置按钮禁用，与事件详情页一致 */
    var schemaBad = d.event && d.event.schemaOk === false;
    var schemaTip = '事件数据异常，操作已禁用：' +
      ((d.event && d.event.errorDetail) || '文件未通过前端 schema 白名单校验。');
    var h = '';
    if (d.event.status === 'dispatched') {
      h += '<button type="button" class="btn btn--danger" data-act="revoke"' +
        disAttr(!d.canRevoke, '撤销下发', blockTextOf(d)) + '>' +
        ui.icon('undo', 14) + '<span>撤销下发</span></button>';
    } else {
      h += '<button type="button" class="btn btn--primary" data-act="dispatch"' +
        disAttr(!d.canDispatch, '登记下发', blockTextOf(d)) + '>' +
        ui.icon('send', 14) + '<span>登记下发</span></button>';
    }
    if (d.event.status !== 'manual' && d.event.status !== 'suppressed' && d.event.status !== 'light') {
      h += '<button type="button" class="btn' + (d.event.status === 'no_safe_plan' ? ' btn--primary' : ' btn--ghost') +
        '" data-act="takeover"' + disAttr(schemaBad, '转人工处置', schemaTip) + '>' +
        ui.icon('hand', 14) + '<span>转人工处置</span></button>';
    }
    h += page.linkButton('events.html?eventId=' + encodeURIComponent(d.event.eventId), '查看六阶段详情');
    return h;
  }

  function openDetail(eventId) {
    currentEventId = eventId;
    drawerApi = ui.drawer({
      title: '方案详情',
      subtitle: eventId,
      width: 760,
      bodyHtml: '<div class="skeleton"></div>'
    });
    loadDetail(eventId);
  }

  function loadDetail(eventId) {
    return api.plans.detail(eventId).then(function (res) {
      if (!drawerApi) { return; }
      if (!res.ok) {
        page.present(res, { region: drawerApi.body, retry: function () { loadDetail(eventId); } });
        return;
      }
      var d = res.data;
      drawerApi.host.querySelector('.drawer__title').textContent =
        '方案详情 · ' + (d.plan.planId || d.event.eventId);
      drawerApi.setBody(detailHtml(d));
      bindDrawerActions(d);
    });
  }

  function bindDrawerActions(d) {
    var body = drawerApi.body;
    body.addEventListener('click', function (ev) {
      var node = ev.target.closest ? ev.target.closest('[data-act]') : null;
      if (!node || node.disabled) { return; }
      var act = node.getAttribute('data-act');
      var id = d.event.eventId;
      var reload = function () { loadList(); loadDetail(id); };

      if (act === 'dispatch') {
        var plan = d.decision ? d.decision.controlPlan : null;
        page.dispatchFlow({
          eventId: id,
          planId: d.plan.planId,
          actions: plan ? plan.actions : [],
          onDone: reload
        });
      } else if (act === 'revoke') {
        page.revokeFlow(id, reload);
      } else if (act === 'takeover') {
        page.takeoverFlow(id, reload);
      }
    });
  }

  /* ================= 导出（P4） ================= */

  function exportFile(format) {
    var q = { format: format };
    if (filter.status) { q.status = filter.status; }
    if (filter.cameraId) { q.cameraId = filter.cameraId; }
    if (filter.from) { q.from = filter.from; }
    if (filter.to) { q.to = filter.to; }

    return api.plans.export(q).then(function (res) {
      if (!res.ok) {
        page.present(res, {});
        return;
      }
      var d = res.data || {};
      var text = d.text || '';
      var type = d.contentType || (format === 'json' ? 'application/json' : 'text/csv');
      var name = d.fileName || ('TRIP_管控方案台账.' + format);
      try {
        /* CSV 已在接口层带 BOM，这里原样落盘，避免出现两个 BOM */
        D.downloadBlob(name, new Blob([text], { type: type }));
        ui.toast('已导出 ' + name, 'ok', { detail: text.split('\n').length + ' 行（含表头）' });
      } catch (e) {
        ui.toast('导出失败', 'danger', { detail: '当前浏览器不支持本地文件下载：' + (e && e.message ? e.message : e) });
      }
    });
  }

  /* ================= 事件绑定 ================= */

  function bindControls() {
    var form = D.$('#filter-form');
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      filter.status = D.$('#f-status').value;
      filter.cameraId = D.$('#f-camera').value;
      filter.q = D.$('#f-q').value.replace(/^\s+|\s+$/g, '');
      filter.from = D.$('#f-from').value.replace(/^\s+|\s+$/g, '');
      filter.to = D.$('#f-to').value.replace(/^\s+|\s+$/g, '');
      filter.page = 1;
      writeQuery();
      loadList();
    });

    D.$('#btn-reset').addEventListener('click', function () {
      filter = { status: '', cameraId: '', q: '', from: '', to: '', page: 1 };
      syncForm();
      writeQuery();
      loadList();
    });

    D.$('#btn-reload').addEventListener('click', function () { loadList(); });
    D.$('#btn-export-csv').addEventListener('click', function () { exportFile('csv'); });
    D.$('#btn-export-json').addEventListener('click', function () { exportFile('json'); });

    page.bindOnce(chipsRegion, 'chip', 'click', '[data-chip]', function (ev, node) {
      filter.status = node.getAttribute('data-chip');
      filter.page = 1;
      syncForm();
      writeQuery();
      loadList();
    });

    var open = function (node) { openDetail(node.getAttribute('data-event-id')); };
    page.bindOnce(listRegion, 'row', 'click', 'tr[data-event-id]', function (ev, node) { open(node); });
    page.bindOnce(listRegion, 'rowkey', 'keydown', 'tr[data-event-id]', function (ev, node) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(node); }
    });
    page.bindPager(listRegion, function (p) {
      filter.page = p;
      writeQuery();
      loadList();
    });
  }

  function loadCameras() {
    /* C1 不分页，一次返回全部球机 */
    return api.cameras.list({}).then(function (res) {
      if (!res.ok) { return; }
      cameraOptions = res.data.items || [];
      var sel = D.$('#f-camera');
      var h = '<option value="">全部球机</option>';
      for (var i = 0; i < cameraOptions.length; i++) {
        var c = cameraOptions[i];
        h += '<option value="' + esc(c.cameraId) + '">' + esc(c.stake + ' · ' + c.cameraId) + '</option>';
      }
      sel.innerHTML = h;
      sel.value = filter.cameraId;
    });
  }

  function init() {
    listRegion = D.$('#list-region');
    chipsRegion = D.$('#status-chips');
    readQuery();
    syncForm();
    bindControls();

    page.boot({ nav: 'plans', onRefresh: loadList });
    if ((TRIP.config() || {}).dataSource === 'live') {
      D.$('#btn-export-csv').hidden = true;
      D.$('#btn-export-json').hidden = true;
      if (page.query().eventId) { openDetail(page.query().eventId); }
    }
    loadCameras().then(loadList);
  }

  D.ready(init);
})(window.TRIP = window.TRIP || {});
