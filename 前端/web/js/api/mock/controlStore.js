/*
 * 控制面 mock 状态仓库（仅 mockAdapter 使用）。
 *
 * 职责：
 *   1. 从 window.TRIP_MOCK.capture / runtime 读取种子数据，构造可复现的任务 / 作业状态机
 *   2. 业务规则（绑定唯一、目录精确一致、乐观并发、request_id 幂等、五态迁移、
 *      互斥组、策略哈希二次确认）在这里实现；纯推导在 api/derive.js
 *   3. 写操作只改内存，绝不触碰真实目录；reset() 恢复种子
 *
 * ⚠️ 与真实控制面（server/control/*）保持同一组业务结论：
 *    mock 与 live 对同一输入必须给出同一 code。
 */
(function (TRIP) {
  'use strict';

  var D = TRIP.derive;
  var F = TRIP.format;

  function M() { return window.TRIP_MOCK || {}; }

  /* ---------------- 时钟：固定 refNow + 递增秒，保证可复现 ---------------- */
  var clockBump = 0;
  function refNow() {
    var meta = M().meta || {};
    return meta.refNow || '2026-12-07 20:15:03';
  }
  function nowText() {
    clockBump += 1;
    var base = F.parseTime(refNow());
    var d = base ? new Date(base.getTime() + clockBump * 1000) : new Date();
    return F.time(d);
  }

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  /* 试拍记录有效期：与控制面一致（10 分钟） */
  var TRIAL_TTL_MS = 600000;

  /*
   * S5：服务端复验试拍记录 —— 前端禁用不能当安全边界。
   * 与 server/control/capture_service.py 的 _trial_ok 同一套规则。
   */
  function trialCheck(task) {
    var trial = task && task.lastTrial;
    if (!trial) {
      return { ok: false, reason: '该任务没有单路试拍记录；启动前必须先试拍并确认「画面—桩号—侧别—方向—目录」一致。' };
    }
    var at = F.parseTime(trial.capturedAt);
    var now = F.parseTime(refNow());
    if (!at || !now) { return { ok: false, reason: '试拍记录时间无法解析，请重新试拍。' }; }
    var age = now.getTime() - at.getTime();
    if (age > TRIAL_TTL_MS) {
      return { ok: false, reason: '试拍记录已过期（超过 ' + (TRIAL_TTL_MS / 60000) + ' 分钟），请重新试拍。' };
    }
    if (trial.channelFolder !== task.channelFolder || trial.outputRoot !== task.outputRoot ||
        JSON.stringify(trial.region) !== JSON.stringify(task.region)) {
      return { ok: false, reason: '试拍之后绑定或区域已被修改，请重新试拍确认。' };
    }
    return { ok: true, reason: '' };
  }

  /* ---------------- 状态 ---------------- */
  var state = null;

  function channels() {
    var cams = M().cameras || [];
    var out = [];
    for (var i = 0; i < cams.length; i++) {
      out.push({
        folder: cams[i].channel,
        stake: cams[i].stake,
        cameraSide: cams[i].carriageway,
        travelDirection: cams[i].travelDirection
      });
    }
    return out;
  }

  function channelByFolder(folder) {
    var list = channels();
    for (var i = 0; i < list.length; i++) {
      if (list[i].folder === folder) { return list[i]; }
    }
    return null;
  }

  function seed() {
    var cap = M().capture || {};
    var rt = M().runtime || {};
    return {
      config: clone(cap.config || {}),
      tasks: clone(cap.tasks || []),
      taskLogs: clone(cap.logs || {}),
      selections: [],
      selectionSeq: 0,
      sync: clone(rt.sync || {}),
      cleanup: clone(rt.cleanup || {}),
      analyzer: clone(rt.analyzer || {}),
      jobLogs: clone(rt.logs || {}),
      /* C8-a：受管作业必须可被 detail() 按 lastJobId 查到，且状态要真实流转 */
      jobs: {},
      requestIndex: {},
      jobSeq: 100
    };
  }

  function S() {
    if (!state) { state = seed(); }
    return state;
  }

  function reset() {
    state = seed();
    clockBump = 0;
    if (TRIP.bus) { TRIP.bus.emit('mock:reset', {}); }
    return true;
  }

  /* ---------------- 通用结果 ---------------- */
  function OK(data, message) { return { code: 0, message: message || 'OK', detail: '', data: data }; }
  function ERR(code, message, detail, data) {
    return { code: code, message: message, detail: detail || '', data: data === undefined ? null : data };
  }

  /* request_id 幂等：同一 ID 重放返回首次结果 */
  function idempotent(requestId, produce) {
    if (!requestId) { return produce(); }
    var idx = S().requestIndex;
    if (Object.prototype.hasOwnProperty.call(idx, requestId)) { return idx[requestId]; }
    var res = produce();
    idx[requestId] = res;
    return res;
  }

  /* ---------------- 任务读取 ---------------- */
  function liveTasks() {
    return S().tasks.filter(function (t) { return !t.deleted; });
  }

  function findTask(taskId) {
    var list = S().tasks;
    for (var i = 0; i < list.length; i++) {
      if (list[i].taskId === taskId) { return list[i]; }
    }
    return null;
  }

  /*
   * ack 延迟：写操作返回后仍需等待 runner ack。
   * mock 用「下一次读取时生效」模拟一个轮询周期，页面不会一点按钮就显示运行中。
   */
  function applyPendingAck(task) {
    if (!task || !task.pendingAck) { return task; }
    var p = task.pendingAck;
    task.pendingAck = null;
    if (p.to === 'running') {
      task.state = 'running';
      task.desiredState = 'running';
      task.nextCaptureAt = nextCaptureAt(task);
      task.lastError = null;
    } else if (p.to === 'paused') {
      task.state = 'paused';
      task.desiredState = 'paused';
      task.nextCaptureAt = null;
    } else if (p.to === 'completed') {
      task.state = 'completed';
      task.desiredState = null;
      task.endReason = p.endReason || 'operator_stop';
      task.nextCaptureAt = null;
    }
    task.updatedAt = nowText();
    appendTaskLog(task.taskId, 'info', p.step || 'ack', p.message || 'runner 已确认');
    return task;
  }

  /* ---------------- 受管作业（与 live 的 JobStore 语义对齐） ---------------- */
  function pushJob(job) {
    S().jobs[job.jobId] = job;
    return job;
  }

  function findJob(jobId) {
    if (!jobId) { return null; }
    return S().jobs[jobId] || null;
  }

  /*
   * 作业状态必须真实流转：queued → running → succeeded/failed。
   * 每次读取推进一档，避免「一上来就是终态」或「永远停在中间态」。
   */
  function advanceJob(job) {
    if (!job) { return null; }
    if (job.state === 'queued') {
      job.state = 'running';
      job.startedAt = nowText();
      job.steps = (job.steps || []).map(function (st) {
        return { key: st.key, state: 'running', detail: st.detail };
      });
    } else if (job.state === 'running') {
      job.state = job.exitCode === null || job.exitCode === undefined ? 'succeeded' : 'failed';
      job.endedAt = nowText();
      if (job.exitCode === null || job.exitCode === undefined) { job.exitCode = 0; }
      job.steps = (job.steps || []).map(function (st) {
        return { key: st.key, state: job.state === 'failed' ? 'failed' : 'done', detail: st.detail };
      });
      if (job.progress) {
        job.progress = {
          mode: 'steps',
          completed: job.state === 'failed' ? 0 : (job.steps || []).length,
          total: (job.steps || []).length || null
        };
      }
    }
    return job;
  }

  function nextCaptureAt(task) {
    var base = F.parseTime(refNow());
    if (!base) { return null; }
    return F.time(new Date(base.getTime() + (Number(task.intervalMs) || 5000)));
  }

  function appendTaskLog(taskId, level, step, message) {
    var logs = S().taskLogs;
    if (!logs[taskId]) { logs[taskId] = []; }
    var list = logs[taskId];
    var seq = list.length ? list[list.length - 1].seq + 1 : 1;
    var entry = { seq: seq, at: nowText(), level: level, step: step, message: message };
    list.push(entry);
    return entry;
  }

  function taskView(task, skipAck) {
    if (!skipAck) { applyPendingAck(task); }
    return D.deriveCaptureItem(task, channelByFolder(task.channelFolder), refNow());
  }

  /* ---------------- K1 / K3 ---------------- */
  function listTasks(q) {
    q = q || {};
    var all = liveTasks();
    var base = all.filter(function (t) {
      if (q.channelFolder && t.channelFolder !== q.channelFolder) { return false; }
      return true;
    });
    var filtered = base.filter(function (t) {
      if (q.state && q.state.length && q.state.indexOf(t.state) < 0) { return false; }
      return true;
    });
    /*
     * ⚠️ 不能写成 filtered.map(taskView)：Array.prototype.map 会把 (element, index, array)
     * 传给 taskView，第二个形参 skipAck 会拿到「下标」，导致只有第一行消费 ack，
     * 其余任务永久停在「已请求运行中」。这里必须显式包装。
     */
    var items = filtered.map(function (t) {
      var v = taskView(t);
      v.trial = trialCheck(t);
      return v;
    });
    var stats = { total: base.length, notStarted: 0, running: 0, paused: 0, failed: 0, completed: 0,
                  healthNormal: 0, healthStale: 0, healthUnknown: 0 };
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.state === 'not_started') { stats.notStarted += 1; }
      else if (it.state === 'running') { stats.running += 1; }
      else if (it.state === 'paused') { stats.paused += 1; }
      else if (it.state === 'failed') { stats.failed += 1; }
      else if (it.state === 'completed') { stats.completed += 1; }
      if (it.progress.health === 'normal') { stats.healthNormal += 1; }
      else if (it.progress.health === 'stale') { stats.healthStale += 1; }
      else { stats.healthUnknown += 1; }
    }
    var page = q.page || 1;
    var size = q.pageSize || 20;
    var start = (page - 1) * size;
    return OK({
      page: page,
      pageSize: size,
      total: filtered.length,
      items: items.slice(start, start + size),
      stats: stats,
      coverage: D.deriveBindingCoverage(all, channels()),
      asOf: refNow()
    });
  }

  function detail(taskId) {
    var task = findTask(taskId);
    if (!task || task.deleted) {
      return ERR(6001, '截图任务不存在', '任务「' + taskId + '」不存在或已删除。');
    }
    var view = taskView(task);
    var binding = D.deriveBindingValidation({
      taskId: task.taskId,
      channelFolder: task.channelFolder,
      region: task.region,
      outputRoot: task.outputRoot,
      outputSubdir: task.outputSubdir,
      intervalMs: task.intervalMs
    }, { channels: channels(), tasks: S().tasks, config: S().config, taskId: task.taskId });
    /* C8-a：与 live 对齐——有 lastJobId 时必须返回对应作业对象，否则前端 waitJob 永远等不到终态 */
    var job = advanceJob(findJob(task.lastJobId));
    return OK({
      task: view,
      job: job,
      trial: trialCheck(task),
      latestCapture: view.latestCapture,
      binding: binding,
      progress: view.progress,
      lastError: view.lastError,
      asOf: refNow()
    });
  }

  /* ---------------- K13 绑定校验 ---------------- */
  function validateBinding(body) {
    body = body || {};
    var res = D.deriveBindingValidation(body, {
      channels: channels(), tasks: S().tasks, config: S().config, taskId: body.taskId || null
    });
    return OK(res);
  }

  /* ---------------- K2 新建 ---------------- */
  function createTask(body) {
    return idempotent(body.requestId, function () {
      var check = D.deriveBindingValidation(body, {
        channels: channels(), tasks: S().tasks, config: S().config, taskId: null
      });
      if (!check.valid) {
        var first = check.errors[0];
        return ERR(first.code, first.message, first.detail, { errors: check.errors, warnings: check.warnings });
      }
      var n = S().tasks.length + 1;
      var task = {
        taskId: 'cap-' + ('0000' + n).slice(-4),
        name: body.name,
        version: 1,
        channelFolder: body.channelFolder,
        region: check.normalizedBinding.region,
        outputRoot: check.normalizedBinding.outputRoot,
        /* outputSubdir 由服务端派生，不接受任意手改 */
        outputSubdir: body.channelFolder,
        intervalMs: check.normalizedBinding.intervalMs,
        state: 'not_started',
        desiredState: null,
        capturedCount: 0,
        lastCaptureAt: null,
        nextCaptureAt: null,
        latestCapture: null,
        lastError: null,
        lastJobId: null,
        bindingStatus: 'bound',
        createdAt: nowText(),
        updatedAt: nowText()
      };
      S().tasks.push(task);
      appendTaskLog(task.taskId, 'info', 'create', '任务已创建并绑定通道「' + task.channelFolder + '」');
      return OK({ task: taskView(task), binding: check });
    });
  }

  /* ---------------- K4 编辑 ---------------- */
  function updateTask(taskId, body) {
    return idempotent(body.requestId, function () {
      var task = findTask(taskId);
      if (!task || task.deleted) { return ERR(6001, '截图任务不存在', '任务「' + taskId + '」不存在或已删除。'); }
      if (task.state === 'running' || task.state === 'paused') {
        return ERR(6002, '当前状态不允许该操作', '运行中或暂停中的任务必须先正常停止，才能改绑、改目录或编辑。');
      }
      if (Number(body.version) !== Number(task.version)) {
        return ERR(6012, '配置版本已变化，请刷新后重试',
          '提交 version=' + body.version + '，服务端当前 version=' + task.version + '。');
      }
      var next = {
        taskId: task.taskId,
        channelFolder: body.channelFolder || task.channelFolder,
        region: body.region || task.region,
        outputRoot: body.outputRoot || task.outputRoot,
        outputSubdir: body.outputSubdir !== undefined ? body.outputSubdir : task.outputSubdir,
        intervalMs: body.intervalMs || task.intervalMs
      };
      var check = D.deriveBindingValidation(next, {
        channels: channels(), tasks: S().tasks, config: S().config, taskId: task.taskId
      });
      if (!check.valid) {
        var first = check.errors[0];
        return ERR(first.code, first.message, first.detail, { errors: check.errors, warnings: check.warnings });
      }
      task.name = body.name || task.name;
      task.channelFolder = next.channelFolder;
      task.region = check.normalizedBinding.region;
      task.outputRoot = check.normalizedBinding.outputRoot;
      task.outputSubdir = next.channelFolder;
      task.intervalMs = check.normalizedBinding.intervalMs;
      task.version += 1;
      task.updatedAt = nowText();
      appendTaskLog(task.taskId, 'info', 'update', '任务已更新（version=' + task.version + '）');
      return OK({ task: taskView(task), binding: check });
    });
  }

  /* ---------------- K5 删除 ---------------- */
  function removeTask(taskId, query) {
    return idempotent(query.requestId, function () {
      var task = findTask(taskId);
      if (!task || task.deleted) { return ERR(6001, '截图任务不存在', '任务「' + taskId + '」不存在或已删除。'); }
      if (task.state === 'running' || task.state === 'paused') {
        return ERR(6002, '当前状态不允许该操作', '运行中或暂停中的任务必须先正常停止才能删除。');
      }
      if (Number(query.version) !== Number(task.version)) {
        return ERR(6012, '配置版本已变化，请刷新后重试',
          '提交 version=' + query.version + '，服务端当前 version=' + task.version + '。');
      }
      task.deleted = true;
      task.updatedAt = nowText();
      appendTaskLog(task.taskId, 'info', 'delete', '任务已删除（审计记录保留）');
      return OK({ deleted: true, taskId: task.taskId });
    });
  }

  /* ---------------- K6 / K7 / K8 状态迁移 ---------------- */
  function transition(taskId, body, to, step, message) {
    return idempotent(body.requestId, function () {
      var task = findTask(taskId);
      if (!task || task.deleted) { return ERR(6001, '截图任务不存在', '任务「' + taskId + '」不存在或已删除。'); }
      if (Number(body.version) !== Number(task.version)) {
        return ERR(6012, '配置版本已变化，请刷新后重试',
          '提交 version=' + body.version + '，服务端当前 version=' + task.version + '。');
      }
      var actions = D.deriveTaskActions(task);
      var allowed = to === 'running' ? actions.canStart : (to === 'paused' ? actions.canPause : actions.canStop);
      if (!allowed) {
        return ERR(6002, '当前状态不允许该操作',
          '任务当前状态为「' + (D.CAPTURE_STATE_NAMES[task.state] || task.state) + '」，不允许该动作。');
      }
      /* 启动前服务端复验绑定（前端预检不能当安全边界） */
      if (to === 'running') {
        var trial = trialCheck(task);
        if (!trial.ok) {
          return ERR(6002, '当前状态不允许该操作', trial.reason);
        }
        var check = D.deriveBindingValidation({
          taskId: task.taskId, channelFolder: task.channelFolder, region: task.region,
          outputRoot: task.outputRoot, outputSubdir: task.outputSubdir, intervalMs: task.intervalMs
        }, { channels: channels(), tasks: S().tasks, config: S().config, taskId: task.taskId });
        if (!check.valid) {
          var first = check.errors[0];
          return ERR(first.code, first.message, first.detail, { errors: check.errors });
        }
      }
      S().jobSeq += 1;
      var jobId = 'job-' + task.taskId + '-' + S().jobSeq;
      task.desiredState = to === 'completed' ? null : to;
      task.pendingAck = { to: to, step: step, message: message, endReason: to === 'completed' ? 'operator_stop' : null };
      task.lastJobId = jobId;
      task.version += 1;
      task.updatedAt = nowText();
      appendTaskLog(task.taskId, 'info', step, '已受理，等待 runner 确认');
      var job = {
        jobId: jobId, kind: 'capture_' + step, state: 'queued',
        queuedAt: nowText(), startedAt: null, endedAt: null,
        currentStep: step, steps: [{ key: step, state: 'running', detail: message }],
        progress: { mode: 'steps', completed: 0, total: 1 },
        counters: {}, exitCode: null, lastError: null, logCursor: jobId + ':1'
      };
      S().jobLogs[jobId] = [{ seq: 1, at: nowText(), level: 'info', step: step, message: message }];
      pushJob(job);
      /* 响应里仍是旧状态 + desiredState：runner ack 之后（下次读取）才变成新状态 */
      return OK({
        task: taskView(task, true), desiredState: task.desiredState, jobId: jobId, job: job, ackPending: true
      });
    });
  }

  function startTask(taskId, body) {
    return transition(taskId, body, 'running', 'start', '启动请求已受理');
  }
  function pauseTask(taskId, body) {
    return transition(taskId, body, 'paused', 'pause', '暂停请求已受理');
  }
  function stopTask(taskId, body) {
    return transition(taskId, body, 'completed', 'stop', '停止请求已受理');
  }

  /* ---------------- K9 单路试拍 ---------------- */
  function captureOnce(taskId, body) {
    return idempotent(body.requestId, function () {
      var task = findTask(taskId);
      if (!task || task.deleted) { return ERR(6001, '截图任务不存在', '任务「' + taskId + '」不存在或已删除。'); }
      var check = D.deriveBindingValidation({
        taskId: task.taskId, channelFolder: task.channelFolder, region: task.region,
        outputRoot: task.outputRoot, outputSubdir: task.outputSubdir, intervalMs: task.intervalMs
      }, { channels: channels(), tasks: S().tasks, config: S().config, taskId: task.taskId });
      if (!check.valid) {
        var first = check.errors[0];
        return ERR(first.code, first.message, first.detail, { errors: check.errors });
      }
      S().jobSeq += 1;
      var jobId = 'job-' + task.taskId + '-once-' + S().jobSeq;
      task.capturedCount = (task.capturedCount || 0) + 1;
      var at = nowText();
      task.lastCaptureAt = at;
      var stamp = at.replace(/[-: ]/g, '').slice(0, 12);
      task.latestCapture = {
        imageId: 'img-' + task.taskId + '-' + task.capturedCount,
        fileName: task.channelFolder + '_' + stamp + '_000.jpg',
        capturedAt: at,
        url: 'assets/img/cam-incident.jpg',
        simulated: true,
        note: 'mock 演示资源，非真实屏幕读取'
      };
      task.lastJobId = jobId;
      task.updatedAt = at;
      /* 试拍记录：启动时服务端据此复验 */
      task.lastTrial = {
        imageId: task.latestCapture.imageId,
        capturedAt: at,
        channelFolder: task.channelFolder,
        outputRoot: task.outputRoot,
        region: task.region
      };
      appendTaskLog(task.taskId, 'info', 'capture_once', '单路试拍成功（第 ' + task.capturedCount + ' 张）');
      var job = {
        jobId: jobId, kind: 'capture_once', state: 'succeeded',
        queuedAt: at, startedAt: at, endedAt: at,
        currentStep: 'capture', steps: [{ key: 'capture', state: 'done', detail: '单路试拍成功' }],
        progress: { mode: 'steps', completed: 1, total: 1 },
        counters: { captured: 1, failed: 0 }, exitCode: 0, lastError: null, logCursor: jobId + ':1'
      };
      S().jobLogs[jobId] = [{ seq: 1, at: at, level: 'info', step: 'capture', message: '单路试拍成功' }];
      job.state = 'queued';
      job.exitCode = null;
      pushJob(job);
      return OK({
        jobId: jobId,
        job: job,
        image: task.latestCapture,
        bindingSummary: {
          channelFolder: task.channelFolder,
          outputRoot: task.outputRoot,
          outputSubdir: task.outputSubdir,
          region: task.region,
          intervalMs: task.intervalMs,
          /* mock 明确标注：不是真实屏幕读取 */
          simulated: true,
          note: 'mock 演示数据；真实链路由截图适配器读取交互桌面'
        }
      });
    });
  }

  /* ---------------- K10 日志游标 ---------------- */
  function pagedLogs(list, cursor, limit) {
    var after = 0;
    if (cursor) {
      var m = /:(\d+)$/.exec(String(cursor));
      after = m ? Number(m[1]) : 0;
    }
    var size = limit || 50;
    var items = (list || []).filter(function (e) { return e.seq > after; }).slice(0, size);
    var next = items.length ? items[items.length - 1].seq : after;
    return { entries: items, nextCursor: items.length ? String(next) : null, hasMore: (list || []).length > next };
  }

  function taskLogs(taskId, q) {
    var task = findTask(taskId);
    if (!task) { return ERR(6001, '截图任务不存在', '任务「' + taskId + '」不存在或已删除。'); }
    var res = pagedLogs(S().taskLogs[taskId] || [], q && q.cursor, q && q.limit);
    return OK({
      taskId: taskId,
      state: task.state,
      entries: res.entries,
      nextCursor: res.nextCursor,
      hasMore: res.hasMore
    });
  }

  /* ---------------- K11 / K12 配置 ---------------- */
  function getConfig() {
    var c = S().config;
    return OK({
      schemaVersion: c.schemaVersion || 'capture-config-v1',
      /* 与 live 对齐：mock 明确声明「未接交互桌面」，不得让界面误以为可原生框选 */
      interactiveDesktop: false,
      outputRoot: c.outputRoot,
      defaultIntervalMs: c.defaultIntervalMs,
      approvedRoots: c.approvedRoots,
      coordinatedRoots: c.coordinatedRoots,
      constraints: c.constraints,
      virtualScreens: c.virtualScreens,
      virtualScreenBounds: D.virtualScreenBounds(c.virtualScreens),
      declared: c.declared,
      effective: c.effective,
      version: c.version
    });
  }

  function updateConfig(body) {
    return idempotent(body.requestId, function () {
      var c = S().config;
      if (Number(body.version) !== Number(c.version)) {
        return ERR(6012, '配置版本已变化，请刷新后重试',
          '提交 version=' + body.version + '，服务端当前 version=' + c.version + '。');
      }
      if (liveTasks().some(function (t) { return t.state === 'running' || t.state === 'paused'; })) {
        return ERR(6007, '同类作业正在执行', '仍有运行中或暂停中的任务，配置变更必须在全部停止后原子生效。');
      }
      if (body.outputRoot && (c.approvedRoots || []).indexOf(body.outputRoot) < 0) {
        return ERR(6004, '路径不在允许范围内', '「' + body.outputRoot + '」不在控制面批准根目录内。');
      }
      if (body.defaultIntervalMs !== undefined && Number(body.defaultIntervalMs) !== D.FIXED_INTERVAL_MS) {
        return ERR(6006, '该能力尚未接入',
          '当前链路固定 ' + (D.FIXED_INTERVAL_MS / 1000) + ' 秒；自定义间隔需新适配器同时满足三帧 3~7 秒与 12 帧 50~65 秒时间窗。');
      }
      if (body.outputRoot && (c.coordinatedRoots || []).indexOf(body.outputRoot) < 0) {
        return ERR(6006, '该能力尚未接入',
          '同步与清理仍硬编码默认根目录，切换到「' + body.outputRoot + '」需三处协调支持后才可生效。');
      }
      c.outputRoot = body.outputRoot || c.outputRoot;
      c.version += 1;
      var affected = liveTasks().filter(function (t) { return t.outputRoot !== c.outputRoot; });
      return OK({
        config: { outputRoot: c.outputRoot, defaultIntervalMs: c.defaultIntervalMs, version: c.version },
        affectedTasks: affected.map(function (t) { return t.taskId; }),
        revalidated: affected.map(function (t) { return { taskId: t.taskId, valid: false, reason: '输出根目录与新配置不一致' }; })
      });
    });
  }

  /* ---------------- K14 / K15 / K16 原生框选会话 ---------------- */
  function startSelection(body) {
    return idempotent(body.requestId, function () {
      var open = S().selections.filter(function (s) { return s.status === 'selecting'; });
      if (open.length) {
        return ERR(6007, '同类作业正在执行', '已有原生选择会话在进行（' + open[0].selectionId + '），同一交互桌面同时只能有一个。');
      }
      S().selectionSeq += 1;
      var id = 'sel-' + ('0000' + S().selectionSeq).slice(-4);
      var sel = {
        selectionId: id,
        kind: body.kind,
        taskId: body.taskId || null,
        status: 'selecting',
        createdAt: nowText(),
        expiresAt: F.time(new Date(F.parseTime(refNow()).getTime() + 120000)),
        polls: 0,
        /* mock 明确标注：示例值，不是真实屏幕读取 */
        simulated: true,
        note: 'mock 演示：返回示例区域/目录，非真实屏幕读取',
        initial: body.initial || null,
        region: null,
        path: null,
        error: null
      };
      S().selections.push(sel);
      return OK({ selectionId: id, status: sel.status, simulated: true, expiresAt: sel.expiresAt });
    });
  }

  function getSelection(selectionId) {
    var list = S().selections;
    var sel = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].selectionId === selectionId) { sel = list[i]; break; }
    }
    if (!sel) { return ERR(6011, '运行记录不存在或已过期', '选择会话「' + selectionId + '」不存在或已过期。'); }
    if (sel.status === 'selecting') {
      sel.polls += 1;
      if (sel.polls >= 2) {
        sel.status = 'succeeded';
        if (sel.kind === 'region') {
          sel.region = { x: 320, y: 180, width: 1280, height: 720, displayId: 'display-1', dpi: 96,
                         selectedAt: nowText(), simulated: true };
        } else {
          sel.path = 'D:\\TRIP\\screenshot_inbox';
        }
      }
    }
    return OK({
      selectionId: sel.selectionId,
      kind: sel.kind,
      status: sel.status,
      simulated: true,
      note: sel.note,
      region: sel.region,
      path: sel.path,
      error: sel.error,
      expiresAt: sel.expiresAt
    });
  }

  function cancelSelection(selectionId, query) {
    return idempotent(query.requestId, function () {
      var list = S().selections;
      var sel = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i].selectionId === selectionId) { sel = list[i]; break; }
      }
      if (!sel) { return ERR(6011, '运行记录不存在或已过期', '选择会话「' + selectionId + '」不存在或已过期。'); }
      if (sel.status !== 'selecting') {
        return ERR(6002, '当前状态不允许该操作', '选择会话当前状态为「' + sel.status + '」，不可取消。');
      }
      sel.status = 'cancelled';
      /* 取消后原任务配置不变：这里从不写任务 */
      return OK({ selectionId: sel.selectionId, status: 'cancelled', taskConfigChanged: false });
    });
  }

  /* ---------------- R1 / R2 同步 ---------------- */
  function jobById(jobId) {
    var pools = [S().sync.jobs || [], S().cleanup.jobs || []];
    for (var p = 0; p < pools.length; p++) {
      for (var i = 0; i < pools[p].length; i++) {
        if (pools[p][i].jobId === jobId) { return pools[p][i]; }
      }
    }
    return null;
  }

  function syncNow(body) {
    return idempotent(body.requestId, function () {
      var sync = S().sync;
      var running = (sync.jobs || []).filter(function (j) { return j.state === 'running' || j.state === 'queued'; });
      if (running.length) {
        return ERR(6007, '同类作业正在执行', '已有同步作业在执行（' + running[0].jobId + '）。');
      }
      S().jobSeq += 1;
      var jobId = 'job-sync-' + S().jobSeq;
      var at = nowText();
      var job;
      if (sync.lockHeld) {
        /* 其他实例持锁 → 脚本退出 0，但不得记为成功同步 */
        job = {
          jobId: jobId, kind: 'sync', state: 'succeeded', outcome: 'skipped_already_running',
          queuedAt: at, startedAt: at, endedAt: at, currentStep: null, steps: [],
          progress: { mode: 'steps', completed: 0, total: 4 },
          counters: { uploaded: 0, downloaded: 0, failed: 0, skipped: 1 },
          exitCode: 0, lastError: null, logCursor: jobId + ':1'
        };
        S().jobLogs[jobId] = [{ seq: 1, at: at, level: 'warn', step: 'lock',
          message: '检测到另一个同步实例持锁，本次未执行任何传输（不计为成功同步）' }];
      } else {
        var steps = (sync.steps || []).map(function (s) {
          return { key: s.key, state: 'done', detail: s.label + '完成' };
        });
        job = {
          jobId: jobId, kind: 'sync', state: 'succeeded', outcome: 'succeeded',
          queuedAt: at, startedAt: at, endedAt: at, currentStep: 'upload_tot', steps: steps,
          progress: { mode: 'steps', completed: steps.length, total: steps.length },
          counters: { uploaded: 38, downloaded: 12, failed: 0, skipped: 0 },
          exitCode: 0, lastError: null, logCursor: jobId + ':' + steps.length
        };
        sync.lastSuccessAt = at;
        S().jobLogs[jobId] = steps.map(function (s, i) {
          return { seq: i + 1, at: at, level: 'info', step: s.key, message: s.detail };
        });
      }
      sync.jobs.unshift(job);
      return OK({ job: job, outcome: D.deriveSyncOutcome(job), precleanupConfirmed: true });
    });
  }

  function syncStatus(jobId) {
    var job = jobById(jobId);
    if (!job || job.kind !== 'sync') {
      return ERR(6011, '运行记录不存在或已过期', '同步作业「' + jobId + '」不存在。');
    }
    return OK({
      job: job,
      progress: D.deriveJobProgress(job),
      outcome: D.deriveSyncOutcome(job),
      counters: job.counters,
      lastSuccessAt: S().sync.lastSuccessAt || null
    });
  }

  /* ---------------- R3 / R4 清理 ---------------- */
  function cleanup(body) {
    return idempotent(body.requestId, function () {
      var cl = S().cleanup;
      var dryRun = body.dryRun === undefined ? true : !!body.dryRun;
      if (dryRun) {
        S().jobSeq += 1;
        var at = nowText();
        var preview = {
          jobId: 'job-clean-' + S().jobSeq, kind: 'cleanup', state: 'succeeded', dryRun: true,
          queuedAt: at, startedAt: at, endedAt: at, currentStep: 'scan',
          steps: [{ key: 'scan', state: 'done', detail: '只读扫描，未删除任何文件' }],
          progress: { mode: 'steps', completed: 1, total: 1 },
          counters: { candidates: 148, candidateBytes: 41287680, deleted: 0, failed: 0, freedBytes: 0 },
          exitCode: 0, lastError: null, logCursor: 'job-clean-preview:1'
        };
        cl.jobs.unshift(preview);
        S().jobLogs[preview.jobId] = [{ seq: 1, at: at, level: 'info', step: 'scan', message: '只读预检完成，未删除任何文件' }];
        return OK({
          dryRun: true,
          job: preview,
          policyHash: cl.policyHash,
          roots: cl.policy.roots,
          rootReports: cl.policy.roots.map(function (r) {
            return { path: r.path, exists: false, candidates: 0, bytes: 0 };
          }),
          candidates: preview.counters.candidates,
          candidateBytes: preview.counters.candidateBytes,
          notes: cl.policy.notes
        });
      }
      if (body.confirmPolicyHash !== cl.policyHash) {
        return ERR(6012, '配置版本已变化，请刷新后重试',
          '策略哈希不一致：提交「' + (body.confirmPolicyHash || '') + '」，当前「' + cl.policyHash + '」。请重新预检。');
      }
      if (body.confirmed !== true) {
        return ERR(6002, '当前状态不允许该操作', '清理是破坏性动作，必须先预检并勾选确认后才能执行。');
      }
      var running = (cl.jobs || []).filter(function (j) { return j.state === 'running' || j.state === 'queued'; });
      if (running.length) { return ERR(6007, '同类作业正在执行', '已有清理作业在执行（' + running[0].jobId + '）。'); }
      S().jobSeq += 1;
      var now = nowText();
      var job = {
        jobId: 'job-clean-' + S().jobSeq, kind: 'cleanup', state: 'succeeded', dryRun: false,
        queuedAt: now, startedAt: now, endedAt: now, currentStep: 'delete',
        steps: [{ key: 'delete', state: 'done', detail: '按策略删除过期图片' }],
        progress: { mode: 'steps', completed: 1, total: 1 },
        /* 删除数 / 失败数 / 复核后的实际释放量分开记录，不照抄脚本提前累计的 freed_mb */
        counters: { candidates: 148, candidateBytes: 41287680, deleted: 146, failed: 2, freedBytes: 40501248 },
        exitCode: 0, lastError: null, logCursor: 'job-clean-exec:1'
      };
      cl.jobs.unshift(job);
      S().jobLogs[job.jobId] = [
        { seq: 1, at: now, level: 'info', step: 'delete', message: '删除 146 个文件，2 个失败' },
        { seq: 2, at: now, level: 'warn', step: 'verify', message: '复核实际释放量 38.6 MB（已删除文件不可恢复）' }
      ];
      return OK({ dryRun: false, job: job, policyHash: cl.policyHash, irreversible: true });
    });
  }

  function cleanupStatus(jobId) {
    var job = jobById(jobId);
    if (!job || job.kind !== 'cleanup') {
      return ERR(6011, '运行记录不存在或已过期', '清理作业「' + jobId + '」不存在。');
    }
    return OK({
      job: job,
      progress: D.deriveJobProgress(job),
      counters: job.counters,
      deletedCount: job.counters.deleted,
      freedBytes: job.counters.freedBytes,
      failedCount: job.counters.failed
    });
  }

  /* ---------------- R5 / R6 / R7 分析器 ---------------- */
  function analyzerStatus() {
    var a = S().analyzer;
    return OK({
      desiredState: a.desiredState,
      actualState: a.actualState,
      managedBy: a.managedBy,
      supervisor: a.supervisor,
      heartbeatAt: a.heartbeatAt,
      lastAnalysisAt: a.lastAnalysisAt,
      lastError: a.lastError,
      backlog: a.backlog || 0,
      declared: a.declared,
      effective: a.effective
    });
  }

  function analyzerGuard() {
    var a = S().analyzer;
    if (a.managedBy === 'supervisor') {
      return ERR(6010, '进程由外部托管，无法独立控制',
        '分析器当前由「' + a.supervisor + '」守护，直接启停会被自动复活；显式接管流程属于 R2，本期未实现。');
    }
    return null;
  }

  function analyzerStart(body) {
    return idempotent(body.requestId, function () {
      var guard = analyzerGuard();
      if (guard) { return guard; }
      return OK({ accepted: true });
    });
  }

  function analyzerStop(body) {
    return idempotent(body.requestId, function () {
      var guard = analyzerGuard();
      if (guard) { return guard; }
      return OK({ accepted: true });
    });
  }

  /* ---------------- R8 / R9 作业日志与取消 ---------------- */
  function jobLogsOf(jobId, q) {
    var job = jobById(jobId);
    var list = S().jobLogs[jobId];
    if (!job && !list) {
      return ERR(6011, '运行记录不存在或已过期', '作业「' + jobId + '」不存在。');
    }
    var res = pagedLogs(list || [], q && q.cursor, q && q.limit);
    return OK({ jobId: jobId, jobState: job ? job.state : 'unknown', entries: res.entries,
                nextCursor: res.nextCursor, hasMore: res.hasMore });
  }

  function cancelJob(jobId, body) {
    return idempotent(body.requestId, function () {
      var job = jobById(jobId);
      if (!job) { return ERR(6011, '运行记录不存在或已过期', '作业「' + jobId + '」不存在。'); }
      if (job.state !== 'running' && job.state !== 'queued') {
        return ERR(6002, '当前状态不允许该操作', '作业当前状态为「' + job.state + '」，不可取消。');
      }
      job.state = 'cancelled';
      job.endedAt = nowText();
      return OK({ job: job, state: 'cancelled',
                  note: job.kind === 'cleanup' ? '已删除的文件不可恢复，取消不承诺回滚。' : '' });
    });
  }

  /* ---------------- 测试钩子（仅 mock） ---------------- */
  /* 模拟受管截图进程被杀：下一次读取即落失败态 */
  function simulateKill(taskId) {
    var task = findTask(taskId);
    if (!task) { return false; }
    task.state = 'failed';
    task.desiredState = 'running';
    task.nextCaptureAt = null;
    task.endReason = 'runner_exited';
    task.lastError = {
      code: 6005, message: '控制动作执行失败',
      detail: '受管截图进程已退出（PID 身份不符），任务落失败态，未恢复为运行中。',
      traceId: 'trp-mock-kill-' + taskId, at: nowText()
    };
    task.updatedAt = nowText();
    appendTaskLog(taskId, 'error', 'reconcile', '受管进程退出，任务落失败态');
    return true;
  }

  /* 模拟控制面重启：按 PID 身份对账，不能仅因记录存在就恢复运行中 */
  function simulateRestart() {
    var changed = [];
    liveTasks().forEach(function (t) {
      if (t.state === 'running' || t.state === 'paused') {
        t.state = 'failed';
        t.desiredState = null;
        t.nextCaptureAt = null;
        t.endReason = 'reconcile_unverified';
        t.lastError = {
          code: 6005, message: '控制动作执行失败',
          detail: '控制面重启后无法确认受管进程身份（PID 复用或启动时间不符），未恢复为运行中。',
          traceId: 'trp-mock-restart-' + t.taskId, at: nowText()
        };
        t.updatedAt = nowText();
        appendTaskLog(t.taskId, 'error', 'reconcile', '重启对账失败，任务置失败态');
        changed.push(t.taskId);
      }
    });
    return changed;
  }

  function setSyncLock(held) {
    S().sync.lockHeld = !!held;
    return S().sync.lockHeld;
  }

  function allJobs() {
    return (S().sync.jobs || []).concat(S().cleanup.jobs || []);
  }

  TRIP.mockControl = TRIP.register('mockControl', {
    refNow: refNow,
    reset: reset,
    channels: channels,
    channelByFolder: channelByFolder,
    allJobs: allJobs,
    setSyncLock: setSyncLock,
    simulateKill: simulateKill,
    simulateRestart: simulateRestart,

    listTasks: listTasks,
    detail: detail,
    createTask: createTask,
    updateTask: updateTask,
    removeTask: removeTask,
    startTask: startTask,
    pauseTask: pauseTask,
    stopTask: stopTask,
    captureOnce: captureOnce,
    taskLogs: taskLogs,
    getConfig: getConfig,
    updateConfig: updateConfig,
    validateBinding: validateBinding,
    startSelection: startSelection,
    getSelection: getSelection,
    cancelSelection: cancelSelection,

    syncNow: syncNow,
    syncStatus: syncStatus,
    cleanup: cleanup,
    cleanupStatus: cleanupStatus,
    analyzerStart: analyzerStart,
    analyzerStop: analyzerStop,
    analyzerStatus: analyzerStatus,
    jobLogs: jobLogsOf,
    cancelJob: cancelJob
  });
})(window.TRIP = window.TRIP || {});
