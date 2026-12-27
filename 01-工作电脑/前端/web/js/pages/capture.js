/*
 * 实时视频流采集中心（DXcam / MJPEG 升级版 · 完整接入 K1~K16 控制面契约）
 *
 * 严格遵循 Chromium 80 / ES5 规范，零第三方前端依赖，离线可用。
 */
(function (TRIP) {
  'use strict';

  var esc = TRIP.dom.escapeHtml;
  var ui = TRIP.ui;

  var state = {
    tasks: [],
    stats: {},
    coverage: {},
    config: null,
    channels: [],
    filterState: '',
    searchText: '',
    gridCols: 2,
    streamFps: 10,
    previewPaused: false,
    streamNonce: 1,
    activeStreamCards: {},
    pollTimer: null,
    selectionId: null,
    selectionTimer: null,
    busy: false
  };

  function makeRequestId(prefix) {
    return (prefix || 'cap') + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  }

  function isLiveMode() {
    var cfg = TRIP.config() || {};
    var ov = cfg.endpoints && cfg.endpoints.moduleOverrides ? cfg.endpoints.moduleOverrides.capture : null;
    if (ov) { return ov === 'live'; }
    return cfg.dataSource === 'live';
  }

  function baseUrl() {
    var cfg = TRIP.config() || {};
    return String(cfg.baseUrl || '').replace(/\/+$/, '');
  }

  function toastMsg(msg, level) {
    if (ui && typeof ui.toast === 'function') {
      ui.toast(msg, level || 'info');
    }
  }

  function stateLabel(s) {
    return {
      not_started: '未启动',
      running: '运行中',
      paused: '已暂停',
      failed: '失败',
      completed: '已完成'
    }[s] || (s || '未知');
  }

  function stateTone(s) {
    return {
      running: 'ok',
      paused: 'warn',
      failed: 'danger',
      completed: 'info',
      not_started: 'neutral'
    }[s] || 'neutral';
  }

  function healthBadgeHtml(progress) {
    var h = progress && progress.health ? progress.health : 'unknown';
    if (h === 'normal') { return ui.badge('normal', { text: '落盘正常', tone: 'ok' }); }
    if (h === 'stale') { return ui.badge('stale', { text: '产出滞后', tone: 'warn' }); }
    return ui.badge('unknown', { text: '待检测', tone: 'neutral' });
  }

  function engineBadgeHtml(engine, live) {
    if (!live) {
      return ui.badge('mock', { text: '模拟实时流', tone: 'info', icon: 'camera' });
    }
    if (engine === 'dxcam') {
      return ui.badge('dxcam', { text: 'DXcam 实时流', tone: 'ok', icon: 'activity' });
    }
    return ui.badge('gdi', { text: 'GDI 兼容模式', tone: 'warn', icon: 'camera' });
  }

  function resolveCaptureImageUrl(cap) {
    if (!cap) { return ''; }
    if (cap.url) { return cap.url; }
    if (cap.imageId && isLiveMode()) {
      return baseUrl() + '/api/capture/images/' + encodeURIComponent(cap.imageId);
    }
    return '';
  }

  function resolveStreamUrl(task) {
    if (!isLiveMode()) {
      return resolveCaptureImageUrl(task.latestCapture) || 'assets/img/cam-upstream.jpg';
    }
    var path = task.streamUrl || ('/api/capture/tasks/' + encodeURIComponent(task.taskId) + '/stream');
    var sep = path.indexOf('?') >= 0 ? '&' : '?';
    return baseUrl() + path + sep + 'fps=' + encodeURIComponent(state.streamFps) + '&quality=75&n=' + state.streamNonce;
  }

  /* ---------------- 引擎徽标与 KPI ---------------- */

  function renderEngineHeader() {
    var host = document.getElementById('capture-engine-badge');
    var banner = document.getElementById('capture-banner');
    if (!host) { return; }

    var live = isLiveMode();
    if (!live) {
      host.innerHTML = ui.badge('mock', { text: '离线模拟模式', tone: 'info', icon: 'camera' });
      if (banner) {
        banner.innerHTML = '<div class="capture-sim-note" style="margin-bottom:14px;">当前为内置模拟数据演示模式，实时监控预览展示示例画面；在工作电脑通过「启动-控制面.bat」打开即可接入真实 DXcam 实时监控流。</div>';
      }
      return;
    }

    var dxcam = state.config && state.config.dxcam ? state.config.dxcam : null;
    if (dxcam && dxcam.available) {
      var label = 'DXcam 实时流引擎 (' + (dxcam.backend || 'dxcam') + ' / ' + (dxcam.encoder || 'jpeg') + ')';
      host.innerHTML = ui.badge('dxcam', { text: label, tone: 'ok', icon: 'activity' });
      if (banner) { banner.innerHTML = ''; }
    } else {
      host.innerHTML = ui.badge('gdi', { text: 'GDI 兼容模式', tone: 'warn', icon: 'info' });
      if (banner) {
        var reason = (dxcam && dxcam.reason) ? dxcam.reason : '未检测到 DXcam 运行依赖，当前自动使用 GDI 兼容模式。';
        banner.innerHTML = '<div class="capture-sim-note" style="margin-bottom:14px;">' + esc(reason) + '</div>';
      }
    }
  }

  function renderKpis() {
    var host = document.getElementById('capture-kpis');
    if (!host) { return; }
    var st = state.stats || {};
    var cov = state.coverage || {};
    var total = st.total !== undefined ? st.total : state.tasks.length;
    var running = st.running || 0;
    var stale = st.healthStale || st.health_stale || 0;
    var failed = st.failed || 0;
    var bound = cov.bound !== undefined ? cov.bound : 0;
    var chanTotal = cov.total !== undefined ? cov.total : (state.channels.length || 14);
    var covPct = cov.coverage !== null && cov.coverage !== undefined ? (cov.coverage + '%') : '--';

    var dxcamAvail = state.config && state.config.dxcam && state.config.dxcam.available;
    var engineText = !isLiveMode() ? '模拟演示' : (dxcamAvail ? 'DXGI 实时流' : 'GDI 兜底');
    var engineSub = !isLiveMode()
      ? '支持全流程界面交互演练'
      : (dxcamAvail ? ('同屏共享采集 · 目标 ' + state.streamFps + ' FPS') : '安装 dxcam 离线轮子后自动切换');

    host.innerHTML =
      '<div class="cap-kpi-col"><div class="cap-kpi">' +
        '<div class="cap-kpi__label">运行中实时流</div>' +
        '<div class="cap-kpi__value">' + esc(running) + ' <span class="muted" style="font-size:13px;font-weight:400;">/ ' + esc(total) + ' 任务</span></div>' +
        '<div class="cap-kpi__sub">实时 MJPEG 预览与 5 秒落盘并行</div>' +
      '</div></div>' +
      '<div class="cap-kpi-col"><div class="cap-kpi">' +
        '<div class="cap-kpi__label">球机通道绑定覆盖</div>' +
        '<div class="cap-kpi__value">' + esc(bound) + ' / ' + esc(chanTotal) + ' <span class="muted" style="font-size:13px;font-weight:400;">(' + esc(covPct) + ')</span></div>' +
        '<div class="cap-kpi__sub">单通道唯一绑定，输出目录自动派生</div>' +
      '</div></div>' +
      '<div class="cap-kpi-col"><div class="cap-kpi">' +
        '<div class="cap-kpi__label">当前采集引擎</div>' +
        '<div class="cap-kpi__value" style="font-size:18px;">' + esc(engineText) + '</div>' +
        '<div class="cap-kpi__sub">' + esc(engineSub) + '</div>' +
      '</div></div>' +
      '<div class="cap-kpi-col"><div class="cap-kpi">' +
        '<div class="cap-kpi__label">产物健康告警</div>' +
        '<div class="cap-kpi__value">' + esc(stale + failed) + '</div>' +
        '<div class="cap-kpi__sub">滞后 ' + esc(stale) + ' 路 · 失败 ' + esc(failed) + ' 路</div>' +
      '</div></div>';
  }

  /* ---------------- 实时监控视频流画廊（无闪烁增量更新） ---------------- */

  function renderStreamWall(forceRebuild) {
    var wall = document.getElementById('stream-wall');
    var sub = document.getElementById('stream-wall-sub');
    if (!wall) { return; }

    wall.className = 'cap-stream-grid cap-stream-grid--cols-' + state.gridCols;

    var runningTasks = [];
    var i;
    for (i = 0; i < state.tasks.length; i++) {
      if (state.tasks[i].state === 'running') {
        runningTasks.push(state.tasks[i]);
      }
    }

    if (sub) {
      if (state.previewPaused) {
        sub.textContent = '实时画面预览已暂停（后台采集与 5 秒落盘不受影响）';
      } else if (runningTasks.length > 0) {
        sub.textContent = '正在实时展示 ' + runningTasks.length + ' 路运行中的监控画面 · 目标预览帧率 ' + state.streamFps + ' FPS';
      } else {
        sub.textContent = '当前没有运行中的采集任务，请在下方任务列表中试拍并启动任务';
      }
    }

    if (runningTasks.length === 0) {
      state.activeStreamCards = {};
      wall.innerHTML = '<div style="width:100%;padding:28px 16px;text-align:center;color:var(--text-tertiary);">' +
        '暂无运行中的监控视频流。点击右上角「新建采集任务」或启动下方已有任务，实时画面将自动接入此处。' +
      '</div>';
      return;
    }

    if (state.previewPaused) {
      state.activeStreamCards = {};
      wall.innerHTML = '<div style="width:100%;padding:28px 16px;text-align:center;color:var(--text-secondary);">' +
        '实时预览已暂停以节省前端带宽；' + runningTasks.length + ' 路任务仍在后台稳定运行。点击「恢复预览」继续观看。' +
      '</div>';
      return;
    }

    var currentIds = {};
    for (i = 0; i < runningTasks.length; i++) {
      currentIds[runningTasks[i].taskId] = true;
    }

    var needRebuild = !!forceRebuild;
    if (!needRebuild) {
      var existingCount = 0;
      var k;
      for (k in state.activeStreamCards) {
        if (Object.prototype.hasOwnProperty.call(state.activeStreamCards, k)) {
          existingCount++;
          if (!currentIds[k]) { needRebuild = true; break; }
        }
      }
      if (!needRebuild && existingCount !== runningTasks.length) {
        needRebuild = true;
      }
    }

    var live = isLiveMode();
    if (needRebuild) {
      state.activeStreamCards = {};
      var html = '';
      for (i = 0; i < runningTasks.length; i++) {
        var t = runningTasks[i];
        var prog = t.progress || {};
        var isStale = prog.health === 'stale';
        var dotCls = !live ? 'cap-live-dot cap-live-dot--sim' : (isStale ? 'cap-live-dot cap-live-dot--stale' : 'cap-live-dot');
        var liveText = !live ? 'SIM LIVE · ' + state.streamFps + ' FPS' : ('LIVE · ' + (t.streamFps || state.streamFps) + ' FPS');
        var src = resolveStreamUrl(t);
        var regionText = t.region ? (t.region.width + '×' + t.region.height + ' @ (' + t.region.x + ',' + t.region.y + ')') : '--';

        html += '<div class="cap-stream-col" data-stream-col="' + esc(t.taskId) + '">' +
          '<div class="cap-stream-card">' +
            '<div class="cap-stream-card__head">' +
              '<div style="min-width:0;">' +
                '<div class="cap-stream-card__title">' + esc(t.name) + '</div>' +
                '<div class="cap-stream-card__sub">' + esc(t.channelFolder) + ' · ' + esc(regionText) + '</div>' +
              '</div>' +
              '<div class="cap-stream-card__badges">' +
                engineBadgeHtml(t.captureEngine, live) +
                '<span data-stream-health="' + esc(t.taskId) + '">' + healthBadgeHtml(prog) + '</span>' +
              '</div>' +
            '</div>' +
            '<div class="cap-stream-stage">' +
              '<img class="cap-stream-stage__img" data-stream-img="' + esc(t.taskId) + '" src="' + esc(src) + '" alt="' + esc(t.name) + ' 实时画面">' +
              '<div class="cap-stream-stage__hud">' +
                '<span class="cap-live-pill" data-stream-hud="' + esc(t.taskId) + '"><span class="' + dotCls + '"></span>' + esc(liveText) + '</span>' +
                '<span class="cap-live-pill" data-stream-count="' + esc(t.taskId) + '">已落盘 ' + esc(prog.capturedCount || 0) + ' 帧</span>' +
              '</div>' +
              '<div class="cap-stream-stage__fallback" data-stream-err="' + esc(t.taskId) + '" hidden>' +
                '<div>视频流连接中断或尚未出帧</div>' +
                '<button type="button" class="btn btn--sm btn--primary" style="margin-top:8px;" data-action="reconnect" data-id="' + esc(t.taskId) + '">重新连接视频流</button>' +
              '</div>' +
            '</div>' +
            '<div class="cap-stream-card__foot">' +
              '<span data-stream-time="' + esc(t.taskId) + '">最近落盘：' + esc(prog.lastCaptureAt || '等待首帧') + '</span>' +
              '<div class="cap-stream-card__actions">' +
                '<button type="button" class="btn btn--sm" data-action="trial" data-id="' + esc(t.taskId) + '">试拍</button>' +
                '<button type="button" class="btn btn--sm" data-action="pause" data-id="' + esc(t.taskId) + '">暂停</button>' +
                '<button type="button" class="btn btn--sm btn--danger" data-action="stop" data-id="' + esc(t.taskId) + '">停止</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>';
        state.activeStreamCards[t.taskId] = true;
      }
      wall.innerHTML = html;

      // 绑定图片断流回退监听
      var imgs = wall.querySelectorAll('img[data-stream-img]');
      for (i = 0; i < imgs.length; i++) {
        (function (imgEl) {
          var tid = imgEl.getAttribute('data-stream-img');
          var errBox = wall.querySelector('[data-stream-err="' + tid + '"]');
          imgEl.addEventListener('error', function () {
            if (errBox) { errBox.hidden = false; }
          });
          imgEl.addEventListener('load', function () {
            if (errBox) { errBox.hidden = true; }
          });
        })(imgs[i]);
      }
      return;
    }

    // 仅就地更新 HUD 文本与健康徽标，绝不刷新 <img>.src，避免 MJPEG 画面闪烁
    for (i = 0; i < runningTasks.length; i++) {
      var rt = runningTasks[i];
      var rp = rt.progress || {};
      var hEl = wall.querySelector('[data-stream-health="' + rt.taskId + '"]');
      if (hEl) { hEl.innerHTML = healthBadgeHtml(rp); }
      var cEl = wall.querySelector('[data-stream-count="' + rt.taskId + '"]');
      if (cEl) { cEl.textContent = '已落盘 ' + (rp.capturedCount || 0) + ' 帧'; }
      var tEl = wall.querySelector('[data-stream-time="' + rt.taskId + '"]');
      if (tEl) { tEl.textContent = '最近落盘：' + (rp.lastCaptureAt || '等待首帧'); }
      var hudEl = wall.querySelector('[data-stream-hud="' + rt.taskId + '"]');
      if (hudEl) {
        var staleNow = rp.health === 'stale';
        var dCls = !live ? 'cap-live-dot cap-live-dot--sim' : (staleNow ? 'cap-live-dot cap-live-dot--stale' : 'cap-live-dot');
        var lTxt = !live ? 'SIM LIVE · ' + state.streamFps + ' FPS' : ('LIVE · ' + (rt.streamFps || state.streamFps) + ' FPS');
        hudEl.innerHTML = '<span class="' + dCls + '"></span>' + esc(lTxt);
      }
    }
  }

  /* ---------------- 采集任务表格（K1~K16） ---------------- */

  function filteredTasks() {
    var out = [];
    var q = String(state.searchText || '').trim().toLowerCase();
    var i;
    for (i = 0; i < state.tasks.length; i++) {
      var t = state.tasks[i];
      if (state.filterState && t.state !== state.filterState) { continue; }
      if (q) {
        var hay = [t.name, t.channelFolder, t.taskId, t.state].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) { continue; }
      }
      out.push(t);
    }
    return out;
  }

  function renderTaskTable() {
    var tbody = document.getElementById('task-table-body');
    var hint = document.getElementById('task-count-hint');
    if (!tbody) { return; }

    var rows = filteredTasks();
    if (hint) {
      hint.textContent = '显示 ' + rows.length + ' / 共 ' + state.tasks.length + ' 路任务';
    }

    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="table__empty">没有符合条件的采集任务。</td></tr>';
      return;
    }

    var live = isLiveMode();
    var html = '';
    var i;
    for (i = 0; i < rows.length; i++) {
      var t = rows[i];
      var prog = t.progress || {};
      var act = t.actions || {};
      var trialOk = !t.trial || t.trial.ok !== false;
      var region = t.region || {};
      var regionStr = region.width ? (region.width + '×' + region.height + ' (X:' + region.x + ', Y:' + region.y + ')') : '--';
      var dispStr = region.displayId ? ('显示器 ' + region.displayId) : '自动匹配显示器';

      var errNote = '';
      if (t.lastError && t.lastError.detail) {
        errNote = '<div class="table__sub" style="color:var(--danger);">' + esc(t.lastError.detail) + '</div>';
      } else if (prog.health === 'stale' && prog.healthReason) {
        errNote = '<div class="table__sub" style="color:var(--warn);">' + esc(prog.healthReason) + '</div>';
      }

      var btns = '';
      btns += '<button type="button" class="btn btn--sm" data-action="trial" data-id="' + esc(t.taskId) + '">试拍</button>';
      if (act.canStart) {
        var disAttr = !trialOk ? ' disabled title="' + esc(t.trial.reason || '请先完成单路试拍') + '"' : '';
        btns += '<button type="button" class="btn btn--sm btn--primary" data-action="start" data-id="' + esc(t.taskId) + '"' + disAttr + '>启动</button>';
      }
      if (act.canPause) {
        btns += '<button type="button" class="btn btn--sm" data-action="pause" data-id="' + esc(t.taskId) + '">暂停</button>';
      }
      if (act.canStop) {
        btns += '<button type="button" class="btn btn--sm btn--danger" data-action="stop" data-id="' + esc(t.taskId) + '">停止</button>';
      }
      if (act.canEdit) {
        btns += '<button type="button" class="btn btn--sm btn--ghost" data-action="edit" data-id="' + esc(t.taskId) + '">编辑</button>';
      }
      btns += '<button type="button" class="btn btn--sm btn--ghost" data-action="logs" data-id="' + esc(t.taskId) + '">日志</button>';
      if (act.canDelete) {
        btns += '<button type="button" class="btn btn--sm btn--ghost" data-action="delete" data-id="' + esc(t.taskId) + '">删除</button>';
      }

      var trialHint = '';
      if (act.canStart && !trialOk) {
        trialHint = '<div class="table__sub" style="color:var(--warn);">启动前需先点击「试拍」确认画面与通道一致</div>';
      }

      html += '<tr>' +
        '<td>' +
          '<div class="table__primary">' + esc(t.name) + '</div>' +
          '<div class="table__sub">' + esc(t.channelFolder) + '</div>' +
        '</td>' +
        '<td>' +
          '<div>' + esc(regionStr) + '</div>' +
          '<div class="table__sub">' + esc(dispStr) + '</div>' +
        '</td>' +
        '<td>' +
          '<div>' + ui.badge(t.state, { text: stateLabel(t.state), tone: stateTone(t.state) }) + '</div>' +
          '<div class="table__sub" style="margin-top:4px;">' + engineBadgeHtml(t.captureEngine, live) + '</div>' +
        '</td>' +
        '<td>' +
          '<div>已落盘 <strong>' + esc(prog.capturedCount || 0) + '</strong> 帧 · ' + healthBadgeHtml(prog) + '</div>' +
          '<div class="table__sub">最近：' + esc(prog.lastCaptureAt || '暂无') + ' · 间隔 ' + esc((t.intervalMs || 5000) / 1000) + ' 秒</div>' +
          errNote +
        '</td>' +
        '<td>' +
          '<div class="cap-row-actions">' + btns + '</div>' +
          trialHint +
        '</td>' +
      '</tr>';
    }
    tbody.innerHTML = html;
  }

  /* ---------------- 数据拉取 ---------------- */

  function loadAll(forceStreamRebuild) {
    return Promise.all([
      TRIP.api.capture.list({ pageSize: 100 }),
      TRIP.api.capture.config(),
      TRIP.api.cameras.channelCatalog({ pageSize: 100 })
    ]).then(function (results) {
      var listRes = results[0];
      var cfgRes = results[1];
      var chRes = results[2];

      if (cfgRes && cfgRes.ok && cfgRes.data) {
        state.config = cfgRes.data;
      }
      if (chRes && chRes.ok && chRes.data) {
        state.channels = chRes.data.items || [];
      }
      if (listRes && listRes.ok && listRes.data) {
        state.tasks = listRes.data.items || [];
        state.stats = listRes.data.stats || {};
        state.coverage = listRes.data.coverage || {};
      } else if (listRes && !listRes.ok) {
        toastMsg(listRes.detail || listRes.message || '读取采集任务失败', 'error');
      }

      renderEngineHeader();
      renderKpis();
      renderStreamWall(!!forceStreamRebuild);
      renderTaskTable();
    });
  }

  function findTask(taskId) {
    var i;
    for (i = 0; i < state.tasks.length; i++) {
      if (state.tasks[i].taskId === taskId) { return state.tasks[i]; }
    }
    return null;
  }

  /* ---------------- 任务控制动作（K5~K10） ---------------- */

  function doTaskAction(action, taskId) {
    var task = findTask(taskId);
    if (!task) { return; }

    if (action === 'reconnect') {
      state.streamNonce += 1;
      renderStreamWall(true);
      toastMsg('正在重新连接「' + task.name + '」的实时视频流…', 'info');
      return;
    }

    if (action === 'edit') {
      openTaskModal(task);
      return;
    }

    if (action === 'logs') {
      showTaskLogs(task);
      return;
    }

    if (action === 'trial') {
      toastMsg('正在对「' + task.name + '」执行单路试拍…', 'info');
      TRIP.api.capture.captureOnce({
        taskId: taskId,
        requestId: makeRequestId('trial')
      }).then(function (res) {
        if (!res || !res.ok) {
          toastMsg((res && (res.detail || res.message)) || '单路试拍失败', 'error');
          return;
        }
        // 控制面为异步作业时等待片刻再读取最新任务详情与试拍图
        var delay = (res.data && res.data.ackPending) ? 1200 : 150;
        setTimeout(function () {
          TRIP.api.capture.detail({ taskId: taskId }).then(function (dRes) {
            loadAll(false);
            var latest = (dRes && dRes.ok && dRes.data) ? (dRes.data.latestCapture || (dRes.data.task && dRes.data.task.latestCapture)) : null;
            if (!latest && res.data && res.data.image) { latest = res.data.image; }
            showTrialPreview(task, latest);
          });
        }, delay);
      });
      return;
    }

    if (action === 'start') {
      TRIP.api.capture.start({
        taskId: taskId,
        version: task.version,
        requestId: makeRequestId('start')
      }).then(function (res) {
        if (!res || !res.ok) {
          toastMsg((res && (res.detail || res.message)) || '启动任务失败', 'error');
          return;
        }
        toastMsg('已提交启动「' + task.name + '」实时视频流采集。', 'ok');
        setTimeout(function () { loadAll(true); }, 600);
      });
      return;
    }

    if (action === 'pause') {
      TRIP.api.capture.pause({
        taskId: taskId,
        version: task.version,
        requestId: makeRequestId('pause')
      }).then(function (res) {
        if (!res || !res.ok) {
          toastMsg((res && (res.detail || res.message)) || '暂停任务失败', 'error');
          return;
        }
        toastMsg('已暂停「' + task.name + '」。', 'info');
        setTimeout(function () { loadAll(true); }, 500);
      });
      return;
    }

    if (action === 'stop') {
      TRIP.api.capture.stop({
        taskId: taskId,
        version: task.version,
        requestId: makeRequestId('stop')
      }).then(function (res) {
        if (!res || !res.ok) {
          toastMsg((res && (res.detail || res.message)) || '停止任务失败', 'error');
          return;
        }
        toastMsg('已停止「' + task.name + '」。', 'info');
        setTimeout(function () { loadAll(true); }, 500);
      });
      return;
    }

    if (action === 'delete') {
      if (!window.confirm('确认删除采集任务「' + task.name + '」？已落盘的历史图片不会被删除。')) {
        return;
      }
      TRIP.api.capture.remove({
        taskId: taskId,
        version: task.version,
        requestId: makeRequestId('del')
      }).then(function (res) {
        if (!res || !res.ok) {
          toastMsg((res && (res.detail || res.message)) || '删除任务失败', 'error');
          return;
        }
        toastMsg('已删除任务「' + task.name + '」。', 'ok');
        loadAll(true);
      });
    }
  }

  /* ---------------- 试拍预览与日志弹窗 ---------------- */

  function openInfoModal(title, bodyHtml) {
    var bg = document.getElementById('info-modal-backdrop');
    var tEl = document.getElementById('info-modal-title');
    var bEl = document.getElementById('info-modal-body');
    if (!bg || !tEl || !bEl) { return; }
    tEl.textContent = title;
    bEl.innerHTML = bodyHtml;
    bg.hidden = false;
  }

  function closeInfoModal() {
    var bg = document.getElementById('info-modal-backdrop');
    if (bg) { bg.hidden = true; }
  }

  function showTrialPreview(task, latest) {
    var imgUrl = resolveCaptureImageUrl(latest);
    var html = '';
    if (imgUrl) {
      html += '<img class="cap-preview-img" src="' + esc(imgUrl) + '" alt="单路试拍预览">';
    } else {
      html += '<div class="capture-sim-note">试拍作业已提交，暂未生成预览图；请稍后刷新查看或再次试拍。</div>';
    }
    html += '<div style="margin-top:12px;font-size:13px;">' +
      '<div><strong>任务名称：</strong>' + esc(task.name) + '</div>' +
      '<div style="margin-top:4px;"><strong>绑定通道目录：</strong>' + esc(task.channelFolder) + '</div>' +
      '<div style="margin-top:4px;"><strong>输出根目录：</strong>' + esc(task.outputRoot) + '</div>' +
      '<div style="margin-top:4px;"><strong>试拍时间：</strong>' + esc((latest && latest.capturedAt) || '刚刚') + '</div>' +
      '<div class="capture-hint" style="margin-top:8px;">请核对画面与「桩号—侧别—方向—目录」一致，确认无误后即可点击该任务的「启动」按钮开启实时视频流。</div>' +
    '</div>';
    openInfoModal('单路试拍核验 · ' + task.name, html);
  }

  function showTaskLogs(task) {
    openInfoModal('任务运行日志 · ' + task.name, '<div class="muted">正在加载日志…</div>');
    TRIP.api.capture.logs({ taskId: task.taskId, limit: 80 }).then(function (res) {
      if (!res || !res.ok || !res.data) {
        openInfoModal('任务运行日志 · ' + task.name, '<div class="muted">读取日志失败。</div>');
        return;
      }
      var entries = res.data.entries || [];
      if (entries.length === 0) {
        openInfoModal('任务运行日志 · ' + task.name, '<div class="muted">当前任务暂无运行日志。</div>');
        return;
      }
      var rows = '';
      var i;
      for (i = 0; i < entries.length; i++) {
        var e = entries[i];
        rows += '<div class="cap-log-item">' +
          '<span class="muted">[' + esc(e.at || '') + ']</span> ' +
          '<strong>[' + esc(String(e.level || 'info').toUpperCase()) + ']</strong> ' +
          esc(e.message || '') +
        '</div>';
      }
      openInfoModal('任务运行日志 · ' + task.name, '<div class="cap-log-list">' + rows + '</div>');
    });
  }

  /* ---------------- 新建 / 编辑任务弹窗 + 原生框选（K14~K16） ---------------- */

  function populateChannelOptions(currentFolder) {
    var sel = document.getElementById('f-channel');
    if (!sel) { return; }
    var html = '<option value="">请选择球机通道…</option>';
    var i;
    for (i = 0; i < state.channels.length; i++) {
      var ch = state.channels[i];
      var isBound = ch.bindingStatus === 'bound' && ch.folder !== currentFolder;
      var suffix = isBound ? '（已绑定其他任务）' : '（可用）';
      var selected = (currentFolder && ch.folder === currentFolder) ? ' selected' : '';
      html += '<option value="' + esc(ch.folder) + '"' + selected + '>' +
        esc(ch.folder + ' ' + suffix) +
      '</option>';
    }
    sel.innerHTML = html;
  }

  function openTaskModal(task) {
    var bg = document.getElementById('task-modal-backdrop');
    var title = document.getElementById('task-modal-title');
    if (!bg) { return; }

    var editing = !!task;
    title.textContent = editing ? ('编辑采集任务 · ' + task.name) : '新建实时流采集任务';
    document.getElementById('f-task-id').value = editing ? task.taskId : '';
    document.getElementById('f-task-version').value = editing ? String(task.version) : '0';
    document.getElementById('f-name').value = editing ? task.name : '';
    populateChannelOptions(editing ? task.channelFolder : '');

    var reg = editing && task.region ? task.region : { x: 0, y: 0, width: 960, height: 540 };
    document.getElementById('f-x').value = String(reg.x);
    document.getElementById('f-y').value = String(reg.y);
    document.getElementById('f-w').value = String(reg.width);
    document.getElementById('f-h').value = String(reg.height);

    var defaultRoot = (state.config && state.config.outputRoot) ? state.config.outputRoot : 'D:\\TRIP\\screenshot_inbox';
    document.getElementById('f-output-root').value = editing ? (task.outputRoot || defaultRoot) : defaultRoot;
    document.getElementById('task-form-feedback').textContent = '';
    document.getElementById('native-select-hint').textContent = '';
    document.getElementById('btn-native-cancel').hidden = true;

    bg.hidden = false;
  }

  function stopSelectionPoll() {
    if (state.selectionTimer) {
      clearInterval(state.selectionTimer);
      state.selectionTimer = null;
    }
    state.selectionId = null;
    var cancelBtn = document.getElementById('btn-native-cancel');
    var startBtn = document.getElementById('btn-native-select');
    if (cancelBtn) { cancelBtn.hidden = true; }
    if (startBtn) { startBtn.disabled = false; }
  }

  function closeTaskModal() {
    if (state.selectionId) {
      TRIP.api.capture.cancelNativeSelection({
        selectionId: state.selectionId,
        requestId: makeRequestId('sel-cancel')
      });
      stopSelectionPoll();
    }
    var bg = document.getElementById('task-modal-backdrop');
    if (bg) { bg.hidden = true; }
  }

  function readFormPayload() {
    var folder = document.getElementById('f-channel').value;
    return {
      taskId: document.getElementById('f-task-id').value || undefined,
      name: String(document.getElementById('f-name').value || '').trim(),
      channelFolder: folder,
      outputRoot: document.getElementById('f-output-root').value,
      outputSubdir: folder,
      intervalMs: 5000,
      region: {
        x: parseInt(document.getElementById('f-x').value, 10) || 0,
        y: parseInt(document.getElementById('f-y').value, 10) || 0,
        width: parseInt(document.getElementById('f-w').value, 10) || 0,
        height: parseInt(document.getElementById('f-h').value, 10) || 0
      }
    };
  }

  function startNativeRegionSelect() {
    var hint = document.getElementById('native-select-hint');
    var startBtn = document.getElementById('btn-native-select');
    var cancelBtn = document.getElementById('btn-native-cancel');
    startBtn.disabled = true;
    hint.textContent = '正在工作电脑桌面唤起原生框选层，请切到监控画面拖选区域（Esc 取消）…';

    TRIP.api.capture.startNativeSelection({
      kind: 'region',
      taskId: document.getElementById('f-task-id').value || undefined,
      requestId: makeRequestId('sel')
    }).then(function (res) {
      if (!res || !res.ok || !res.data || !res.data.selectionId) {
        startBtn.disabled = false;
        hint.textContent = (res && (res.detail || res.message)) || '无法启动屏幕框选，可手动填写坐标。';
        return;
      }
      state.selectionId = res.data.selectionId;
      cancelBtn.hidden = false;
      state.selectionTimer = setInterval(function () {
        if (!state.selectionId) { stopSelectionPoll(); return; }
        TRIP.api.capture.nativeSelection({ selectionId: state.selectionId }).then(function (pRes) {
          if (!pRes || !pRes.ok || !pRes.data) { return; }
          var st = pRes.data.status;
          if (st === 'succeeded' && pRes.data.region) {
            var r = pRes.data.region;
            document.getElementById('f-x').value = String(r.x);
            document.getElementById('f-y').value = String(r.y);
            document.getElementById('f-w').value = String(r.width);
            document.getElementById('f-h').value = String(r.height);
            hint.textContent = '已完成屏幕框选：' + r.width + '×' + r.height + ' @ (' + r.x + ', ' + r.y + ')';
            stopSelectionPoll();
          } else if (st === 'cancelled') {
            hint.textContent = '已取消本次屏幕框选。';
            stopSelectionPoll();
          } else if (st === 'failed') {
            hint.textContent = (pRes.data.error && pRes.data.error.detail) || '框选超时或失败。';
            stopSelectionPoll();
          }
        });
      }, 1000);
    });
  }

  function validateFormBinding() {
    var fb = document.getElementById('task-form-feedback');
    var p = readFormPayload();
    if (!p.channelFolder) {
      fb.textContent = '请先选择要绑定的球机通道。';
      return;
    }
    fb.textContent = '正在校验通道绑定与坐标边界…';
    TRIP.api.capture.validateBinding({
      taskId: p.taskId,
      channelFolder: p.channelFolder,
      region: p.region,
      outputRoot: p.outputRoot,
      outputSubdir: p.outputSubdir,
      intervalMs: p.intervalMs
    }).then(function (res) {
      if (!res || !res.ok || !res.data) {
        fb.textContent = (res && (res.detail || res.message)) || '校验请求失败。';
        return;
      }
      if (res.data.valid) {
        fb.textContent = '校验通过：通道、目录与区域坐标均符合要求。';
      } else {
        var errs = res.data.errors || [];
        fb.textContent = errs.length ? (errs[0].message + '：' + errs[0].detail) : '绑定校验未通过。';
      }
    });
  }

  function submitTaskForm() {
    var fb = document.getElementById('task-form-feedback');
    var p = readFormPayload();
    if (!p.name) { fb.textContent = '请填写任务名称。'; return; }
    if (!p.channelFolder) { fb.textContent = '请选择球机通道。'; return; }

    var editingId = document.getElementById('f-task-id').value;
    var version = parseInt(document.getElementById('f-task-version').value, 10) || 0;
    var callPromise;

    if (editingId) {
      callPromise = TRIP.api.capture.update({
        taskId: editingId,
        name: p.name,
        channelFolder: p.channelFolder,
        region: p.region,
        outputRoot: p.outputRoot,
        outputSubdir: p.outputSubdir,
        intervalMs: p.intervalMs,
        version: version,
        requestId: makeRequestId('upd')
      });
    } else {
      callPromise = TRIP.api.capture.create({
        name: p.name,
        channelFolder: p.channelFolder,
        region: p.region,
        outputRoot: p.outputRoot,
        outputSubdir: p.outputSubdir,
        intervalMs: p.intervalMs,
        requestId: makeRequestId('crt')
      });
    }

    callPromise.then(function (res) {
      if (!res || !res.ok) {
        fb.textContent = (res && (res.detail || res.message)) || '保存任务失败。';
        return;
      }
      closeTaskModal();
      toastMsg(editingId ? '采集任务已更新。' : '采集任务已创建，请先点击「试拍」再启动。', 'ok');
      loadAll(true);
    });
  }

  /* ---------------- 兼容旧版多开截图器入口 ---------------- */

  function bindLegacyLauncher() {
    var button = document.getElementById('capture-launch');
    if (!button) { return; }
    if (!window.TRIP_OFFLINE_LIVE || !isLiveMode()) {
      button.disabled = true;
      button.title = '仅在工作电脑控制面 live 模式下可用';
      return;
    }
    button.addEventListener('click', function () {
      button.disabled = true;
      var startedAt = Date.now();
      var requestId = makeRequestId('capture-launch');
      fetch('/api/runtime/screenshot/launch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: requestId })
      }).then(function (r) {
        return r.json();
      }).then(function (payload) {
        if (payload && payload.code === 0) {
          toastMsg(payload.data && payload.data.restored ? '已切回现有旧版截图工具。' : '已启动旧版截图器。', 'info');
        } else {
          toastMsg((payload && (payload.detail || payload.message)) || '启动旧版截图器失败。', 'error');
        }
      }).catch(function () {
        toastMsg('无法联系本机控制面。', 'error');
      }).finally(function () {
        setTimeout(function () { button.disabled = false; }, Math.max(0, 900 - (Date.now() - startedAt)));
      });
    });
  }

  /* ---------------- 事件绑定与初始化 ---------------- */

  function bindEvents() {
    // 顶部新建任务
    var createBtn = document.getElementById('btn-create-task');
    if (createBtn) {
      createBtn.addEventListener('click', function () { openTaskModal(null); });
    }

    // 布局切换
    var gridSw = document.getElementById('stream-grid-switcher');
    if (gridSw) {
      gridSw.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-cols]') : null;
        if (!btn) { return; }
        state.gridCols = parseInt(btn.getAttribute('data-cols'), 10) || 2;
        var all = gridSw.querySelectorAll('button[data-cols]');
        var i;
        for (i = 0; i < all.length; i++) {
          all[i].classList.toggle('is-active', all[i] === btn);
        }
        renderStreamWall(false);
      });
    }

    // 预览帧率切换
    var fpsSel = document.getElementById('stream-fps-select');
    if (fpsSel) {
      fpsSel.addEventListener('change', function () {
        state.streamFps = parseInt(fpsSel.value, 10) || 10;
        state.streamNonce += 1;
        renderKpis();
        renderStreamWall(true);
      });
    }

    // 暂停/恢复预览
    var toggleBtn = document.getElementById('btn-toggle-preview');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', function () {
        state.previewPaused = !state.previewPaused;
        toggleBtn.textContent = state.previewPaused ? '恢复预览' : '暂停预览';
        if (!state.previewPaused) { state.streamNonce += 1; }
        renderStreamWall(true);
      });
    }

    // 状态筛选
    var stFilter = document.getElementById('task-state-filter');
    if (stFilter) {
      stFilter.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-state]') : null;
        if (!btn) { return; }
        state.filterState = btn.getAttribute('data-state') || '';
        var all = stFilter.querySelectorAll('button[data-state]');
        var i;
        for (i = 0; i < all.length; i++) {
          all[i].classList.toggle('is-active', all[i] === btn);
        }
        renderTaskTable();
      });
    }

    // 搜索过滤
    var searchEl = document.getElementById('task-search');
    if (searchEl) {
      searchEl.addEventListener('input', function () {
        state.searchText = searchEl.value || '';
        renderTaskTable();
      });
    }

    // 事件委托：画廊与表格动作按钮
    function onActionClick(ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-action]') : null;
      if (!btn || btn.disabled) { return; }
      doTaskAction(btn.getAttribute('data-action'), btn.getAttribute('data-id'));
    }
    var wall = document.getElementById('stream-wall');
    var tbody = document.getElementById('task-table-body');
    if (wall) { wall.addEventListener('click', onActionClick); }
    if (tbody) { tbody.addEventListener('click', onActionClick); }

    // 新建/编辑弹窗按钮
    document.getElementById('task-modal-close').addEventListener('click', closeTaskModal);
    document.getElementById('task-modal-cancel').addEventListener('click', closeTaskModal);
    document.getElementById('btn-validate-binding').addEventListener('click', validateFormBinding);
    document.getElementById('task-modal-submit').addEventListener('click', submitTaskForm);
    document.getElementById('btn-native-select').addEventListener('click', startNativeRegionSelect);
    document.getElementById('btn-native-cancel').addEventListener('click', function () {
      if (state.selectionId) {
        TRIP.api.capture.cancelNativeSelection({
          selectionId: state.selectionId,
          requestId: makeRequestId('sel-cancel')
        });
      }
      stopSelectionPoll();
      document.getElementById('native-select-hint').textContent = '已取消屏幕框选。';
    });

    // 信息弹窗关闭
    document.getElementById('info-modal-close').addEventListener('click', closeInfoModal);
    document.getElementById('info-modal-ok').addEventListener('click', closeInfoModal);

    // 顶部刷新按钮
    var refreshBtn = document.getElementById('topbar-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        state.streamNonce += 1;
        loadAll(true);
      });
    }

    bindLegacyLauncher();
  }

  TRIP.dom.ready(function () {
    TRIP.page.boot({ nav: 'capture' });
    bindEvents();
    loadAll(true);

    var interval = (TRIP.config() && TRIP.config().poll && TRIP.config().poll.capture) || 5000;
    state.pollTimer = setInterval(function () {
      if (document.hidden) { return; }
      loadAll(false);
    }, interval);
  });
})(window.TRIP);
