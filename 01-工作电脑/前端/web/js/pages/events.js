/*
 * 事件中心（events.html）
 *   · 列表视图：状态分档 + 多维筛选 + 分页
 *   · 详情视图：以「六阶段时间轴」为主骨架，逐阶段展开证据
 *   · 处置：受理确认 / 登记下发 / 撤销下发 / 转人工处置（弹窗统一在 shared.js）
 *
 * 所有判定（能否下发、能否撤销、阻塞原因、六阶段状态）都由接口层给出，页面只渲染。
 */
(function (TRIP) {
  'use strict';

  var ui = TRIP.ui;
  var F = TRIP.format;
  var D = TRIP.dom;
  var esc = D.escapeHtml;
  var page = TRIP.page;
  var api = TRIP.api;

  var cfg = TRIP.config() || {};
  var PAGE_SIZE = (cfg.ui && cfg.ui.pageSize) || 20;

  /* ================= 状态分档 ================= */
  var CHIPS = [
    { key: 'all', label: '全部', status: null },
    { key: 'unhandled', label: '待处置', onlyUnhandled: true },
    { key: 'awaiting_confirm', label: '待确认', status: ['awaiting_confirm'] },
    { key: 'dispatched', label: '已下发', status: ['dispatched'] },
    { key: 'manual', label: '转人工', status: ['manual'] },
    { key: 'blocked', label: '已阻塞', status: ['blocked'] },
    { key: 'no_safe_plan', label: '无安全方案', status: ['no_safe_plan'] },
    { key: 'error', label: '数据异常', status: ['error'] },
    { key: 'closed', label: '已闭环', status: ['revoked', 'suppressed', 'light'] }
  ];

  function chipByKey(key) {
    for (var i = 0; i < CHIPS.length; i++) { if (CHIPS[i].key === key) { return CHIPS[i]; } }
    return CHIPS[0];
  }

  function chipCount(chip, stats) {
    if (!stats) { return null; }
    if (chip.key === 'all') { return stats.total; }
    if (chip.onlyUnhandled) {
      /* 与 E1 onlyUnhandled 过滤、顶栏、首页 KPI 同一口径（不含 error） */
      return page.unhandledCount(stats);
    }
    var sum = 0;
    for (var i = 0; i < chip.status.length; i++) {
      var key = chip.status[i].replace(/_(\w)/g, function (m, c) { return c.toUpperCase(); });
      sum += Number(stats[key] || 0);
    }
    return sum;
  }

  /* ================= 筛选状态（与 URL 同步） ================= */
  var filter = {
    chip: 'all', corridorId: '', congestionLevel: '', q: '',
    from: '', to: '', sort: 'occurredAt:desc', page: 1
  };

  function readFilterFromUrl() {
    var q = page.query();
    if (q.chip && chipByKey(q.chip)) { filter.chip = q.chip; }
    if (q.corridorId) { filter.corridorId = q.corridorId; }
    if (q.level) { filter.congestionLevel = q.level; }
    if (q.q) { filter.q = q.q; }
    if (q.from) { filter.from = q.from; }
    if (q.to) { filter.to = q.to; }
    if (q.sort) { filter.sort = q.sort; }
    if (q.page) { filter.page = Math.max(1, Number(q.page) || 1); }
  }

  function writeFilterToUrl() {
    page.setQuery({
      chip: filter.chip === 'all' ? null : filter.chip,
      corridorId: filter.corridorId,
      level: filter.congestionLevel,
      q: filter.q,
      from: filter.from,
      to: filter.to,
      sort: filter.sort === 'occurredAt:desc' ? null : filter.sort,
      page: filter.page === 1 ? null : filter.page
    });
  }

  function buildParams() {
    var chip = chipByKey(filter.chip);
    var p = { page: filter.page, pageSize: PAGE_SIZE, sort: filter.sort };
    if (chip.status) { p.status = chip.status; }
    if (chip.onlyUnhandled) { p.onlyUnhandled = true; }
    if (filter.corridorId) { p.corridorId = filter.corridorId; }
    if (filter.congestionLevel) { p.congestionLevel = [filter.congestionLevel]; }
    if (filter.q) { p.q = filter.q; }
    if (filter.from) { p.from = filter.from; }
    if (filter.to) { p.to = filter.to; }
    return p;
  }

  /* ================= 列表视图 ================= */
  var listRegion, chipsHost, pagerHost;
  var listTimer = null;

  function renderChips(stats) {
    var h = '';
    for (var i = 0; i < CHIPS.length; i++) {
      var c = CHIPS[i];
      var n = chipCount(c, stats);
      h += '<button type="button" class="chip' + (c.key === filter.chip ? ' is-active' : '') + '" ' +
        'data-chip="' + c.key + '" aria-pressed="' + (c.key === filter.chip ? 'true' : 'false') + '">' +
        esc(c.label) + (n === null ? '' : '<span class="chip__count">' + n + '</span>') + '</button>';
    }
    chipsHost.innerHTML = h;
  }

  function stageCell(item) {
    var name = F.text('stageKey', item.stage);
    return '<div class="table__primary">' + esc(name) + '</div>' +
      '<div class="table__sub">' + esc(item.blockedReason ? item.blockedReason.message : '—') + '</div>';
  }

  function sceneCell(item) {
    if (!item.scene) { return F.DASH; }
    return ui.badge(item.scene.congestionLevel, { group: 'congestionLevel' }) +
      '<div class="table__sub">' + esc(F.text('incidentType', item.scene.incidentType)) + '</div>';
  }

  function cameraCell(item) {
    if (!item.camera) { return F.DASH; }
    return '<div class="table__primary mono">' + esc(item.camera.stake || F.DASH) + '</div>' +
      '<div class="table__sub">' + esc(item.camera.cameraId || '') +
      (item.camera.travelDirection ? ' · ' + esc(item.camera.travelDirection) : '') + '</div>';
  }

  /* 状态列：数据异常要区分「版本不兼容」与「文件损坏」（D.3 要求行标为「数据版本不兼容」） */
  function statusCell(item) {
    if (item.status === 'error' && item.errorType === 'schema_mismatch') {
      return ui.badge('error', { text: '数据版本不兼容', tone: 'danger', icon: 'alert' });
    }
    return ui.statusBadge(item.status);
  }

  function renderList(data) {
    var rows = [];
    for (var i = 0; i < data.items.length; i++) {
      var it = data.items[i];
      rows.push({
        attrs: {
          'class': 'is-clickable',
          'data-event-id': it.eventId,
          'tabindex': '0',
          'aria-label': '查看事件 ' + it.eventId + ' 详情'
        },
        cells: [
          page.cellPrimary(it.groupKey || it.eventId, it.caseId),
          page.cellPrimary(it.occurredAt, F.ago(it.occurredAt)),
          cameraCell(it),
          sceneCell(it),
          stageCell(it),
          statusCell(it),
          '<span class="table__num">' + (it.candidateCount || 0) + '</span>',
          it.hasImage ? ui.badge('online', { text: '有图', tone: 'ok', icon: 'eye' })
                      : ui.badge('unknown', { text: '无图', tone: 'neutral', icon: 'offline' }),
          '<span class="nowrap">' + ui.icon('right', 14) + '</span>'
        ]
      });
    }

    var table = ui.table({
      caption: '事件列表',
      head: [
        { label: '事件' }, { label: '发生时间' }, { label: '球机 / 桩号' }, { label: '研判' },
        { label: '当前阶段' }, { label: '状态' }, { label: '候选', align: 'right' },
        { label: '图片' }, { label: '', width: '40px' }
      ],
      rows: rows,
      empty: '当前筛选条件下没有事件'
    });

    listRegion.innerHTML = table + (data.total > PAGE_SIZE ? page.pagerHtml(data.page, data.pageSize, data.total) : '');
  }

  function loadList() {
    ui.renderSkeleton(listRegion, { table: true, rows: 6, cols: 8 });
    return page.request(api.events.list(buildParams()), {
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

  function bindListControls() {
    D.delegate(chipsHost, 'click', '[data-chip]', function (ev, node) {
      filter.chip = node.getAttribute('data-chip');
      filter.page = 1;
      writeFilterToUrl();
      loadList();
    });

    var form = document.getElementById('filter-form');
    if (form) {
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        filter.corridorId = document.getElementById('f-corridor').value;
        filter.congestionLevel = document.getElementById('f-level').value;
        filter.q = document.getElementById('f-q').value.replace(/^\s+|\s+$/g, '');
        filter.from = document.getElementById('f-from').value;
        filter.to = document.getElementById('f-to').value;
        filter.sort = document.getElementById('f-sort').value;
        filter.page = 1;
        writeFilterToUrl();
        loadList();
      });
    }

    var reset = document.getElementById('btn-reset');
    if (reset) {
      reset.addEventListener('click', function () {
        filter = { chip: 'all', corridorId: '', congestionLevel: '', q: '', from: '', to: '',
                   sort: 'occurredAt:desc', page: 1 };
        syncFormFromFilter();
        writeFilterToUrl();
        loadList();
      });
    }

    var reload = document.getElementById('btn-reload');
    if (reload) { reload.addEventListener('click', function () { loadList(); }); }

    page.bindOnce(listRegion, 'pager', 'click', '.pagination__btn[data-page]', function (ev, node) {
      if (node.disabled) { return; }
      var p = Number(node.getAttribute('data-page'));
      if (!isFinite(p) || p < 1) { return; }
      filter.page = p;
      writeFilterToUrl();
      loadList();
      window.scrollTo(0, 0);
    });

    page.bindOnce(listRegion, 'row', 'click', 'tr[data-event-id]', function (ev, node) {
      if (ev.target && ev.target.closest && ev.target.closest('a,button')) { return; }
      openDetail(node.getAttribute('data-event-id'));
    });
    page.bindOnce(listRegion, 'rowkey', 'keydown', 'tr[data-event-id]', function (ev, node) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        openDetail(node.getAttribute('data-event-id'));
      }
    });
  }

  function syncFormFromFilter() {
    var set = function (id, v) { var n = document.getElementById(id); if (n) { n.value = v || ''; } };
    set('f-corridor', filter.corridorId);
    set('f-level', filter.congestionLevel);
    set('f-q', filter.q);
    set('f-from', filter.from);
    set('f-to', filter.to);
    set('f-sort', filter.sort);
  }

  /* ================= 详情视图 ================= */
  var detailRegion, detailTitle, detailDesc, detailActions, detailPage, listPage;
  var current = null;      /* { eventId, detail, images, validation, plan } */
  var activeStage = null;
  var detailTimer = null;

  function showList() {
    if (detailTimer) { clearInterval(detailTimer); detailTimer = null; }
    current = null;
    page.setQuery({ eventId: null });
    hidePipelinePages();
    detailPage.setAttribute('hidden', 'hidden');
    listPage.removeAttribute('hidden');
    loadList();
  }

  function hidePipelinePages() {
    var keys = ['recognition', 'analysis', 'validation'];
    for (var i = 0; i < keys.length; i++) {
      var node = pipelinePages[keys[i]];
      if (node) { node.setAttribute('hidden', 'hidden'); }
    }
  }

  function openDetail(eventId) {
    page.setQuery({ eventId: eventId });
    hidePipelinePages();
    listPage.setAttribute('hidden', 'hidden');
    detailPage.removeAttribute('hidden');
    window.scrollTo(0, 0);
    loadDetail(eventId);
  }

  /*
   * 详情取数：先按常规取一次；若 schemaOk=false（数据版本不兼容 / 文件损坏），
   * 再带 includeRaw 重取一次，详情要降级为只读 JSON 查看器（D.3 验收点 / P2-8）。
   */
  function fetchDetail(eventId) {
    var base = [
      api.events.detail(eventId, { includeRaw: false }),
      api.events.images(eventId, {}),
      api.events.validation(eventId, {}),
      api.plans.detail(eventId, {})
    ];
    return Promise.all(base).then(function (rs) {
      if (!rs[0].ok || !rs[0].data || rs[0].data.schemaOk !== false) { return rs; }
      return api.events.detail(eventId, { includeRaw: true }).then(function (again) {
        if (again.ok) { rs[0] = again; }
        return rs;
      });
    });
  }

  /*
   * E3：详情重绘必须走与 captureView() 相同的静默刷新路径。
   * 首次进入用骨架屏；同一事件的刷新（手动刷新 / 写操作后重载）保留滚动、展开、选择与焦点。
   */
  function loadDetail(eventId, opts) {
    if (cfg.dataSource === 'live') { return loadLiveDetail(eventId); }
    opts = opts || {};
    var silent = !!opts.silent && !!current && current.eventId === eventId;
    if (!silent) {
      detailTitle.textContent = '事件 ' + eventId;
      detailDesc.textContent = '正在加载…';
      detailActions.innerHTML = '';
      ui.renderSkeleton(detailRegion, { title: true, rows: 8 });
    }

    return fetchDetail(eventId).then(function (rs) {
      var dRes = rs[0];
      if (!dRes.ok) {
        current = null;
        detailDesc.textContent = '';
        page.present(dRes, { region: detailRegion, retry: function () { loadDetail(eventId); } });
        return;
      }
      current = {
        eventId: eventId,
        detail: dRes.data,
        images: rs[1].ok ? rs[1].data : null,
        imagesErr: rs[1].ok ? null : rs[1],
        validation: rs[2].ok ? rs[2].data : null,
        validationErr: rs[2].ok ? null : rs[2],
        plan: rs[3].ok ? rs[3].data : null,
        planErr: rs[3].ok ? null : rs[3]
      };
      var keepStage = silent && activeStage;
      activeStage = currentStageOf(current.detail.stages);
      if (silent) {
        /* 刷新时保留用户当前查看的阶段 */
        if (keepStage) { activeStage = keepStage; }
        page.silentRefresh(document.getElementById('main') || detailRegion, renderDetail);
      } else {
        renderDetail();
      }
    });
  }

  function loadLiveDetail(eventId) {
    return api.events.detail(eventId, {}).then(function (res) {
      detailActions.innerHTML = '';
      if (!res.ok) { page.present(res, { region: detailRegion, retry: function () { loadLiveDetail(eventId); } }); return; }
      var d = res.data;
      var stages = d.stages || [];
      var id = encodeURIComponent(eventId);
      var query = 'events.html?eventId=' + id;
      var ready = function (stage) { return stages.indexOf(stage) >= 0; };
      detailTitle.textContent = d.groupKey || '事件详情';
      detailDesc.textContent = [d.occurredAt, (d.camera || {}).stake, (d.camera || {}).travelDirection].filter(Boolean).join(' · ');
      current = { eventId: eventId, detail: d };
      var rows = [
        ['截图', ready('observation') ? '已取得观测帧' : '等待截图结果', 'capture.html'],
        ['同步', stages.length ? '本机已收到阶段文件' : '等待同步', 'system.html#sync'],
        ['YOLO 识别', ready('observation') ? '已聚合' : '等待观测', query + '#recognition'],
        ['大模型分析', ready('candidates') ? '候选已生成 · ' + d.candidateCount + ' 个'
          : ready('analysis') ? '判读已生成' : '等待分析', query + '#analysis'],
        ['SUMO 验证', ready('final') ? '已完成' : ready('validation') ? '首轮已回传' : '等待验证', query + '#validation'],
        ['最终方案', ready('final') ? F.text('status', d.status) : '等待最终结果',
          ready('final') ? 'plans.html?eventId=' + id : '']
      ];
      detailRegion.innerHTML = ui.table({
        caption: '本机已收到的处理结果',
        head: [{ label: '阶段' }, { label: '结果' }, { label: '查看' }],
        rows: rows.map(function (row) {
          return { cells: [esc(row[0]), esc(row[1]), row[2] ? page.linkButton(row[2], '查看') : F.DASH] };
        })
      });
    });
  }

  function currentStageOf(stages) {
    /* 与列表「当前阶段」列同一套推导，避免两处逻辑漂移 */
    return TRIP.derive.currentStageKey(stages);
  }

  /* ---------- 头部 ---------- */
  function renderHead() {
    var d = current.detail;
    detailTitle.innerHTML = esc(d.eventId) + ' ' + ui.statusBadge(d.status);
    var parts = [];
    if (d.caseId) { parts.push('case_id ' + d.caseId); }
    if (d.occurredAt) { parts.push('发生于 ' + d.occurredAt); }
    if (d.scenario) { parts.push(d.scenario); }
    detailDesc.textContent = parts.join(' · ');
    detailActions.innerHTML = actionButtonsHtml();
  }

  /* 禁用按钮必须写明原因，否则键盘 / 读屏用户无从得知（验收 P3-13） */
  function disabledAttrs(disabled, label, reason) {
    if (!disabled) { return ''; }
    var tip = label + '已禁用：' + reason;
    return ' disabled title="' + esc(tip) + '" aria-label="' + esc(tip) + '"';
  }

  function actionButtonsHtml() {
    var d = current.detail;
    var plan = current.plan;
    var schemaBad = !d.schemaOk;
    var schemaTip = '事件数据异常，操作已禁用：' + (d.errorDetail || '文件未通过前端 schema 白名单校验。');
    var hasAck = false;
    for (var i = 0; i < (d.operations || []).length; i++) {
      if (d.operations[i].action === 'ack') { hasAck = true; }
    }
    var noAckStates = { suppressed: 1, light: 1, manual: 1, dispatched: 1, revoked: 1 };

    var h = '';
    if (!hasAck && !noAckStates[d.status]) {
      h += '<button type="button" class="btn btn--ghost" data-act="ack" data-focus-key="detail-act-ack"' +
        disabledAttrs(schemaBad, '受理确认', schemaTip) + '>' +
        ui.icon('check', 14) + '<span>受理确认</span></button>';
    }
    if (d.status === 'dispatched') {
      var canRevoke = !!(plan && plan.canRevoke);
      h += '<button type="button" class="btn btn--danger" data-act="revoke" data-focus-key="detail-act-revoke"' +
        disabledAttrs(!canRevoke, '撤销下发', revokeText()) + '>' +
        ui.icon('undo', 14) + '<span>撤销下发</span></button>';
    } else {
      var canDispatch = !!(plan && plan.canDispatch);
      var dispatchTip = canDispatch ? '登记下发（不会改变现场设备）' : blockText();
      h += '<button type="button" class="btn btn--primary" data-act="dispatch" data-focus-key="detail-act-dispatch"' +
        (canDispatch ? '' : ' disabled') +
        ' title="' + esc(dispatchTip) + '"' +
        (canDispatch ? '' : ' aria-label="登记下发已禁用：' + esc(dispatchTip) + '"') + '>' +
        ui.icon('send', 14) + '<span>登记下发</span></button>';
    }
    var noTakeover = { suppressed: 1, light: 1, manual: 1 };
    if (!noTakeover[d.status]) {
      h += '<button type="button" class="btn' + (d.status === 'no_safe_plan' ? ' btn--primary' : ' btn--ghost') +
        '" data-act="takeover" data-focus-key="detail-act-takeover"' +
        disabledAttrs(schemaBad, '转人工处置', schemaTip) + '>' +
        ui.icon('hand', 14) + '<span>转人工处置</span></button>';
    }
    return h;
  }

  function revokeText() {
    var plan = current.plan;
    if (plan && plan.blockReason) {
      return plan.blockReason.message + '：' + (plan.blockReason.detail || '');
    }
    return '当前状态不可撤销下发';
  }

  function blockText() {
    if (current.plan && current.plan.blockReason) {
      return current.plan.blockReason.message + '：' + (current.plan.blockReason.detail || '');
    }
    if (current.planErr) { return current.planErr.title + '：' + (current.planErr.detail || ''); }
    return '当前状态不可登记下发';
  }

  function bindActions(root) {
    page.bindOnce(root, 'act', 'click', '[data-act]', function (ev, node) {
      if (node.disabled) { return; }
      var act = node.getAttribute('data-act');
      var id = current.eventId;
      var reload = function () { loadDetail(id, { silent: true }); };
      if (act === 'ack') { page.ackFlow(id, reload); }
      else if (act === 'revoke') { page.revokeFlow(id, reload); }
      else if (act === 'takeover') { page.takeoverFlow(id, reload); }
      else if (act === 'dispatch') { openDispatch(); }
    });
  }

  function openDispatch() {
    var d = current.detail;
    var fin = d.final;
    if (!fin || !fin.decision || !fin.decision.controlPlan) {
      ui.toast('该事件没有可下发的方案', 'warn', { detail: blockText() });
      return;
    }
    page.dispatchFlow({
      eventId: current.eventId,
      planId: fin.decision.controlPlan.planId,
      actions: fin.decision.controlPlan.actions || [],
      onDone: function () { loadDetail(current.eventId, { silent: true }); }
    });
  }

  /* ---------- 主体 ---------- */
  function renderDetail() {
    var d = current.detail;
    renderHead();

    var h = '';

    /* 数据异常 / 阻塞：整块置顶 */
    if (!d.schemaOk) {
      h += '<div class="mb-4">' + ui.dangerBlock(
        '事件数据异常，操作已禁用',
        [d.errorDetail || '该事件的文件未通过前端 schema 白名单校验。'],
        '') + '</div>';
    }
    if (d.blockedReason) {
      h += '<div class="mb-4">' + ui.callout({
        level: 'warn',
        title: '流水线阻塞：' + d.blockedReason.message,
        text: (d.blockedReason.detail ? d.blockedReason.detail + ' ' : '') + (d.blockedReason.advice || '')
      }) + '</div>';
    }

    /* 数据异常：详情降级为只读 JSON 查看器，不再渲染排名 / 方案 / 梯度（D.3 验收点） */
    if (!d.schemaOk) {
      h += '<div class="page__section"><h2 class="page__section-title">' + ui.icon('file', 16) +
        '<span>原始文件（只读）</span></h2>' +
        (d.raw
          ? ui.jsonViewer(d.raw, { label: '该事件各阶段原始文件', maxChars: 200000 })
          : ui.emptyState({ title: '没有可展示的原文', desc: '详情接口未返回原始文件内容。' })) +
        '</div>';
      detailRegion.innerHTML = h;
      renderSide();
      return;
    }

    /* 概要指标 */
    h += '<div class="mb-4">' + ui.metricGrid([
      { label: '发生时间', value: d.occurredAt || F.DASH, hint: F.ago(d.occurredAt) },
      { label: '球机 / 桩号', value: d.camera ? d.camera.stake : F.DASH, hint: d.camera ? d.camera.cameraId : '' },
      { label: '行车方向', value: d.camera ? d.camera.travelDirection : F.DASH, hint: d.camera ? d.camera.carriageway : '' },
      { label: '拥堵等级', value: d.scene ? F.text('congestionLevel', d.scene.congestionLevel) : F.DASH,
        tone: d.scene && d.scene.congestionLevel === 'heavy' ? 'danger' : (d.scene && d.scene.congestionLevel === 'medium' ? 'warn' : ''),
        hint: d.scene ? '置信度 ' + F.text('confidence', d.scene.confidence) : '' },
      { label: '事件类型', value: d.scene ? F.text('incidentType', d.scene.incidentType) : F.DASH,
        hint: d.scene ? '严重程度 ' + F.text('severity', d.scene.severity) : '' },
      { label: '候选方案', value: String((d.candidates || []).length), unit: '个',
        hint: d.final && d.final.selectedCandidateId ? '已选 ' + d.final.selectedCandidateId : '尚未选优' },
      { label: '综合得分', value: d.final && d.final.selectedScores
          ? F.combinedScore(d.final.selectedScores.combinedScore) : F.DASH,
        hint: d.final && d.final.selectedScores
          ? '仿真 ' + F.fixed(d.final.selectedScores.simulationScore, 4) : '' },
      { label: '操作记录', value: String((d.operations || []).length), unit: '条' }
    ], 'metric-grid--4') + '</div>';

    /* 六阶段时间轴（主骨架） */
    h += '<div class="page__section"><h2 class="page__section-title">' + ui.icon('activity', 16) +
      '<span>六阶段流水线</span></h2>' +
      '<div id="stage-stepper">' + ui.stageStepper(d.stages, activeStage) + '</div></div>';

    h += '<div class="grid mt-4">' +
      '<div class="grid__cell grid__cell--2\/3"><div id="stage-panel"></div></div>' +
      '<div class="grid__cell grid__cell--1\/3"><div class="stack" id="detail-side"></div></div>' +
      '</div>';

    detailRegion.innerHTML = h;

    /* 步骤条全部可聚焦 + 左右方向键切换 */
    var btns = D.$$('#stage-stepper [data-stage-key]');
    for (var i = 0; i < btns.length; i++) { btns[i].setAttribute('tabindex', '0'); }
    page.bindOnce(detailRegion, 'stage', 'click', '[data-stage-key]', function (ev, node) {
      setStage(node.getAttribute('data-stage-key'));
    });
    page.bindOnce(detailRegion, 'stagekey', 'keydown', '[data-stage-key]', function (ev, node) {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') { return; }
      ev.preventDefault();
      var all = D.$$('#stage-stepper [data-stage-key]');
      var idx = all.indexOf(node);
      var next = ev.key === 'ArrowRight' ? idx + 1 : idx - 1;
      if (next < 0 || next >= all.length) { return; }
      all[next].focus();
      setStage(all[next].getAttribute('data-stage-key'));
    });

    renderStagePanel();
    renderSide();
    ui.bindCollapse(detailRegion);
    ui.bindImageZoom(detailRegion);
  }

  function setStage(key) {
    if (!key || key === activeStage) { return; }
    activeStage = key;
    var btns = D.$$('#stage-stepper [data-stage-key]');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-stage-key') === key;
      btns[i].classList.toggle('is-active', on);
      btns[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    renderStagePanel();
    ui.bindCollapse(detailRegion);
    ui.bindImageZoom(detailRegion);
  }

  function stageOf(key) {
    var list = current.detail.stages;
    for (var i = 0; i < list.length; i++) { if (list[i].key === key) { return list[i]; } }
    return null;
  }

  function stageHead(key) {
    var s = stageOf(key);
    if (!s) { return ''; }
    var h = '<div class="stage-head">' +
      '<h3 class="stage-head__title">' + esc(s.name) + '</h3>' +
      ui.badge(s.state, {
        group: 'stageState', text: F.text('stageState', s.state),
        tone: F.tone(s.state === 'running' ? 'running_stage' : s.state)
      }) +
      '<span class="stage-head__time">' +
      (s.startedAt ? '开始 ' + esc(s.startedAt) : '') +
      (s.finishedAt ? ' · 结束 ' + esc(s.finishedAt) : '') +
      (F.duration(s.startedAt, s.finishedAt) !== F.DASH ? ' · 耗时 ' + esc(F.duration(s.startedAt, s.finishedAt)) : '') +
      '</span></div>';
    if (s.detail) { h += '<div class="stage-head__detail">' + esc(s.detail) + '</div>'; }
    if (s.blockers && s.blockers.length) {
      /* blockers 是 {code,message,detail} 对象数组，直接 join 会渲染成 [object Object]（验收 P1-3） */
      var texts = s.blockers.map(function (b) {
        if (b && typeof b === 'object') { return b.message || String(b.code || ''); }
        return String(b);
      });
      h += '<div class="stage-head__blockers">' + ui.icon('alert', 14) + '<span>' +
        esc(texts.join('；')) + '</span></div>';
    }
    return h;
  }

  /* ---------- 阶段面板 ---------- */
  function renderStagePanel() {
    var host = document.getElementById('stage-panel');
    if (!host) { return; }
    var body = '';
    if (activeStage === 'screenshot') { body = panelScreenshot(); }
    else if (activeStage === 'yolo') { body = panelYolo(); }
    else if (activeStage === 'analysis') { body = panelAnalysis(); }
    else if (activeStage === 'validation') { body = panelValidation(); }
    else if (activeStage === 'revision') { body = panelRevision(); }
    else { body = panelFinal(); }
    host.innerHTML = ui.card({
      className: 'stage-card',
      title: '阶段 ' + (TRIP.derive.STAGE_KEYS.indexOf(activeStage) + 1) + ' / 6',
      subtitle: F.text('stageKey', activeStage),
      bodyHtml: stageHead(activeStage) + linkInfoHtml() + body
    });
  }

  /* 抑制事件：抑制原因 + 「关联到前一事件」链接（D.3 验收点） */
  function linkInfoHtml() {
    var li = current && current.detail ? current.detail.linkInfo : null;
    if (!li) { return ''; }
    var h = '<div class="mb-4">' + ui.callout({
      level: 'warn',
      title: '事件关联抑制',
      text: li.reason || '该事件被判定为重复事件，未生成候选方案。'
    });
    h += li.previousEventId
      ? '<div class="mt-2">' + page.linkButton(
          'events.html?eventId=' + encodeURIComponent(li.previousEventId),
          '关联到前一事件 ' + li.previousEventId) + '</div>'
      : '<div class="mt-2 muted">未找到可关联的前一事件。</div>';
    return h + '</div>';
  }

  /* ① 原始截图：按 R1 取图规则推导出的图片链 */
  function panelScreenshot() {
    if (current.imagesErr) {
      return ui.errorState(current.imagesErr, { onRetry: function () { loadDetail(current.eventId); } });
    }
    var items = (current.images && current.images.items) || [];
    if (!items.length) {
      return ui.emptyState({ title: '没有可展示的截图', desc: '该事件没有合并观测文件，无法按取图规则推导出图片。' });
    }
    var roles = ['upstream', 'incident', 'downstream'];
    var h = '';
    for (var r = 0; r < roles.length; r++) {
      var role = roles[r];
      var mine = items.filter(function (it) { return it.role === role; });
      if (!mine.length) { continue; }
      h += '<div class="img-role"><div class="img-role__head">' +
        ui.badge(role, { group: 'role', tone: role === 'incident' ? 'accent' : 'neutral' }) +
        '<span class="img-role__meta">' + esc(mine[0].cameraFolder || '') + '</span></div>' +
        '<div class="img-grid">';
      for (var i = 0; i < mine.length; i++) {
        var it = mine[i];
        h += ui.imageFigure({
          available: it.available,
          src: it.url,
          alt: F.text('role', it.role) + (it.kind === 'annotated' ? ' YOLO 标注图' : ' 原始截图') + ' ' + it.fileName,
          caption: (it.kind === 'annotated' ? '标注图 · ' : '原图 · ') + it.fileName +
                   (it.capturedAt ? ' · ' + it.capturedAt : ''),
          unavailableReason: it.unavailableReason,
          width: it.width, height: it.height
        });
      }
      h += '</div></div>';
    }
    return h;
  }

  /* ② YOLO 识别：三球机帧指标 */
  function panelYolo() {
    var t = current.detail.traffic;
    if (!t) {
      return ui.emptyState({ title: '没有 YOLO 观测数据', desc: '该事件没有合并观测文件或 traffic_context。' });
    }
    var h = '';
    h += ui.metricGrid([
      { label: '采集跨度', value: t.captureSpanS === null ? F.DASH : String(t.captureSpanS), unit: '秒' },
      { label: '事件点帧数', value: String(t.frameCount), unit: '帧' },
      { label: '生成时间', value: t.generatedAt || F.DASH },
      { label: '预测流量', value: t.flowPrediction && t.flowPrediction.flowVehPerHourPerDirection !== null &&
          t.flowPrediction.flowVehPerHourPerDirection !== undefined
          ? F.num(t.flowPrediction.flowVehPerHourPerDirection, 1) : F.DASH, unit: 'veh/h/方向',
        hint: t.flowPrediction ? F.text('flowStatus', t.flowPrediction.status) : '' }
    ], 'metric-grid--4');

    var spatial = t.spatial || [];
    var rows = [];
    for (var i = 0; i < spatial.length; i++) {
      var s = spatial[i];
      rows.push({
        cells: [
          ui.badge(s.role, { group: 'role', tone: s.role === 'incident' ? 'accent' : 'neutral' }),
          page.cellPrimary(s.camera ? s.camera.stake : F.DASH, s.camera ? s.camera.cameraId : ''),
          '<span class="table__num">' + s.frameCount + '</span>',
          '<span class="table__num">' + F.num(s.firstFrameVehicleCount, 0) + '</span>',
          '<span class="table__num">' + (s.aggregate ? F.num(s.aggregate.meanVehicleCount, 2) : F.DASH) + '</span>',
          '<span class="table__num">' + (s.aggregate ? F.percent(s.aggregate.stationaryRatio, 1) : F.DASH) + '</span>',
          s.flowEstimate && s.flowEstimate.flowVehPerHourPerDirection !== null &&
          s.flowEstimate.flowVehPerHourPerDirection !== undefined
            ? '<span class="table__num">' + F.num(s.flowEstimate.flowVehPerHourPerDirection, 1) + '</span>'
            : ui.badge(s.flowStatus || 'unknown', { group: 'flowStatus', tone: s.flowStatus === 'estimated' ? 'ok' : 'neutral' })
        ]
      });
    }
    h += '<h4 class="sub-title">三球机聚合</h4>' + ui.table({
      head: [
        { label: '角色' }, { label: '球机 / 桩号' }, { label: '帧数', align: 'right' },
        { label: '首帧车辆', align: 'right' }, { label: '平均车辆', align: 'right' },
        { label: '静止占比', align: 'right' }, { label: '流量', align: 'right' }
      ],
      rows: rows,
      empty: '没有三球机分组数据'
    });

    /* 事件点逐帧 */
    var frames = t.frameMetrics || [];
    var fRows = [];
    for (var f = 0; f < frames.length; f++) {
      var fm = frames[f];
      fRows.push({
        cells: [
          '<span class="table__num">' + (f + 1) + '</span>',
          esc(fm.capturedAt || F.DASH),
          '<span class="table__num">' + F.num(fm.vehicleCount, 0) + '</span>',
          '<span class="table__num">' + F.percent(fm.boxOccupancy, 2) + '</span>',
          '<span class="table__num">' + (fm.detectionCount ? fm.detectionCount : F.DASH) + '</span>',
          esc(classText(fm.classCounts))
        ]
      });
    }
    h += '<h4 class="sub-title">事件点逐帧指标（' + frames.length + ' 帧）</h4>' + ui.table({
      head: [
        { label: '帧', align: 'right' }, { label: '采集时间' }, { label: '车辆数', align: 'right' },
        { label: '框占有率', align: 'right' }, { label: '检测框', align: 'right' }, { label: '车型分布' }
      ],
      rows: fRows,
      empty: '没有逐帧数据'
    });
    h += '<div class="muted mt-2">「检测框」列：模拟数据只在每个 role 的最后一帧保留完整检测框，' +
      '其余帧显示「—」（车辆数来自同帧的 vehicle_count）；真实链路每帧都带 detections。</div>';
    return h;
  }

  function classText(counts) {
    if (!counts) { return F.DASH; }
    var parts = [];
    for (var k in counts) {
      if (Object.prototype.hasOwnProperty.call(counts, k) && counts[k]) { parts.push(k + '×' + counts[k]); }
    }
    return parts.length ? parts.join('  ') : F.DASH;
  }

  /* ③ 研判与候选 */
  function panelAnalysis() {
    var d = current.detail;
    var h = '';
    if (d.scene) {
      h += '<h4 class="sub-title">场景研判</h4>' + ui.kvList([
        { label: '是否有事件', value: d.scene.hasIncident ? '是' : '否' },
        { label: '事件类型', value: F.text('incidentType', d.scene.incidentType) },
        { label: '拥堵等级', html: ui.badge(d.scene.congestionLevel, { group: 'congestionLevel' }) },
        { label: '置信度', value: F.text('confidence', d.scene.confidence) },
        { label: '影响车道', value: d.scene.affectedLanes.length ? d.scene.affectedLanes.join('、') : F.DASH },
        { label: '阻断程度', value: d.scene.blockingDegree + '（阻断 ' + d.scene.blockedLaneCount + ' 条）' },
        { label: '判读依据', value: d.scene.evidence || F.DASH },
        { label: '附加风险', value: d.scene.additionalRisks || F.DASH },
        { label: '人工建议', value: d.scene.humanRecommendations || F.DASH }
      ]);
    } else {
      h += ui.emptyState({ title: '没有场景研判', desc: '该事件没有可读的研判结论。' });
    }

    var cands = (d.candidates || []).filter(function (c) { return c.round === 'initial'; });
    h += '<h4 class="sub-title">首轮候选（' + cands.length + ' 个）</h4>';
    h += cands.length ? candidateCards(cands, d.ranking) : ui.emptyState({
      title: '没有候选方案',
      desc: '该事件未生成 ToT 候选（轻度事件按设计不产出候选文件）。'
    });
    return h;
  }

  function candidateCards(cands, ranking) {
    var rankMap = {};
    for (var i = 0; i < (ranking || []).length; i++) { rankMap[ranking[i].candidateId] = ranking[i]; }
    var h = '';
    for (var c = 0; c < cands.length; c++) {
      var cd = cands[c];
      var rk = rankMap[cd.candidateId];
      var body = ui.kvList([
        { label: '策略', value: F.text('strategy', cd.strategy) },
        { label: '方案编号', value: cd.planId || F.DASH, mono: true },
        { label: '控制周期', value: cd.controlIntervalS === null ? F.DASH : cd.controlIntervalS + ' 秒' },
        { label: '限速区间', value: (cd.actions || []).length + ' 段' }
      ]);
      body += actionsTable(cd.actions);
      if (cd.semanticEvaluation) {
        body += '<div class="mt-3">' + ui.scoreMeter('语义得分', cd.semanticEvaluation.score,
          { text: F.fixed(cd.semanticEvaluation.score, 4) }) + '</div>';
      }
      if (rk) {
        body += '<div class="mt-3">' + ui.scoreMeter('仿真得分', rk.simulationScore, {
          text: F.fixed(rk.simulationScore, 4),
          hint: '分档 ' + F.text('verdict', rk.verdict) + ' · 综合 ' + F.combinedScore(rk.combinedScore, rk.verdict)
        }) + '</div>';
      }
      if (cd.reasoning) { body += '<div class="mt-3 muted">' + esc(cd.reasoning) + '</div>'; }

      h += ui.collapse({
        id: 'cand-' + cd.candidateId,
        no: c + 1,
        title: cd.candidateId + ' · ' + F.text('strategy', cd.strategy),
        state: rk ? rk.verdict : 'pending',
        badgeText: rk ? F.text('verdict', rk.verdict) : '未验证',
        meta: (cd.actions || []).length + ' 段限速',
        open: c === 0,
        bodyHtml: body
      });
    }
    return h;
  }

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

  /* ④ SUMO 验证 */
  function panelValidation() {
    if (current.validationErr) {
      return ui.errorState(current.validationErr, { onRetry: function () { loadDetail(current.eventId); } });
    }
    var v = current.validation;
    if (!v) { return ui.emptyState({ title: '没有验证结果' }); }

    var sc = v.scoringConfig || {};
    var h = ui.callout({
      level: 'info',
      title: '评分口径',
      text: '综合得分 = 语义 ' + sc.semanticWeight + ' + 仿真 ' + sc.simulationWeight + ' + 稳定 ' + sc.stabilityWeight +
            '；分档：通过 ≥ ' + sc.passScore + '，待修订 ≥ ' + sc.reviseScore + '，低于则拒绝。' +
            '非「通过」档的综合得分恒为 0，界面显示「—」。'
    });

    h += '<h4 class="sub-title">首轮验证（' + (v.initial || []).length + ' 个候选）</h4>';
    h += (v.initial || []).length ? validationBlocks(v.initial) : ui.emptyState({ title: '没有首轮验证结果' });

    h += '<h4 class="sub-title">修订轮验证（' + (v.revised || []).length + ' 个候选）</h4>';
    h += (v.revised || []).length ? validationBlocks(v.revised)
      : '<div class="muted">该事件没有修订轮结果。' + esc(v.note || '') + '</div>';
    return h;
  }

  function validationBlocks(list) {
    var h = '';
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      var body = ui.kvList([
        { label: '分档', html: ui.badge(r.verdict, { group: 'verdict' }) },
        { label: '语义得分', value: F.fixed(r.semanticScore, 4), mono: true },
        { label: '仿真得分', value: F.fixed(r.simulationScore, 4), mono: true },
        { label: '综合得分', value: F.combinedScore(r.combinedScore, r.verdict), mono: true }
      ]);
      if (r.feedback && r.feedback.length) {
        body += '<div class="mt-3"><div class="field__label">反馈</div><ul class="bullet-list">' +
          r.feedback.map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('') + '</ul></div>';
      }
      var scs = r.scenarioResults || [];
      for (var s = 0; s < scs.length; s++) {
        var sc = scs[s];
        body += '<div class="scenario">' +
          '<div class="scenario__head"><strong>场景 ' + (s + 1) + '</strong>' +
          '<span class="mono">' + esc(sc.profile.profileId || F.DASH) + '</span>' +
          ui.badge(sc.verdict, { group: 'verdict' }) +
          '<span class="muted">权重 ' + F.num(sc.profile.weight, 2) +
          ' · 流量 ' + F.num(sc.profile.flowVehPerHourPerDirection, 0) + ' veh/h/方向</span></div>' +
          '<div class="scenario__bars">' +
          ui.relativeBar('时间损失', sc.relativeComponents.timeLoss) +
          ui.relativeBar('排队增长', sc.relativeComponents.queueGrowth) +
          ui.relativeBar('通过量', sc.relativeComponents.throughput) +
          ui.relativeBar('占有率', sc.relativeComponents.occupancy) +
          ui.relativeBar('停车车辆', sc.relativeComponents.halting) +
          '</div>' +
          metricsTable(sc.metrics, sc.baselineMetrics) +
          (sc.reasons && sc.reasons.length
            ? '<ul class="bullet-list">' + sc.reasons.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'
            : '') +
          '</div>';
      }
      h += ui.collapse({
        id: 'val-' + r.round + '-' + r.candidateId,
        no: i + 1,
        title: r.candidateId,
        state: r.verdict,
        badgeText: F.text('verdict', r.verdict),
        meta: '综合 ' + F.combinedScore(r.combinedScore, r.verdict),
        open: i === 0,
        bodyHtml: body
      });
    }
    return h;
  }

  /*
   * 候选 vs 基准 15 项指标双列对照（设计文档第二期验收标准第 6 条）。
   * 数据来自 derive 的 metrics / baselineMetrics，页面只渲染。
   */
  function metricsTable(metrics, baseline) {
    var meta = TRIP.derive.METRIC_META || {};
    var rows = [];
    for (var k in meta) {
      if (!Object.prototype.hasOwnProperty.call(meta, k)) { continue; }
      var m = meta[k];
      rows.push({
        cells: [
          esc(m.label) + (m.unit ? ' <span class="muted">（' + esc(m.unit) + '）</span>' : ''),
          '<span class="table__num">' + esc(F.num(metrics ? metrics[k] : null, m.digits)) + '</span>',
          '<span class="table__num">' + esc(F.num(baseline ? baseline[k] : null, m.digits)) + '</span>'
        ]
      });
    }
    return '<h5 class="sub-title">候选 vs 基准（' + rows.length + ' 项指标）</h5>' + ui.table({
      head: [{ label: '指标' }, { label: '候选', align: 'right' }, { label: '基准', align: 'right' }],
      rows: rows,
      empty: '没有指标数据'
    });
  }

  /* ⑤ 大模型修订 */
  function panelRevision() {
    var d = current.detail;
    var reqs = d.revisionRequests || [];
    var revised = (d.candidates || []).filter(function (c) { return c.round === 'revised'; });

    var h = '';
    if (reqs.length) {
      h += '<h4 class="sub-title">修订请求（' + reqs.length + ' 条）</h4>' + ui.table({
        head: [{ label: '候选' }, { label: '仿真得分', align: 'right' }, { label: '请求原因' }, { label: '反馈' }],
        rows: reqs.map(function (r) {
          return {
            cells: [
              '<span class="mono">' + esc(r.candidateId || F.DASH) + '</span>',
              '<span class="table__num">' + F.fixed(r.simulationScore, 4) + '</span>',
              esc(r.requestReasonText || F.DASH),
              esc((r.feedback || []).join('；') || F.DASH)
            ]
          };
        }),
        empty: '没有修订请求'
      });
    } else {
      h += ui.emptyState({ title: '没有修订请求', desc: '首轮验证未触发大模型修订。' });
    }

    h += '<h4 class="sub-title">修订后候选（' + revised.length + ' 个）</h4>';
    h += revised.length ? candidateCards(revised, d.ranking)
      : '<div class="muted">该事件没有修订轮候选。</div>';
    return h;
  }

  /* ⑥ 最终方案 */
  function panelFinal() {
    var d = current.detail;
    var fin = d.final;
    var h = '';

    /* 排名 */
    h += '<h4 class="sub-title">候选排名（' + (d.ranking || []).length + ' 个）</h4>' + ui.table({
      head: [
        { label: '名次', align: 'right', width: '56px' }, { label: '候选' }, { label: '分档' },
        { label: '语义', align: 'right' }, { label: '仿真', align: 'right' }, { label: '综合', align: 'right' },
        { label: '是否选中' }
      ],
      rows: (d.ranking || []).map(function (r, i) {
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

    if (!fin) {
      h += '<div class="mt-4">' + ui.emptyState({
        title: '尚未形成最终方案',
        desc: '六阶段流水线还没有走到最后一步。'
      }) + '</div>';
      return h;
    }

    if (fin.status === 'no_safe_plan') {
      h += '<div class="mt-4">' + ui.dangerBlock('未找到安全方案', [
        '三个候选方案全部被 SUMO 验证拒绝。',
        '按业务规则禁止登记下发，请转为人工处置。'
      ], '') + '</div>';
      return h;
    }

    var plan = fin.decision ? fin.decision.controlPlan : null;
    if (!plan) {
      h += '<div class="mt-4">' + ui.emptyState({ title: '最终文件缺少控制方案' }) + '</div>';
      return h;
    }

    h += '<h4 class="sub-title">选定方案</h4>' + ui.kvList([
      { label: '方案编号', value: plan.planId || F.DASH, mono: true },
      { label: '选中候选', value: fin.selectedCandidateId || F.DASH, mono: true },
      { label: '控制周期', value: plan.controlIntervalS === null ? F.DASH : plan.controlIntervalS + ' 秒' },
      { label: '上游范围', value: fin.upstreamRange ? fin.upstreamRange.fromStake + ' → ' + fin.upstreamRange.toStake : F.DASH, mono: true },
      { label: '生成时间', value: fin.generatedAt || F.DASH },
      { label: '决策理由', value: plan.reasoning || F.DASH }
    ]);

    h += '<h4 class="sub-title">限速区间（' + (plan.actions || []).length + ' 段）</h4>' + actionsTable(plan.actions);

    if (fin.gradient) {
      h += '<h4 class="sub-title">限速梯度</h4>' + ui.speedGradient(fin.gradient);
    }
    return h;
  }

  /* ---------- 侧栏 ---------- */
  function renderSide() {
    var host = document.getElementById('detail-side');
    if (!host) { return; }
    var d = current.detail;
    var h = '';

    /* 处置操作 */
    h += ui.card({
      title: '处置操作',
      subtitle: '操作会写入审计台账',
      bodyHtml: '<div class="stack stack--tight">' + actionButtonsHtml() + '</div>' +
        (current.plan && !current.plan.canDispatch && current.plan.blockReason
          ? '<div class="mt-3">' + ui.callout({
              level: current.plan.blockReason.code === 4003 ? 'danger' : 'warn',
              title: current.plan.blockReason.message,
              text: current.plan.blockReason.detail || ''
            }) + '</div>'
          : '')
    });

    /* 文件清单 */
    var files = d.files || [];
    h += ui.card({
      title: '阶段文件',
      subtitle: files.length + ' 个文件',
      bodyHtml: files.length ? '<ul class="file-list">' + files.map(function (f) {
        return '<li class="file-list__item' + (f.corrupted ? ' is-bad' : '') + '">' +
          '<div class="file-list__name mono">' + esc(f.name) + '</div>' +
          '<div class="file-list__meta">' + esc(f.schemaVersion || F.DASH) + ' · ' + esc(f.generatedAt || F.DASH) +
          (f.corrupted ? ' · <span class="text-danger">已损坏</span>' : '') + '</div>' +
          '<button type="button" class="btn btn--sm btn--ghost mt-2" data-raw="' + esc(f.role) + '">' +
          ui.icon('eye', 12) + '<span>查看原文</span></button></li>';
      }).join('') + '</ul>' : ui.emptyState({ title: '没有阶段文件' })
    });

    /* 操作记录 */
    var ops = (d.operations || []).slice().sort(function (a, b) {
      return a.operatedAt < b.operatedAt ? 1 : -1;
    });
    h += ui.card({
      title: '操作记录',
      subtitle: ops.length + ' 条',
      bodyHtml: ops.length ? '<ul class="op-list">' + ops.map(function (op) {
        return '<li class="op-list__item">' +
          '<div class="op-list__head">' + ui.badge(op.action, { group: 'action' }) +
          '<span class="op-list__time">' + esc(op.operatedAt) + '</span></div>' +
          '<div class="op-list__meta">' + esc(op.operator || F.DASH) + ' · ' + esc(op.operationId) + '</div>' +
          (op.remark ? '<div class="op-list__remark">' + esc(op.remark) + '</div>' : '') +
          '</li>';
      }).join('') + '</ul>' : ui.emptyState({ title: '暂无操作记录' })
    });

    host.innerHTML = h;
    bindActions(host);

    page.bindOnce(host, 'raw', 'click', '[data-raw]', function (ev, node) {
      showRaw(node.getAttribute('data-raw'), node);
    });
  }

  var RAW_METHOD = {
    group_observation: 'observation',
    congestion_analysis: 'analysis',
    event_link: 'link'
  };

  function showRaw(role, btn) {
    var method = RAW_METHOD[role];
    if (!method) {
      ui.toast('该文件不提供原文接口', 'info', { detail: role + ' 没有对应的原文查询接口。' });
      return;
    }
    btn.disabled = true;
    api.events[method](current.eventId, {}).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        ui.toast(res.title || res.message, res.level === 'danger' ? 'danger' : 'warn',
                 { detail: res.detail, traceId: res.traceId });
        return;
      }
      ui.modal({
        title: '原文 · ' + role,
        size: 'lg',
        bodyHtml: ui.jsonViewer(res.data, { label: role + '（只读）', maxChars: 200000 }),
        actions: [{ label: '关闭', kind: 'ghost' }]
      });
    });
  }

  /* ================= 启动 ================= */
  /* ================= 流水线视图：识别 / 分析 / 仿真（规格 3.1） ================= */

  var pipelinePages = {};

  function showPipelineView(name) {
    var keys = ['recognition', 'analysis', 'validation'];
    listPage.setAttribute('hidden', 'hidden');
    detailPage.setAttribute('hidden', 'hidden');
    if (detailTimer) { clearInterval(detailTimer); detailTimer = null; }
    for (var i = 0; i < keys.length; i++) {
      var node = pipelinePages[keys[i]];
      if (!node) { continue; }
      if (keys[i] === name) { node.removeAttribute('hidden'); }
      else { node.setAttribute('hidden', 'hidden'); }
    }
    ui.fadeIn(pipelinePages[name]);
    if (name === 'recognition') { loadRecognition(); }
    else if (name === 'analysis') { loadAnalysisView(); }
    else if (name === 'validation') { loadValidationView(); }
  }

  function flowStatusBadge(status) {
    if (status === 'estimated') { return ui.badge('online', { text: '已标定估计', tone: 'ok', icon: 'check' }); }
    return ui.badge('unknown', { text: '流量未知', tone: 'warn', icon: 'info' });
  }

  var recView = {
    items: [],
    stats: {},
    total: 0,
    filter: 'all',
    q: '',
    page: 1,
    pageSize: 10
  };

  function recMatches(it) {
    if (recView.filter === 'grouped' && !it.grouped) { return false; }
    if (recView.filter === 'ungrouped' && it.grouped) { return false; }
    if (recView.filter === 'unknown' && it.flowStatus !== 'unknown') { return false; }
    if (recView.q) {
      var kw = recView.q.toLowerCase();
      var hay = [it.cameraFolder, it.cameraId, it.observationId, it.flowReason, it.outcomeReason, it.generatedAt].join(' ').toLowerCase();
      if (hay.indexOf(kw) === -1) { return false; }
    }
    return true;
  }

  function renderRecognitionList() {
    var listRegion2 = document.getElementById('rec-list');
    if (!listRegion2) { return; }
    var all = recView.items || [];
    var st = recView.stats || {};
    var filtered = [];
    for (var i = 0; i < all.length; i++) {
      if (recMatches(all[i])) { filtered.push(all[i]); }
    }
    var totalPages = Math.max(1, Math.ceil(filtered.length / recView.pageSize));
    if (recView.page > totalPages) { recView.page = totalPages; }
    var startIdx = (recView.page - 1) * recView.pageSize;
    var slice = filtered.slice(startIdx, startIdx + recView.pageSize);

    var pillDefs = [
      { key: 'all', label: '全部', n: recView.total || all.length, cls: '' },
      { key: 'grouped', label: '已聚合', n: st.grouped || 0, cls: '' },
      { key: 'ungrouped', label: '未聚合', n: st.ungrouped || 0, cls: (st.ungrouped ? ' is-warn' : '') },
      { key: 'unknown', label: '流量未知', n: st.flowUnknown || 0, cls: (st.flowUnknown ? ' is-warn' : '') }
    ];
    var pillsHtml = '';
    for (var k = 0; k < pillDefs.length; k++) {
      var pd = pillDefs[k];
      pillsHtml += '<button type="button" class="cap-pill' + pd.cls + (recView.filter === pd.key ? ' is-active' : '') +
        '" data-rec-filter="' + pd.key + '">' + esc(pd.label) + '<span class="cap-pill__n">' + pd.n + '</span></button>';
    }

    var toolbar = '<div class="cap-toolbar">' +
      '<div class="cap-pills" role="group" aria-label="按观测状态筛选">' + pillsHtml + '</div>' +
      '<div class="cap-filters">' +
        '<div class="cap-search-wrap">' +
          '<span class="cap-search-wrap__ico" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/></svg></span>' +
          '<input type="search" class="cap-search" id="rec-filter-q" value="' + esc(recView.q) + '" placeholder="搜索通道 / 球机 / 阻断原因" maxlength="48">' +
        '</div>' +
      '</div>' +
    '</div>';

    var bodyHtml = '';
    if (!slice.length) {
      bodyHtml = '<div style="padding:28px 16px;">' + ui.emptyState({ title: '没有符合条件的识别观测' }) + '</div>';
    } else {
      var rows = '';
      for (var j = 0; j < slice.length; j++) {
        var it = slice[j];
        var barCls = it.flowStatus === 'unknown' || !it.grouped ? 'cap-row--stale' : 'cap-row--running';
        var reason = it.flowReason || it.outcomeReason || F.DASH;
        rows += '<tr class="is-clickable ' + barCls + '" data-obs-id="' + esc(it.observationId) + '" tabindex="0" aria-label="查看观测 ' + esc(it.observationId) + '">' +
          '<td>' +
            '<div class="cap-row__main">' +
              '<span class="cap-row__bar" aria-hidden="true"></span>' +
              '<div class="cap-row__name">' + esc(it.cameraFolder || F.DASH) + '</div>' +
              '<div class="cap-row__id mono">' + esc(it.cameraId || '') + '</div>' +
            '</div>' +
          '</td>' +
          '<td>' +
            '<div class="cap-row__ch">' + esc(it.generatedAt || F.DASH) + '</div>' +
            '<div class="cap-row__sub">' + (it.grouped ? (it.spatialCount ? it.spatialCount + ' 台球机合并' : '多球机合并') : '单球机（未聚合）') + '</div>' +
          '</td>' +
          '<td><span class="cap-row__count">' + esc(String(it.frameCount === null || it.frameCount === undefined ? 0 : it.frameCount)) + '</span><span class="cap-row__unit">帧</span></td>' +
          '<td>' + flowStatusBadge(it.flowStatus) + '</td>' +
          '<td><div class="cap-row__sub" style="max-width:300px;" title="' + esc(reason) + '">' + esc(reason) + '</div></td>' +
          '<td class="is-right"><button type="button" class="btn btn--sm btn--ghost" data-obs-open="' + esc(it.observationId) + '">详情</button></td>' +
        '</tr>';
      }
      bodyHtml = '<div class="cap-table-wrap"><table class="cap-table">' +
        '<thead><tr>' +
          '<th>通道 / 球机</th>' +
          '<th>生成时间与聚合</th>' +
          '<th>帧数</th>' +
          '<th>流量质量</th>' +
          '<th>等待 / 阻断原因</th>' +
          '<th class="is-right">操作</th>' +
        '</tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table></div>';
    }

    var fromN = filtered.length ? (startIdx + 1) : 0;
    var toN = startIdx + slice.length;
    var pager = '<div class="cap-pager">' +
      '<span>显示 ' + fromN + '–' + toN + ' / 共 ' + filtered.length + ' 条（总计 ' + all.length + ' 条）</span>' +
      '<div class="cap-pager__ctrl">' +
        '<select class="select" id="rec-page-size" aria-label="每页条数">' +
          '<option value="10"' + (recView.pageSize === 10 ? ' selected' : '') + '>10 条/页</option>' +
          '<option value="20"' + (recView.pageSize === 20 ? ' selected' : '') + '>20 条/页</option>' +
          '<option value="50"' + (recView.pageSize === 50 ? ' selected' : '') + '>50 条/页</option>' +
        '</select>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-rec-page="prev"' + (recView.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<span>' + recView.page + ' / ' + totalPages + '</span>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-rec-page="next"' + (recView.page >= totalPages ? ' disabled' : '') + '>下一页</button>' +
      '</div>' +
    '</div>';

    var activeEl = document.activeElement;
    var restoreSearch = activeEl && activeEl.id === 'rec-filter-q';
    var selPos = restoreSearch ? activeEl.selectionStart : null;

    listRegion2.innerHTML = toolbar + bodyHtml + pager;

    if (restoreSearch) {
      var inp = document.getElementById('rec-filter-q');
      if (inp) {
        inp.focus();
        if (selPos !== null && inp.setSelectionRange) {
          try { inp.setSelectionRange(selPos, selPos); } catch (e) {}
        }
      }
    }
  }

  function bindRecognitionControls() {
    var listRegion2 = document.getElementById('rec-list');
    if (!listRegion2 || listRegion2.getAttribute('data-rec-bound')) { return; }
    listRegion2.setAttribute('data-rec-bound', '1');
    listRegion2.addEventListener('click', function (ev) {
      var t = ev.target;
      var fbtn = t && t.closest ? t.closest('[data-rec-filter]') : null;
      if (fbtn) {
        recView.filter = fbtn.getAttribute('data-rec-filter') || 'all';
        recView.page = 1;
        renderRecognitionList();
        return;
      }
      var pbtn = t && t.closest ? t.closest('[data-rec-page]') : null;
      if (pbtn) {
        var dir = pbtn.getAttribute('data-rec-page');
        if (dir === 'prev' && recView.page > 1) { recView.page--; renderRecognitionList(); }
        else if (dir === 'next') { recView.page++; renderRecognitionList(); }
        return;
      }
      var obtn = t && t.closest ? t.closest('[data-obs-open]') : null;
      if (obtn) {
        ev.stopPropagation();
        loadRecognitionDetail(obtn.getAttribute('data-obs-open'));
      }
    });
    listRegion2.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'rec-filter-q') {
        recView.q = ev.target.value || '';
        recView.page = 1;
        renderRecognitionList();
      }
    });
    listRegion2.addEventListener('change', function (ev) {
      if (ev.target && ev.target.id === 'rec-page-size') {
        recView.pageSize = parseInt(ev.target.value, 10) || 10;
        recView.page = 1;
        renderRecognitionList();
      }
    });
  }

  function loadRecognition() {
    var listRegion2 = document.getElementById('rec-list');
    var capsRegion = document.getElementById('rec-caps');
    if (!listRegion2) { return; }
    bindRecognitionControls();
    ui.renderSkeleton(listRegion2, { table: true, rows: 4, cols: 6 });
    return Promise.all([
      api.pipeline.recognitionList({ page: 1, pageSize: 50 }),
      api.pipeline.capabilities()
    ]).then(function (rs) {
      var l = rs[0], c = rs[1];
      if (c.ok && capsRegion) {
        var types = c.data.types || [];
        var h = '<div class="cap-grid">';
        for (var i = 0; i < types.length; i++) { h += ui.capabilityCard(types[i]); }
        capsRegion.innerHTML = h + '</div>';
      }
      if (!l.ok) { page.present(l, { region: listRegion2, retry: loadRecognition }); return; }
      var data = l.data;
      recView.items = data.items || [];
      recView.stats = data.stats || {};
      recView.total = data.total || recView.items.length;
      recView.page = 1;
      renderRecognitionList();
      var asOf = document.getElementById('rec-asof');
      if (asOf) {
        asOf.textContent = '共 ' + data.total + ' 条 · 已聚合 ' + (data.stats.grouped || 0) +
          ' · 未聚合 ' + (data.stats.ungrouped || 0) + ' · 流量未知 ' + (data.stats.flowUnknown || 0);
      }
      if (cfg.dataSource === 'live' && page.query().eventId) {
        return loadRecognitionDetail(page.query().eventId);
      }
    });
  }

  function loadRecognitionDetail(observationId) {
    var dRef = ui.drawer({
      title: '观测详情',
      subtitle: '球机帧序与流量',
      width: 560,
      bodyHtml: '<div style="padding:16px 0;" class="muted">正在加载观测详情…</div>'
    });
    return api.pipeline.recognitionDetail(observationId).then(function (res) {
      var target = (dRef && dRef.body) || document.getElementById('rec-detail');
      if (!target) { return; }
      if (!res.ok) { page.present(res, { region: target, retry: function () { loadRecognitionDetail(observationId); } }); return; }
      var d = res.data;
      var tw = d.timeWindow || {};
      var traffic = d.traffic || {};
      var flow = traffic.flowPrediction || {};
      var h = ui.kvList([
        { label: '观测标识', value: d.observationId, mono: true },
        { label: 'schema', value: d.schemaVersion || F.DASH, mono: true },
        { label: '生成时间', value: (d.traffic && d.traffic.generatedAt) || F.DASH },
        { label: '球机 / 总帧数', value: (tw.cameraCount || F.DASH) + ' 台 / ' + (tw.frameCount || 0) + ' 帧' },
        { label: '跨线测流', value: flow.status === 'estimated'
          ? F.num(flow.flowVehPerHourPerDirection, 1) + ' 辆/小时/方向'
          : (flow.reason || F.DASH) },
        { label: '最小 / 最大帧间隔', value: (tw.minGapS === null || tw.minGapS === undefined ? F.DASH : tw.minGapS + 's') +
          ' / ' + (tw.maxGapS === null || tw.maxGapS === undefined ? F.DASH : tw.maxGapS + 's') },
        { label: '单台最大帧跨度', value: tw.spanS === null || tw.spanS === undefined ? F.DASH : tw.spanS + 's' }
      ]);
      if (tw.valid === false) {
        var lines = [];
        for (var i = 0; i < (tw.reasons || []).length; i++) {
          lines.push(tw.reasons[i].message + '：' + tw.reasons[i].detail);
        }
        h += ui.dangerBlock('时间窗无效（文件数量足够 ≠ 有效观测）', lines, '');
      } else {
        h += ui.callout({ level: 'ok', title: '时间窗有效', text: '帧数、帧间隔与 12 帧跨度均在要求范围内。' });
      }
      var images = d.images || [];
      h += '<div class="mt-3"><div class="field__label">标注图（按 manifest 解析，找不到即明确不可用）</div>';
      for (var j = 0; j < images.length; j++) {
        h += ui.imageFigure({
          available: !!images[j].available,
          src: images[j].url,
          alt: '标注图 ' + (images[j].fileName || ''),
          caption: images[j].cameraFolder || images[j].fileName || '',
          unavailableReason: images[j].reason
        });
      }
      h += '</div>';
      target.innerHTML = h;
      var legacy = document.getElementById('rec-detail');
      if (legacy && legacy !== target) { legacy.innerHTML = h; }
    });
  }

  function eventPicker(hostId, onPick) {
    var host = document.getElementById(hostId);
    if (!host) { return Promise.resolve(null); }
    return api.events.list({ page: 1, pageSize: 20, sort: 'occurredAt:desc' }).then(function (res) {
      if (!res.ok) { page.present(res, { region: host, retry: function () { eventPicker(hostId, onPick); } }); return null; }
      var h = '<div class="chip-row">';
      for (var i = 0; i < res.data.items.length; i++) {
        var it = res.data.items[i];
        h += '<button type="button" class="chip" data-pick-event="' + esc(it.eventId) + '">' +
          esc((it.camera && it.camera.stake ? it.camera.stake + ' · ' : '') + (it.occurredAt || it.groupKey || it.eventId)) +
          ' · ' + esc(F.text('status', it.status)) + '</button>';
      }
      h += '</div>';
      host.innerHTML = h;
      page.bindOnce(host, 'pick', 'click', '[data-pick-event]', function (ev, node) {
        onPick(node.getAttribute('data-pick-event'));
      });
      var selected = page.query().eventId || (res.data.items[0] && res.data.items[0].eventId);
      if (selected) { onPick(selected); }
      return selected || null;
    });
  }

  function loadAnalysisView() {
    var region = document.getElementById('ana-detail');
    if (!region) { return; }
    region.innerHTML = ui.emptyState({ title: '请选择事件', desc: '从上方选择一个事件查看判读与候选。' });
    return eventPicker('ana-picker', function (eventId) {
      ui.renderSkeleton(region, { rows: 4 });
      api.pipeline.analysisDetail(eventId).then(function (res) {
        if (!res.ok) { page.present(res, { region: region, retry: function () { loadAnalysisView(); } }); return; }
        var d = res.data;
        var h = ui.kvList([
          { label: '事件', value: d.eventId, mono: true },
          { label: 'caseId', value: d.caseId || F.DASH, mono: true },
          { label: '拥堵等级', value: d.scene ? F.text('congestionLevel', d.scene.congestionLevel) : F.DASH },
          { label: '生成时间', value: d.generatedAt || F.DASH },
          { label: '原始响应文件', value: d.rawResponseRef || F.DASH, mono: true }
        ]);
        if (d.suppression) {
          h += ui.callout({ level: 'info', title: '重复抑制', text: d.suppression });
        }
        if (d.scene && d.scene.evidence) {
          h += '<div class="mt-3"><div class="field__label">模型证据</div><div class="card card--flat"><div class="card__body">' +
            esc(d.scene.evidence) + '</div></div></div>';
        }
        h += '<div class="mt-3"><div class="field__label">候选（' + ((d.candidates || []).length) + '）</div>' +
          ui.table({
            caption: '候选方案',
            head: [{ label: '候选' }, { label: '轮次' }, { label: '策略' }],
            rows: (d.candidates || []).map(function (c) {
              return { cells: ['<span class="mono">' + esc(c.candidateId) + '</span>', esc(c.round || F.DASH), esc(c.strategy || F.DASH)] };
            }),
            empty: '该事件没有候选（轻度拥堵或被抑制）'
          }) + '</div>';
        region.innerHTML = h;
      });
    });
  }

  function loadValidationView() {
    var region = document.getElementById('val-detail');
    if (!region) { return; }
    region.innerHTML = ui.emptyState({ title: '请选择事件', desc: '从上方选择一个事件查看验证、修订与排名。' });
    return eventPicker('val-picker', function (eventId) {
      ui.renderSkeleton(region, { rows: 4 });
      api.pipeline.simulationDetail(eventId).then(function (res) {
        if (!res.ok) { page.present(res, { region: region, retry: function () { loadValidationView(); } }); return; }
        var d = res.data;
        var stateText = { completed: '已完成', no_safe_plan: '无安全方案', awaiting_validation: '等待验证',
          awaiting_revision: '等待修订', pending: '未开始' }[d.state] || d.state;
        var h = ui.kvList([
          { label: '事件', value: d.eventId, mono: true },
          { label: '状态', value: stateText },
          { label: '最终选中', value: d.selectedCandidateId || F.DASH },
          { label: '真实场景数', value: String(d.scenarioCount || 0) + '（只表示选中候选）' },
          { label: '生成时间', value: d.generatedAt || F.DASH }
        ]);
        if (d.blockedReason) {
          h += ui.dangerBlock('验证被阻断', [d.blockedReason.message + '：' + (d.blockedReason.detail || '')], '');
        }
        h += '<div class="mt-3">' + ui.table({
          caption: '排名',
          head: [{ label: '候选' }, { label: '结论' }, { label: '仿真得分' }, { label: '综合得分' }, { label: '选中' }],
          rows: (d.ranking || []).map(function (r) {
            return { cells: ['<span class="mono">' + esc(r.candidateId) + '</span>',
              ui.badge(r.verdict, { group: 'verdict' }),
              esc(F.fixed(r.simulationScore, 4)), esc(F.fixed(r.combinedScore, 4)),
              r.isSelected ? '是' : '—'] };
          }),
          empty: '暂无排名'
        }) + '</div>';
        region.innerHTML = h;
      });
    });
  }

  function init() {
    listPage = document.getElementById('page-list');
    detailPage = document.getElementById('page-detail');
    pipelinePages = {
      recognition: document.getElementById('page-recognition'),
      analysis: document.getElementById('page-analysis'),
      validation: document.getElementById('page-validation')
    };
    chipsHost = document.getElementById('status-chips');
    listRegion = document.getElementById('list-region');
    detailRegion = document.getElementById('detail-region');
    detailTitle = document.getElementById('detail-title');
    detailDesc = document.getElementById('detail-desc');
    detailActions = document.getElementById('detail-actions');

    readFilterFromUrl();
    syncFormFromFilter();
    bindListControls();
    bindActions(detailActions);

    var back = document.getElementById('btn-back');
    if (back) {
      back.addEventListener('click', function (ev) {
        ev.preventDefault();
        showList();
      });
    }

    /* 识别视图：点击观测行看详情 */
    var recList = document.getElementById('rec-list');
    if (recList) {
      page.bindOnce(recList, 'obs', 'click', 'tr[data-obs-id]', function (ev, node) {
        loadRecognitionDetail(node.getAttribute('data-obs-id'));
      });
      page.bindOnce(recList, 'obskey', 'keydown', 'tr[data-obs-id]', function (ev, node) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          loadRecognitionDetail(node.getAttribute('data-obs-id'));
        }
      });
    }

    page.boot({ nav: 'events', onRefresh: function () {
      var view = window.location.hash.slice(1);
      if (view === 'recognition' || view === 'analysis' || view === 'validation') {
        return showPipelineView(view);
      }
      if (current) { return loadDetail(current.eventId, { silent: true }); }
      return loadList();
    }, onHash: function (hash) {
      if (hash === 'recognition' || hash === 'analysis' || hash === 'validation') { showPipelineView(hash); }
      else if (!current) { showList(); }
    } });

    var hash = String(window.location.hash || '').replace(/^#/, '');
    var q = page.query();
    if (hash === 'recognition' || hash === 'analysis' || hash === 'validation') { showPipelineView(hash); }
    else if (q.eventId) { openDetail(q.eventId); }
    else { showList(); }

    /* 列表自动刷新（仅列表视图，10 秒） */
    var interval = (cfg.poll && cfg.poll.events) || 10000;
    listTimer = setInterval(function () {
      if (document.hidden || current) { return; }
      loadList();
    }, interval);
  }

  D.ready(init);
})(window.TRIP = window.TRIP || {});
