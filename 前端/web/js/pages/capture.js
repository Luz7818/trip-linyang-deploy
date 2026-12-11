/*
 * 截图任务中心（capture.html）—— 规格第 4 章。
 *
 * 主流程：选通道 → 选区域/目录 → 校验 → 试拍确认 → 启动。
 *
 * 硬规则：
 *   · 状态与计数全部来自接口层（K1/K3/K11/C6），页面不做任何「完成」推断
 *   · 五态状态机只有五种业务状态；desiredState 与按钮 busy 只是过渡信息
 *   · 启动/暂停/停止必须等 runner ack：按钮点击后不立刻显示「运行中」
 *   · running（进程状态）与 health（产物新鲜度）分开展示；percent 为 null 时不画进度条
 *   · 连续截图只显示计数、心跳、最近/下次时间与新鲜度
 *   · outputSubdir 只读且必须等于 channelFolder
 *   · 原生框选是控制面会话（K14~K16）；x/y/width/height 数字录入始终保留为回退
 *   · mock 下涉及「读屏幕」的能力必须标注 simulated，不得伪装成真实屏幕读取
 *   · pipeline_ready 恒为 false 并写明原因；单路常驻不得被误标为三机组合就绪
 *   · 一个任务的加载/进度不阻塞其他任务；只有当前动作按钮进入 busy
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
  var store = { tasks: [], stats: null, coverage: null, channels: [], config: null, asOf: '' };
  var poller = null;
  var firstLoad = true;

  var STATE_TONE = {
    not_started: 'neutral', running: 'accent', paused: 'info', failed: 'danger', completed: 'ok'
  };
  var STATE_ICON = {
    not_started: 'minus', running: 'activity', paused: 'clock', failed: 'alert', completed: 'check'
  };

  function reqId(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
  }

  /* ================= 状态呈现 ================= */

  function stateBadge(task) {
    var h = ui.badge(task.state, {
      text: task.stateText || task.state, tone: STATE_TONE[task.state] || 'neutral', icon: STATE_ICON[task.state]
    });
    /* 过渡信息：请求已受理但 runner 尚未确认 —— 不是第六种业务状态 */
    if (task.desiredState && task.desiredState !== task.state) {
      h += '<span class="state-pair__pending">' + ui.badge('pending', {
        text: '待确认 → ' + stateText(task.desiredState), tone: 'info', icon: 'clock'
      }) + '</span>';
    }
    return h;
  }

  function stateText(state) {
    var map = { not_started: '未启动', running: '运行中', paused: '已暂停', failed: '失败', completed: '已完成' };
    return map[state] || state;
  }

  /* 进程状态与产物新鲜度必须分开展示 */
  function healthBadge(task) {
    var p = task.progress || {};
    if (task.state !== 'running') {
      return ui.badge('unknown', { text: '新鲜度未知', tone: 'neutral', icon: 'minus' });
    }
    if (p.health === 'stale') {
      return ui.badge('offline', { text: '运行中 · 产出滞后', tone: 'warn', icon: 'alert' });
    }
    if (p.health === 'normal') {
      return ui.badge('online', { text: '产出正常', tone: 'ok', icon: 'check' });
    }
    return ui.badge('unknown', { text: '新鲜度未知', tone: 'neutral', icon: 'info' });
  }

  function bindingBadge(task) {
    if (task.bindingStatus === 'invalid') {
      return ui.badge('offline', { text: '失效绑定', tone: 'danger', icon: 'alert' });
    }
    if (!task.channel) {
      return ui.badge('offline', { text: '通道未登记', tone: 'danger', icon: 'alert' });
    }
    if (task.outputSubdir !== task.channelFolder) {
      return ui.badge('offline', { text: '配置漂移：子目录与通道不一致', tone: 'danger', icon: 'alert' });
    }
    return ui.badge('online', { text: '绑定有效', tone: 'ok', icon: 'check' });
  }

  /* 区域缩略示意：把区域按虚拟屏幕比例画进一个小方块（多屏负坐标同样可画） */
  function regionThumb(region) {
    if (!region) { return F.DASH; }
    var vs = region.virtualScreen || null;
    var w = 96, h = 54;
    var rect;
    if (vs && vs.width > 0 && vs.height > 0) {
      var left = (region.x - vs.x) / vs.width * w;
      var top = (region.y - vs.y) / vs.height * h;
      var rw = Math.max(4, region.width / vs.width * w);
      var rh = Math.max(4, region.height / vs.height * h);
      rect = 'left:' + Math.max(0, Math.min(w - rw, left)).toFixed(1) + 'px;' +
        'top:' + Math.max(0, Math.min(h - rh, top)).toFixed(1) + 'px;' +
        'width:' + rw.toFixed(1) + 'px;height:' + rh.toFixed(1) + 'px;';
    } else {
      rect = 'left:8px;top:8px;width:' + (w - 16) + 'px;height:' + (h - 16) + 'px;';
    }
    return '<div class="region-thumb" role="img" aria-label="区域 ' + esc(region.x + ',' + region.y + ' ' +
      region.width + '×' + region.height) + '"><i class="region-thumb__rect" style="' + rect + '"></i></div>' +
      '<div class="region-thumb__label mono">' + esc(region.x + ', ' + region.y + ' · ' +
        region.width + '×' + region.height) + '</div>';
  }

  function latestCell(task) {
    var img = task.latestCapture;
    if (!img) { return '<span class="muted">尚无截图</span>'; }
    var h = '<div class="table__primary">' + esc(img.capturedAt || F.DASH) + '</div>' +
      '<div class="table__sub mono">' + esc(img.fileName || '') + '</div>';
    if (img.simulated) {
      h += '<div class="table__sub">' + ui.badge('unknown', {
        text: '示例图片（mock 模拟，非真实屏幕读取）', tone: 'neutral', icon: 'info'
      }) + '</div>';
    }
    return h;
  }

  /* 连续任务：计数 + 心跳 + 最近/下次时间；percent 为 null 时不画进度条 */
  function progressCell(task) {
    var p = task.progress || {};
    var h = '<div class="table__primary">已截图 ' + esc(p.capturedCount === undefined ? 0 : p.capturedCount) + ' 张</div>' +
      '<div class="table__sub">目标间隔 ' + esc((p.intervalMs || 5000) / 1000) + ' 秒 · 进度未知（连续任务不给百分比）</div>' +
      '<div class="table__sub">最近 ' + esc(p.lastCaptureAt || F.DASH) +
      (p.nextCaptureAt ? ' · 下次 ' + esc(p.nextCaptureAt) : '') + '</div>';
    if (p.health === 'stale') {
      h += '<div class="table__sub text-warn">' + esc(p.healthReason || '') + '</div>';
    }
    if (p.staleThresholdMs) {
      h += '<div class="table__sub muted">滞后阈值 ' + esc(p.staleThresholdMs / 1000) + ' 秒</div>';
    }
    /* 失败态必须保留失败原因与最后成功时间，不能只显示「未知错误」 */
    if (task.lastError) {
      h += '<div class="table__sub text-danger">' + esc(task.lastError.message || '') +
        '（' + esc(task.lastError.code) + '）：' + esc(task.lastError.detail || '') + '</div>' +
        '<div class="table__sub muted">失败时间 ' + esc(task.lastError.at || F.DASH) + '</div>';
    }
    if (task.endReason) {
      h += '<div class="table__sub muted">结束原因 ' + esc(task.endReason) + '</div>';
    }
    return h;
  }

  /* ================= 渲染 ================= */

  function renderMetrics() {
    var s = store.stats || {};
    var c = store.coverage || {};
    regions.metrics.innerHTML = ui.metricGrid([
      { label: '截图任务', value: String(s.total || 0), unit: '个',
        hint: '运行中 ' + (s.running || 0) + ' · 暂停 ' + (s.paused || 0) + ' · 失败 ' + (s.failed || 0) },
      { label: '运行中 · 产出滞后', value: String(s.healthStale || 0), unit: '个',
        tone: s.healthStale ? 'warn' : 'ok',
        hint: s.healthStale ? '进程在跑但超过阈值没有新图' : '没有产出滞后的任务' },
      { label: '失败', value: String(s.failed || 0), unit: '个', tone: s.failed ? 'danger' : 'ok',
        hint: s.failed ? '必须保留失败原因与最后成功时间' : '没有失败任务' },
      { label: '通道绑定覆盖', value: (c.bound || 0) + ' / ' + (c.total || 0), unit: '路',
        tone: c.conflict ? 'danger' : (c.unbound ? 'warn' : 'ok'),
        hint: c.conflict ? '存在重复绑定 ' + c.conflict + ' 路' : '未绑定 ' + (c.unbound || 0) + ' 路' }
    ]);
  }

  function renderFlow() {
    var steps = ['选通道', '选区域 / 目录', '校验', '试拍确认', '启动'];
    var h = '';
    for (var i = 0; i < steps.length; i++) {
      h += '<div class="capture-flow__step' + (i === 0 ? ' is-current' : '') + '">' +
        '<span class="capture-flow__no">' + (i + 1) + '</span>' + esc(steps[i]) + '</div>';
    }
    regions.flow.innerHTML = h +
      '<div class="capture-flow__step"><span class="muted">启动前必须完成单路试拍并由值班员确认「画面—桩号—侧别—方向—目录」一致。</span></div>';
  }

  function actionButtons(task) {
    var a = task.actions || {};
    var trial = task.trial || { ok: false, reason: '尚未试拍' };
    var fk = function (act) { return ' data-focus-key="cap-' + esc(task.taskId) + '-' + act + '"'; };
    var h = '<div class="btn-group">';
    h += '<button type="button" class="btn btn--sm btn--ghost" data-act="once" data-task="' + esc(task.taskId) +
      '"' + fk('once') + '>试拍</button>';
    if (a.canStart) {
      /* S5：行内启动同样受试拍门禁约束；服务端会再复验一次，前端禁用不是安全边界 */
      h += '<button type="button" class="btn btn--sm btn--primary" data-act="start" data-task="' + esc(task.taskId) +
        '" data-version="' + esc(task.version) + '"' + fk('start') +
        (trial.ok ? '' : ' disabled aria-disabled="true" title="' + esc(trial.reason) + '"') + '>启动</button>';
    }
    if (a.canPause) {
      h += '<button type="button" class="btn btn--sm btn--ghost" data-act="pause" data-task="' + esc(task.taskId) +
        '" data-version="' + esc(task.version) + '"' + fk('pause') + '>暂停</button>';
    }
    if (a.canStop) {
      h += '<button type="button" class="btn btn--sm btn--ghost" data-act="stop" data-task="' + esc(task.taskId) +
        '" data-version="' + esc(task.version) + '"' + fk('stop') + '>停止</button>';
    }
    h += '<button type="button" class="btn btn--sm btn--ghost" data-act="edit" data-task="' + esc(task.taskId) +
      '"' + fk('edit') + '>编辑</button>';
    h += '<button type="button" class="btn btn--sm btn--ghost" data-act="logs" data-task="' + esc(task.taskId) +
      '"' + fk('logs') + '>日志</button>';
    if (a.canDelete) {
      h += '<button type="button" class="btn btn--sm btn--danger" data-act="remove" data-task="' + esc(task.taskId) +
        '" data-version="' + esc(task.version) + '"' + fk('remove') + '>删除</button>';
    }
    var hint = a.blockedReason || '';
    if (!trial.ok && a.canStart) {
      hint = trial.reason;
    }
    return h + '</div>' + (hint ? '<div class="capture-hint">' + esc(hint) + '</div>' : '');
  }

  /* 单行省略 + title 完整查看：长目录 / 长文件名绝不把卡片撑成几十行高 */
  function ellipsis(text, cls) {
    var v = text === null || text === undefined || text === '' ? F.DASH : String(text);
    return '<span class="task-card__v' + (cls ? ' ' + cls : '') + '" title="' + esc(v) + '">' + esc(v) + '</span>';
  }

  function cell(label, html) {
    return '<div class="task-card__cell"><div class="task-card__k">' + esc(label) + '</div>' +
      '<div class="task-card__val">' + html + '</div></div>';
  }

  /*
   * 任务卡片（替代原 9 列表格）：
   *   第一行 —— 任务名 / taskId / 状态与新鲜度徽标 / 主操作（固定在右侧可见区）
   *   第二区 —— 通道、区域、输出目录、最近图片、进度、失败原因，按 2~4 栏自适应
   * 桌面端不依赖横向滚动；窄屏退化为单列卡片，功能全部保留。
   */
  var taskView = {
    status: 'all',
    side: '',
    q: '',
    page: 1,
    pageSize: 10,
    drawerTaskId: null,
    drawerRef: null
  };

  function taskMatches(t) {
    var st = taskView.status;
    var p = t.progress || {};
    if (st === 'running' && t.state !== 'running') { return false; }
    if (st === 'stale' && !(t.state === 'running' && p.health === 'stale')) { return false; }
    if (st === 'failed' && t.state !== 'failed') { return false; }
    if (st === 'paused' && t.state !== 'paused') { return false; }
    if (st === 'idle' && (t.state === 'running' || t.state === 'failed' || t.state === 'paused')) { return false; }

    if (taskView.side) {
      var chSide = (t.channel && t.channel.cameraSide) || '';
      if (chSide.indexOf(taskView.side) === -1) { return false; }
    }
    if (taskView.q) {
      var kw = taskView.q.toLowerCase();
      var ch = t.channel || {};
      var hay = [
        t.name, t.taskId, t.channelFolder, ch.stake, ch.cameraSide,
        ch.travelDirection, t.lastError && t.lastError.message
      ].join(' ').toLowerCase();
      if (hay.indexOf(kw) === -1) { return false; }
    }
    return true;
  }

  function compactActions(t) {
    var a = t.actions || {};
    var trial = t.trial || { ok: false, reason: '尚未试拍' };
    var fk = function (act) { return ' data-focus-key="cap-' + esc(t.taskId) + '-' + act + '"'; };
    var h = '<div class="cap-row__ops">';
    h += '<button type="button" class="btn btn--sm btn--ghost" data-act="once" data-task="' + esc(t.taskId) +
      '"' + fk('once') + '>试拍</button>';
    if (a.canStart) {
      h += '<button type="button" class="btn btn--sm btn--primary" data-act="start" data-task="' + esc(t.taskId) +
        '" data-version="' + esc(t.version) + '"' + fk('start') +
        (trial.ok ? '' : ' disabled aria-disabled="true" title="' + esc(trial.reason) + '"') + '>启动</button>';
    } else if (a.canPause) {
      h += '<button type="button" class="btn btn--sm btn--ghost" data-act="pause" data-task="' + esc(t.taskId) +
        '" data-version="' + esc(t.version) + '"' + fk('pause') + '>暂停</button>';
    }
    if (a.canStop) {
      h += '<button type="button" class="btn btn--sm btn--ghost" data-act="stop" data-task="' + esc(t.taskId) +
        '" data-version="' + esc(t.version) + '"' + fk('stop') + '>停止</button>';
    }
    h += '<button type="button" class="btn btn--sm btn--ghost" data-act="detail" data-task="' + esc(t.taskId) +
      '"' + fk('detail') + '>详情</button>';
    h += '</div>';
    return h;
  }

  function taskRowHtml(t) {
    var ch = t.channel || {};
    var p = t.progress || {};
    var img = t.latestCapture;
    var rowCls = 'cap-row--' + esc(t.state || 'not_started');
    if (t.state === 'running' && p.health === 'stale') { rowCls = 'cap-row--stale'; }
    var lastTime = (img && img.capturedAt) || p.lastCaptureAt || F.DASH;
    if (lastTime && lastTime.length > 11 && lastTime.indexOf(' ') > 0) {
      lastTime = lastTime.split(' ')[1];
    }
    var errLine = '';
    if (t.lastError) {
      errLine = '<div class="cap-row__err" title="' + esc(t.lastError.message + '：' + (t.lastError.detail || '')) + '">' +
        esc(t.lastError.message || '执行失败') + '（' + esc(t.lastError.code || '') + '）</div>';
    } else if (p.health === 'stale' && p.healthReason) {
      errLine = '<div class="cap-row__sub text-warn" title="' + esc(p.healthReason) + '">' + esc(p.healthReason) + '</div>';
    }

    return '<tr class="' + rowCls + '" data-task-row="' + esc(t.taskId) + '" data-open-detail="' + esc(t.taskId) + '">' +
      '<td>' +
        '<div class="cap-row__main">' +
          '<span class="cap-row__bar" aria-hidden="true"></span>' +
          '<div class="cap-row__name">' + esc(t.name) + '</div>' +
          '<div class="cap-row__id mono">' + esc(t.taskId) + '</div>' +
        '</div>' +
      '</td>' +
      '<td>' +
        '<div class="cap-row__ch">' + esc(ch.stake || F.DASH) + '</div>' +
        '<div class="cap-row__sub" title="' + esc(t.channelFolder || '') + '">' +
          esc(ch.cameraSide || F.DASH) + ' · ' + esc(ch.travelDirection || F.DASH) + '</div>' +
      '</td>' +
      '<td>' +
        '<div class="cap-row__badges">' + stateBadge(t) + healthBadge(t) + bindingBadge(t) + '</div>' +
        errLine +
      '</td>' +
      '<td>' +
        '<div><span class="cap-row__count">' + esc(p.capturedCount === undefined ? 0 : p.capturedCount) + '</span>' +
        '<span class="cap-row__unit">张 · ' + esc((t.intervalMs || 5000) / 1000) + 's</span></div>' +
        '<div class="cap-row__sub">最近 ' + esc(lastTime) + '</div>' +
      '</td>' +
      '<td class="is-right">' + compactActions(t) + '</td>' +
    '</tr>';
  }

  function taskDetailBodyHtml(t) {
    var ch = t.channel || {};
    var p = t.progress || {};
    var img = t.latestCapture;
    var h = '<div class="cap-drawer-badges">' + stateBadge(t) + healthBadge(t) + bindingBadge(t) + '</div>' +
      '<div class="cap-drawer-actions">' + actionButtons(t) + '</div>' +
      '<div class="cap-drawer-grid">' +
        cell('绑定通道', esc(ch.stake || F.DASH) + ' · ' + esc(ch.cameraSide || F.DASH) + ' · ' +
          esc(ch.travelDirection || F.DASH) + '<div class="task-card__sub">' + ellipsis(t.channelFolder, 'mono') + '</div>') +
        cell('截图区域', regionThumb(t.region)) +
        '<div class="task-card__cell cap-drawer-full"><div class="task-card__k">输出目录</div><div class="task-card__val">' +
          ellipsis(t.outputRoot, 'mono') + '<div class="task-card__sub">子目录 ' +
          ellipsis(t.outputSubdir, 'mono') + '（服务端派生，不可手改）</div></div></div>' +
        cell('采集间隔', esc((t.intervalMs || 5000) / 1000) + ' 秒<div class="task-card__sub">当前链路固定 5 秒</div>') +
        cell('最近图片', img
          ? esc(img.capturedAt || F.DASH) + '<div class="task-card__sub">' + ellipsis(img.fileName, 'mono') + '</div>' +
            (img.simulated ? '<div class="task-card__sub">' + ui.badge('unknown', {
              text: '示例图片（mock 模拟）', tone: 'neutral', icon: 'info' }) + '</div>' : '')
          : '<span class="muted">尚无截图</span>') +
        '<div class="task-card__cell cap-drawer-full"><div class="task-card__k">运行进度</div><div class="task-card__val">' +
          '已截图 <strong>' + esc(p.capturedCount === undefined ? 0 : p.capturedCount) + '</strong> 张' +
          '<div class="task-card__sub">最近 ' + esc(p.lastCaptureAt || F.DASH) +
          (p.nextCaptureAt ? ' · 下次 ' + esc(p.nextCaptureAt) : '') + '</div>' +
          '<div class="task-card__sub">进度未知（连续任务不给百分比）· 滞后阈值 ' +
          esc((p.staleThresholdMs || 15000) / 1000) + ' 秒</div>' +
          (p.health === 'stale' ? '<div class="task-card__sub text-warn">' + esc(p.healthReason || '') + '</div>' : '') +
        '</div></div>' +
        (t.lastError
          ? '<div class="task-card__cell cap-drawer-full"><div class="task-card__k">失败原因</div><div class="task-card__val">' +
              '<span class="text-danger">' + esc(t.lastError.message || '') + '（' + esc(t.lastError.code) + '）</span>' +
              '<div class="task-card__sub">' + ellipsis(t.lastError.detail || '') + '</div>' +
              '<div class="task-card__sub">失败时间 ' + esc(t.lastError.at || F.DASH) +
              (t.endReason ? ' · 结束原因 ' + esc(t.endReason) : '') + '</div></div></div>'
          : '') +
      '</div>';
    return h;
  }

  function openTaskDrawer(taskId) {
    var t = findTask(taskId);
    if (!t) { return; }
    taskView.drawerTaskId = taskId;
    var ch = t.channel || {};
    var sub = t.taskId + ' · ' + (ch.stake || F.DASH) + ' · ' + (ch.cameraSide || '');
    var d = ui.drawer({
      title: t.name,
      subtitle: sub,
      width: 540,
      bodyHtml: taskDetailBodyHtml(t),
      onClose: function () {
        taskView.drawerTaskId = null;
        taskView.drawerRef = null;
      }
    });
    taskView.drawerRef = d;
    if (d && d.body) {
      d.body.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
        if (!btn) { return; }
        dispatchTaskAction(btn);
      });
    }
  }

  function refreshOpenDrawer() {
    if (!taskView.drawerTaskId || !taskView.drawerRef || !taskView.drawerRef.body) { return; }
    var t = findTask(taskView.drawerTaskId);
    if (!t) {
      taskView.drawerRef.close();
      return;
    }
    taskView.drawerRef.body.innerHTML = taskDetailBodyHtml(t);
  }

  function dispatchTaskAction(node) {
    var act = node.getAttribute('data-act');
    var taskId = node.getAttribute('data-task');
    var version = node.getAttribute('data-version');
    if (act === 'detail') { openTaskDrawer(taskId); }
    else if (act === 'start') { actStart(taskId, version, node); }
    else if (act === 'pause') { actPause(taskId, version, node); }
    else if (act === 'stop') { actStop(taskId, version, node); }
    else if (act === 'once') { actOnce(taskId, node); }
    else if (act === 'remove') { actRemove(taskId, version, node); }
    else if (act === 'logs') { actLogs(taskId); }
    else if (act === 'edit') {
      var t = findTask(taskId);
      if (t) { taskForm(t); }
    }
  }

  function renderTasks() {
    var all = store.tasks || [];
    var cnt = { all: all.length, running: 0, stale: 0, failed: 0, paused: 0, idle: 0 };
    for (var i = 0; i < all.length; i++) {
      var ti = all[i];
      var pi = ti.progress || {};
      if (ti.state === 'running') {
        cnt.running++;
        if (pi.health === 'stale') { cnt.stale++; }
      } else if (ti.state === 'failed') { cnt.failed++; }
      else if (ti.state === 'paused') { cnt.paused++; }
      else { cnt.idle++; }
    }

    var filtered = [];
    for (var j = 0; j < all.length; j++) {
      if (taskMatches(all[j])) { filtered.push(all[j]); }
    }

    var totalPages = Math.max(1, Math.ceil(filtered.length / taskView.pageSize));
    if (taskView.page > totalPages) { taskView.page = totalPages; }
    var startIdx = (taskView.page - 1) * taskView.pageSize;
    var slice = filtered.slice(startIdx, startIdx + taskView.pageSize);

    var pillDefs = [
      { key: 'all', label: '全部', n: cnt.all, cls: '' },
      { key: 'running', label: '运行中', n: cnt.running, cls: '' },
      { key: 'stale', label: '滞后', n: cnt.stale, cls: cnt.stale ? ' is-warn' : '' },
      { key: 'failed', label: '失败', n: cnt.failed, cls: cnt.failed ? ' is-danger' : '' },
      { key: 'paused', label: '暂停', n: cnt.paused, cls: '' },
      { key: 'idle', label: '未启动', n: cnt.idle, cls: '' }
    ];

    var pillsHtml = '';
    for (var k = 0; k < pillDefs.length; k++) {
      var pd = pillDefs[k];
      pillsHtml += '<button type="button" class="cap-pill' + pd.cls + (taskView.status === pd.key ? ' is-active' : '') +
        '" data-cap-status="' + pd.key + '">' + esc(pd.label) + '<span class="cap-pill__n">' + pd.n + '</span></button>';
    }

    var toolbar = '<div class="cap-toolbar">' +
      '<div class="cap-pills" role="group" aria-label="按运行状态筛选">' + pillsHtml + '</div>' +
      '<div class="cap-filters">' +
        '<select class="select" id="cap-filter-side" aria-label="按侧别筛选">' +
          '<option value=""' + (taskView.side === '' ? ' selected' : '') + '>全部侧别</option>' +
          '<option value="杭州侧"' + (taskView.side === '杭州侧' ? ' selected' : '') + '>杭州侧</option>' +
          '<option value="南京侧"' + (taskView.side === '南京侧' ? ' selected' : '') + '>南京侧</option>' +
        '</select>' +
        '<div class="cap-search-wrap">' +
          '<span class="cap-search-wrap__ico" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/></svg></span>' +
          '<input type="search" class="cap-search" id="cap-filter-q" value="' + esc(taskView.q) + '" placeholder="搜索任务名 / 桩号 / 编号" maxlength="48">' +
        '</div>' +
      '</div>' +
    '</div>';

    var bodyHtml = '';
    if (!slice.length) {
      bodyHtml = '<div style="padding:28px 16px;">' + ui.emptyState({
        title: all.length ? '没有符合筛选条件的截图任务' : '当前没有截图任务',
        desc: all.length ? '切换状态胶囊或清空搜索关键词查看全部任务。' : '点击右上角「新建截图任务」创建第一路截图绑定。'
      }) + '</div>';
    } else {
      var rows = '';
      for (var r = 0; r < slice.length; r++) { rows += taskRowHtml(slice[r]); }
      bodyHtml = '<div class="cap-table-wrap"><table class="cap-table">' +
        '<thead><tr>' +
          '<th>任务 / 编号</th>' +
          '<th>绑定通道</th>' +
          '<th>状态与健康</th>' +
          '<th>节拍与产量</th>' +
          '<th class="is-right">快捷操作（点击行看详情）</th>' +
        '</tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table></div>';
    }

    var fromN = filtered.length ? (startIdx + 1) : 0;
    var toN = startIdx + slice.length;
    var pager = '<div class="cap-pager">' +
      '<span>显示 ' + fromN + '–' + toN + ' / 共 ' + filtered.length + ' 路（总计 ' + all.length + ' 路）</span>' +
      '<div class="cap-pager__ctrl">' +
        '<select class="select" id="cap-page-size" aria-label="每页条数">' +
          '<option value="10"' + (taskView.pageSize === 10 ? ' selected' : '') + '>10 条/页</option>' +
          '<option value="20"' + (taskView.pageSize === 20 ? ' selected' : '') + '>20 条/页</option>' +
          '<option value="50"' + (taskView.pageSize === 50 ? ' selected' : '') + '>50 条/页</option>' +
        '</select>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-cap-page="prev"' + (taskView.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<span>' + taskView.page + ' / ' + totalPages + '</span>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-cap-page="next"' + (taskView.page >= totalPages ? ' disabled' : '') + '>下一页</button>' +
      '</div>' +
    '</div>';

    /* 保护搜索框输入焦点，避免 5 秒轮询打断打字 */
    var activeEl = document.activeElement;
    var restoreSearch = activeEl && activeEl.id === 'cap-filter-q';
    var selPos = restoreSearch ? activeEl.selectionStart : null;

    regions.tasks.innerHTML = toolbar + bodyHtml + pager;

    if (restoreSearch) {
      var inp = document.getElementById('cap-filter-q');
      if (inp) {
        inp.focus();
        if (selPos !== null && inp.setSelectionRange) {
          try { inp.setSelectionRange(selPos, selPos); } catch (e) {}
        }
      }
    }

    var asOf = document.getElementById('cap-asof');
    if (asOf) { asOf.textContent = '数据时间 ' + (store.asOf || F.DASH); }
    refreshOpenDrawer();
  }

  /* 通道覆盖视图：与任务表同一统计源（K1 coverage 与 C6 stats 同源） */
  function renderChannels() {
    var byFolder = {};
    for (var i = 0; i < store.tasks.length; i++) {
      byFolder[store.tasks[i].channelFolder] = (byFolder[store.tasks[i].channelFolder] || 0) + 1;
    }
    var h = '<div class="channel-grid">';
    for (var c = 0; c < store.channels.length; c++) {
      var ch = store.channels[c];
      var n = byFolder[ch.folder] || 0;
      var status = n === 0 ? 'unbound' : (n === 1 ? 'bound' : 'conflict');
      var badge = status === 'unbound'
        ? ui.badge('unknown', { text: '未绑定', tone: 'neutral', icon: 'minus' })
        : (status === 'bound'
          ? ui.badge('online', { text: '已绑定', tone: 'ok', icon: 'check' })
          : ui.badge('offline', { text: '重复绑定 ×' + n, tone: 'danger', icon: 'alert' }));
      h += '<div class="channel-tile' + (status === 'unbound' ? ' is-unbound' : '') +
        '" data-fx="1" data-channel="' + esc(ch.folder) + '">' +
        '<div class="channel-tile__folder mono">' + esc(ch.folder) + '</div>' +
        '<div class="channel-tile__meta">' + esc(ch.stake || F.DASH) + ' · ' + esc(ch.cameraSide || F.DASH) +
        ' · ' + esc(ch.travelDirection || F.DASH) + '</div>' + badge + '</div>';
    }
    regions.channels.innerHTML = h + '</div>';
  }

  function renderReady() {
    var cfg = store.config || {};
    var vs = cfg.virtualScreenBounds || null;
    regions.ready.innerHTML = ui.callout({
      level: 'warn',
      title: '全链路就绪：未满足（单路常驻不等于三机组合）',
      text: '连续全链路「就绪」必须有经业务确认的三机组合：同 carriageway + travel_direction 的三个不同 camera_id，' +
        '且事件点为空间中间球机。通道表只有桩号 / 侧别 / 方向，不能自行猜出 camera_id、carriageway 或应选哪三台。' +
        '本页面允许单路试拍与调试，但单路常驻不会被标记为已满足三机组合。'
    }) + ui.kvList([
      { label: '输出根目录', value: cfg.outputRoot || F.DASH, mono: true },
      { label: '默认间隔', value: (cfg.defaultIntervalMs || 5000) / 1000 + ' 秒（当前链路固定）' },
      { label: '虚拟屏幕', value: vs ? (vs.x + ', ' + vs.y + ' · ' + vs.width + '×' + vs.height) : F.DASH, mono: true },
      { label: '交互桌面', html: cfg.interactiveDesktop === false
        ? ui.badge('offline', { text: '不可用（原生框选将返回 6009，请使用坐标录入）', tone: 'warn', icon: 'alert' })
        : ui.badge('online', { text: '可用', tone: 'ok', icon: 'check' }) },
      { label: '声明三帧间隔', value: cfg.declared ? cfg.declared.threeFrameIntervalSeconds + ' 秒（未生效）' : F.DASH },
      { label: '生效间隔', value: cfg.effective ? (cfg.effective.intervalMs / 1000) + ' 秒' : F.DASH }
    ]);
  }

  function renderAll() {
    renderMetrics();
    renderTasks();
    renderChannels();
    renderReady();
  }

  /* ================= 取数 ================= */

  function load() {
    return Promise.all([
      api.capture.list({ page: 1, pageSize: 100 }),
      api.cameras.channelCatalog({ page: 1, pageSize: 100 }),
      api.capture.config()
    ]).then(function (rs) {
      var t = rs[0], c = rs[1], cfg = rs[2];
      if (!t.ok) {
        page.present(t, { region: regions.tasks, retry: load });
        page.present(t, { region: regions.metrics, retry: load });
        return;
      }
      store.tasks = t.data.items || [];
      store.stats = t.data.stats || {};
      store.coverage = t.data.coverage || {};
      store.asOf = t.data.asOf || '';
      if (c.ok) { store.channels = c.data.items || []; }
      if (cfg.ok) { store.config = cfg.data || {}; }
      /* 静默刷新保留滚动、展开、选择与焦点；首次加载才用骨架屏 */
      if (firstLoad) {
        renderAll();
        firstLoad = false;
        ui.reveal(regions.tasks);
        ui.reveal(regions.channels);
        ui.reveal(regions.metrics);
      }
      else { page.silentRefresh(regions.tasks, renderTasks); page.silentRefresh(regions.metrics, renderMetrics); }
    });
  }

  /* ================= 作业轮询（S4：不得在持锁时同步等待子进程） ================= */

  /*
   * 有限作业（启动 / 暂停 / 停止 / 试拍）提交后立即返回，这里按作业状态回传结果。
   * 有界：最多 60 秒；超时给出明确提示，不永久转圈。
   */
  function waitJob(taskId, jobId, onDone, onTimeout) {
    var started = Date.now();
    var LIMIT = 60000;
    function tick() {
      if (Date.now() - started > LIMIT) {
        if (onTimeout) { onTimeout(); }
        return;
      }
      api.capture.detail(taskId).then(function (res) {
        if (!res.ok) { if (onTimeout) { onTimeout(res); } return; }
        var job = res.data.job;
        if (job && job.jobId === jobId && (job.state === 'succeeded' || job.state === 'failed' || job.state === 'cancelled')) {
          onDone(res.data, job);
          return;
        }
        setTimeout(tick, 1000);
      });
    }
    tick();
  }

  function jobFailedToast(job) {
    var err = (job && job.lastError) || {};
    ui.toast('作业失败', 'danger', {
      detail: (err.message || '控制动作执行失败') + '：' + (err.detail || ''),
      traceId: err.trace_id || ''
    });
  }

  /* ================= 交互：任务动作 ================= */

  /* 只让当前动作按钮 busy，其他任务与其他安全操作始终可用 */
  function withBusy(btn, fn) {
    if (!btn) { return fn(); }
    if (btn.classList.contains('is-busy')) { return; }
    var label = btn.textContent;
    btn.classList.add('is-busy');
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    var done = function () {
      btn.classList.remove('is-busy');
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.textContent = label;
    };
    return Promise.resolve(fn()).then(function (r) { done(); return r; }, function (e) { done(); throw e; });
  }

  function actStart(taskId, version, btn) {
    return withBusy(btn, function () {
      return api.capture.start(taskId, { version: Number(version), requestId: reqId('start') }).then(function (res) {
        if (!res.ok) { page.present(res, { refresh: load }); return; }
        ui.toast('启动请求已受理', 'ok', {
          detail: '等待 runner 确认后才会显示「运行中」；确认前保持当前状态。'
        });
        page.notifyRefresh('capture');
        load();
        waitJob(taskId, res.data.jobId, function (data, job) {
          if (job.state === 'failed') { jobFailedToast(job); }
          load();
        }, function () {
          ui.toast('启动结果未在 60 秒内返回', 'warn', { detail: '请刷新查看任务状态；不会自动重放写操作。' });
        });
      });
    });
  }

  function actPause(taskId, version, btn) {
    return withBusy(btn, function () {
      return api.capture.pause(taskId, { version: Number(version), requestId: reqId('pause') }).then(function (res) {
        if (!res.ok) { page.present(res, { refresh: load }); return; }
        ui.toast('暂停请求已受理', 'ok', { detail: '确认后不再产生新图；其他任务继续运行。' });
        page.notifyRefresh('capture');
        load();
        waitJob(taskId, res.data.jobId, function (data, job) {
          if (job.state === 'failed') { jobFailedToast(job); }
          load();
        });
      });
    });
  }

  function actStop(taskId, version, btn) {
    return withBusy(btn, function () {
      return api.capture.stop(taskId, { version: Number(version), requestId: reqId('stop') }).then(function (res) {
        if (!res.ok) { page.present(res, { refresh: load }); return; }
        ui.toast('停止请求已受理', 'ok', { detail: '操作员正常停止最终进入「已完成」，并用 endReason 区分。' });
        page.notifyRefresh('capture');
        load();
        waitJob(taskId, res.data.jobId, function (data, job) {
          if (job.state === 'failed') { jobFailedToast(job); }
          load();
        });
      });
    });
  }

  function actRemove(taskId, version, btn) {
    return ui.modal({
      title: '删除截图任务',
      size: 'sm',
      bodyHtml: ui.callout({
        level: 'danger',
        text: '删除后任务不再参与绑定唯一性校验，审计记录保留。运行中或暂停中的任务必须先正常停止。'
      }),
      actions: [
        { label: '取消', kind: 'ghost' },
        {
          label: '确认删除', kind: 'danger', closeOnClick: false,
          onClick: function (close, mapi) {
            mapi.setBusy(true, '删除中…');
            api.capture.remove(taskId, { version: Number(version), requestId: reqId('rm') }).then(function (res) {
              mapi.setBusy(false);
              if (res.ok) {
                ui.toast('任务已删除', 'ok');
                close('ok');
                load();
                return;
              }
              mapi.setError(res.title || res.message, res.detail, res.traceId);
            });
          }
        }
      ]
    });
  }

  /* ================= 交互：试拍确认 ================= */

  function actOnce(taskId, btn) {
    return withBusy(btn, function () {
      return api.capture.captureOnce(taskId, { requestId: reqId('once') }).then(function (res) {
        if (!res.ok) {
          page.present(res, { region: regions.tasks, retry: load });
          return;
        }
        ui.toast('试拍已受理', 'ok', { detail: '正在等待控制面返回图片…' });
        waitJob(taskId, res.data.jobId, function (data, job) {
          if (job.state !== 'succeeded') { jobFailedToast(job); load(); return; }
          /* 试拍失败不得启动连续任务：只有拿到图片才允许确认 */
          showOnceConfirm({
            image: data.latestCapture,
            bindingSummary: {
              channelFolder: data.task.channelFolder,
              outputSubdir: data.task.outputSubdir,
              outputRoot: data.task.outputRoot,
              region: data.task.region,
              intervalMs: data.task.intervalMs,
              simulated: false
            }
          }, taskId);
          load();
        }, function () {
          ui.toast('试拍结果未在 60 秒内返回', 'warn', { detail: '请刷新查看；试拍失败不得启动连续任务。' });
        });
      });
    });
  }

  /* live 下控制面只返回 imageId，页面按 ID 拼只读图片地址（服务端做白名单校验） */
  function imageSrc(img) {
    if (!img) { return ''; }
    if (img.url) { return img.url; }
    if (!img.imageId) { return ''; }
    if (TRIP.api && TRIP.api.adapterName === 'http') {
      return TRIP.http.buildUrl({ url: '/api/capture/images/' + encodeURIComponent(img.imageId) });
    }
    return '';
  }

  function showOnceConfirm(data, taskId) {
    var b = data.bindingSummary || {};
    var img = data.image || {};
    var region = b.region || {};
    var src = imageSrc(img);
    var body = ui.imageFigure({
      available: !!src,
      src: src,
      alt: '单路试拍画面',
      caption: img.fileName ? ('文件 ' + img.fileName) : '',
      unavailableReason: '当前数据源没有返回试拍图片'
    }) +
      (img.simulated
        ? '<div class="capture-sim-note">当前为 mock 演示：图片与区域均为示例值，<strong>不是真实屏幕读取</strong>。</div>'
        : '') +
      '<div class="mt-3"><div class="field__label">绑定摘要（请逐项核对）</div><ul class="confirm-list">' +
      '<li class="confirm-list__item"><span class="confirm-list__k">通道目录</span><span class="confirm-list__v mono">' +
        esc(b.channelFolder || F.DASH) + '</span></li>' +
      '<li class="confirm-list__item"><span class="confirm-list__k">输出子目录</span><span class="confirm-list__v mono">' +
        esc(b.outputSubdir || F.DASH) + '</span></li>' +
      '<li class="confirm-list__item"><span class="confirm-list__k">输出根目录</span><span class="confirm-list__v mono">' +
        esc(b.outputRoot || F.DASH) + '</span></li>' +
      '<li class="confirm-list__item"><span class="confirm-list__k">区域</span><span class="confirm-list__v mono">' +
        esc(region.x + ', ' + region.y + ' · ' + region.width + '×' + region.height) + '</span></li>' +
      '<li class="confirm-list__item"><span class="confirm-list__k">间隔</span><span class="confirm-list__v">' +
        esc((b.intervalMs || 5000) / 1000) + ' 秒</span></li>' +
      '<li class="confirm-list__item"><span class="confirm-list__k">捕获时间</span><span class="confirm-list__v">' +
        esc(img.capturedAt || F.DASH) + '</span></li>' +
      '<li class="confirm-list__item"><span class="confirm-list__k">图片 ID</span><span class="confirm-list__v mono">' +
        esc(img.imageId || F.DASH) + '</span></li></ul></div>' +
      '<div class="mt-3"><label class="checkbox"><input type="checkbox" id="once-ack">' +
      '<span>我已核对：画面 — 桩号 — 侧别 — 方向 — 目录 一致</span></label></div>' +
      '<div class="capture-hint">试拍失败不得启动连续任务；试拍本身不会让任务进入运行态。</div>';

    ui.modal({
      title: '试拍确认 · ' + taskId,
      size: 'lg',
      bodyHtml: body,
      actions: [
        { label: '关闭', kind: 'ghost' },
        {
          label: '确认并启动', kind: 'primary', closeOnClick: false,
          onClick: function (close, mapi) {
            var box = mapi.body.querySelector('#once-ack');
            if (!box.checked) {
              mapi.setError('请先确认核对结果', '必须勾选「画面—桩号—侧别—方向—目录一致」后才能启动连续任务。');
              box.focus();
              return;
            }
            mapi.clearError();
            mapi.setBusy(true, '启动中…');
            var task = findTask(taskId);
            api.capture.start(taskId, { version: task ? task.version : 1, requestId: reqId('start') })
              .then(function (res) {
                mapi.setBusy(false);
                if (res.ok) {
                  ui.toast('启动请求已受理', 'ok', { detail: '等待 runner 确认后才会显示「运行中」。' });
                  close('ok');
                  load();
                  return;
                }
                mapi.setError(res.title || res.message, res.detail, res.traceId);
              });
          }
        }
      ]
    });
  }

  function findTask(taskId) {
    for (var i = 0; i < store.tasks.length; i++) {
      if (store.tasks[i].taskId === taskId) { return store.tasks[i]; }
    }
    return null;
  }

  /* ================= 交互：日志 ================= */

  function actLogs(taskId) {
    var task = findTask(taskId);
    var cursor = null;
    var box = document.createElement('div');
    box.innerHTML = '<div class="muted">正在加载日志…</div>';

    function fetchLogs() {
      var q = { limit: 50 };
      if (cursor) { q.cursor = cursor; }
      return api.capture.logs(taskId, q).then(function (res) {
        if (!res.ok) {
          box.innerHTML = '';
          ui.renderError(box, res, { onRetry: fetchLogs });
          return;
        }
        var entries = res.data.entries || [];
        box.innerHTML = ui.logViewer(entries, { label: '任务日志（已脱敏）' }) +
          '<div class="mt-2 muted">日志按任务与 job 分页游标读取，只展示脱敏、结构化步骤。</div>';
      });
    }

    ui.drawer({
      title: '任务日志 · ' + (task ? task.name : taskId),
      subtitle: '脱敏结构化步骤；不暴露 IP、会话或远端路径',
      bodyNode: box,
      width: 640
    });
    fetchLogs();
  }

  /* ================= 交互：新建 / 编辑 ================= */

  function channelOptions(selected) {
    var h = '<option value="">请选择通道</option>';
    for (var i = 0; i < store.channels.length; i++) {
      var c = store.channels[i];
      h += '<option value="' + esc(c.folder) + '"' + (c.folder === selected ? ' selected' : '') + '>' +
        esc(c.folder + '（' + c.stake + ' · ' + c.cameraSide + ' · ' + c.travelDirection + '）') + '</option>';
    }
    return h;
  }

  function regionInputs(region) {
    region = region || { x: 0, y: 0, width: 640, height: 360 };
    return '<div class="capture-form__row">' +
      field('X（可为负）', '<input class="input mono" type="number" id="f-x" value="' + esc(region.x) + '">') +
      field('Y（可为负）', '<input class="input mono" type="number" id="f-y" value="' + esc(region.y) + '">') +
      '</div><div class="capture-form__row mt-2">' +
      field('宽（px）', '<input class="input mono" type="number" id="f-w" value="' + esc(region.width) + '">') +
      field('高（px）', '<input class="input mono" type="number" id="f-h" value="' + esc(region.height) + '">') +
      '</div>';
  }

  function field(label, inner, hint) {
    return '<div class="capture-form__col"><label class="field__label">' + esc(label) + '</label>' + inner +
      (hint ? '<div class="capture-hint">' + esc(hint) + '</div>' : '') + '</div>';
  }

  function readRegion(root) {
    return {
      x: Number(root.querySelector('#f-x').value),
      y: Number(root.querySelector('#f-y').value),
      width: Number(root.querySelector('#f-w').value),
      height: Number(root.querySelector('#f-h').value)
    };
  }

  function taskForm(task) {
    var editing = !!task;
    var body =
      '<div class="capture-form__row">' +
        field('通道（必选）', '<select class="select" id="f-channel">' +
          channelOptions(task ? task.channelFolder : '') + '</select>',
          '一个通道全系统最多一个未删除任务；通道决定输出子目录。') +
        field('任务名称', '<input class="input" type="text" id="f-name" maxlength="64" value="' +
          esc(task ? task.name : '') + '" placeholder="默认含桩号与方向">', '') +
      '</div>' +
      '<div class="mt-3"><div class="field__label">区域</div>' + regionInputs(task ? task.region : null) +
        '<div class="mt-2"><button type="button" class="btn btn--sm btn--ghost" id="btn-native">' +
        ui.icon('camera', 14) + '<span>唤起原生框选</span></button>' +
        '<span class="capture-hint"> 坐标录入始终保留为回退；多屏负坐标可直接输入。</span></div>' +
        '<div id="native-status" class="mt-2"></div></div>' +
      '<div class="mt-3"><div class="field__label">输出子目录（只读）</div>' +
        '<input class="input mono" type="text" id="f-subdir" readonly aria-readonly="true" value="' +
        esc(task ? task.outputSubdir : '') + '">' +
        '<div class="capture-hint">子目录由服务端派生，必须等于通道目录，不开放任意手改；完整路径只由服务端拼接。</div></div>' +
      '<div class="mt-3"><div class="field__label">输出根目录</div>' +
        '<input class="input mono" type="text" id="f-root" value="' +
        esc(task ? task.outputRoot : ((store.config || {}).outputRoot || '')) + '">' +
        '<div class="capture-hint">必须位于控制面批准根目录内；越白名单返回 6004。</div></div>' +
      '<div class="mt-3"><div class="field__label">间隔</div>' +
        '<input class="input mono" type="number" id="f-interval" value="' +
        esc(task ? task.intervalMs : 5000) + '" readonly aria-readonly="true">' +
        '<div class="capture-hint">当前链路固定 5000 毫秒，其他值返回 6006。</div></div>' +
      '<div class="mt-3" id="bind-result"></div>';

    var m = ui.modal({
      title: editing ? '编辑截图任务 · ' + task.taskId : '新建截图任务',
      size: 'lg',
      bodyHtml: body,
      actions: [
        { label: '取消', kind: 'ghost' },
        {
          label: '校验绑定', kind: 'default', closeOnClick: false,
          onClick: function () { runValidate(m, task); }
        },
        {
          label: editing ? '保存修改' : '创建任务', kind: 'primary', closeOnClick: false,
          onClick: function (close, mapi) { submitTask(mapi, task, close); }
        }
      ]
    });

    /* 通道变化 → 子目录只读联动（服务端仍会复验） */
    var sel = m.body.querySelector('#f-channel');
    sel.addEventListener('change', function () {
      m.body.querySelector('#f-subdir').value = this.value;
    });

    m.body.querySelector('#btn-native').addEventListener('click', function () {
      startNativeSelection(m);
    });

    return m;
  }

  function runValidate(m, task) {
    var root = m.body;
    var payload = {
      channelFolder: root.querySelector('#f-channel').value,
      region: readRegion(root),
      outputRoot: root.querySelector('#f-root').value,
      intervalMs: Number(root.querySelector('#f-interval').value)
    };
    if (task) { payload.taskId = task.taskId; }
    var box = root.querySelector('#bind-result');
    box.innerHTML = '<div class="inline-busy">' + ui.spinner(12) + '<span>校验中…</span></div>';
    api.capture.validateBinding(payload).then(function (res) {
      if (!res.ok) { ui.renderError(box, res, {}); return; }
      var d = res.data;
      if (d.valid) {
        box.innerHTML = ui.callout({
          level: 'ok',
          title: '绑定校验通过',
          text: '通道存在、唯一绑定、目录精确一致、区域合法、间隔受支持。' +
            (d.warnings && d.warnings.length ? '注意：' + d.warnings[0].message : '')
        });
      } else {
        var lines = [];
        for (var i = 0; i < d.errors.length; i++) {
          lines.push(d.errors[i].message + '：' + d.errors[i].detail);
        }
        box.innerHTML = ui.dangerBlock('绑定校验未通过', lines, '');
      }
      /* 三机组合就绪永远为 false，必须写明原因 */
      box.innerHTML += '<div class="capture-hint">' + esc(d.pipelineReadyReason || '') + '</div>';
    });
  }

  function submitTask(mapi, task, close) {
    var root = mapi.body;
    var payload = {
      name: root.querySelector('#f-name').value,
      channelFolder: root.querySelector('#f-channel').value,
      region: readRegion(root),
      outputRoot: root.querySelector('#f-root').value,
      intervalMs: Number(root.querySelector('#f-interval').value)
    };
    if (!payload.channelFolder) {
      mapi.setError('请选择通道', '通道为必选项，且决定输出子目录。');
      root.querySelector('#f-channel').focus();
      return;
    }
    if (!payload.name) { payload.name = payload.channelFolder; }
    mapi.clearError();
    mapi.setBusy(true, task ? '保存中…' : '创建中…');
    var p = task
      ? api.capture.update(task.taskId, {
          name: payload.name, channelFolder: payload.channelFolder, region: payload.region,
          outputRoot: payload.outputRoot, intervalMs: payload.intervalMs,
          version: task.version, requestId: reqId('upd')
        })
      : api.capture.create({
          name: payload.name, channelFolder: payload.channelFolder, region: payload.region,
          outputRoot: payload.outputRoot, intervalMs: payload.intervalMs, requestId: reqId('create')
        });
    p.then(function (res) {
      mapi.setBusy(false);
      if (res.ok) {
        ui.toast(task ? '任务已更新' : '任务已创建', 'ok', {
          detail: '下一步：执行单路试拍并确认「画面—桩号—侧别—方向—目录」一致后再启动。'
        });
        close('ok');
        page.notifyRefresh('capture');
        load();
        return;
      }
      mapi.setError(res.title || res.message, res.detail, res.traceId);
    });
  }

  /* ================= 交互：原生框选会话（K14~K16） ================= */

  function startNativeSelection(m) {
    var status = m.body.querySelector('#native-status');
    status.innerHTML = '<div class="inline-busy">' + ui.spinner(12) + '<span>正在唤起原生框选会话…</span></div>';
    api.capture.startNativeSelection({ kind: 'region', requestId: reqId('sel') }).then(function (res) {
      if (!res.ok) {
        if (res.code === 6009) {
          status.innerHTML = ui.callout({
            level: 'warn',
            title: '没有可用的交互桌面（6009）',
            text: '无法唤起原生框选。请直接在下方输入 x / y / 宽 / 高 坐标（多屏负坐标可直接输入）。'
          });
          return;
        }
        ui.renderError(status, res, { onRetry: function () { startNativeSelection(m); } });
        return;
      }
      pollSelection(m, res.data.selectionId, res.data.simulated);
    });
  }

  function pollSelection(m, selectionId, simulated) {
    var status = m.body.querySelector('#native-status');
    var note = simulated
      ? '<div class="capture-sim-note">当前为 mock 演示：返回的是<strong>示例区域</strong>，不是真实屏幕读取。</div>'
      : '';
    status.innerHTML = note + '<div class="inline-busy">' + ui.spinner(12) +
      '<span>请在弹出的原生窗口中拖拽框选（Esc 取消）…</span></div>' +
      '<div class="mt-2"><button type="button" class="btn btn--sm btn--ghost" id="btn-sel-cancel">取消框选</button></div>';

    var cancelBtn = status.querySelector('#btn-sel-cancel');
    var stopped = false;
    var timer = null;

    function stop() {
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
    }

    if (cancelBtn) {
      cancelBtn.addEventListener('click', function () {
        stop();
        api.capture.cancelNativeSelection(selectionId, { requestId: reqId('selcancel') }).then(function (res) {
          status.innerHTML = ui.callout({
            level: 'info',
            text: res.ok ? '已取消框选，原任务配置保持不变。' : (res.detail || '取消失败')
          });
        });
      });
    }

    function tick() {
      if (stopped) { return; }
      api.capture.nativeSelection(selectionId).then(function (res) {
        if (stopped) { return; }
        if (!res.ok) {
          stop();
          ui.renderError(status, res, {});
          return;
        }
        var d = res.data;
        if (d.status === 'selecting') { timer = setTimeout(tick, 1000); return; }
        stop();
        if (d.status === 'succeeded' && d.region) {
          m.body.querySelector('#f-x').value = d.region.x;
          m.body.querySelector('#f-y').value = d.region.y;
          m.body.querySelector('#f-w').value = d.region.width;
          m.body.querySelector('#f-h').value = d.region.height;
          status.innerHTML = ui.callout({
            level: 'ok',
            title: '已取得区域',
            text: 'x ' + d.region.x + '，y ' + d.region.y + '，' + d.region.width + '×' + d.region.height +
              (d.simulated ? '（mock 示例值，非真实屏幕读取）' : '')
          });
        } else if (d.status === 'cancelled') {
          status.innerHTML = ui.callout({ level: 'info', text: '框选已取消，原任务配置保持不变。' });
        } else {
          status.innerHTML = ui.callout({
            level: 'warn',
            title: '框选未完成',
            text: (d.error && d.error.detail) || '会话已结束，原任务配置保持不变；可改用坐标录入。'
          });
        }
      });
    }
    timer = setTimeout(tick, 1000);
  }

  /* ================= 事件绑定 ================= */

  function bind() {
    page.bindOnce(regions.tasks, 'act', 'click', '[data-act]', function (ev, node) {
      ev.stopPropagation();
      dispatchTaskAction(node);
    });

    page.bindOnce(regions.tasks, 'rowdetail', 'click', 'tr[data-open-detail]', function (ev, node) {
      if (ev.target && ev.target.closest && ev.target.closest('button, a, input, select')) { return; }
      openTaskDrawer(node.getAttribute('data-open-detail'));
    });

    page.bindOnce(regions.tasks, 'pill', 'click', '[data-cap-status]', function (ev, node) {
      taskView.status = node.getAttribute('data-cap-status') || 'all';
      taskView.page = 1;
      renderTasks();
    });

    page.bindOnce(regions.tasks, 'pager', 'click', '[data-cap-page]', function (ev, node) {
      var dir = node.getAttribute('data-cap-page');
      if (dir === 'prev' && taskView.page > 1) { taskView.page--; renderTasks(); }
      else if (dir === 'next') { taskView.page++; renderTasks(); }
    });

    regions.tasks.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'cap-filter-q') {
        taskView.q = ev.target.value || '';
        taskView.page = 1;
        renderTasks();
      }
    });

    regions.tasks.addEventListener('change', function (ev) {
      if (!ev.target) { return; }
      if (ev.target.id === 'cap-filter-side') {
        taskView.side = ev.target.value || '';
        taskView.page = 1;
        renderTasks();
      } else if (ev.target.id === 'cap-page-size') {
        taskView.pageSize = parseInt(ev.target.value, 10) || 10;
        taskView.page = 1;
        renderTasks();
      }
    });

    var newBtn = document.getElementById('cap-new');
    if (newBtn) { newBtn.addEventListener('click', function () { taskForm(null); }); }

    /* 通道覆盖视图点击 → 预填新建表单 */
    page.bindOnce(regions.channels, 'pick', 'click', '.channel-tile', function (ev, node) {
      var folder = node.getAttribute('data-channel');
      var m = taskForm(null);
      var sel = m.body.querySelector('#f-channel');
      sel.value = folder;
      m.body.querySelector('#f-subdir').value = folder;
    });
  }

  function init() {
    regions = {
      metrics: document.getElementById('cap-metrics'),
      flow: document.getElementById('cap-flow'),
      tasks: document.getElementById('cap-tasks'),
      channels: document.getElementById('cap-channels'),
      ready: document.getElementById('cap-ready')
    };
    ['metrics', 'tasks', 'channels', 'ready'].forEach(function (k) {
      ui.renderSkeleton(regions[k], k === 'tasks' ? { table: true, rows: 4, cols: 9 } : { rows: 3 });
    });
    renderFlow();
    bind();

    page.boot({ nav: 'capture', onRefresh: load });
    load();

    /* 统一走 Poller：隐藏页暂停、连续失败停止（规格 1.2） */
    poller = page.createPoller('capture', function () {
      return api.capture.list({ page: 1, pageSize: 100 });
    }, function (res) {
      if (!res.ok) { return; }
      store.tasks = res.data.items || [];
      store.stats = res.data.stats || {};
      store.coverage = res.data.coverage || {};
      store.asOf = res.data.asOf || '';
      page.silentRefresh(regions.tasks, renderTasks);
      page.silentRefresh(regions.metrics, renderMetrics);
      page.silentRefresh(regions.channels, renderChannels);
    }, (TRIP.config().poll || {}).capture || 5000);
    poller.start(false);

    window.addEventListener('beforeunload', function () {
      if (poller) { poller.destroy(); }
    });
  }

  D.ready(init);
})(window.TRIP = window.TRIP || {});
