/*
 * 系统状态（system.html）
 *   S1 健康 / S2 运行状态 / S3 异常文件；外加接口目录、数据源切换与故障注入演示。
 *   故障注入与数据源切换只影响当前页面会话，刷新后仍以 js/config.js 为准。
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
  var errorFilter = { type: '', page: 1 };
  var ERR_PAGE_SIZE = 10;

  var FAULTS = [
    { code: 'NETWORK_ERROR', label: '数据服务未启动', desc: '后端未监听端口时的典型错误' },
    { code: 'TIMEOUT', label: '加载超时', desc: '超过 10 秒未响应' },
    { code: 'HTTP_500', label: '服务内部错误', desc: '业务码 9001' },
    { code: 'BAD_RESPONSE', label: '响应格式不正确', desc: '返回的不是统一响应包' },
    { code: 'SCHEMA_MISMATCH', label: '数据版本不兼容', desc: '业务码 2003' },
    { code: 'AGENT_UNAVAILABLE', label: '智能体不可用', desc: '业务码 5001，跳到研判页看降级路径', page: 'agent.html' }
  ];

  /* ================= 概览 ================= */

  function subsystemHtml(list) {
    var h = '<ul class="subsystem-list">';
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      h += '<li class="subsystem">' + ui.badge(s.state, { group: 'subsystemState' }) +
        '<div class="subsystem__body"><div class="subsystem__name">' + esc(s.name) + '</div>' +
        '<div class="subsystem__meta">' + esc(s.detail || F.DASH) + '</div>' +
        '<div class="subsystem__meta">最近活跃 ' + esc(s.lastActiveAt || F.DASH) + '</div>' +
        '</div></li>';
    }
    return h + '</ul>';
  }

  function renderOverview(health, status) {
    var ev = status.events || {};
    var cams = status.cameras || {};
    regions.metrics.innerHTML = ui.metricGrid([
      { label: '运行模式', value: status.mode === 'live' ? '真实后端' : '模拟数据',
        hint: 'baseUrl ' + ((TRIP.config() || {}).baseUrl || F.DASH), tone: status.mode === 'live' ? 'ok' : 'neutral' },
      { label: cams.online == null ? '已登记球机' : '球机在线',
        value: cams.online == null ? String(cams.total || 0) : cams.online + ' / ' + cams.total, unit: '台',
        tone: cams.online == null ? 'neutral' : cams.offline ? 'warn' : 'ok',
        hint: cams.online == null ? '暂无实时在线状态' : cams.offline ? '离线：' + (cams.offlineIds || []).join('、') : '全部在线' },
      { label: '事件总数', value: String(ev.total || 0), unit: '起',
        /* 与顶栏 / 首页 KPI / 事件中心 chip 同一口径：统一走 shared.js 的 unhandledCount()，
           数据异常不并入待处置，单独写明（复测2 R-1）。 */
        hint: '待处置 ' + page.unhandledCount(ev) + ' 起' +
              (page.dataErrorCount(ev)
                ? '，另有 ' + page.dataErrorCount(ev) + ' 起数据异常（不计入待处置）'
                : '') },
      { label: '异常文件', value: String(status.errorFileCount || 0), unit: '个',
        tone: status.errorFileCount ? 'danger' : 'ok', hint: 'schema 不兼容或已损坏' }
    ]);

    regions.env.innerHTML = ui.kvList([
      { label: '服务版本', value: health.version || F.DASH, mono: true },
      { label: '数据根目录', value: status.dataRoot || F.DASH, mono: true },
      { label: '服务时间', value: status.serverTime || F.DASH },
      { label: '健康检查', html: health.ok ? ui.badge('online', { text: '正常', tone: 'ok', icon: 'check' })
          : ui.badge('offline', { text: '异常', tone: 'danger', icon: 'alert' }) },
      { label: '最近同步成功', value: (status.sync && status.sync.lastSuccessAt) || F.DASH },
      { label: '同步耗时', value: status.sync && status.sync.lastDurationSec !== null
          ? status.sync.lastDurationSec + ' 秒' : F.DASH },
      { label: '连续同步失败', value: status.sync && status.sync.consecutiveFailures != null ? String(status.sync.consecutiveFailures) : F.DASH,
        html: status.sync && status.sync.consecutiveFailures > 0
          ? ui.badge('offline', { text: String(status.sync.consecutiveFailures) + ' 次', tone: 'danger', icon: 'alert' })
          : null }
    ]);

    regions.subsystems.innerHTML = status.subsystems && status.subsystems.length
      ? subsystemHtml(status.subsystems)
      : ui.emptyState({ title: '没有子系统信息' });
  }

  function loadOverview() {
    return Promise.all([api.system.health(), api.system.status()]).then(function (rs) {
      var h = rs[0], s = rs[1];
      if (!h.ok) {
        page.present(h, { region: regions.metrics, retry: loadOverview });
        return;
      }
      if (!s.ok) {
        page.present(s, { region: regions.metrics, retry: loadOverview });
        return;
      }
      renderOverview(h.data, s.data);
    });
  }

  /* ================= 异常文件（S3） ================= */

  function renderErrors(data) {
    var rows = [];
    for (var i = 0; i < data.items.length; i++) {
      var it = data.items[i];
      rows.push({
        attrs: it.eventId ? { 'class': 'is-clickable', 'data-event-id': it.eventId, 'tabindex': '0',
                              'aria-label': '查看事件 ' + it.eventId } : null,
        cells: [
          '<span class="mono">' + esc(it.file) + '</span>',
          ui.badge(it.type, { group: 'errorType', tone: it.type === 'corrupted' ? 'danger' : 'warn' }),
          esc(it.detail || F.DASH),
          esc(it.detectedAt || F.DASH),
          it.eventId ? esc(it.eventId) : F.DASH
        ]
      });
    }
    regions.errors.innerHTML = ui.table({
      caption: '异常文件',
      head: [{ label: '文件' }, { label: '类型' }, { label: '详情' }, { label: '发现时间' }, { label: '关联事件' }],
      rows: rows,
      empty: '当前没有异常文件'
    }) + page.pagerHtml(data.page, data.pageSize, data.total);
  }

  function loadErrors() {
    ui.renderSkeleton(regions.errors, { table: true, rows: 3, cols: 5 });
    var q = { page: errorFilter.page, pageSize: ERR_PAGE_SIZE };
    if (errorFilter.type) { q.type = errorFilter.type; }
    return page.request(api.system.errors(q), {
      region: regions.errors,
      retry: loadErrors,
      onOk: renderErrors
    });
  }

  /* ================= 接口目录 ================= */

  function renderCatalogue() {
    var list = api.catalogue();
    var rows = list.map(function (c) {
      return {
        cells: [
          '<span class="mono">' + esc(c.id) + '</span>',
          esc(c.moduleLabel),
          '<span class="mono">' + esc(c.method) + '</span>',
          '<span class="mono">' + esc(c.http) + '</span>',
          '<span class="mono">' + esc(c.path) + '</span>',
          c.responseType === 'json' ? 'JSON 包' : esc(c.responseType),
          esc(c.params.length ? c.params.join('、') : F.DASH)
        ]
      };
    });
    regions.catalogue.innerHTML = ui.table({
      caption: '接口目录',
      head: [{ label: '编号' }, { label: '模块' }, { label: '方法' }, { label: 'HTTP' },
             { label: '路径' }, { label: '响应' }, { label: '参数' }],
      rows: rows,
      empty: '没有接口定义'
    });
  }

  /* ================= 故障注入 / 数据源 ================= */

  function renderFaults() {
    var base = window.location.pathname;
    var h = '<div class="fault-grid">';
    for (var i = 0; i < FAULTS.length; i++) {
      var f = FAULTS[i];
      var target = f.page || base;
      h += '<a class="fault-grid__item" href="' + esc(target) + '?fault=' + encodeURIComponent(f.code) + '">' +
        '<span class="fault-grid__code mono">' + esc(f.code) + '</span>' +
        '<span class="fault-grid__label">' + esc(f.label) + '</span>' +
        '<span class="fault-grid__desc">' + esc(f.desc) + '</span></a>';
    }
    h += '</div>' +
      '<div class="mt-3 muted">点击任一卡片会带 ?fault= 重新加载本页，用于验证错误态呈现。' +
      '故障只影响当前页面会话，刷新后恢复。</div>';
    regions.faults.innerHTML = h;
  }

  function bindControls() {
    D.$('#f-err-type').addEventListener('change', function () {
      errorFilter.type = this.value;
      errorFilter.page = 1;
      loadErrors();
    });

    page.bindPager(regions.errors, function (p) {
      errorFilter.page = p;
      loadErrors();
    });

    page.bindOnce(regions.errors, 'row', 'click', 'tr[data-event-id]', function (ev, node) {
      window.location.href = 'events.html?eventId=' + encodeURIComponent(node.getAttribute('data-event-id'));
    });
    page.bindOnce(regions.errors, 'rowkey', 'keydown', 'tr[data-event-id]', function (ev, node) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        window.location.href = 'events.html?eventId=' + encodeURIComponent(node.getAttribute('data-event-id'));
      }
    });

    /* 数据源切换（演示用）：只换 adapter，不改 config.js */
    var srcBtns = D.$$('[data-source]');
    for (var i = 0; i < srcBtns.length; i++) {
      srcBtns[i].addEventListener('click', function () {
        var want = this.getAttribute('data-source');
        var ok = TRIP.api.switchSource(want);
        if (!ok) {
          ui.toast('切换失败', 'danger', { detail: '未找到名为「' + want + '」的 adapter。' });
          return;
        }
        ui.toast('已切换到' + (want === 'live' ? '真实后端' : '模拟数据'), 'ok', {
          detail: '仅本次会话生效；刷新后仍以 js/config.js 的 dataSource 为准。'
        });
        reloadAll();
      });
    }

    D.$('#btn-reset-demo').addEventListener('click', function () {
      var adapter = TRIP.api.adapter;
      if (adapter && adapter.reset) {
        adapter.reset();
        ui.toast('已重置演示数据', 'ok', { detail: '写操作记录、智能体会话已恢复到初始状态。' });
        reloadAll();
      } else {
        ui.toast('当前数据源不支持重置', 'warn', { detail: '只有 mock 数据源可以重置。' });
      }
    });
  }

  /* ================= 视图切换（hash 在 file:// 下同样可用） ================= */

  var VIEWS = ['overview', 'sync', 'runtime'];
  var currentView = 'overview';

  function showView(name) {
    if (VIEWS.indexOf(name) < 0) { name = 'overview'; }
    currentView = name;
    for (var i = 0; i < VIEWS.length; i++) {
      var panel = document.getElementById('sys-view-' + VIEWS[i]);
      if (panel) {
        if (VIEWS[i] === name) { panel.removeAttribute('hidden'); }
        else { panel.setAttribute('hidden', 'hidden'); }
      }
    }
    var tabs = D.$$('.view-tab');
    for (var j = 0; j < tabs.length; j++) {
      var active = tabs[j].getAttribute('data-view') === name;
      tabs[j].classList.toggle('is-active', active);
      tabs[j].setAttribute('aria-selected', active ? 'true' : 'false');
    }
    ui.fadeIn(document.getElementById('sys-view-' + name));
    if (name === 'sync') { loadSync(); }
    if (name === 'runtime') { loadRuntime(); }
  }

  /* ================= 同步视图（R1 / R2 / R8） ================= */

  var syncJobId = null;
  var syncPoller = null;

  function syncJobHtml(job, outcome) {
    if (!job) { return ui.emptyState({ title: '尚未执行过同步' }); }
    var h = '<div class="job-card">' +
      '<div class="job-card__head"><span class="job-card__id mono">' + esc(job.jobId) + '</span>' +
      ui.badge(job.state, {
        text: job.state === 'succeeded' ? '已结束' : (job.state === 'failed' ? '失败' : '进行中'),
        tone: job.state === 'failed' ? 'danger' : (job.state === 'succeeded' ? 'ok' : 'accent'),
        icon: job.state === 'failed' ? 'alert' : (job.state === 'succeeded' ? 'check' : 'activity')
      }) + '</div>';
    if (outcome && outcome.outcome === 'skipped_already_running') {
      h += ui.callout({
        level: 'warn',
        title: '本次同步被跳过（不计为成功同步）',
        text: outcome.reason || '检测到另一个同步实例持锁，本次未执行任何传输。'
      });
    }
    h += ui.taskProgress({
      mode: 'steps', completed: (job.progress || {}).completed, total: (job.progress || {}).total,
      currentStep: job.currentStep
    }, { label: '同步步骤进度', step: '当前步骤：' + (job.currentStep || '—') });
    h += '<div class="mt-2">' + ui.stepList(
      (job.steps || []).map(function (s) {
        return { key: s.key, label: s.key, state: s.state, detail: s.detail };
      }), { label: '同步步骤' }) + '</div>';
    var c = job.counters || {};
    h += '<div class="job-card__counters">上传 ' + esc(c.uploaded === undefined ? 0 : c.uploaded) +
      ' · 下载 ' + esc(c.downloaded === undefined ? 0 : c.downloaded) +
      ' · 失败 ' + esc(c.failed === undefined ? 0 : c.failed) +
      ' · 跳过 ' + esc(c.skipped === undefined ? 0 : c.skipped) + '</div>';
    if (job.lastError) {
      h += '<div class="mt-2 text-danger">' + esc(job.lastError.message || '') + '：' + esc(job.lastError.detail || '') + '</div>';
    }
    return h + '</div>';
  }

  function renderSyncJob(data) {
    var region = document.getElementById('sys-sync');
    if (!region) { return; }
    region.innerHTML = syncJobHtml(data.job, data.outcome) +
      '<div class="mt-2 muted">最近成功：' + esc(data.lastSuccessAt || F.DASH) + '</div>';
  }

  function loadSync() {
    var region = document.getElementById('sys-sync');
    if (!region) { return; }
    if (!syncJobId) {
      region.innerHTML = ui.callout({
        level: 'info',
        text: '勾选上方确认框后点击「立即同步」。同步是有限作业：步骤、计数与日志会在此显示。'
      });
      return;
    }
    return api.runtime.syncStatus(syncJobId).then(function (res) {
      if (!res.ok) { page.present(res, { region: region, retry: loadSync }); return; }
      renderSyncJob(res.data);
    });
  }

  function renderSyncJobs() {
    var region = document.getElementById('sys-sync-jobs');
    if (!region) { return; }
    region.innerHTML = ui.callout({
      level: 'info',
      text: '同步记录由控制面按 job 保存；每次「立即同步」返回 jobId 后在此显示步骤与计数。' +
        'skipped_already_running 与 succeeded 必须区分，跳过不计一次成功同步。'
    });
  }

  function runSync() {
    var box = document.getElementById('sync-confirm');
    var region = document.getElementById('sys-sync');
    if (!box || !box.checked) {
      ui.toast('请先确认同步前清理', 'warn', {
        detail: '必须勾选「我已知悉：同步前会自动清理原图」后才能发起同步。'
      });
      if (box) { box.focus(); }
      return;
    }
    region.innerHTML = '<div class="inline-busy">' + ui.spinner(14) + '<span>正在发起同步…</span></div>';
    api.runtime.syncNow({
      requestId: 'sync-' + Date.now().toString(36),
      confirmPrecleanup: true
    }).then(function (res) {
      if (!res.ok) { page.present(res, { region: region, retry: runSync }); return; }
      syncJobId = res.data.job.jobId;
      ui.toast('同步已受理', 'ok', { detail: '步骤与计数会随轮询更新；同步前清理已执行。' });
      loadSync();
      if (syncPoller) { syncPoller.destroy(); }
      syncPoller = page.createPoller('sync', function () {
        return api.runtime.syncStatus(syncJobId);
      }, function (r) {
        if (r.ok) { page.silentRefresh(region, function () { renderSyncJob(r.data); }); }
      }, (TRIP.config().poll || {}).runtime || 10000);
      syncPoller.start(true);
    });
  }

  function loadSyncJobs() { renderSyncJobs(); }

  /* ================= 运行控制视图（R7 / R3 预检 / 有效配置） ================= */

  function loadRuntime() {
    var analyzerRegion = document.getElementById('sys-analyzer');
    var configRegion = document.getElementById('sys-config');
    if (!analyzerRegion) { return; }
    ui.renderSkeleton(analyzerRegion, { rows: 3 });
    return Promise.all([api.runtime.analyzerStatus(), api.pipeline.capabilities()]).then(function (rs) {
      var a = rs[0], c = rs[1];
      if (a.ok) {
        var d = a.data;
        analyzerRegion.innerHTML = ui.kvList([
          { label: '期望状态', value: d.desiredState || F.DASH },
          { label: '实际状态', html: d.actualState === 'running'
            ? ui.badge('online', { text: '运行中', tone: 'ok', icon: 'check' })
            : ui.badge('unknown', { text: '未运行', tone: 'neutral', icon: 'minus' }) },
          { label: '托管者', value: d.managedBy === 'supervisor' ? (d.supervisor || '总控守护循环') : '外部' },
          { label: '心跳', value: d.heartbeatAt || F.DASH },
          { label: '最近分析', value: d.lastAnalysisAt || F.DASH },
          { label: '积压', value: String(d.backlog || 0) + ' 个 group 文件' }
        ]) + ui.callout({
          level: 'warn',
          title: '分析器启停未开放',
          text: d.managedBy === 'supervisor'
            ? '分析器当前由总控守护循环托管，直接停止会被自动复活；控制面在未显式接管前返回 6010。显式接管属 R2，本期不提供入口。'
            : '分析器接管与启停属 R2，本期不提供入口（控制面返回 6006）。'
        }) +
        '<div class="mt-2"><button type="button" class="btn btn--sm btn--ghost" disabled aria-disabled="true">' +
        '启动 / 停止（未接管，不可用）</button></div>';
      } else {
        page.present(a, { region: analyzerRegion, retry: loadRuntime });
      }

      if (c.ok && configRegion) { renderConfigDiff(c.data); }
      else if (configRegion) { page.present(c, { region: configRegion, retry: loadRuntime }); }
    });
  }

  function renderConfigDiff(caps) {
    var region = document.getElementById('sys-config');
    var declared = caps.declared || {};
    var effective = caps.effective || {};
    var keys = ['pipeline_mode', 'model', 'independent_vl_verification', 'three_frame_interval_seconds', 'event_quiet_minutes'];
    var rows = '';
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var dv = declared[k];
      var ev = effective[k];
      var diff = String(dv) !== String(ev);
      rows += '<tr><td class="mono">' + esc(k) + '</td><td>' + esc(dv === undefined ? F.DASH : String(dv)) +
        '</td><td class="' + (diff ? 'config-diff__diff' : '') + '">' +
        esc(ev === undefined ? F.DASH : String(ev)) + '</td>' +
        '<td>' + (diff ? '不一致' : '一致') + '</td></tr>';
    }
    region.innerHTML = '<table class="config-diff"><thead><tr><th scope="col">配置项</th>' +
      '<th scope="col">声明值（tot_settings.json）</th><th scope="col">实际生效值</th>' +
      '<th scope="col">是否一致</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<div class="mt-3">' + ui.callout({
        level: 'warn',
        title: '声明配置当前没有读取者',
        text: 'tot_settings.json 的 pipeline_mode / 模型 / 1 秒三帧间隔均未接线；' +
          '真实参数来自分析器脚本参数与截图适配器固定值。因此不据此开放异常类型或模型开关。'
      }) + '</div>';
  }

  function runCleanupDry() {
    var region = document.getElementById('sys-cleanup');
    if (!region) { return; }
    region.innerHTML = '<div class="inline-busy">' + ui.spinner(14) + '<span>正在只读预检…</span></div>';
    api.runtime.cleanup({ requestId: 'clean-' + Date.now().toString(36), dryRun: true }).then(function (res) {
      if (!res.ok) { page.present(res, { region: region, retry: runCleanupDry }); return; }
      var d = res.data;
      var h = ui.callout({
        level: 'warn',
        title: '只读预检完成（未删除任何文件）',
        text: '候选 ' + d.candidates + ' 个文件，约 ' + Math.round((d.candidateBytes || 0) / 1048576) + ' MB。' +
          '策略哈希 ' + d.policyHash + '。'
      });
      var notes = d.notes || [];
      h += '<ul class="bullet-list mt-2">';
      for (var i = 0; i < notes.length; i++) { h += '<li>' + esc(notes[i]) + '</li>'; }
      h += '</ul>';
      h += '<div class="mt-2">' + ui.table({
        caption: '清理根目录',
        head: [{ label: '根目录' }, { label: '保留小时' }, { label: '单目录上限' }, { label: '根上限' }],
        rows: (d.roots || []).map(function (r) {
          return { cells: ['<span class="mono">' + esc(r.path) + '</span>', esc(r.keep_hours === undefined ? r.keepHours : r.keep_hours),
            esc(r.max_images_per_folder === undefined ? r.maxImagesPerFolder : r.max_images_per_folder),
            esc(r.max_images === undefined ? r.maxImages : r.max_images)] };
        }),
        empty: '没有清理根目录'
      }) + '</div>';
      h += '<div class="mt-2 muted">带策略哈希的二次确认与执行属 R2，本期不提供执行入口。</div>';
      region.innerHTML = h;
    });
  }

  function bindViews() {
    var tabs = D.$$('.view-tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener('click', function () {
        var name = this.getAttribute('data-view');
        try { window.location.hash = name === 'overview' ? '' : name; } catch (e) { /* file:// 降级 */ }
        showView(name);
      });
    }
    var syncBtn = document.getElementById('btn-sync');
    if (syncBtn) { syncBtn.addEventListener('click', runSync); }
    var cleanBtn = document.getElementById('btn-clean-dry');
    if (cleanBtn) { cleanBtn.addEventListener('click', runCleanupDry); }
  }

  function reloadAll() {
    api = TRIP.api;
    page.renderSource();
    renderCatalogue();
    loadOverview();
    loadErrors();
  }

  function init() {
    regions = {
      metrics: D.$('#sys-metrics'),
      env: D.$('#sys-env'),
      subsystems: D.$('#sys-subsystems'),
      errors: D.$('#sys-errors'),
      catalogue: D.$('#sys-catalogue'),
      faults: D.$('#sys-faults')
    };
    bindControls();
    bindViews();
    renderFaults();
    renderCatalogue();
    renderSyncJobs();

    /*
     * Q-A2：扩展契约模块（K/R/L）加载完成后必须重渲染目录，
     * 保证接口目录稳定显示全部 77 条，而不是停在首帧的 43 条。
     */
    TRIP.bus.on('api:modules', function () { renderCatalogue(); });

    page.boot({
      nav: 'system',
      onRefresh: function () { loadOverview(); loadErrors(); },
      onHash: function (hash) { showView(hash); }
    });
    loadOverview();
    loadErrors();

    /* 直接带 #sync / #runtime 打开时进入对应视图 */
    var hash = String(window.location.hash || '').replace(/^#/, '');
    if (hash === 'sync' || hash === 'runtime') { showView(hash); }

    window.addEventListener('beforeunload', function () {
      if (syncPoller) { syncPoller.destroy(); }
    });
  }

  D.ready(init);
})(window.TRIP = window.TRIP || {});
