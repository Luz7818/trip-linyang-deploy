/*
 * 智能体研判（agent.html）
 *   A1 会话列表 → A3 会话详情（三段折叠管控建议卡）→ A4 发送 → A5 2 秒轮询增量。
 *   5001 AGENT_UNAVAILABLE 时降级为「只读研判摘要」：直接展示 E2 的场景研判与候选方案。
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
  var sessions = [];
  var current = null;      /* { sessionId, latestSeq, messages } */
  var pollTimer = null;
  var polling = false;
  var clientSeq = 0;

  /* ================= 消息渲染 ================= */

  function cardHtml(card, msgId) {
    var h = '<div class="agent-card">' +
      '<div class="agent-card__title">' + esc(card.title || '研判结果') + '</div>';
    if (card.intro) { h += '<div class="agent-card__intro">' + esc(card.intro) + '</div>'; }
    if (card.conclusion) { h += '<div class="agent-card__conclusion">' + esc(card.conclusion) + '</div>'; }

    if (card.metrics && card.metrics.length) {
      h += '<div class="agent-card__metrics">' + ui.metricGrid(card.metrics.map(function (m) {
        return { label: m.label, value: m.value };
      }), 'metric-grid--2') + '</div>';
    }

    if (card.gradient) {
      h += '<div class="agent-card__gradient">' + ui.icon('right', 14) +
        '<span>限速梯度</span><b>' + esc(card.gradient.from) + '</b><span>' + esc(card.gradient.unit || '') + '</span>' +
        ui.icon('right', 14) + '<b>' + esc(card.gradient.to) + '</b><span>' + esc(card.gradient.unit || '') + '</span>' +
        '</div>';
    }

    var steps = card.steps || [];
    if (steps.length) {
      h += '<div class="agent-card__steps">';
      for (var i = 0; i < steps.length; i++) {
        var s = steps[i];
        h += ui.collapse({
          id: msgId + '-step-' + s.stepNo,
          no: s.stepNo,
          title: s.title,
          state: s.state,
          badgeText: F.text('stageState', s.state),
          meta: s.summary || '',
          open: !!s.defaultOpen,
          bodyHtml: s.detail ? '<div class="muted">' + esc(s.detail) + '</div>' : '<div class="muted">无补充说明</div>'
        });
      }
      h += '</div>';
    }
    return h + '</div>';
  }

  function messageHtml(m) {
    if (m.role === 'user') {
      return '<div class="msg msg--user" data-message-id="' + esc(m.messageId || '') + '"><div class="msg__content"><div class="msg__bubble">' + esc(m.content || '') + '</div>' +
        '<div class="msg__time">' + esc(m.createdAt || '') + '</div></div></div>';
    }
    if (m.card) {
      return '<div class="msg msg--assistant" data-message-id="' + esc(m.messageId || '') + '"><div class="msg__content msg__content--wide">' +
        cardHtml(m.card, m.messageId) +
        '<div class="msg__time">' + esc(m.createdAt || '') + '</div></div></div>';
    }
    return '<div class="msg msg--assistant" data-message-id="' + esc(m.messageId || '') + '"><div class="msg__content"><div class="msg__bubble">' + esc(m.content || '') + '</div>' +
      '<div class="msg__time">' + esc(m.createdAt || '') + '</div></div></div>';
  }

  function renderLog() {
    if (!current) { return; }
    var h = '';
    for (var i = 0; i < current.messages.length; i++) { h += messageHtml(current.messages[i]); }
    regions.log.innerHTML = h || ui.emptyState({
      title: '会话还没有消息', desc: '在下方输入框提问，例如「请分析该事件并给出限速建议」。'
    });
    ui.bindCollapse(regions.log);
    regions.log.scrollTop = regions.log.scrollHeight;
  }

  function appendMessages(items) {
    if (!current || !items.length) { return; }
    var log = regions.log;
    var nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    var known = {};
    var existing = log.querySelectorAll('[data-message-id]');
    for (var i = 0; i < existing.length; i++) { known[existing[i].getAttribute('data-message-id')] = true; }
    var fresh = items.filter(function (item) { return !known[item.messageId]; });
    if (!fresh.length) { return; }
    var empty = log.querySelector('.empty-state');
    if (empty) { empty.parentNode.removeChild(empty); }
    var host = document.createElement('div');
    host.innerHTML = fresh.map(messageHtml).join('');
    while (host.firstChild) {
      var node = host.firstChild;
      log.appendChild(node);
      if (node.classList.contains('msg--assistant')) { ui.streamReveal(node); }
    }
    if (nearBottom) { log.scrollTop = log.scrollHeight; }
  }

  function renderSessions() {
    if (!sessions.length) {
      regions.sessions.innerHTML = '<li class="muted" style="padding:12px">暂无会话</li>';
      return;
    }
    var h = '';
    for (var i = 0; i < sessions.length; i++) {
      var s = sessions[i];
      var on = current && current.sessionId === s.sessionId;
      h += '<li><button type="button" class="chat__session' + (on ? ' is-active' : '') + '" ' +
        'data-session-id="' + esc(s.sessionId) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
        '<span class="chat__session-title">' + esc(s.title || s.sessionId) + '</span>' +
        '<span class="chat__session-meta">' + esc(s.eventId || '未关联事件') + ' · ' + s.messageCount + ' 条 · ' +
        esc(s.state === 'active' ? '进行中' : '已关闭') + '</span></button></li>';
    }
    regions.sessions.innerHTML = h;
  }

  /* ================= 加载 ================= */

  function loadSessions(keepCurrent) {
    return api.agent.sessions({}).then(function (res) {
      if (!res.ok) {
        if (res.code === 5001) { renderReadonly(res); return; }
        page.present(res, { region: regions.sessions, retry: function () { loadSessions(keepCurrent); } });
        return;
      }
      sessions = res.data.items || [];
      if (!keepCurrent || !current) {
        if (sessions.length) { return loadSession(sessions[0].sessionId); }
        current = null;
        regions.log.innerHTML = ui.emptyState({ title: '还没有会话', desc: '点击右上角「新建会话」开始研判。' });
      }
      renderSessions();
      return null;
    });
  }

  function loadSession(sessionId) {
    stopPoll();
    return api.agent.sessionDetail(sessionId).then(function (res) {
      if (!res.ok) {
        if (res.code === 5001) { renderReadonly(res); return; }
        page.present(res, { region: regions.log, retry: function () { loadSession(sessionId); } });
        return;
      }
      var d = res.data;
      current = { sessionId: d.sessionId, eventId: d.eventId, title: d.title,
                  latestSeq: d.latestSeq, messages: d.messages || [], state: d.state };
      regions.title.textContent = d.title || d.sessionId;
      regions.sub.textContent = d.eventId ? '关联事件 ' + d.eventId : '未关联事件';
      regions.composer.hidden = d.state !== 'active';
      renderSessions();
      renderLog();
      startPoll();
    });
  }

  /* ================= 轮询（A5） ================= */

  function poll() {
    if (!current || document.hidden || polling) { return; }
    var sessionId = current.sessionId;
    var afterSeq = current.latestSeq;
    polling = true;
    api.agent.messages(sessionId, { afterSeq: afterSeq }).then(function (res) {
      polling = false;
      if (!res.ok || !current || current.sessionId !== sessionId) { return; }
      var known = {};
      for (var i = 0; i < current.messages.length; i++) { known[current.messages[i].messageId] = true; }
      var items = (res.data.items || []).filter(function (item) { return !known[item.messageId]; });
      current.latestSeq = res.data.latestSeq;
      if (!items.length) { return; }
      for (var j = 0; j < items.length; j++) { current.messages.push(items[j]); }
      appendMessages(items);
      /* 会话列表里的消息数同步刷新 */
      for (var k = 0; k < sessions.length; k++) {
        if (sessions[k].sessionId === current.sessionId) {
          sessions[k].messageCount = current.messages.length;
          sessions[k].lastMessageAt = items[items.length - 1].createdAt;
        }
      }
      renderSessions();
    }, function () { polling = false; });
  }

  function startPoll() {
    stopPoll();
    var interval = ((TRIP.config() || {}).poll || {}).agent || 2000;
    pollTimer = setInterval(poll, interval);
  }

  function stopPoll() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  /* ================= 发送（A4） ================= */

  function send() {
    if (!current) { return; }
    var input = D.$('#chat-input');
    var content = input.value.replace(/^\s+|\s+$/g, '');
    if (!content) {
      ui.toast('请输入内容', 'warn', { detail: '消息内容不能为空。' });
      input.focus();
      return;
    }
    var btn = D.$('#chat-send');
    btn.disabled = true;
    clientSeq += 1;
    var clientMessageId = 'cli-' + Date.now() + '-' + clientSeq;

    api.agent.sendMessage(current.sessionId, {
      content: content,
      clientMessageId: clientMessageId,
      attachments: []
    }).then(function (res) {
      btn.disabled = false;
      if (!res.ok) {
        ui.toast(res.title || res.message, res.level === 'danger' ? 'danger' : 'warn',
          { detail: res.detail, traceId: res.traceId });
        return;
      }
      input.value = '';
      /* 立即拉一次增量，避免用户等待一个轮询周期 */
      poll();
    });
  }

  /* ================= 5001 降级：只读研判摘要 ================= */

  function renderReadonly(err) {
    stopPoll();
    regions.sessions.innerHTML = '<li class="muted" style="padding:12px">智能体不可用</li>';
    regions.title.textContent = '只读研判摘要';
    regions.sub.textContent = '智能体服务未接入';
    regions.composer.hidden = true;
    /* 会话管理在只读模式下没有意义 */
    D.$('#btn-new-session').hidden = true;
    D.$('#btn-close-session').hidden = true;

    var h = '<div class="agent-readonly">' +
      '<div class="agent-readonly__hint">' + ui.callout({
        level: 'warn',
        title: err.title || '智能体服务未接入',
        text: (err.detail || '当前没有可用的智能体后端。') +
              ' 已降级为只读模式：直接展示事件详情中的场景研判与候选方案，无法对话。'
      }) + '</div>' +
      '<div class="field"><label class="field__label" for="ro-event">选择事件</label>' +
      '<select class="select" id="ro-event"></select></div>' +
      '<div id="ro-body" class="mt-4"></div></div>';
    regions.log.innerHTML = h;

    api.events.list({ pageSize: 50, sort: 'occurredAt:desc' }).then(function (res) {
      var sel = D.$('#ro-event');
      if (!sel) { return; }
      if (!res.ok) {
        page.present(res, { region: D.$('#ro-body') });
        return;
      }
      var items = res.data.items || [];
      var opts = '';
      for (var i = 0; i < items.length; i++) {
        opts += '<option value="' + esc(items[i].eventId) + '">' +
          esc(items[i].eventId + ' · ' + (items[i].camera ? items[i].camera.stake : '')) + '</option>';
      }
      sel.innerHTML = opts;
      sel.addEventListener('change', function () { loadReadonlyEvent(this.value); });
      if (items.length) { loadReadonlyEvent(items[0].eventId); }
    });
  }

  function loadReadonlyEvent(eventId) {
    var host = D.$('#ro-body');
    if (!host) { return; }
    ui.renderSkeleton(host, { rows: 4 });
    api.events.detail(eventId).then(function (res) {
      if (!host) { return; }
      if (!res.ok) {
        page.present(res, { region: host, retry: function () { loadReadonlyEvent(eventId); } });
        return;
      }
      var d = res.data;
      var h = '';
      if (d.scene) {
        h += '<h4 class="sub-title">场景研判</h4>' + ui.kvList([
          { label: '事件类型', value: F.text('incidentType', d.scene.incidentType) },
          { label: '拥堵等级', html: ui.badge(d.scene.congestionLevel, { group: 'congestionLevel' }) },
          { label: '置信度', value: F.text('confidence', d.scene.confidence) },
          { label: '判读依据', value: d.scene.evidence || F.DASH },
          { label: '人工建议', value: d.scene.humanRecommendations || F.DASH }
        ]);
      }
      var cands = (d.candidates || []).filter(function (c) { return c.round === 'initial'; });
      h += '<h4 class="sub-title">候选方案（' + cands.length + ' 个）</h4>';
      h += cands.length ? cands.map(function (c, i) {
        return ui.collapse({
          id: 'ro-cand-' + c.candidateId,
          no: i + 1,
          title: c.candidateId + ' · ' + F.text('strategy', c.strategy),
          state: 'done',
          badgeText: (c.actions || []).length + ' 段限速',
          open: i === 0,
          bodyHtml: '<div class="muted">' + esc(c.reasoning || '无决策理由') + '</div>'
        });
      }).join('') : ui.emptyState({ title: '该事件没有候选方案' });

      h += '<div class="mt-4">' + page.linkButton('events.html?eventId=' + encodeURIComponent(eventId),
        '查看六阶段详情') + '</div>';
      host.innerHTML = h;
      ui.bindCollapse(host);
    });
  }

  /* ================= 新建 / 关闭会话 ================= */

  function createSession() {
    api.agent.createSession({ title: '新建研判会话' }).then(function (res) {
      if (!res.ok) {
        ui.toast(res.title || res.message, res.level === 'danger' ? 'danger' : 'warn',
          { detail: res.detail, traceId: res.traceId });
        return;
      }
      ui.toast('已创建会话 ' + res.data.sessionId, 'ok');
      current = null;
      loadSessions(false);
    });
  }

  function closeSession() {
    if (!current) { return; }
    api.agent.closeSession(current.sessionId).then(function (res) {
      if (!res.ok) {
        ui.toast(res.title || res.message, 'danger', { detail: res.detail, traceId: res.traceId });
        return;
      }
      ui.toast('会话已关闭', 'ok');
      current = null;
      loadSessions(false);
    });
  }

  /* ================= 事件绑定 ================= */

  function bindControls() {
    page.bindOnce(regions.sessions, 'sess', 'click', '[data-session-id]', function (ev, node) {
      loadSession(node.getAttribute('data-session-id'));
    });

    D.$('#chat-send').addEventListener('click', send);
    D.$('#chat-input').addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); send(); }
    });
    D.$('#btn-new-session').addEventListener('click', createSession);
    D.$('#btn-close-session').addEventListener('click', closeSession);

    window.addEventListener('beforeunload', stopPoll);
  }

  function init() {
    regions = {
      sessions: D.$('#chat-sessions'),
      log: D.$('#chat-log'),
      title: D.$('#chat-title'),
      sub: D.$('#chat-sub'),
      composer: D.$('#chat-composer')
    };
    bindControls();
    page.boot({ nav: 'agent', onRefresh: function () { loadSessions(true); } });
    loadSessions(false);
  }

  D.ready(init);
})(window.TRIP = window.TRIP || {});
