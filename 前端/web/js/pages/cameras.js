/*
 * 球机与桩号（cameras.html）
 *   C1 全部球机卡片（按走廊分组）→ C2 详情抽屉（基本信息 / 上下游邻居 / 三球机成组 /
 *   近期事件 / C3 观测记录）→ C5 走廊桩号分布与成组可用性。
 */
(function (TRIP) {
  'use strict';

  var ui = TRIP.ui;
  var F = TRIP.format;
  var D = TRIP.dom;
  var esc = D.escapeHtml;
  var page = TRIP.page;
  var api = TRIP.api;

  var filter = { corridorId: '', state: '', q: '' };
  var gridRegion = null;
  var stakeRegion = null;
  var drawerApi = null;

  function readQuery() {
    var q = page.query();
    filter.corridorId = q.corridorId || '';
    filter.state = q.state || '';
    filter.q = q.q || '';
  }

  function writeQuery() {
    page.setQuery({ corridorId: filter.corridorId, state: filter.state, q: filter.q });
  }

  function syncForm() {
    D.$('#f-corridor').value = filter.corridorId;
    D.$('#f-state').value = filter.state;
    D.$('#f-q').value = filter.q;
  }

  function params() {
    var p = {};
    if (filter.corridorId) { p.corridorId = filter.corridorId; }
    if (filter.state) { p.state = filter.state; }
    if (filter.q) { p.q = filter.q; }
    return p;
  }

  /* ================= 球机卡片 ================= */

  function cameraCard(c) {
    var o = c.lastObservation || {};
    var rows = '';
    rows += row('拥堵初判', o.heuristicLevel ? ui.badge(o.heuristicLevel, { group: 'congestionLevel' }) : F.DASH);
    rows += row('平均车辆数', F.num(o.meanVehicleCount, 1));
    rows += row('静止比例', F.percent(o.stationaryRatio, 0));
    rows += row('跨线流量', o.flowStatus === 'estimated'
      ? F.num(o.flowVehPerHourPerDirection, 0) + ' veh/h/方向'
      : ui.badge('unknown', { text: '未标定', tone: 'warn', icon: 'info' }));

    return '<article class="cam-card">' +
      '<button type="button" class="cam-card__inner" data-camera-id="' + esc(c.cameraId) + '" ' +
      'aria-label="查看球机 ' + esc(c.cameraId) + ' 详情">' +
      '<div class="cam-card__head">' +
      '<span class="cam-card__stake mono">' + esc(c.stake) + '</span>' +
      ui.badge(c.state, { group: 'cameraState' }) +
      '</div>' +
      '<div class="cam-card__id mono">' + esc(c.cameraId) + '</div>' +
      '<div class="cam-card__rows">' + rows + '</div>' +
      '<div class="cam-card__foot">' +
      '<span>' + esc(F.text('role', c.groupRole)) + '</span>' +
      '<span>近期事件 ' + c.recentEventCount + ' 起</span>' +
      (c.unhandledEventCount ? '<span class="text-danger">待处置 ' + c.unhandledEventCount + '</span>' : '') +
      '</div>' +
      '</button></article>';
  }

  function row(label, valueHtml) {
    return '<div class="cam-card__row"><span class="cam-card__label">' + esc(label) + '</span>' +
      '<span class="cam-card__value">' + valueHtml + '</span></div>';
  }

  function renderGrid(items) {
    if (!items.length) {
      gridRegion.innerHTML = ui.emptyState({ title: '没有符合条件的球机', desc: '请放宽走廊或状态筛选。' });
      return;
    }
    /* 按走廊分组，组内按行车方向排布 */
    var groups = {};
    var order = [];
    for (var i = 0; i < items.length; i++) {
      var c = items[i];
      var key = c.corridorId || 'unknown';
      if (!groups[key]) { groups[key] = []; order.push(key); }
      groups[key].push(c);
    }

    var h = '';
    for (var g = 0; g < order.length; g++) {
      var id = order[g];
      var list = TRIP.derive.sortCamerasAlongTravel(groups[id], groups[id][0].travelDirection);
      var first = list[0];
      h += '<section class="corridor">' +
        '<header class="corridor__head">' +
        '<h2 class="corridor__title">' + esc(first.carriageway) + ' · ' + esc(first.travelDirection) + '</h2>' +
        '<span class="corridor__meta">' + list.length + ' 台 · 桩号' +
        (first.travelDirection === '南京方向' ? '递增' : '递减') + '</span>' +
        '<button type="button" class="btn btn--sm btn--ghost" data-stakes="' + esc(id) + '">查看桩号分布</button>' +
        '</header>' +
        '<div class="corridor__body"><div class="cam-grid">' +
        list.map(cameraCard).join('') +
        '</div></div></section>';
    }
    gridRegion.innerHTML = h;
  }

  function loadGrid() {
    ui.renderSkeleton(gridRegion, { rows: 6 });
    return page.request(api.cameras.list(params()), {
      region: gridRegion,
      retry: loadGrid,
      onOk: function (data) {
        renderGrid(data.items || []);
        var meta = document.getElementById('cam-total');
        if (meta) { meta.textContent = '共 ' + data.total + ' 台'; }
      }
    });
  }

  /* ================= 走廊桩号分布（C5） ================= */

  function renderStakes(d) {
    var h = '<div class="card">' +
      '<div class="card__head"><div class="card__titles">' +
      '<h2 class="card__title">' + esc(d.carriageway) + ' · ' + esc(d.travelDirection) + ' 桩号分布</h2>' +
      '<div class="card__subtitle">里程 ' + esc(d.stakeRange[0]) + ' – ' + esc(d.stakeRange[1]) +
      ' · 全长 ' + F.num(d.totalLengthM, 0) + ' m</div>' +
      '</div></div><div class="card__body">';

    h += '<div class="lane" role="img" aria-label="球机沿行车方向分布">' +
      '<div class="lane__rail" aria-hidden="true"></div>';
    for (var i = 0; i < d.cameras.length; i++) {
      var c = d.cameras[i];
      h += '<div class="lane__node is-' + esc(c.state) + '">' +
        '<span class="lane__dot"></span>' +
        '<span class="lane__label mono">' + esc(c.stake) + '</span>' +
        '<span class="lane__sub">' + esc(F.text('cameraState', c.state)) + ' · ' + esc(F.text('role', c.role)) + '</span>' +
        '</div>';
    }
    h += '</div><div class="lane__dir">' + ui.icon('right', 14) +
      '<span>行车方向：' + esc(d.travelDirection) + '</span>' + ui.icon('right', 14) + '</div>';

    h += '<h4 class="sub-title mt-4">三球机成组（' + (d.triplets || []).length + ' 组）</h4>';
    h += ui.table({
      head: [{ label: '上游' }, { label: '事件点' }, { label: '下游' }, { label: '是否可用' }],
      rows: (d.triplets || []).map(function (t) {
        return {
          attrs: t.available ? null : { 'class': 'is-bad' },
          cells: [
            '<span class="mono">' + esc(t.upstreamStake) + '</span>',
            '<span class="mono">' + esc(t.incidentStake) + '</span>',
            '<span class="mono">' + esc(t.downstreamStake) + '</span>',
            t.available
              ? ui.badge('online', { text: '可成组', tone: 'ok', icon: 'check' })
              : ui.badge('offline', { text: '不可用', tone: 'danger', icon: 'alert' }) +
                '<div class="table__sub">' + esc(t.unavailableReason || F.DASH) + '</div>'
          ]
        };
      }),
      empty: '该走廊没有可成组的三球机'
    });

    h += '</div></div>';
    stakeRegion.innerHTML = h;
    stakeRegion.removeAttribute('hidden');
    stakeRegion.scrollIntoView({ block: 'nearest' });
  }

  function loadStakes(corridorId) {
    stakeRegion.removeAttribute('hidden');
    D.$('#btn-close-stakes').removeAttribute('hidden');
    stakeRegion.innerHTML = '<div class="card"><div class="card__body"><div class="skeleton"></div></div></div>';
    return api.cameras.stakes(corridorId).then(function (res) {
      if (!res.ok) {
        page.present(res, { region: stakeRegion, retry: function () { loadStakes(corridorId); } });
        return;
      }
      renderStakes(res.data);
    });
  }

  /* ================= 详情抽屉（C2 + C3） ================= */

  function neighborHtml(label, n) {
    if (!n) { return '<div class="kv__row"><dt>' + esc(label) + '</dt><dd>' + F.DASH + '</dd></div>'; }
    return '<div class="kv__row"><dt>' + esc(label) + '</dt><dd class="mono">' + esc(n.stake) + ' · ' +
      esc(n.cameraId) + ' ' + ui.badge(n.state, { group: 'cameraState' }) + '</dd></div>';
  }

  function detailHtml(d) {
    var o = d.lastObservation || {};
    var h = '';

    h += ui.kvList([
      { label: '球机编号', value: d.cameraId, mono: true },
      { label: '桩号', value: d.stake + '（' + F.num(d.stakeMetre, 0) + ' m）', mono: true },
      { label: '幅面 · 方向', value: d.carriageway + ' · ' + d.travelDirection },
      { label: '通道名', value: d.channel || F.DASH, mono: true },
      { label: '运行状态', html: ui.badge(d.state, { group: 'cameraState' }) },
      { label: '状态说明', value: d.stateReason || F.DASH },
      { label: '成组角色', value: F.text('role', d.groupRole) },
      { label: '同组球机', value: (d.groupPeers || []).length ? d.groupPeers.join('、') : F.DASH, mono: true },
      { label: '最近观测', value: d.lastObservedAt || F.DASH },
      { label: '计数线标定', html: d.calibrated
          ? ui.badge('online', { text: '已标定', tone: 'ok', icon: 'check' })
          : ui.badge('unknown', { text: '未标定', tone: 'warn', icon: 'info' }) }
    ]);

    h += '<h4 class="sub-title">最近一次观测</h4>' + ui.kvList([
      { label: '拥堵初判', html: o.heuristicLevel ? ui.badge(o.heuristicLevel, { group: 'congestionLevel' }) : F.DASH },
      { label: '平均车辆数', value: F.num(o.meanVehicleCount, 2) },
      { label: '平均框占有率', value: F.percent(o.meanBoxOccupancy, 2) },
      { label: '静止比例', value: F.percent(o.stationaryRatio, 1) },
      { label: '跨线流量', value: o.flowStatus === 'estimated'
          ? F.num(o.flowVehPerHourPerDirection, 1) + ' veh/h/方向'
          : '未标定（' + (o.flowReason || '缺少计数线标定') + '）' }
    ]);

    h += '<h4 class="sub-title">上下游邻居</h4><dl class="kv">' +
      neighborHtml('上游（来车方向）', d.neighbors && d.neighbors.previous) +
      neighborHtml('下游（去向）', d.neighbors && d.neighbors.next) + '</dl>';

    h += '<h4 class="sub-title">三球机成组（' + (d.triplets || []).length + ' 组）</h4>' + ui.table({
      head: [{ label: '上游' }, { label: '事件点' }, { label: '下游' }, { label: '是否可用' }],
      rows: (d.triplets || []).map(function (t) {
        return {
          cells: [
            '<span class="mono">' + esc(t.upstreamStake) + '</span>',
            '<span class="mono">' + esc(t.incidentStake) + '</span>',
            '<span class="mono">' + esc(t.downstreamStake) + '</span>',
            t.available ? ui.badge('online', { text: '可成组', tone: 'ok', icon: 'check' })
              : ui.badge('offline', { text: '不可用', tone: 'danger', icon: 'alert' })
          ]
        };
      }),
      empty: '该球机没有可成组的三球机组合'
    });

    h += '<h4 class="sub-title">近期事件（' + (d.recentEvents || []).length + ' 起）</h4>' + ui.table({
      head: [{ label: '事件' }, { label: '发生时间' }, { label: '当前阶段' }, { label: '状态' }],
      rows: (d.recentEvents || []).map(function (e) {
        return {
          attrs: { 'class': 'is-clickable', 'data-event-id': e.eventId, 'tabindex': '0',
                   'aria-label': '查看事件 ' + e.eventId },
          cells: [
            page.cellPrimary(e.eventId, e.caseId),
            esc(e.occurredAt || F.DASH),
            esc(F.text('stageKey', e.stage)),
            ui.statusBadge(e.status)
          ]
        };
      }),
      empty: '该球机近期没有事件'
    });

    h += '<h4 class="sub-title" id="obs-title">观测记录</h4><div id="cam-obs"></div>';
    return h;
  }

  function loadObservations(cameraId) {
    var host = drawerApi ? drawerApi.body.querySelector('#cam-obs') : null;
    if (!host) { return; }
    ui.renderSkeleton(host, { table: true, rows: 4, cols: 5 });
    return api.cameras.observations(cameraId, { page: 1, pageSize: 8 }).then(function (res) {
      if (!host) { return; }
      if (!res.ok) {
        page.present(res, { region: host, retry: function () { loadObservations(cameraId); } });
        return;
      }
      var d = res.data;
      var title = drawerApi.body.querySelector('#obs-title');
      if (title) { title.textContent = '观测记录（共 ' + d.total + ' 条，显示前 ' + d.items.length + ' 条）'; }
      host.innerHTML = ui.table({
        head: [{ label: '观测编号' }, { label: '角色' }, { label: '生成时间' },
               { label: '车辆数（三帧）', align: 'right' }, { label: '拥堵初判' }, { label: '标注图' }],
        rows: d.items.map(function (it) {
          return {
            cells: [
              '<span class="mono">' + esc(it.caseId) + '</span>',
              esc(F.text('role', it.role)),
              esc(it.generatedAt || F.DASH),
              '<span class="table__num">' + esc((it.vehicleCounts || []).join(' / ')) + '</span>',
              it.aggregate && it.aggregate.heuristicLevel
                ? ui.badge(it.aggregate.heuristicLevel, { group: 'congestionLevel' }) : F.DASH,
              it.annotatedImageAvailable
                ? ui.badge('online', { text: '有', tone: 'ok', icon: 'check' })
                : ui.badge('unknown', { text: '无', tone: 'neutral' })
            ]
          };
        }),
        empty: '该球机没有观测记录'
      });
    });
  }

  function openDetail(cameraId) {
    drawerApi = ui.drawer({
      title: '球机详情',
      subtitle: cameraId,
      width: 760,
      bodyHtml: '<div class="skeleton"></div>'
    });
    api.cameras.detail(cameraId).then(function (res) {
      if (!drawerApi) { return; }
      if (!res.ok) {
        page.present(res, { region: drawerApi.body, retry: function () { openDetail(cameraId); } });
        return;
      }
      var d = res.data;
      drawerApi.host.querySelector('.drawer__title').textContent = '球机详情 · ' + d.stake;
      drawerApi.host.querySelector('.drawer__subtitle').textContent = d.cameraId;
      drawerApi.setBody(detailHtml(d));
      loadObservations(cameraId);
    });
  }

  /* ================= 事件绑定 ================= */

  function bindControls() {
    var form = D.$('#filter-form');
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      filter.corridorId = D.$('#f-corridor').value;
      filter.state = D.$('#f-state').value;
      filter.q = D.$('#f-q').value.replace(/^\s+|\s+$/g, '');
      writeQuery();
      loadGrid();
    });

    D.$('#btn-reset').addEventListener('click', function () {
      filter = { corridorId: '', state: '', q: '' };
      syncForm();
      writeQuery();
      loadGrid();
    });
    D.$('#btn-reload').addEventListener('click', function () { loadGrid(); });

    page.bindOnce(gridRegion, 'cam', 'click', '[data-camera-id]', function (ev, node) {
      openDetail(node.getAttribute('data-camera-id'));
    });
    page.bindOnce(gridRegion, 'stakes', 'click', '[data-stakes]', function (ev, node) {
      loadStakes(node.getAttribute('data-stakes'));
    });

    /* 抽屉内点事件行 → 跳事件详情（键盘可达：行带 tabindex，必须同时处理 Enter / 空格） */
    document.addEventListener('click', function (ev) {
      var node = ev.target && ev.target.closest ? ev.target.closest('#trip-drawer tr[data-event-id]') : null;
      if (!node) { return; }
      window.location.href = 'events.html?eventId=' + encodeURIComponent(node.getAttribute('data-event-id'));
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ') { return; }
      var node = ev.target && ev.target.closest ? ev.target.closest('#trip-drawer tr[data-event-id]') : null;
      if (!node) { return; }
      ev.preventDefault();
      window.location.href = 'events.html?eventId=' + encodeURIComponent(node.getAttribute('data-event-id'));
    });

    D.$('#btn-close-stakes').addEventListener('click', function () {
      stakeRegion.setAttribute('hidden', 'hidden');
      stakeRegion.innerHTML = '';
      this.setAttribute('hidden', 'hidden');
    });
  }

  function init() {
    gridRegion = D.$('#cam-grid');
    stakeRegion = D.$('#stake-region');
    readQuery();
    syncForm();
    bindControls();
    page.boot({ nav: 'cameras', onRefresh: loadGrid });
    loadGrid();
  }

  D.ready(init);
})(window.TRIP = window.TRIP || {});
