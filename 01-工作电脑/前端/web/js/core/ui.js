/*
 * 界面组件：Toast / 全局横幅 / 弹窗 / 抽屉 / 骨架屏 / 空态 / 错误态 /
 *           徽标 / 得分条 / 折叠面板 / JSON 查看器 / 图片查看器 / 六阶段步骤条 / 限速梯度图。
 *
 * 纯函数部分返回 HTML 字符串（内部已做 escapeHtml），命令式部分（toast/modal/drawer/banner）直接操作 DOM。
 */
(function (TRIP) {
  'use strict';

  var F = TRIP.format;
  var esc = TRIP.dom.escapeHtml;

  /* ================= 图标（全部内联 SVG，无外链） ================= */
  var ICONS = {
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>',
    search: '<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
    x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    down: '<polyline points="6 9 12 15 18 9"/>',
    right: '<polyline points="9 6 15 12 9 18"/>',
    left: '<polyline points="15 18 9 12 15 6"/>',
    camera: '<path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1z"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    offline: '<line x1="1" y1="1" x2="23" y2="23"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    gauge: '<path d="M12 14 16 10"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
    activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
    sidebar: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/>',
    print: '<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    undo: '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>',
    hand: '<path d="M18 11V6a2 2 0 0 0-4 0v4"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
    minus: '<line x1="6" y1="12" x2="18" y2="12"/>'
  };

  function icon(name, size, extraClass) {
    var key = ICONS[name] ? name : 'info';
    var path = ICONS[key];
    var s = size || 16;
    return '<svg class="icon' + (extraClass ? ' ' + extraClass : '') + '" data-icon="' + key + '" width="' + s + '" height="' + s +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' + path + '</svg>';
  }

  function spinner(size) {
    return '<span class="spinner" style="width:' + (size || 14) + 'px;height:' + (size || 14) + 'px" aria-hidden="true"></span>';
  }

  /* ================= 徽标 ================= */
  /*
   * badge('heavy', {group:'congestionLevel'})  → 文案取字典
   * badge('PASS', {text:'通过', tone:'ok'})     → 直接给文案与语义
   */
  function badge(value, opts) {
    opts = opts || {};
    var label = opts.text !== undefined ? opts.text : (opts.group ? F.text(opts.group, value) : String(value === null || value === undefined ? F.DASH : value));
    var toneName = opts.tone || F.tone(value);
    var cls = 'badge badge--' + toneName + (opts.className ? ' ' + opts.className : '');
    /*
     * 无障碍要求「颜色 + 文字 + 图标」三件套：六种语义色都必须有各自可区分的图形，
     * 不能只靠颜色（色觉障碍用户无法分辨 ok / warn / danger）。
     */
    var ic = '';
    if (opts.icon) { ic = icon(opts.icon, 12); }
    else if (toneName === 'ok') { ic = icon('check', 12); }
    else if (toneName === 'danger') { ic = icon('alert', 12); }
    else if (toneName === 'warn') { ic = icon('info', 12); }
    else if (toneName === 'info') { ic = icon('clock', 12); }
    else if (toneName === 'accent') { ic = icon('activity', 12); }
    else { ic = icon('minus', 12); }
    return '<span class="' + cls + '">' + ic + '<span>' + esc(label) + '</span></span>';
  }

  /* 状态不单独依赖颜色：徽标 + 文字 + 图标三件套 */
  function statusBadge(status) {
    var ic = {
      pending: 'clock', processing: 'activity', blocked: 'alert', awaiting_confirm: 'clock',
      dispatched: 'check', manual: 'hand', revoked: 'undo', suppressed: 'layers',
      light: 'check', error: 'alert', no_safe_plan: 'alert'
    }[status] || 'info';
    return badge(status, { group: 'status', icon: ic });
  }

  /* ================= Toast ================= */
  var toastHost = null;
  var liveToasts = {};
  function ensureToastHost() {
    if (toastHost && toastHost.parentNode) { return toastHost; }
    toastHost = document.getElementById('trip-toast-host');
    if (!toastHost) {
      toastHost = document.createElement('div');
      toastHost.id = 'trip-toast-host';
      toastHost.className = 'toast-host';
      toastHost.setAttribute('role', 'status');
      toastHost.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastHost);
    }
    return toastHost;
  }

  /*
   * 同一错误在多个区域同时失败时会连弹 N 个一模一样的 toast（验收 P1-2：HTTP_500 堆叠 5 个）。
   * 这里按「级别 + 标题 + 详情 + traceId」去重：已有同类提示时只续期，不再堆叠。
   */
  function toast(message, level, opts) {
    opts = opts || {};
    var host = ensureToastHost();
    var key = (level || 'info') + '|' + String(message) + '|' + (opts.detail || '') + '|' + (opts.traceId || '');
    var life = opts.duration || (level === 'danger' ? 8000 : 4000);

    var alive = liveToasts[key];
    if (alive && alive.node.parentNode) {
      clearTimeout(alive.timer);
      alive.timer = setTimeout(function () { removeToast(alive.node); }, life);
      return alive.node;
    }

    var node = document.createElement('div');
    node.className = 'toast toast--' + (level || 'info');
    var ic = level === 'danger' ? 'alert' : (level === 'warn' ? 'info' : (level === 'ok' ? 'check' : 'info'));
    node.innerHTML = icon(ic, 16) + '<div class="toast__body"><div class="toast__msg">' + esc(message) + '</div>' +
      (opts.detail ? '<div class="toast__detail">' + esc(opts.detail) + '</div>' : '') +
      (opts.traceId ? '<div class="toast__trace">traceId：' + esc(opts.traceId) + '</div>' : '') + '</div>' +
      '<button type="button" class="toast__close" aria-label="关闭提示">' + icon('x', 14) + '</button>' +
      '<span class="toast__bar" style="--toast-life:' + life + 'ms" aria-hidden="true"></span>';
    node.querySelector('.toast__close').addEventListener('click', function () { removeToast(node); });
    host.appendChild(node);
    node.__tripKey = key;
    liveToasts[key] = { node: node, timer: setTimeout(function () { removeToast(node); }, life) };
    return node;
  }

  function removeToast(node) {
    if (!node || !node.parentNode) { return; }
    if (node.__tripKey && liveToasts[node.__tripKey]) {
      clearTimeout(liveToasts[node.__tripKey].timer);
      delete liveToasts[node.__tripKey];
    }
    node.classList.add('is-leaving');
    setTimeout(function () { if (node.parentNode) { node.parentNode.removeChild(node); } }, 220);
  }

  /* ================= 全局横幅 ================= */
  var bannerNode = null;
  /*
   * banner({level, title, detail, traceId, actions:[{label, onClick, primary}], dismissible})
   * 全局横幅常驻页面顶部，直到调用 clearBanner()
   */
  function banner(opts) {
    opts = opts || {};
    if (!bannerNode) {
      bannerNode = document.getElementById('trip-global-banner');
      if (!bannerNode) {
        bannerNode = document.createElement('div');
        bannerNode.id = 'trip-global-banner';
        bannerNode.className = 'global-banner-host';
        var shell = document.querySelector('.app-main');
        if (shell) { shell.insertBefore(bannerNode, shell.firstChild); }
        else { document.body.insertBefore(bannerNode, document.body.firstChild); }
      }
    }
    var level = opts.level || 'warn';
    var ic = level === 'danger' ? 'alert' : (level === 'ok' ? 'check' : 'info');
    var html = '<div class="global-banner global-banner--' + level + '" role="alert">' +
      '<span class="global-banner__icon">' + icon(ic, 18) + '</span>' +
      '<div class="global-banner__body">' +
      '<div class="global-banner__title">' + esc(opts.title || '') + '</div>' +
      (opts.detail ? '<div class="global-banner__detail">' + esc(opts.detail) + '</div>' : '') +
      (opts.traceId ? '<div class="global-banner__trace">traceId：' + esc(opts.traceId) + '</div>' : '') +
      '</div><div class="global-banner__actions">';
    var actions = opts.actions || [];
    for (var i = 0; i < actions.length; i++) {
      html += '<button type="button" class="btn btn--sm ' + (actions[i].primary ? 'btn--primary' : 'btn--ghost') +
        '" data-banner-act="' + i + '">' + esc(actions[i].label) + '</button>';
    }
    html += '</div></div>';
    bannerNode.innerHTML = html;
    var btns = bannerNode.querySelectorAll('[data-banner-act]');
    for (var j = 0; j < btns.length; j++) {
      (function (idx) {
        btns[idx].addEventListener('click', function () { if (actions[idx] && actions[idx].onClick) { actions[idx].onClick(); } });
      })(j);
    }
    return bannerNode;
  }

  function clearBanner() {
    if (bannerNode) { bannerNode.innerHTML = ''; }
  }

  /* ================= 弹窗 ================= */
  var modalStack = [];

  /*
   * modal({
   *   title, bodyHtml | bodyNode, size:'sm'|'md'|'lg',
   *   actions:[{label, kind:'primary'|'default'|'danger', onClick:function(close), closeOnClick:true}],
   *   onClose, closeOnEsc:true, closeOnBackdrop:true, ariaLabel
   * })
   * 返回 { close, root, setBusy, setError }
   */
  function modal(opts) {
    opts = opts || {};
    TRIP.dom.rememberFocus();

    var root = document.createElement('div');
    root.className = 'modal-backdrop';
    var dialog = document.createElement('div');
    dialog.className = 'modal modal--' + (opts.size || 'md');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    var titleId = 'modal-title-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    dialog.setAttribute('aria-labelledby', titleId);

    var head = '<div class="modal__head"><h2 class="modal__title" id="' + titleId + '">' + esc(opts.title || '提示') + '</h2>' +
      '<button type="button" class="icon-btn modal__close" aria-label="关闭弹窗">' + icon('x', 16) + '</button></div>';
    var body = '<div class="modal__body"></div>';
    var foot = '<div class="modal__foot"></div>';
    dialog.innerHTML = head + body + foot;
    root.appendChild(dialog);
    document.body.appendChild(root);

    var bodyNode = dialog.querySelector('.modal__body');
    if (opts.bodyNode) { bodyNode.appendChild(opts.bodyNode); }
    else { bodyNode.innerHTML = opts.bodyHtml || ''; }

    var footNode = dialog.querySelector('.modal__foot');
    var actions = opts.actions || [];
    var closed = false;

    function close(result) {
      if (closed) { return; }
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      if (root.parentNode) { root.parentNode.removeChild(root); }
      var idx = modalStack.indexOf(api);
      if (idx >= 0) { modalStack.splice(idx, 1); }
      TRIP.dom.restoreFocus();
      if (opts.onClose) { opts.onClose(result); }
    }

    function onKey(ev) {
      if (ev.key === 'Escape' && opts.closeOnEsc !== false) {
        if (modalStack.length && modalStack[modalStack.length - 1] !== api) { return; }
        ev.preventDefault(); ev.stopPropagation();
        close('esc');
        return;
      }
      if (modalStack.length && modalStack[modalStack.length - 1] !== api) { return; }
      TRIP.dom.trapFocus(dialog, ev);
    }
    document.addEventListener('keydown', onKey, true);

    dialog.querySelector('.modal__close').addEventListener('click', function () { close('x'); });
    root.addEventListener('mousedown', function (ev) {
      if (ev.target === root && opts.closeOnBackdrop !== false) { close('backdrop'); }
    });

    for (var i = 0; i < actions.length; i++) {
      (function (act) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn ' + (act.kind === 'primary' ? 'btn--primary' : (act.kind === 'danger' ? 'btn--danger' : 'btn--ghost'));
        if (act.disabled) { btn.disabled = true; }
        btn.textContent = act.label;
        if (act.ariaLabel) { btn.setAttribute('aria-label', act.ariaLabel); }
        btn.addEventListener('click', function () {
          if (act.closeOnClick === false) { act.onClick && act.onClick(close, api); }
          else { act.onClick && act.onClick(close, api); close('action'); }
        });
        footNode.appendChild(btn);
      })(actions[i]);
    }
    if (!actions.length) { footNode.style.display = 'none'; }

    var api = {
      root: root,
      dialog: dialog,
      body: bodyNode,
      foot: footNode,
      close: close,
      setBusy: function (busy, label) {
        var btns = footNode.querySelectorAll('button');
        for (var k = 0; k < btns.length; k++) { btns[k].disabled = !!busy; }
        dialog.setAttribute('aria-busy', busy ? 'true' : 'false');
        if (busy && label) {
          var primary = footNode.querySelector('.btn--primary');
          if (primary) { primary.innerHTML = spinner(14) + '<span>' + esc(label) + '</span>'; }
        }
      },
      setError: function (message, detail, traceId) {
        var box = dialog.querySelector('.modal__error');
        if (!box) {
          box = document.createElement('div');
          box.className = 'modal__error';
          box.setAttribute('role', 'alert');
          bodyNode.appendChild(box);
        }
        box.innerHTML = icon('alert', 16) + '<div><strong>' + esc(message) + '</strong>' +
          (detail ? '<div>' + esc(detail) + '</div>' : '') +
          (traceId ? '<div class="trace">traceId：' + esc(traceId) + '</div>' : '') + '</div>';
      },
      clearError: function () {
        var box = dialog.querySelector('.modal__error');
        if (box && box.parentNode) { box.parentNode.removeChild(box); }
      }
    };
    modalStack.push(api);
    setTimeout(function () { TRIP.dom.focusFirst(dialog); }, 0);
    return api;
  }

  function closeAllModals() {
    while (modalStack.length) { modalStack[modalStack.length - 1].close('force'); }
  }

  /* ================= 抽屉 ================= */
  var drawerApi = null;
  var springConfig = { stiffness: 1200, damping: 80, bounce: 0 };
  var drawerMotion = null;

  function cancelDrawerMotion() {
    if (!drawerMotion) { return; }
    window.cancelAnimationFrame(drawerMotion.frame);
    drawerMotion = null;
  }

  function springDrawer(host, from, to, velocity, done) {
    cancelDrawerMotion();
    var x = from;
    var v = velocity * 1000;
    var last = window.performance.now();
    var motion = { frame: 0 };
    drawerMotion = motion;
    function frame(now) {
      var dt = Math.max(0, Math.min((now - last) / 1000, 0.032));
      last = now;
      if (dt === 0) { motion.frame = window.requestAnimationFrame(frame); return; }
      var steps = Math.max(1, Math.ceil(dt / 0.004));
      var h = dt / steps;
      last = now;
      for (var i = 0; i < steps; i++) {
        v += (-springConfig.stiffness * (x - to) - springConfig.damping * v) * h;
        x += v * h;
        if (springConfig.bounce === 0 && ((to === 0 && x < 0) || (to > 0 && x > to))) { x = to; v = 0; }
      }
      host.style.transform = 'translateX(' + x.toFixed(2) + 'px)';
      if (Math.abs(x - to) < 0.5 && Math.abs(v) < 2) {
        host.style.transform = to === 0 ? '' : 'translateX(' + to + 'px)';
        drawerMotion = null;
        done();
        return;
      }
      motion.frame = window.requestAnimationFrame(frame);
    }
    motion.frame = window.requestAnimationFrame(frame);
  }

  /*
   * drawer({ title, subtitle, bodyHtml|bodyNode, width, onClose, footHtml })
   * Esc 关闭；打开时焦点移入，关闭时焦点归还触发元素。
   */
  function drawer(opts) {
    opts = opts || {};
    if (drawerApi) { drawerApi.close(true); }
    cancelDrawerMotion();

    var host = document.getElementById('trip-drawer');
    if (!host) {
      host = document.createElement('aside');
      host.id = 'trip-drawer';
      host.className = 'drawer';
      document.body.appendChild(host);
    }
    var backdrop = document.getElementById('trip-drawer-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'trip-drawer-backdrop';
      backdrop.className = 'drawer-backdrop';
      document.body.insertBefore(backdrop, host);
    }
    TRIP.dom.rememberFocus();

    host.className = 'drawer';
    backdrop.className = 'drawer-backdrop';
    void host.offsetWidth;
    host.classList.add('is-open');
    backdrop.classList.add('is-open');
    backdrop.onclick = function () { close(); };
    host.style.transform = '';
    host.style.transition = '';
    host.setAttribute('role', 'dialog');
    /* 抽屉是模态浮层：打开期间背景不可交互，Tab 必须被限制在抽屉内 */
    host.setAttribute('aria-modal', 'true');
    host.style.width = (opts.width || 720) + 'px';
    var titleId = 'drawer-title-' + Date.now();
    host.setAttribute('aria-labelledby', titleId);

    host.innerHTML =
      '<header class="drawer__head">' +
        '<div class="drawer__titles">' +
          '<h2 class="drawer__title" id="' + titleId + '">' + esc(opts.title || '') + '</h2>' +
          (opts.subtitle ? '<div class="drawer__subtitle">' + esc(opts.subtitle) + '</div>' : '') +
        '</div>' +
        '<div class="drawer__head-actions">' +
          (opts.headHtml || '') +
          '<button type="button" class="icon-btn drawer__close" aria-label="关闭详情">' + icon('x', 18) + '</button>' +
        '</div>' +
      '</header>' +
      '<div class="drawer__body"></div>' +
      (opts.footHtml ? '<footer class="drawer__foot">' + opts.footHtml + '</footer>' : '');

    var body = host.querySelector('.drawer__body');
    if (opts.bodyNode) { body.appendChild(opts.bodyNode); }
    else { body.innerHTML = opts.bodyHtml || ''; }

    var head = host.querySelector('.drawer__head');
    var drag = null;
    head.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0 || drag || (ev.target.closest && ev.target.closest('button, a, input, textarea, select'))) { return; }
      cancelDrawerMotion();
      var startedAt = window.performance.now();
      drag = { id: ev.pointerId, startX: ev.clientX, x: 0, velocity: 0, lastTime: startedAt,
               samples: [{ x: 0, time: startedAt }] };
      host.classList.add('is-dragging');
      host.style.transition = 'none';
      try { head.setPointerCapture(ev.pointerId); } catch (e) { /* 指针已失效 */ }
      ev.preventDefault();
    });
    head.addEventListener('pointermove', function (ev) {
      if (!drag || ev.pointerId !== drag.id) { return; }
      var width = host.offsetWidth;
      var distance = Math.max(0, ev.clientX - drag.startX);
      var x = distance <= width ? distance : width + (distance - width) * 0.2;
      var now = window.performance.now();
      drag.samples.push({ x: x, time: now });
      while (drag.samples.length > 2 && drag.samples[1].time <= now - 100) { drag.samples.shift(); }
      var first = drag.samples[0];
      drag.velocity = (x - first.x) / Math.max(1, now - first.time);
      drag.x = x;
      drag.lastTime = now;
      host.style.transform = 'translateX(' + x.toFixed(2) + 'px)';
    });
    function endDrag(ev, cancelled) {
      if (!drag || ev.pointerId !== drag.id) { return; }
      var width = host.offsetWidth;
      var velocity = cancelled ? 0 : drag.velocity *
        Math.max(0, 1 - (window.performance.now() - drag.lastTime) / 100);
      var shouldClose = !cancelled &&
        (drag.x >= width * 0.35 || (drag.x >= 24 && velocity > 0.11));
      var from = drag.x;
      drag = null;
      host.classList.remove('is-dragging');
      try { head.releasePointerCapture(ev.pointerId); } catch (e) { /* 指针已释放 */ }
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        host.style.transform = shouldClose ? 'translateX(' + width + 'px)' : '';
        host.style.transition = '';
        if (shouldClose) { close(); }
        return;
      }
      springDrawer(host, from, shouldClose ? width : 0, velocity, function () {
        host.style.transition = '';
        if (shouldClose) { close(); }
      });
    }
    head.addEventListener('pointerup', function (ev) { endDrag(ev, false); });
    head.addEventListener('pointercancel', function (ev) { endDrag(ev, true); });

    function onKey(ev) {
      if (ev.key === 'Escape' && modalStack.length === 0) { ev.preventDefault(); close(); return; }
      if (modalStack.length === 0) { TRIP.dom.trapFocus(host, ev); }
    }
    document.addEventListener('keydown', onKey);
    host.querySelector('.drawer__close').addEventListener('click', function () { close(); });

    function close(silent) {
      cancelDrawerMotion();
      drag = null;
      document.removeEventListener('keydown', onKey);
      host.classList.remove('is-open', 'is-dragging');
      backdrop.classList.remove('is-open');
      backdrop.onclick = null;
      host.style.transform = '';
      host.style.transition = '';
      host.innerHTML = '';
      host.removeAttribute('role');
      host.removeAttribute('aria-modal');
      drawerApi = null;
      TRIP.dom.restoreFocus();
      if (!silent && opts.onClose) { opts.onClose(); }
    }

    drawerApi = { host: host, body: body, close: close, setBody: function (html) { body.innerHTML = html; } };
    setTimeout(function () { TRIP.dom.focusFirst(host); }, 30);
    return drawerApi;
  }

  function closeDrawer() { if (drawerApi) { drawerApi.close(); } }
  function isDrawerOpen() { return !!drawerApi; }

  /* ================= 骨架屏 / 空态 / 错误态 ================= */
  function skeleton(opts) {
    opts = opts || {};
    var rows = opts.rows || 5;
    var h = '<div class="skeleton" aria-busy="true" aria-live="polite">';
    if (opts.title) { h += '<div class="skeleton__line skeleton__line--title"></div>'; }
    for (var i = 0; i < rows; i++) {
      h += '<div class="skeleton__line" style="width:' + (100 - ((i * 13) % 45)) + '%"></div>';
    }
    h += '<span class="sr-only">正在加载…</span></div>';
    return h;
  }

  function skeletonTable(rows, cols) {
    var r = rows || 5, c = cols || 5;
    var h = '<div class="skeleton" aria-busy="true"><table class="table table--skeleton"><tbody>';
    for (var i = 0; i < r; i++) {
      h += '<tr>';
      for (var j = 0; j < c; j++) { h += '<td><div class="skeleton__line"></div></td>'; }
      h += '</tr>';
    }
    h += '</tbody></table><span class="sr-only">正在加载…</span></div>';
    return h;
  }

  function emptyState(opts) {
    opts = opts || {};
    return '<div class="empty-state">' +
      '<div class="empty-state__art" aria-hidden="true">' +
      '<svg width="72" height="56" viewBox="0 0 72 56" fill="none">' +
      '<rect x="6" y="10" width="60" height="38" rx="6" stroke="#D9DEE5" stroke-width="2"/>' +
      '<path d="M14 38l12-12 10 9 8-7 14 12" stroke="#D9DEE5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="24" cy="22" r="4" stroke="#D9DEE5" stroke-width="2"/></svg></div>' +
      '<div class="empty-state__title">' + esc(opts.title || '暂无数据') + '</div>' +
      (opts.desc ? '<div class="empty-state__desc">' + esc(opts.desc) + '</div>' : '') +
      (opts.actionLabel ? '<button type="button" class="btn btn--ghost btn--sm" data-empty-act="1">' + esc(opts.actionLabel) + '</button>' : '') +
      '</div>';
  }

  /*
   * 错误态（局部区域）。err 为接口层归一后的错误对象。
   * 呈现策略为 banner / silent / empty 的不在此渲染。
   */
  function errorState(err, opts) {
    opts = opts || {};
    var level = (err && err.level) || 'danger';
    var ic = level === 'danger' ? 'alert' : 'info';
    var h = '<div class="error-state error-state--' + level + '" role="alert">' +
      '<span class="error-state__icon">' + icon(ic, 20) + '</span>' +
      '<div class="error-state__body">' +
      '<div class="error-state__title">' + esc((err && err.title) || '加载失败') + '</div>' +
      (err && err.message && err.message !== err.title ? '<div class="error-state__msg">' + esc(err.message) + '</div>' : '') +
      (err && err.detail ? '<div class="error-state__detail">' + esc(err.detail) + '</div>' : '') +
      (err && err.traceId ? '<div class="error-state__trace">traceId：' + esc(err.traceId) + '</div>' : '') +
      '</div>';
    if (opts.retry !== false && err && err.retryable !== false && opts.onRetry) {
      h += '<div class="error-state__actions"><button type="button" class="btn btn--ghost btn--sm" data-error-retry="1">' +
        icon('refresh', 14) + '<span>重试</span></button></div>';
    }
    h += '</div>';
    return h;
  }

  /* 把错误态渲染进容器并接好重试按钮 */
  function renderError(container, err, opts) {
    opts = opts || {};
    if (!container) { return; }
    container.innerHTML = errorState(err, opts);
    var btn = container.querySelector('[data-error-retry]');
    if (btn && opts.onRetry) { btn.addEventListener('click', opts.onRetry); }
  }

  function renderEmpty(container, opts) {
    if (!container) { return; }
    container.innerHTML = emptyState(opts || {});
    var btn = container.querySelector('[data-empty-act]');
    if (btn && opts && opts.onAction) { btn.addEventListener('click', opts.onAction); }
  }

  function renderSkeleton(container, opts) {
    if (!container) { return; }
    container.innerHTML = opts && opts.table ? skeletonTable(opts.rows, opts.cols) : skeleton(opts);
  }

  /* ================= 得分条 / 指标格 ================= */
  function scoreMeter(label, value, opts) {
    opts = opts || {};
    var n = Number(value);
    var pct = isFinite(n) ? Math.max(0, Math.min(100, n * 100)) : 0;
    var toneName = opts.tone || (pct >= 52 ? 'ok' : (pct >= 35 ? 'warn' : 'danger'));
    return '<div class="score">' +
      '<div class="score__head"><span class="score__label">' + esc(label) + '</span>' +
      '<strong class="score__value">' + esc(opts.text !== undefined ? opts.text : F.fixed(value, 4)) + '</strong></div>' +
      '<div class="meter" role="progressbar" aria-valuenow="' + Math.round(pct) + '" aria-valuemin="0" aria-valuemax="100" ' +
      'aria-label="' + esc(label) + '"><i class="meter__fill meter__fill--' + toneName + '" style="width:' + pct.toFixed(1) + '%"></i></div>' +
      (opts.hint ? '<div class="score__hint">' + esc(opts.hint) + '</div>' : '') +
      '</div>';
  }

  /* 相对分量条：0.5 = 与基准持平（设计文档 A.2.11） */
  function relativeBar(label, value) {
    var n = Number(value);
    var pct = isFinite(n) ? Math.max(0, Math.min(100, n * 100)) : 0;
    var toneName = !isFinite(n) ? 'neutral' : (n > 0.55 ? 'ok' : (n < 0.45 ? 'danger' : 'warn'));
    return '<div class="relbar">' +
      '<div class="relbar__head"><span>' + esc(label) + '</span><strong>' + esc(F.fixed(value, 3)) + '</strong></div>' +
      '<div class="relbar__track"><i class="relbar__mid" style="left:50%"></i>' +
      '<i class="relbar__fill relbar__fill--' + toneName + '" style="width:' + pct.toFixed(1) + '%"></i></div>' +
      '</div>';
  }

  function metric(label, value, opts) {
    opts = opts || {};
    return '<div class="metric' + (opts.tone ? ' metric--' + opts.tone : '') + '" data-fx="1">' +
      '<div class="metric__value">' + esc(value === null || value === undefined ? F.DASH : value) +
      (opts.unit ? '<span class="metric__unit">' + esc(opts.unit) + '</span>' : '') + '</div>' +
      '<div class="metric__label">' + esc(label) + '</div>' +
      (opts.hint ? '<div class="metric__hint">' + esc(opts.hint) + '</div>' : '') +
      '</div>';
  }

  function metricGrid(items, cls) {
    var h = '<div class="metric-grid' + (cls ? ' ' + cls : '') + '">';
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      h += metric(it.label, it.value, it);
    }
    return h + '</div>';
  }

  /* 键值表 */
  function kvList(pairs, cls) {
    var h = '<dl class="kv' + (cls ? ' ' + cls : '') + '">';
    for (var i = 0; i < pairs.length; i++) {
      var p = pairs[i];
      h += '<div class="kv__row"><dt>' + esc(p.label) + '</dt><dd' + (p.mono ? ' class="mono"' : '') + '>' +
        (p.html !== undefined ? p.html : esc(p.value === null || p.value === undefined ? F.DASH : p.value)) + '</dd></div>';
    }
    return h + '</dl>';
  }

  /* ================= 折叠面板（复用 前端\杂\index.html 的 .step 交互） ================= */
  /*
   * collapse({ id, no, title, state, stateText, meta, bodyHtml, open, disabled })
   * 交互通过事件委托统一处理：带 data-collapse-toggle 的头部可点击 / 回车 / 空格切换。
   */
  function collapse(opts) {
    var state = opts.state || 'pending';
    var open = !!opts.open;
    var toneName = F.tone(state === 'running' ? 'running_stage' : state);
    var head = '<button type="button" class="step__head" data-collapse-toggle="' + esc(opts.id || '') + '" ' +
      'aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="panel-' + esc(opts.id || '') + '">' +
      (opts.no !== undefined && opts.no !== null ? '<span class="step__no">' + esc(opts.no) + '</span>' : '') +
      '<span class="step__title">' + esc(opts.title || '') + '</span>' +
      (opts.stateText ? '<span class="step__state">' + esc(opts.stateText) + '</span>' : '') +
      (opts.meta ? '<span class="step__meta">' + esc(opts.meta) + '</span>' : '') +
      '<span class="step__right">' + badge(state, { group: 'stageState', tone: toneName, text: opts.badgeText }) +
      '<span class="step__arrow">' + icon('down', 16) + '</span></span>' +
      '</button>';
    return '<section class="step' + (open ? ' is-open' : '') + '" data-step-id="' + esc(opts.id || '') + '">' + head +
      '<div class="step__panel" id="panel-' + esc(opts.id || '') + '" aria-hidden="' + (open ? 'false' : 'true') + '">' +
      '<div class="step__clip"><div class="step__body">' + (opts.bodyHtml || '') + '</div></div></div></section>';
  }

  /* 一次性绑定折叠面板（容器内所有 [data-collapse-toggle]） */
  function bindCollapse(root) {
    if (!root || root.__collapseBound) { return; }
    root.__collapseBound = true;
    TRIP.dom.delegate(root, 'click', '[data-collapse-toggle]', function (ev, node) {
      toggleCollapse(node);
    });
  }

  function toggleCollapse(node) {
    var section = node.closest ? node.closest('.step') : null;
    if (!section) { return; }
    var open = section.classList.contains('is-open');
    var body = section.querySelector('.step__panel');
    if (open) {
      section.classList.remove('is-open');
      node.setAttribute('aria-expanded', 'false');
      if (body) { body.setAttribute('aria-hidden', 'true'); }
    } else {
      section.classList.add('is-open');
      node.setAttribute('aria-expanded', 'true');
      if (body) { body.setAttribute('aria-hidden', 'false'); }
    }
  }

  /* ================= JSON 查看器（只读） ================= */
  function jsonViewer(obj, opts) {
    opts = opts || {};
    var text;
    try { text = JSON.stringify(obj, null, 2); }
    catch (e) { text = String(obj); }
    if (opts.maxChars && text.length > opts.maxChars) {
      text = text.slice(0, opts.maxChars) + '\n… （已截断，共 ' + text.length + ' 字符）';
    }
    return '<div class="json-viewer">' +
      '<div class="json-viewer__bar"><span class="json-viewer__label">' + esc(opts.label || '原始 JSON（只读）') + '</span>' +
      (opts.hint ? '<span class="json-viewer__hint">' + esc(opts.hint) + '</span>' : '') + '</div>' +
      '<pre class="json-viewer__pre" tabindex="0"><code>' + esc(text) + '</code></pre></div>';
  }

  /* ================= 图片查看器 ================= */
  /*
   * imageFigure({ src, alt, caption, available, unavailableReason, width, height, onZoom })
   * 拿不到图时降级为占位图 + 写明原因，绝不静默空白（R1 / R6）。
   */
  function imageFigure(opts) {
    opts = opts || {};
    var h = '<figure class="img-fig">';
    if (opts.available && opts.src) {
      h += '<button type="button" class="img-fig__btn" data-img-zoom="' + esc(opts.src) + '" ' +
        'data-img-alt="' + esc(opts.alt || '') + '" aria-label="放大查看：' + esc(opts.alt || '图片') + '">' +
        '<img class="img-fig__img" src="' + esc(opts.src) + '" alt="' + esc(opts.alt || '') + '" loading="lazy" ' +
        (opts.width ? 'width="' + opts.width + '" ' : '') + (opts.height ? 'height="' + opts.height + '" ' : '') + '>' +
        '<span class="img-fig__zoom">' + icon('eye', 14) + '<span>放大</span></span></button>';
    } else {
      h += '<div class="img-fig__placeholder" role="img" aria-label="' + esc(opts.alt || '图片') + '不可用">' +
        '<svg width="56" height="44" viewBox="0 0 56 44" fill="none" aria-hidden="true">' +
        '<rect x="3" y="6" width="50" height="32" rx="4" stroke="#C9CDD4" stroke-width="2"/>' +
        '<path d="M10 32l10-10 8 7 6-5 12 11" stroke="#C9CDD4" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<line x1="8" y1="8" x2="48" y2="36" stroke="#FFA39E" stroke-width="2"/></svg>' +
        '<div class="img-fig__ph-title">图片不可用</div>' +
        '<div class="img-fig__ph-reason">' + esc(opts.unavailableReason || '未找到对应图片文件') + '</div></div>';
    }
    h += '<figcaption class="img-fig__cap">' + esc(opts.caption || '') + '</figcaption></figure>';
    return h;
  }

  /* 一次性绑定图片放大（容器内所有 [data-img-zoom]） */
  function bindImageZoom(root) {
    if (!root || root.__zoomBound) { return; }
    root.__zoomBound = true;
    TRIP.dom.delegate(root, 'click', '[data-img-zoom]', function (ev, node) {
      var src = node.getAttribute('data-img-zoom');
      var alt = node.getAttribute('data-img-alt') || '';
      modal({
        title: alt || '图片查看',
        size: 'lg',
        closeOnBackdrop: true,
        bodyHtml: '<div class="img-zoom"><img src="' + esc(src) + '" alt="' + esc(alt) + '"></div>',
        actions: [{ label: '关闭', kind: 'ghost' }]
      });
    });
  }

  /* ================= 六阶段步骤条 ================= */
  /*
   * stageStepper(stages, activeKey) — 横向步骤条，当前阶段高亮，可点击切换。
   * stages: [{key, name, state, startedAt, finishedAt, detail, blockers}]
   */
  function stageStepper(stages, activeKey) {
    if (!stages || !stages.length) { return ''; }
    var h = '<ol class="stepper" role="tablist" aria-label="事件六阶段">';
    for (var i = 0; i < stages.length; i++) {
      var s = stages[i];
      var isActive = s.key === activeKey;
      var toneName = F.tone(s.state === 'running' ? 'running_stage' : s.state);
      var mark;
      if (s.state === 'done') { mark = icon('check', 14); }
      else if (s.state === 'blocked' || s.state === 'failed') { mark = icon('alert', 14); }
      else if (s.state === 'skipped') { mark = '<span class="stepper__dash">—</span>'; }
      else if (s.state === 'running') { mark = spinner(14); }
      else { mark = '<span class="stepper__num">' + (i + 1) + '</span>'; }

      var dur = F.duration(s.startedAt, s.finishedAt);
      h += '<li class="stepper__item">' +
        '<button type="button" role="tab" class="stepper__btn stepper__btn--' + toneName + (isActive ? ' is-active' : '') + '" ' +
        'data-stage-key="' + esc(s.key) + '" data-focus-key="stage-' + esc(s.key) + '" ' +
        'aria-selected="' + (isActive ? 'true' : 'false') + '" ' +
        'tabindex="' + (isActive ? '0' : '-1') + '">' +
        '<span class="stepper__mark">' + mark + '</span>' +
        '<span class="stepper__text">' +
        '<span class="stepper__name">' + esc(s.name) + '</span>' +
        '<span class="stepper__state">' + esc(F.text('stageState', s.state)) +
        (dur !== F.DASH ? ' · ' + esc(dur) : '') + '</span>' +
        (s.detail ? '<span class="stepper__detail">' + esc(s.detail) + '</span>' : '') +
        '</span></button></li>';
    }
    return h + '</ol>';
  }

  /* ================= 限速梯度图 ================= */
  /*
   * speedGradient(gradient) — 由接口层算好的 segments 动态生成（改造自 前端\杂\index.html 的 .gradient-line）。
   * gradient: { segments:[{order,fromStake,toStake,lengthM,speedMps,speedKmh,reason}], referenceSpeedMps,
   *             referenceSpeedKmh, travelDirection, incidentStake, gaps:[], warnings:[] }
   */
  function speedColor(kmh) {
    if (kmh === null || kmh === undefined) { return '#8C939E'; }
    if (kmh >= 115) { return '#52C41A'; }
    if (kmh >= 105) { return '#95DE64'; }
    if (kmh >= 95) { return '#FADB14'; }
    if (kmh >= 85) { return '#FAAD14'; }
    return '#FF4D4F';
  }

  function speedGradient(gradient) {
    if (!gradient || !gradient.segments || !gradient.segments.length) {
      return '<div class="gradient-empty">该方案没有限速区间（无自动限速动作）。</div>';
    }
    var segs = gradient.segments;
    var total = 0;
    for (var i = 0; i < segs.length; i++) { total += (Number(segs[i].lengthM) || 0); }
    if (total <= 0) { total = 1; }

    var h = '<div class="gradient">' +
      '<div class="gradient__head">' +
      '<span class="gradient__title">限速梯度（沿行车方向 · ' + esc(gradient.travelDirection || F.DASH) + '）</span>' +
      '<span class="gradient__ref">基准限速 ' + esc(F.num(gradient.referenceSpeedMps, 2)) + ' m/s（' +
      esc(gradient.referenceSpeedKmh || F.speedKmh(gradient.referenceSpeedMps)) + ' km/h）</span></div>' +
      '<div class="gradient__bar" role="img" aria-label="限速梯度：' + segs.length + ' 个区间">';

    for (var j = 0; j < segs.length; j++) {
      var s = segs[j];
      var w = Math.max(4, (Number(s.lengthM) || 0) / total * 100);
      h += '<div class="gradient__seg" style="width:' + w.toFixed(2) + '%;background:' + speedColor(s.speedKmh) + '" ' +
        'title="' + esc(s.fromStake + ' → ' + s.toStake + ' · ' + s.speedKmh + ' km/h · ' + F.num(s.lengthM, 0) + ' m') + '">' +
        '<span class="gradient__seg-label">' + esc(s.speedKmh) + '</span></div>';
    }
    h += '</div>';

    /*
     * 坐标轴刻度取接口层给的 axisTicks（沿行车方向的 n+1 个分界桩号）。
     * 杭州方向桩号递减，fromStake 是区间的「出口」而不是入口，直接用 fromStake
     * 会渲染出重复刻度并漏掉真正的入口桩号（验收 P2-4）。
     */
    var ticks = (gradient.axisTicks && gradient.axisTicks.length === segs.length + 1) ? gradient.axisTicks : null;
    var tickText = function (v) { return esc(v === null || v === undefined ? F.DASH : v); };
    h += '<div class="gradient__axis">';
    for (var k = 0; k < segs.length; k++) {
      var g = segs[k];
      h += '<div class="gradient__tick" style="width:' + Math.max(4, (Number(g.lengthM) || 0) / total * 100).toFixed(2) + '%">' +
        '<span class="mono">' + tickText(ticks ? ticks[k] : g.fromStake) + '</span></div>';
    }
    h += '<div class="gradient__tick gradient__tick--end"><span class="mono">' +
      tickText(ticks ? ticks[ticks.length - 1] : segs[segs.length - 1].toStake) + '</span></div>';
    h += '</div>';

    h += '<div class="gradient__legend">' +
      '<span class="legend"><i style="background:#52C41A"></i>≥115 km/h</span>' +
      '<span class="legend"><i style="background:#95DE64"></i>105~114</span>' +
      '<span class="legend"><i style="background:#FADB14"></i>95~104</span>' +
      '<span class="legend"><i style="background:#FAAD14"></i>85~94</span>' +
      '<span class="legend"><i style="background:#FF4D4F"></i>&lt;85</span></div>';

    if (gradient.gaps && gradient.gaps.length) {
      h += '<div class="gradient__note gradient__note--warn">' + icon('info', 14) +
        '<span>上游未覆盖空档：' + esc(gradient.gaps.join('；')) + '</span></div>';
    }
    if (gradient.warnings && gradient.warnings.length) {
      for (var m = 0; m < gradient.warnings.length; m++) {
        h += '<div class="gradient__note gradient__note--danger">' + icon('alert', 14) +
          '<span>' + esc(gradient.warnings[m]) + '</span></div>';
      }
    }
    return h + '</div>';
  }

  /* ================= 表格 ================= */
  /*
   * table({ head:[{label, width, align, scope}], rows:[{cells:[html], attrs:{}}], empty, caption, rowKey })
   * 表格行整行可点：行上带 data-row-key 与 tabindex="0"，Enter 触发。
   */
  function table(opts) {
    opts = opts || {};
    var head = opts.head || [];
    var rows = opts.rows || [];
    var h = '<div class="table-wrap"><table class="table' + (opts.className ? ' ' + opts.className : '') + '">';
    if (opts.caption) { h += '<caption class="sr-only">' + esc(opts.caption) + '</caption>'; }
    h += '<thead><tr>';
    for (var i = 0; i < head.length; i++) {
      var th = head[i];
      h += '<th scope="col"' + (th.width ? ' style="width:' + th.width + '"' : '') +
        (th.align ? ' class="align-' + th.align + '"' : '') + '>' + esc(th.label) + '</th>';
    }
    h += '</tr></thead><tbody>';
    if (!rows.length) {
      h += '<tr><td colspan="' + head.length + '" class="table__empty">' + esc(opts.empty || '暂无数据') + '</td></tr>';
    }
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var attrs = '';
      if (row.attrs) {
        for (var a in row.attrs) {
          if (Object.prototype.hasOwnProperty.call(row.attrs, a)) { attrs += ' ' + a + '="' + esc(row.attrs[a]) + '"'; }
        }
      }
      h += '<tr' + attrs + '>';
      for (var c = 0; c < row.cells.length; c++) {
        var cell = row.cells[c];
        var align = head[c] && head[c].align ? ' class="align-' + head[c].align + '"' : '';
        h += '<td' + align + '>' + (cell === null || cell === undefined ? F.DASH : cell) + '</td>';
      }
      h += '</tr>';
    }
    h += '</tbody></table></div>';
    return h;
  }

  /* ================= 区块容器 ================= */
  function card(opts) {
    opts = opts || {};
    var h = '<section class="card' + (opts.className ? ' ' + opts.className : '') + '"' +
      (opts.id ? ' id="' + esc(opts.id) + '"' : '') + '>';
    if (opts.title || opts.subtitle || opts.actionsHtml) {
      h += '<header class="card__head"><div class="card__titles">' +
        (opts.title ? '<h2 class="card__title">' + esc(opts.title) + '</h2>' : '') +
        (opts.subtitle ? '<div class="card__subtitle">' + esc(opts.subtitle) + '</div>' : '') +
        '</div>' + (opts.actionsHtml ? '<div class="card__actions">' + opts.actionsHtml + '</div>' : '') + '</header>';
    }
    h += '<div class="card__body">' + (opts.bodyHtml || '') + '</div>';
    if (opts.footHtml) { h += '<footer class="card__foot">' + opts.footHtml + '</footer>'; }
    return h + '</section>';
  }

  function callout(opts) {
    opts = opts || {};
    var level = opts.level || 'info';
    var ic = level === 'danger' ? 'alert' : (level === 'warn' ? 'info' : (level === 'ok' ? 'check' : 'info'));
    return '<div class="callout callout--' + level + '"' + (opts.role ? ' role="' + opts.role + '"' : '') + '>' +
      '<span class="callout__icon">' + icon(ic, 16) + '</span>' +
      '<div class="callout__body">' +
      (opts.title ? '<div class="callout__title">' + esc(opts.title) + '</div>' : '') +
      '<div class="callout__text">' + esc(opts.text || '') + '</div>' +
      (opts.extraHtml ? '<div class="callout__extra">' + opts.extraHtml + '</div>' : '') +
      '</div></div>';
  }

  /* 危险警示块（无安全方案 / 阻塞 / 数据异常） */
  function dangerBlock(title, lines, actionsHtml) {
    var h = '<div class="danger-block" role="alert">' +
      '<div class="danger-block__head">' + icon('alert', 20) + '<h3>' + esc(title) + '</h3></div>' +
      '<ul class="danger-block__list">';
    for (var i = 0; i < lines.length; i++) { h += '<li>' + esc(lines[i]) + '</li>'; }
    h += '</ul>';
    if (actionsHtml) { h += '<div class="danger-block__actions">' + actionsHtml + '</div>'; }
    return h + '</div>';
  }

  /* ================= 通用任务反馈（规格 8.1 / 1.2） ================= */
  /*
   * 确定性进度条：只有已知 completed/total 才给百分比与 aria-valuenow；
   * 未知进度不伪造数值，只显示当前步骤与「进度未知」。
   * 连续任务（截图）不使用本组件 —— 它只有计数与心跳。
   */
  function taskProgress(p, opts) {
    opts = opts || {};
    p = p || {};
    var total = p.total === undefined || p.total === null ? null : Number(p.total);
    var completed = p.completed === undefined || p.completed === null ? null : Number(p.completed);
    var known = total !== null && total > 0 && completed !== null;
    var pct = known ? Math.max(0, Math.min(100, completed * 100 / total)) : null;
    var h = '<div class="task-progress' + (opts.className ? ' ' + opts.className : '') + '"' +
      (opts.busy ? ' aria-busy="true"' : '') + '>';
    h += '<div class="task-progress__head"><span class="task-progress__step">' +
      esc(opts.step || (p.currentStep || '进行中')) + '</span>' +
      '<span class="task-progress__value">' +
      (known ? Math.round(pct) + '%（' + completed + ' / ' + total + '）' : '进度未知') + '</span></div>';
    if (known) {
      h += '<div class="task-progress__bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" ' +
        'aria-valuenow="' + Math.round(pct) + '" aria-label="' + esc(opts.label || '任务进度') + '">' +
        '<i class="task-progress__fill" style="transform:scaleX(' + (pct / 100).toFixed(3) + ')"></i></div>';
    } else {
      /* 未知进度：静态条 + 文字，不做无限动画冒充进度 */
      h += '<div class="task-progress__bar task-progress__bar--unknown" aria-hidden="true">' +
        '<i class="task-progress__fill task-progress__fill--unknown"></i></div>';
    }
    if (opts.hint) { h += '<div class="task-progress__hint">' + esc(opts.hint) + '</div>'; }
    return h + '</div>';
  }

  /* 步骤状态列表（有限作业：启动/停止/试拍/同步/清理） */
  function stepList(steps, opts) {
    opts = opts || {};
    steps = steps || [];
    if (!steps.length) { return ''; }
    var h = '<ol class="step-list"' + (opts.label ? ' aria-label="' + esc(opts.label) + '"' : '') + '>';
    for (var i = 0; i < steps.length; i++) {
      var s = steps[i];
      var state = s.state || 'pending';
      var toneName = state === 'done' ? 'ok' : (state === 'running' ? 'accent' :
        (state === 'failed' ? 'danger' : (state === 'skipped' ? 'neutral' : 'neutral')));
      var mark = state === 'done' ? icon('check', 13) :
        (state === 'running' ? spinner(13) : (state === 'failed' ? icon('alert', 13) : '<span class="step-list__dot"></span>'));
      h += '<li class="step-list__item step-list__item--' + state + '">' +
        '<span class="step-list__mark">' + mark + '</span>' +
        '<span class="step-list__body"><span class="step-list__name">' + esc(s.label || s.key || '') + '</span>' +
        (s.detail ? '<span class="step-list__detail">' + esc(s.detail) + '</span>' : '') + '</span>' +
        badge(state, { group: 'stageState', tone: toneName, className: 'step-list__badge' }) + '</li>';
    }
    return h + '</ol>';
  }

  /* 脱敏结构化日志查看器（分页游标由调用方负责） */
  function logViewer(entries, opts) {
    opts = opts || {};
    entries = entries || [];
    if (!entries.length) {
      return '<div class="log-viewer log-viewer--empty">暂无日志</div>';
    }
    var h = '<div class="log-viewer"' + (opts.label ? ' aria-label="' + esc(opts.label) + '"' : '') + '>';
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      h += '<div class="log-viewer__row log-viewer__row--' + esc(e.level || 'info') + '">' +
        '<span class="log-viewer__seq mono">#' + esc(e.seq) + '</span>' +
        '<span class="log-viewer__at mono">' + esc(e.at || F.DASH) + '</span>' +
        '<span class="log-viewer__step">' + esc(e.step || F.DASH) + '</span>' +
        '<span class="log-viewer__msg">' + esc(e.message || '') + '</span></div>';
    }
    return h + '</div>';
  }

  /* 静态禁用能力卡：未接入必须写明原因，不给假数量/趋势/按钮（规格 5.2） */
  function capabilityCard(cap) {
    var available = !!cap.available;
    var h = '<section class="cap-card' + (available ? '' : ' is-disabled') + '"' +
      (available ? '' : ' aria-disabled="true"') + '>' +
      '<header class="cap-card__head"><h3 class="cap-card__title">' + esc(cap.label || cap.anomalyType) + '</h3>' +
      badge(available ? 'online' : 'unknown', {
        text: available ? '已接入' : '规划中 · 未接入',
        tone: available ? 'ok' : 'neutral',
        icon: available ? 'check' : 'lock'
      }) + '</header>';
    if (available) {
      var versions = cap.schemaVersions || {};
      var keys = Object.keys(versions);
      h += '<div class="cap-card__body"><dl class="kv">';
      for (var i = 0; i < keys.length; i++) {
        h += '<div class="kv__row"><dt>' + esc(keys[i]) + '</dt><dd class="mono">' + esc(versions[keys[i]]) + '</dd></div>';
      }
      h += '</dl></div>';
    } else {
      h += '<div class="cap-card__body"><p class="cap-card__reason-title">未接入原因</p><ul class="cap-card__reasons">';
      var reasons = cap.reasons || [];
      for (var r = 0; r < reasons.length; r++) { h += '<li>' + esc(reasons[r]) + '</li>'; }
      h += '</ul><p class="cap-card__note">四端（识别 / 分析 / 验证 / 建议）全部接入并通过端到端探测后才会开放；' +
        '当前不提供任何数量、趋势或启动入口。</p></div>';
    }
    return h + '</section>';
  }

  /* ================= 通用动效能力（规格 D：七页共用一套） ================= */

  /*
   * 首次进入的入场动画：只对带 [data-fx] 的元素（没有则退回页面直接子块）做一次
   * opacity + translateY 分层入场。容器一旦标记 data-fx-done 就不再重播，
   * 因此后台轮询 / 静默刷新不会反复闪动。
   */
  /* 新增智能体回复：把文本节点拆成逐字渐显节点，保留原有结构与可交互控件。 */
  function streamReveal(root) {
    if (!root || root.getAttribute('data-streamed') === '1') { return 0; }
    root.setAttribute('data-streamed', '1');
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, function (node) {
      var parent = node.parentNode;
      while (parent && parent !== root) {
        if (parent.classList.contains('msg__time') || parent.classList.contains('sr-only') ||
            /^(SCRIPT|STYLE|NOSCRIPT)$/.test(parent.tagName) ||
            (parent.closest && parent.closest('button, .badge, .metric__value, .step__panel:not(.is-open)'))) {
          return NodeFilter.FILTER_REJECT;
        }
        parent = parent.parentNode;
      }
      return NodeFilter.FILTER_ACCEPT;
    });
    var nodes = [];
    while (walker.nextNode()) { nodes.push(walker.currentNode); }
    var index = 0;
    for (var i = 0; i < nodes.length; i++) {
      var text = nodes[i].nodeValue || '';
      if (!text) { continue; }
      var fragment = document.createDocumentFragment();
      Array.from(text).forEach(function (char) {
        if (/^\s$/.test(char)) { fragment.appendChild(document.createTextNode(char)); return; }
        var span = document.createElement('span');
        span.className = 'stream-char';
        span.style.setProperty('--char-index', String(index));
        span.textContent = char;
        fragment.appendChild(span);
        index += 1;
      });
      nodes[i].parentNode.replaceChild(fragment, nodes[i]);
    }
    return index;
  }

  function prefersReducedMotion() {
    var cfg = TRIP.config ? (TRIP.config() || {}) : {};
    if (cfg.motion && cfg.motion.enabled === false) { return true; }
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /* 指标数字平滑滚动递增（支持整数、小数与 "a / b" 比值，轮询相同值不重播） */
  function animateNumberText(node, rawText, durationMs) {
    var match = String(rawText).match(/^(\s*)(\d+(?:\.\d+)?)(\s*)$/);
    if (!match) { return; }
    var target = Number(match[2]);
    if (!isFinite(target) || target === 0) { return; }
    var decimals = match[2].indexOf('.') >= 0 ? (match[2].length - match[2].indexOf('.') - 1) : 0;
    var prefix = match[1];
    var suffix = match[3];
    var startAt = null;
    var dur = durationMs || 420;
    function step(ts) {
      if (startAt === null) { startAt = ts; }
      var p = Math.min((ts - startAt) / dur, 1);
      var eased = 1 - Math.pow(1 - p, 3);
      var current = target * eased;
      node.nodeValue = prefix + (decimals > 0 ? current.toFixed(decimals) : String(Math.round(current))) + suffix;
      if (p < 1) {
        window.requestAnimationFrame(step);
      } else {
        node.nodeValue = rawText;
      }
    }
    window.requestAnimationFrame(step);
  }

  function countUp(root) {
    if (!root || !window.requestAnimationFrame || prefersReducedMotion()) { return 0; }
    var cfg = TRIP.config ? (TRIP.config() || {}) : {};
    var dur = (cfg.motion && cfg.motion.countUpMs) || 420;
    var nodes = root.querySelectorAll('.metric__value');
    var count = 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var sig = el.textContent || '';
      if (!sig || el.getAttribute('data-counted-sig') === sig) { continue; }
      /* 跳过日期时间类大字（如 2026-12-07 20:03:12） */
      if (/\d{4}-\d{2}-\d{2}/.test(sig)) {
        el.setAttribute('data-counted-sig', sig);
        continue;
      }
      el.setAttribute('data-counted-sig', sig);
      var first = el.firstChild;
      if (first && first.nodeType === 3) {
        var valStr = first.nodeValue || '';
        if (/^\s*\d+(?:\.\d+)?\s*$/.test(valStr)) {
          animateNumberText(first, valStr, dur);
          count += 1;
        }
      }
    }
    return count;
  }

  /* 卡片 / 列表项错峰轻弹入场（仅首次出现播放） */
  function stagger(root, selector) {
    if (!root || prefersReducedMotion()) { return 0; }
    var cfg = TRIP.config ? (TRIP.config() || {}) : {};
    var stepMs = (cfg.motion && cfg.motion.staggerMs) || 30;
    var items = root.querySelectorAll(selector || '.metric, .pipeline-card, .cam-card, .corridor');
    var applied = 0;
    for (var i = 0; i < items.length; i++) {
      var el = items[i];
      if (el.getAttribute('data-staggered') === '1') { continue; }
      el.setAttribute('data-staggered', '1');
      el.style.setProperty('--fx-item-delay', Math.min(applied * stepMs, 210) + 'ms');
      el.classList.add('fx-stagger-item');
      applied += 1;
    }
    return applied;
  }

  function reveal(root) {
    if (!root || root.getAttribute('data-fx-done') === '1') { return false; }
    var cfg = TRIP.config ? (TRIP.config() || {}) : {};
    var stepMs = (cfg.motion && cfg.motion.staggerMs) || 32;
    var nodes = root.querySelectorAll('[data-fx], .page__head, .page__section');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].style.setProperty('--fx-delay', Math.min(i * stepMs, 220) + 'ms');
    }
    root.classList.add('fx-in');
    root.setAttribute('data-fx-done', '1');
    countUp(root);
    return true;
  }

  /* 视图切换时的短促淡入（只在用户切换时调用，不在轮询路径调用） */
  function fadeIn(node) {
    if (!node) { return; }
    node.classList.remove('fx-view-in');
    void node.offsetWidth;
    node.classList.add('fx-view-in');
  }

  /* 成功反馈的短促状态过渡（勾选淡入） */
  function flash(node, cls) {
    if (!node) { return; }
    node.classList.remove(cls || 'fx-flash');
    void node.offsetWidth;
    node.classList.add(cls || 'fx-flash');
  }

  TRIP.ui = TRIP.register('ui', {
    ICONS: ICONS,
    icon: icon,
    spinner: spinner,
    badge: badge,
    statusBadge: statusBadge,
    toast: toast,
    banner: banner,
    clearBanner: clearBanner,
    modal: modal,
    closeAllModals: closeAllModals,
    drawer: drawer,
    springConfig: springConfig,
    closeDrawer: closeDrawer,
    isDrawerOpen: isDrawerOpen,
    skeleton: skeleton,
    skeletonTable: skeletonTable,
    renderSkeleton: renderSkeleton,
    emptyState: emptyState,
    renderEmpty: renderEmpty,
    errorState: errorState,
    renderError: renderError,
    scoreMeter: scoreMeter,
    relativeBar: relativeBar,
    metric: metric,
    metricGrid: metricGrid,
    kvList: kvList,
    collapse: collapse,
    bindCollapse: bindCollapse,
    toggleCollapse: toggleCollapse,
    jsonViewer: jsonViewer,
    imageFigure: imageFigure,
    bindImageZoom: bindImageZoom,
    stageStepper: stageStepper,
    speedGradient: speedGradient,
    speedColor: speedColor,
    table: table,
    card: card,
    callout: callout,
    dangerBlock: dangerBlock,
    reveal: reveal,
    countUp: countUp,
    stagger: stagger,
    streamReveal: streamReveal,
    fadeIn: fadeIn,
    flash: flash,
    taskProgress: taskProgress,
    stepList: stepList,
    logViewer: logViewer,
    capabilityCard: capabilityCard
  });
})(window.TRIP = window.TRIP || {});
