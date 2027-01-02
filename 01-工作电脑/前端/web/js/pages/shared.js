/*
 * 页面公共层：应用外壳（顶栏 / 侧栏）、错误呈现策略、分页、URL 查询状态、
 * 以及四个写操作弹窗（受理确认 / 登记下发 / 撤销下发 / 转人工处置）。
 *
 * 页面脚本只写「取数 → 渲染」，错误怎么呈现、按钮怎么禁用都在这里统一处理，
 * 保证六个页面对同一错误码的呈现方式完全一致（设计文档 C.1.3 / C.1.4）。
 */
(function (TRIP) {
  'use strict';

  var ui = TRIP.ui;
  var F = TRIP.format;
  var D = TRIP.dom;
  var esc = D.escapeHtml;

  /*
   * 导航（规格 3.1）：
   *   主导航固定为「总览｜截图｜同步｜YOLO 识别｜大模型分析｜仿真与 ToT｜建议」
   *   次级资源导航保留「事件中心｜通道与桩号｜智能体｜系统」
   * 原六个页面的 URL 与直接打开方式全部保留；capture.html 只新增，不替代任何原页面。
   */
  var NAV_MAIN = [
    { key: 'index', href: 'index.html', label: '总览', icon: 'gauge' },
    { key: 'capture', href: 'capture.html', label: '截图', icon: 'camera' },
    { key: 'sync', href: 'system.html#sync', label: '同步', icon: 'refresh' },
    { key: 'recognition', href: 'events.html#recognition', label: 'YOLO 识别', icon: 'eye' },
    { key: 'analysis', href: 'events.html#analysis', label: '大模型分析', icon: 'send' },
    { key: 'validation', href: 'events.html#validation', label: '仿真与 ToT', icon: 'activity' },
    { key: 'plans', href: 'plans.html', label: '建议', icon: 'file' }
  ];
  var NAV_SUB = [
    { key: 'events', href: 'events.html', label: '事件中心', icon: 'alert', count: 'events' },
    { key: 'event-modules', href: 'event-modules.html', label: '视频事件检测', icon: 'camera' },
    { key: 'cameras', href: 'cameras.html', label: '通道与桩号', icon: 'pin' },
    { key: 'agent', href: 'agent.html', label: '智能体', icon: 'send' },
    { key: 'system', href: 'system.html', label: '系统', icon: 'shield' }
  ];
  /* 兼容旧引用：扁平列表（系统页 / README 展示用） */
  var NAV = NAV_MAIN.concat(NAV_SUB);
  /* 分组渲染用：顺序与文案沿用现有两组导航，只多一个稳定的 group key */
  var NAV_GROUPS = [
    { key: 'main', label: '主流程', items: NAV_MAIN },
    { key: 'resource', label: '资源', items: NAV_SUB }
  ];

  /* 页面 + hash → 当前高亮的导航项（hash 视图在 file:// 下同样可用） */
  function activeKeyOf(pageKey, hash) {
    var h = String(hash || '').replace(/^#/, '');
    if (pageKey === 'events') {
      return (h === 'recognition' || h === 'analysis' || h === 'validation') ? h : 'events';
    }
    if (pageKey === 'system') {
      return h === 'sync' ? 'sync' : 'system';
    }
    return pageKey;
  }

  /* 待处置口径（全站唯一，定义在接口层）：
   *   待处置 = derive.UNHANDLED 五个状态（pending / processing / blocked / awaiting_confirm / no_safe_plan）
   *   数据异常（error）**不计入待处置**，在顶栏与 KPI 中单列一档并写明。
   *   顶栏、KPI、事件中心 chip、E1 onlyUnhandled 过滤、首页队列全部走这一个口径，
   *   同一屏上不会出现两个互相矛盾的数字。 */
  function statKeyOf(status) {
    return status === 'awaiting_confirm' ? 'awaitingConfirm'
      : (status === 'no_safe_plan' ? 'noSafePlan' : status);
  }

  function unhandledCount(eventsStats) {
    if (!eventsStats) { return 0; }
    var map = (TRIP.derive && TRIP.derive.UNHANDLED) || {};
    var n = 0;
    for (var key in map) {
      if (Object.prototype.hasOwnProperty.call(map, key)) { n += Number(eventsStats[statKeyOf(key)] || 0); }
    }
    return n;
  }

  function dataErrorCount(eventsStats) {
    return eventsStats ? Number(eventsStats.error || 0) : 0;
  }

  function cfg() { return TRIP.config() || {}; }
  function operator() { return cfg().operator || '值班员'; }

  /* ================= 应用外壳 ================= */
  /*
   * 菜单项：保留现有 count 字段（事件中心待处置数），同时兼容未来的 badge 别名；
   * 收起态靠 aria-label / title 表达含义，图标与徽标仍然可见。
   */
  function navGroupHtml(group, activeKey) {
    var h = '<div class="app-sidebar__group" data-nav-group="' + esc(group.key) + '">' +
      '<div class="app-sidebar__label">' + esc(group.label) + '</div>';
    for (var index = 0; index < group.items.length; index++) {
      var n = group.items[index];
      var active = n.key === activeKey;
      var disabled = !!n.disabled;
      var tag = disabled ? 'span' : 'a';
      var attrs = disabled ? ' role="link" aria-disabled="true"' : ' href="' + esc(n.href) + '"';
      var badgeKey = n.badge || n.count;
      h += '<' + tag + ' class="nav-item' + (active ? ' is-active' : '') + (disabled ? ' is-disabled' : '') + '"' +
        attrs + (active ? ' aria-current="page"' : '') +
        ' aria-label="' + esc(n.label) + '" data-tooltip="' + esc(n.label) + '" data-nav-key="' + esc(n.key) + '">' +
        ui.icon(n.icon, 16, 'nav-item__icon') +
        '<span class="nav-item__text" style="--nav-index:' + index + '">' + esc(n.label) + '</span>' +
        (badgeKey ? '<span class="nav-item__count" data-nav-count="' + esc(badgeKey) + '" hidden></span>' : '') +
        '</' + tag + '>';
    }
    return h + '</div>';
  }

  /* rail 触发器：文案与 aria 由 syncSidebarUi 按当前状态统一改写 */
  function sidebarToggleHtml() {
    return '<button type="button" class="app-sidebar__toggle" data-sidebar-toggle aria-controls="app-nav" aria-expanded="true">' +
      ui.icon('sidebar', 16) + '<span class="app-sidebar__toggle-text">收起导航</span></button>';
  }

  /*
   * 重绘后的徽标重放：renderNav 会把 #app-nav 整个换掉，新节点默认带 hidden，
   * hash 切换后计数与 aria 会退回「无数字」。这里只用已缓存的 lastStatus 重放一次，
   * 不发任何新请求（真正的刷新仍由 pollStatus 的 30 秒轮询负责）。
   */
  function replayNavCount() {
    if (!lastStatus) { return; }
    var ev = lastStatus.events || {};
    var total = Number(ev.total || 0);
    setNavCount('events', total > 0 ? unhandledCount(ev) : 0);
  }

  function renderNav(activeKey) {
    var host = document.getElementById('app-nav');
    if (!host) { return; }
    /* 重绘会摘掉当前焦点节点：先记下它属于哪一项，重绘后原样放回 */
    var before = document.activeElement;
    var keepKey = (before && before.getAttribute && host.contains(before)) ? before.getAttribute('data-nav-key') : null;
    var html = '';
    for (var g = 0; g < NAV_GROUPS.length; g++) { html += navGroupHtml(NAV_GROUPS[g], activeKey); }
    host.innerHTML = html + sidebarToggleHtml();
    syncSidebarUi();
    replayNavCount();
    /*
     * hash 导航会整块重绘 #app-nav，焦点节点随之被摘掉（activeElement 退回 body）。
     * 抽屉仍开着时必须立刻把焦点放回导航，否则焦点掉到范围外，硬范围就无从谈起。
     */
    if (TRIP.sidebarState && TRIP.sidebarState.get().drawerOpen) { focusIntoSidebar(keepKey); }
  }

  /* 触发器与顶栏触发器的无障碍状态必须与 html class 同源 */
  function syncSidebarUi() {
    if (!TRIP.sidebarState) { return; }
    var state = TRIP.sidebarState.get();
    var toggle = document.querySelector('#app-nav [data-sidebar-toggle]');
    var top = document.querySelector('[data-sidebar-topbar-toggle]');
    var expanded = state.mode === 'overlay' ? state.drawerOpen : !state.collapsed;
    if (toggle) {
      toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      toggle.setAttribute('aria-label', state.mode === 'overlay' ? '关闭导航' : (state.collapsed ? '展开导航' : '收起导航'));
      toggle.setAttribute('data-tooltip', toggle.getAttribute('aria-label')); toggle.removeAttribute('title');
      var text = toggle.querySelector('.app-sidebar__toggle-text');
      if (text) { text.textContent = toggle.getAttribute('aria-label'); }
    }
    if (top) {
      top.setAttribute('aria-expanded', state.drawerOpen ? 'true' : 'false');
      top.setAttribute('aria-label', state.drawerOpen ? '关闭导航' : '打开导航');
      top.setAttribute('data-tooltip', top.getAttribute('aria-label')); top.removeAttribute('title');
    }
  }

  function setNavCount(key, value) {
    var nodes = D.$$('[data-nav-count="' + key + '"]');
    var show = !(value === null || value === undefined || value === 0);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (!show) { node.setAttribute('hidden', 'hidden'); }
      else { node.removeAttribute('hidden'); node.textContent = String(value); }
      /* 收起态只剩图标：数字必须进 aria-label，否则读屏与视觉不一致 */
      var link = node.closest('.nav-item');
      if (link) {
        var base = link.getAttribute('data-tooltip') || link.getAttribute('title') || link.getAttribute('aria-label') || '';
        link.setAttribute('aria-label', show ? base + '，' + value + ' 项待处置' : base);
      }
    }
  }

  /*
   * 展开 / 收起动效窗口：整个动画期间给 html 挂 is-sidebar-transitioning，
   * active 高亮先隐去，动画全部结束后再恢复。
   * 只有「一个」定时器：连续切换时先清掉上一个再重开，class 不会排队残留。
   * reduced-motion 下不挂 class —— CSS 已经降级为 120ms 透明度，不需要延迟高亮。
   * change / sync 抛错时也必须摘 class（try/finally）：否则 active 高亮会永久消失。
   */
  var sidebarTimer = null;

  function runSidebarTransition(change) {
    var html = document.documentElement;
    var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (sidebarTimer) { clearTimeout(sidebarTimer); sidebarTimer = null; }
    if (!reduced) { html.classList.add('is-sidebar-transitioning'); }
    try {
      change();
      syncSidebarUi();
    } finally {
      if (!reduced) {
        sidebarTimer = setTimeout(function () {
          html.classList.remove('is-sidebar-transitioning');
          sidebarTimer = null;
        }, 700);
      }
    }
  }

  /*
   * 触发器点击：事件委托绑一次（renderNav 会重绘 #app-nav 内部）
   * rail 下切换展开 / 收起；overlay 下同一个按钮改作「关闭导航」。
   */
  function bindSidebarToggle() {
    var host = document.getElementById('app-nav');
    if (!host) { return; }
    bindOnce(host, 'sidebar-toggle', 'click', '[data-sidebar-toggle]', function () {
      if (!TRIP.sidebarState) { return; }
      if (TRIP.sidebarState.isOverlay()) { closeSidebarDrawer(); return; }
      runSidebarTransition(function () { TRIP.sidebarState.toggleCollapsed(); });
    });
  }

  /* ================= 窄屏 overlay 抽屉 ================= */
  /*
   * overlay 只在 ≤640px 生效：侧栏整块滑出，顶栏左侧提供入口，
   * 遮罩 / Escape / 侧栏底部按钮三种方式都能关闭。
   * 开关状态只存在内存里，不落 localStorage —— 刷新或换页一律回到关闭态。
   */
  var sidebarDrawerOpen = false;
  var sidebarMode = null;

  /* 顶栏入口与遮罩由脚本补齐：不改七个页面的 HTML 结构 */
  function ensureSidebarControls() {
    var topbar = document.querySelector('.app-topbar');
    if (topbar && !document.getElementById('topbar-sidebar-toggle')) {
      var button = document.createElement('button');
      button.type = 'button';
      button.id = 'topbar-sidebar-toggle';
      button.className = 'icon-btn app-topbar__sidebar-toggle';
      button.setAttribute('data-sidebar-topbar-toggle', '');
      button.setAttribute('aria-controls', 'app-nav');
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-label', '打开导航');
      /* title 与 aria-label 同源：图标按钮没有可见文字，悬停提示必须补上 */
      button.setAttribute('data-tooltip', '打开导航');
      button.innerHTML = ui.icon('sidebar', 16);
      topbar.insertBefore(button, topbar.firstChild);
    }
    if (!document.getElementById('sidebar-backdrop')) {
      var backdrop = document.createElement('div');
      backdrop.id = 'sidebar-backdrop';
      backdrop.className = 'app-sidebar-backdrop';
      backdrop.setAttribute('data-sidebar-backdrop', '');
      document.body.appendChild(backdrop);
    }
  }

  /*
   * 断点跨越（rail ↔ overlay）不得播放宽度 / 位移动画：
   * 先挂无过渡 class，再强制同步回流让新断点下的终态直接落定，最后摘掉。
   * 摘掉时只有 transition 自身变化，没有可动画的属性变化，因此不会补播。
   */
  function suppressSidebarTransition() {
    var html = document.documentElement;
    html.classList.add('is-sidebar-mode-switch');
    void html.offsetWidth;
    html.classList.remove('is-sidebar-mode-switch');
  }

  function trackSidebarMode() {
    if (!TRIP.sidebarState) { return; }
    var mode = TRIP.sidebarState.isOverlay() ? 'overlay' : 'rail';
    if (sidebarMode !== null && sidebarMode !== mode) { suppressSidebarTransition(); }
    sidebarMode = mode;
  }

  /*
   * 抽屉焦点范围（硬范围，不是「只处理首尾」的软陷阱）：
   *   允许 #app-nav 与 #topbar-sidebar-toggle 两个区域，按 DOM 顺序排列
   *   （顶栏触发器在前，导航项在后）。Tab / Shift+Tab 一律自己接管并循环，
   *   焦点落在范围外时直接 preventDefault 并拉回范围首项 —— 不依赖浏览器默认顺序。
   */
  var DRAWER_FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),' +
    'select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

  function drawerFocusable(node) {
    if (!node || node.disabled) { return false; }
    if (node.getAttribute('aria-hidden') === 'true') { return false; }
    if (!node.getClientRects || !node.getClientRects().length) { return false; }
    var cs = window.getComputedStyle(node);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }

  function drawerScope() {
    var out = [];
    var trigger = document.getElementById('topbar-sidebar-toggle');
    if (trigger && drawerFocusable(trigger)) { out.push(trigger); }
    var nav = document.getElementById('app-nav');
    if (nav) {
      var list = nav.querySelectorAll(DRAWER_FOCUSABLE);
      for (var i = 0; i < list.length; i++) {
        if (drawerFocusable(list[i])) { out.push(list[i]); }
      }
    }
    return out;
  }

  function focusNode(node) {
    if (!node || !node.focus) { return false; }
    try { node.focus(); } catch (e) { return false; }
    return document.activeElement === node;
  }

  /* 范围内逐项循环；焦点在范围外（含被重绘摘掉后退回 body）时拉回范围首项 */
  function trapDrawerFocus(ev) {
    var list = drawerScope();
    if (!list.length) { return; }
    var index = list.indexOf(document.activeElement);
    if (index < 0) {
      ev.preventDefault();
      focusNode(list[0]);
      return;
    }
    var next = ev.shiftKey ? index - 1 : index + 1;
    if (next < 0) { next = list.length - 1; }
    if (next >= list.length) { next = 0; }
    ev.preventDefault();
    focusNode(list[next]);
  }

  /*
   * 背景隔离：抽屉打开期间把主内容、skip-link 与顶栏里除菜单触发器以外的区域
   * 移出无障碍树（aria-hidden）并在支持时置 inert（不可聚焦、不可点击）。
   * 关闭时按记录逐个还原，绝不留下残留属性。
   */
  var isolatedNodes = [];

  function isolateNode(node) {
    if (!node || node.__tripSidebarIsolated) { return; }
    node.__tripSidebarIsolated = true;
    node.__tripSidebarPrev = {
      ariaHidden: node.getAttribute('aria-hidden'),
      inert: ('inert' in node) ? !!node.inert : null
    };
    isolatedNodes.push(node);
    node.setAttribute('aria-hidden', 'true');
    if ('inert' in node) { node.inert = true; }
  }

  function isolateBackground() {
    var list = [];
    var main = document.querySelector('.app-main');
    if (main) { list.push(main); }
    var skips = document.querySelectorAll('.skip-link');
    for (var i = 0; i < skips.length; i++) { list.push(skips[i]); }
    var topbar = document.querySelector('.app-topbar');
    if (topbar) {
      var kids = topbar.children;
      for (var j = 0; j < kids.length; j++) {
        if (kids[j].id === 'topbar-sidebar-toggle') { continue; }
        list.push(kids[j]);
      }
    }
    for (var k = 0; k < list.length; k++) { isolateNode(list[k]); }
  }

  function releaseBackground() {
    for (var i = 0; i < isolatedNodes.length; i++) {
      var node = isolatedNodes[i];
      var prev = node.__tripSidebarPrev || {};
      if (prev.ariaHidden === null || prev.ariaHidden === undefined) { node.removeAttribute('aria-hidden'); }
      else { node.setAttribute('aria-hidden', prev.ariaHidden); }
      if (prev.inert !== null && prev.inert !== undefined) { node.inert = prev.inert; }
      node.__tripSidebarIsolated = false;
      node.__tripSidebarPrev = null;
    }
    isolatedNodes = [];
  }

  /* 打开时焦点必须先进导航，否则「限制在导航内」无从谈起 */
  function focusIntoSidebar(keepKey) {
    var nav = document.getElementById('app-nav');
    if (!nav) { return; }
    if (keepKey) {
      var same = nav.querySelector('.nav-item[data-nav-key="' + keepKey + '"]');
      if (same && drawerFocusable(same) && focusNode(same)) { return; }
    }
    D.focusFirst(nav);
    if (!nav.contains(document.activeElement)) {
      var list = nav.querySelectorAll('a[href],button:not([disabled])');
      if (list.length) { try { list[0].focus(); } catch (e) { /* 忽略 */ } }
    }
  }

  function openSidebarDrawer() {
    if (!TRIP.sidebarState || !TRIP.sidebarState.isOverlay()) { return; }
    D.rememberFocus();
    sidebarDrawerOpen = true;
    TRIP.sidebarState.openDrawer();
    syncSidebarUi();
    isolateBackground();
    focusIntoSidebar();
  }

  function closeSidebarDrawer() {
    if (!TRIP.sidebarState) { return; }
    /* 焦点栈是全局共享的（弹窗 / 详情抽屉也压栈）：只有自己开过才弹栈 */
    var wasOpen = sidebarDrawerOpen;
    sidebarDrawerOpen = false;
    TRIP.sidebarState.closeDrawer();
    syncSidebarUi();
    releaseBackground();
    if (!wasOpen) { return; }
    D.restoreFocus();
    /* 关闭后焦点回到顶栏菜单按钮；已切回 rail 时按钮隐藏，不再抢焦点 */
    var trigger = document.getElementById('topbar-sidebar-toggle');
    if (trigger && TRIP.sidebarState.isOverlay()) { try { trigger.focus(); } catch (e) { /* 忽略 */ } }
  }

  function bindSidebarDrawer() {
    ensureSidebarControls();
    var trigger = document.getElementById('topbar-sidebar-toggle');
    var backdrop = document.getElementById('sidebar-backdrop');
    if (trigger && !trigger.__tripSidebarBound) {
      trigger.__tripSidebarBound = true;
      trigger.addEventListener('click', function () {
        if (!TRIP.sidebarState) { return; }
        if (TRIP.sidebarState.get().drawerOpen) { closeSidebarDrawer(); } else { openSidebarDrawer(); }
      });
    }
    if (backdrop && !backdrop.__tripSidebarBound) {
      backdrop.__tripSidebarBound = true;
      backdrop.addEventListener('click', closeSidebarDrawer);
    }
    if (!document.__tripSidebarKeys) {
      document.__tripSidebarKeys = true;
      document.addEventListener('keydown', function (ev) {
        if (!TRIP.sidebarState || !TRIP.sidebarState.get().drawerOpen) { return; }
        /* 弹窗与右侧详情抽屉层级更高：Tab 与 Escape 一律让位，不与模态层抢焦点 */
        if (document.querySelector('.modal') || document.querySelector('#trip-drawer.is-open')) { return; }
        if (ev.key === 'Tab') { trapDrawerFocus(ev); return; }
        if (ev.key !== 'Escape') { return; }
        ev.preventDefault();
        closeSidebarDrawer();
      });
    }
  }

  /* 顶栏状态：数据源 + 服务状态 + 事件/球机概览（30 秒轮询 S2） */
  var statusTimer = null;
  var lastStatus = null;

  /* 数据源徽标只看 adapter，不依赖 S2 是否成功 —— 后端没起来时也要让人知道当前连的是哪一侧 */
  function renderSource() {
    var src = document.getElementById('topbar-source');
    if (!src) { return; }
    var name = (TRIP.api && TRIP.api.adapterName) || '';
    var live = name === 'http' || name === 'live';
    src.innerHTML = ui.badge(live ? 'online' : 'unknown', {
      text: live ? '真实后端' : '模拟数据', tone: live ? 'ok' : 'neutral', icon: live ? 'link' : 'layers'
    });
  }

  function renderTopbar(data) {
    var health = document.getElementById('topbar-health');
    var meta = document.getElementById('topbar-meta');
    renderSource();
    mountVoiceControls();
    if (health && data) {
      var cams = data.cameras || {};
      var ev = data.events || {};
      var total = Number(ev.total || 0);
      var unhandled = unhandledCount(ev);
      var errCount = dataErrorCount(ev);
      health.innerHTML =
        ui.badge(cams.offline ? 'degraded' : 'online', {
          text: cams.offline ? cams.offline + ' 路球机离线' : '数据链路正常',
          tone: cams.offline ? 'warn' : 'ok', icon: cams.offline ? 'alert' : 'check'
        }) +
        /* 空态（?scenario=empty）下不显示计数，否则顶栏与空列表自相矛盾（验收 P3-15） */
        (total > 0
          ? '<span class="app-topbar__sep" aria-hidden="true">|</span>' +
            '<span class="app-topbar__stat">待处置 <strong>' + unhandled + '</strong> / ' + total + ' 起</span>' +
            /* 数据异常单列一档，不并进「待处置」，否则与 chip / 队列行数对不上（复测 R-1） */
            (errCount > 0
              ? '<span class="app-topbar__sep" aria-hidden="true">|</span>' +
                '<span class="app-topbar__stat">数据异常 <strong>' + errCount + '</strong> 起</span>'
              : '')
          : '');
      setNavCount('events', total > 0 ? unhandled : 0);
    }
    if (meta && data) {
      var stime = data.serverTime || F.DASH;
      var shortTime = (stime && stime.indexOf(' ') > 0) ? stime.split(' ')[1] : stime;
      meta.textContent = shortTime + ' · ' + operator();
      meta.setAttribute('title', '数据时间 ' + stime + ' · 值班 ' + operator());
    }
  }

  function pollStatus(once) {
    return TRIP.api.system.status().then(function (res) {
      if (res.ok) {
        lastStatus = res.data;
        renderTopbar(res.data);
        if (res.data && res.data.mode) { ui.clearBanner(); }
        return res.data;
      }
      present(res, { retry: function () { pollStatus(true); } });
      return null;
    });
  }

  /*
   * 页面导航不做离场淡出/延迟：淡出会让内容先变透明、再经历文档切换的白帧，
   * 视觉上就是「闪一下」。直接导航时浏览器会保留旧页面画面直到新页首帧。
   * 这里只做「导航意图」标记：每次主键点击都打一个带时间戳的标记
   * （trip.nav.via = 'vt' | 'anim'，+ trip.nav.via.at），供新页面决定首帧策略：
   *   vt   —— 浏览器支持跨文档视图过渡，换页由交叉淡化完成，
   *           新页首帧必须是完整内容（不预隐藏、不播入场动画，避免与过渡快照打架）
   *   anim —— 无视图过渡，按直接进入处理（预隐藏 + 入场动画，避免内容双闪）
   * 不限于 <a> 点击：表格行、流水线卡片等用 window.location.href 跳转的入口
   * 同样源于一次点击，统一打标。新页只认 3 秒内的标记，陈旧标记不影响直接进入。
   */
  /* 顶部路由切换进度条：跨页点击、hash 切换与手动刷新均给出流畅反馈 */
  var progressNode = null;
  var progressTimer = null;
  function ensureProgressBar() {
    if (progressNode && progressNode.parentNode) { return progressNode; }
    progressNode = document.getElementById('trip-route-progress');
    if (!progressNode) {
      progressNode = document.createElement('div');
      progressNode.id = 'trip-route-progress';
      progressNode.className = 'route-progress';
      progressNode.setAttribute('aria-hidden', 'true');
      document.body.appendChild(progressNode);
    }
    return progressNode;
  }
  function startRouteProgress() {
    var bar = ensureProgressBar();
    if (progressTimer) { clearTimeout(progressTimer); progressTimer = null; }
    bar.classList.remove('is-done');
    bar.classList.remove('is-active');
    void bar.offsetWidth;
    bar.classList.add('is-active');
  }
  function finishRouteProgress() {
    var bar = ensureProgressBar();
    bar.classList.remove('is-active');
    bar.classList.add('is-done');
    progressTimer = setTimeout(function () {
      bar.classList.remove('is-done');
      progressTimer = null;
    }, 360);
  }

  function bindNavIntent() {
    var vtOk = !!(window.CSS && window.CSS.supports && window.CSS.supports('view-transition-name: none'));
    document.addEventListener('click', function (ev) {
      if (ev.defaultPrevented || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) { return; }
      var link = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (link) {
        var href = link.getAttribute('href') || '';
        if (href && href.charAt(0) !== '#' && href.indexOf('javascript:') !== 0) {
          startRouteProgress();
        }
      }
      try {
        window.sessionStorage.setItem('trip.nav.via', vtOk ? 'vt' : 'anim');
        window.sessionStorage.setItem('trip.nav.via.at', String(Date.now()));
      } catch (e) { /* 存储不可用按直接进入处理 */ }
    });
  }

  /* 新页读取并清除导航标记；只认新鲜标记，返回 'vt' | 'anim' | null */
  var NAV_INTENT_TTL = 3000;
  function takeNavIntent() {
    var via = null;
    var at = 0;
    try {
      via = window.sessionStorage.getItem('trip.nav.via');
      at = Number(window.sessionStorage.getItem('trip.nav.via.at') || 0);
      window.sessionStorage.removeItem('trip.nav.via');
      window.sessionStorage.removeItem('trip.nav.via.at');
    } catch (e) { via = null; }
    if (!via) { return null; }
    if (via === 'vt' && (!at || Date.now() - at > NAV_INTENT_TTL)) { return null; }
    return via === 'vt' ? 'vt' : 'anim';
  }

  /* ================= 全局美化悬浮提示（替代原生黑框 title） ================= */
  var tooltipEl = null;
  var tooltipTextEl = null;
  var tooltipTarget = null;
  var tooltipBound = false;
  var tooltipShowTimer = null;

  function ensureTooltipEl() {
    if (tooltipEl) { return tooltipEl; }
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'trip-tooltip';
    tooltipEl.className = 'trip-tooltip';
    tooltipEl.setAttribute('role', 'tooltip');
    tooltipEl.setAttribute('aria-hidden', 'true');
    tooltipTextEl = document.createElement('span');
    tooltipTextEl.className = 'trip-tooltip__text';
    var arrow = document.createElement('span');
    arrow.className = 'trip-tooltip__arrow';
    tooltipEl.appendChild(tooltipTextEl);
    tooltipEl.appendChild(arrow);
    document.body.appendChild(tooltipEl);
    return tooltipEl;
  }

  function hideTooltip() {
    if (tooltipShowTimer) { clearTimeout(tooltipShowTimer); tooltipShowTimer = null; }
    tooltipTarget = null;
    if (tooltipEl) {
      tooltipEl.classList.remove('is-visible');
      tooltipEl.setAttribute('aria-hidden', 'true');
    }
  }

  function shouldSuppressSidebarTip(el) {
    if (!el || !el.closest) { return false; }
    var isNav = el.classList.contains('nav-item') || el.classList.contains('app-sidebar__toggle');
    if (!isNav) { return false; }
    var html = document.documentElement;
    var collapsed = html.classList.contains('is-sidebar-collapsed');
    var overlay = html.classList.contains('is-sidebar-overlay');
    /* 侧栏展开态文字已完整可见，不弹冗余提示；仅收起为图标轨时在右侧弹出精致胶囊提示 */
    return !collapsed || overlay;
  }

  function positionTooltip(el) {
    var tip = ensureTooltipEl();
    var rect = el.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) { hideTooltip(); return; }
    var vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    var vh = window.innerHeight || document.documentElement.clientHeight || 800;
    var pad = 10;
    var gapPx = 10;

    var isSidebarItem = el.classList.contains('nav-item') || el.classList.contains('app-sidebar__toggle');
    var isTopbar = !!(el.closest && el.closest('.app-topbar'));
    var place = isSidebarItem ? 'right' : (isTopbar ? 'bottom' : 'top');

    tip.setAttribute('data-placement', place);
    tip.style.left = '-9999px';
    tip.style.top = '-9999px';
    tip.classList.add('is-measuring');
    var tw = tip.offsetWidth;
    var th = tip.offsetHeight;
    tip.classList.remove('is-measuring');

    if (place === 'top' && rect.top - th - gapPx < 62) { place = 'bottom'; }
    if (place === 'bottom' && rect.bottom + th + gapPx > vh - pad) { place = 'top'; }
    tip.setAttribute('data-placement', place);

    var left = 0;
    var top = 0;
    if (place === 'right') {
      left = rect.right + gapPx;
      top = rect.top + (rect.height - th) / 2;
    } else if (place === 'bottom') {
      left = rect.left + (rect.width - tw) / 2;
      top = rect.bottom + gapPx;
    } else {
      left = rect.left + (rect.width - tw) / 2;
      top = rect.top - th - gapPx;
    }

    if (left < pad) { left = pad; }
    if (left + tw > vw - pad) { left = Math.max(pad, vw - tw - pad); }
    if (top < pad) { top = pad; }
    if (top + th > vh - pad) { top = Math.max(pad, vh - th - pad); }

    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  }

  function showTooltipFor(el, immediate) {
    if (!el) { return; }
    var rawTitle = el.getAttribute('title');
    if (rawTitle !== null) {
      if (rawTitle) { el.setAttribute('data-tooltip', rawTitle); }
      el.removeAttribute('title');
    }
    var text = el.getAttribute('data-tooltip');
    if (!text || shouldSuppressSidebarTip(el)) { hideTooltip(); return; }
    tooltipTarget = el;
    if (tooltipShowTimer) { clearTimeout(tooltipShowTimer); tooltipShowTimer = null; }
    var render = function () {
      if (tooltipTarget !== el || !document.body.contains(el)) { return; }
      ensureTooltipEl();
      tooltipTextEl.textContent = text;
      positionTooltip(el);
      tooltipEl.setAttribute('aria-hidden', 'false');
      tooltipEl.classList.add('is-visible');
    };
    if (immediate) { render(); }
    else { tooltipShowTimer = setTimeout(render, 90); }
  }

  function initTooltipSystem() {
    if (tooltipBound) { return; }
    tooltipBound = true;
    document.addEventListener('mouseover', function (ev) {
      var target = ev.target && ev.target.closest ? ev.target.closest('[title], [data-tooltip]') : null;
      if (!target) { hideTooltip(); return; }
      if (target === tooltipTarget) { return; }
      showTooltipFor(target, false);
    }, true);
    document.addEventListener('mouseout', function (ev) {
      if (!tooltipTarget) { return; }
      var rel = ev.relatedTarget;
      if (rel && tooltipTarget.contains && tooltipTarget.contains(rel)) { return; }
      hideTooltip();
    }, true);
    document.addEventListener('focusin', function (ev) {
      var target = ev.target && ev.target.closest ? ev.target.closest('[title], [data-tooltip]') : null;
      if (target) { showTooltipFor(target, true); }
    }, true);
    document.addEventListener('focusout', hideTooltip, true);
    document.addEventListener('pointerdown', hideTooltip, true);
    window.addEventListener('scroll', hideTooltip, true);
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { hideTooltip(); }
    }, true);
  }

  /* 触感点击波纹（尊重 prefers-reduced-motion，严格 ES5） */
  var rippleBound = false;
  function bindTactileRipple() {
    if (rippleBound) { return; }
    rippleBound = true;
    document.addEventListener('pointerdown', function (ev) {
      if (ev.button && ev.button !== 0) { return; }
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) { return; }
      var el = ev.target && ev.target.closest ? ev.target.closest('.btn, .chip, .view-tab, .stepper__btn') : null;
      if (!el || el.disabled || el.classList.contains('is-disabled')) { return; }
      var rect = el.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) { return; }
      var size = Math.max(rect.width, rect.height) * 1.45;
      var wave = document.createElement('span');
      wave.className = 'trip-ripple';
      wave.style.width = size + 'px';
      wave.style.height = size + 'px';
      wave.style.left = (ev.clientX - rect.left - size / 2) + 'px';
      wave.style.top = (ev.clientY - rect.top - size / 2) + 'px';
      el.appendChild(wave);
      setTimeout(function () {
        if (wave && wave.parentNode) { wave.parentNode.removeChild(wave); }
      }, 520);
    }, false);
  }


  /* ================= 全局中度及以上异常语音播报（Web Speech + AudioContext 兜底） ================= */
  var VOICE_ENABLED_KEY = 'trip_voice_alert_enabled';
  var VOICE_SPOKEN_KEY = 'trip_voice_spoken_v1';
  var VOICE_BASELINED_KEY = 'trip_voice_baselined';
  var voiceTimer = null;
  var voiceQueue = [];
  var voiceSpeaking = false;
  var audioCtx = null;

  function voiceReadStorage(key) {
    try { return window.localStorage ? window.localStorage.getItem(key) : null; } catch (e) { return null; }
  }
  function voiceWriteStorage(key, val) {
    try { if (window.localStorage) { window.localStorage.setItem(key, val); } } catch (e) { /* 忽略隐私模式限制 */ }
  }
  function voiceReadSession(key) {
    try { return window.sessionStorage ? window.sessionStorage.getItem(key) : null; } catch (e) { return null; }
  }
  function voiceWriteSession(key, val) {
    try { if (window.sessionStorage) { window.sessionStorage.setItem(key, val); } } catch (e) { /* 忽略 */ }
  }

  function isVoiceEnabled() {
    var saved = voiceReadStorage(VOICE_ENABLED_KEY);
    if (saved === '1') { return true; }
    if (saved === '0') { return false; }
    return !!(cfg().features && cfg().features.soundAlert);
  }

  function loadSpokenMap() {
    var raw = voiceReadStorage(VOICE_SPOKEN_KEY);
    if (!raw) { return {}; }
    try {
      var obj = JSON.parse(raw);
      return (obj && typeof obj === 'object') ? obj : {};
    } catch (e) {
      return {};
    }
  }

  function saveSpokenMap(map) {
    var keys = Object.keys(map || {});
    if (keys.length > 200) {
      keys.sort(function (a, b) { return ((map[a] && map[a].at) || 0) - ((map[b] && map[b].at) || 0); });
      var trim = keys.length - 200;
      for (var i = 0; i < trim; i++) { delete map[keys[i]]; }
    }
    voiceWriteStorage(VOICE_SPOKEN_KEY, JSON.stringify(map));
  }

  function formatStakeForSpeech(stake) {
    return String(stake || '').replace(/K(\d+)\+(\d+)/g, 'K$1 加 $2');
  }

  function playBeepPattern(level) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { return false; }
      if (!audioCtx) { audioCtx = new AC(); }
      if (audioCtx.state === 'suspended' && audioCtx.resume) { audioCtx.resume(); }
      var tones = level === 'heavy'
        ? [{ f: 880, d: 0.14, g: 0.08 }, { f: 880, d: 0.14, g: 0.08 }, { f: 988, d: 0.22, g: 0.08 }]
        : (level === 'medium'
          ? [{ f: 660, d: 0.16, g: 0.10 }, { f: 784, d: 0.18, g: 0.10 }]
          : [{ f: 523, d: 0.10, g: 0.05 }, { f: 659, d: 0.12, g: 0.05 }]);
      var now = audioCtx.currentTime;
      for (var i = 0; i < tones.length; i++) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(tones[i].f, now);
        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + tones[i].d);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + tones[i].d);
        now += tones[i].d + tones[i].g;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function pickZhVoice() {
    if (!window.speechSynthesis || typeof window.speechSynthesis.getVoices !== 'function') { return null; }
    var voices = window.speechSynthesis.getVoices() || [];
    var i;
    for (i = 0; i < voices.length; i++) {
      if (voices[i].lang && voices[i].lang.toLowerCase().indexOf('zh-cn') === 0) { return voices[i]; }
    }
    for (i = 0; i < voices.length; i++) {
      if (voices[i].lang && voices[i].lang.toLowerCase().indexOf('zh') === 0) { return voices[i]; }
    }
    return null;
  }

  function pumpVoiceQueue() {
    if (voiceSpeaking || voiceQueue.length === 0) { return; }
    var item = voiceQueue.shift();
    voiceSpeaking = true;

    var finished = false;
    var watchdog = null;
    function done() {
      if (finished) { return; }
      finished = true;
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
      voiceSpeaking = false;
      setTimeout(pumpVoiceQueue, 350);
    }

    var canTts = !!(window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function');
    if (!canTts) {
      playBeepPattern(item.level);
      setTimeout(done, 700);
      return;
    }

    try {
      var u = new window.SpeechSynthesisUtterance(item.text);
      u.lang = 'zh-CN';
      u.rate = 1.02;
      u.volume = 1.0;
      var v = pickZhVoice();
      if (v) { u.voice = v; }
      var started = false;
      u.onstart = function () { started = true; };
      u.onend = done;
      u.onerror = function () {
        playBeepPattern(item.level);
        done();
      };
      // 部分离线精简系统无 TTS 语音包时 onstart/onerror 均不触发，2.5 秒看门狗自动降级提示音
      watchdog = setTimeout(function () {
        if (!started) {
          try { window.speechSynthesis.cancel(); } catch (e) { /* 忽略 */ }
          playBeepPattern(item.level);
          done();
        }
      }, 2500);
      window.speechSynthesis.speak(u);
    } catch (e) {
      playBeepPattern(item.level);
      done();
    }
  }

  function enqueueVoice(text, level) {
    voiceQueue.push({ text: text, level: level || 'medium' });
    pumpVoiceQueue();
  }

  function buildEventSpeechText(ev, isEscalated) {
    var level = (ev.scene && ev.scene.congestionLevel) || ev.congestionLevel || 'medium';
    var levelCn = level === 'heavy' ? '重度' : '中度';
    var dir = (ev.camera && ev.camera.travelDirection) || ev.travelDirection || '';
    var stake = formatStakeForSpeech((ev.camera && ev.camera.stake) || ev.stake || '');
    var where = (dir ? (dir + ' ') : '') + (stake || '监控路段');
    if (isEscalated) {
      return '注意，' + where + '拥堵升级为' + levelCn + '，请及时核查处置。';
    }
    return '注意，' + where + '发生' + levelCn + '拥堵，请及时核查处置。';
  }

  function checkAnomalyEvents(items, opts) {
    opts = opts || {};
    var list = Array.isArray(items) ? items : [];
    var unhandledMap = (TRIP.derive && TRIP.derive.UNHANDLED) || {
      pending: 1, processing: 1, blocked: 1, awaiting_confirm: 1, no_safe_plan: 1
    };
    var active = [];
    var i;
    for (i = 0; i < list.length; i++) {
      var ev = list[i];
      if (!ev || !ev.eventId) { continue; }
      var lv = (ev.scene && ev.scene.congestionLevel) || ev.congestionLevel || '';
      if (lv !== 'medium' && lv !== 'heavy') { continue; }
      if (ev.status && !unhandledMap[ev.status]) { continue; }
      active.push({ ev: ev, level: lv });
    }

    var spoken = loadSpokenMap();
    var baselined = voiceReadSession(VOICE_BASELINED_KEY) === '1';

    if (!baselined && !opts.forceSpeak) {
      var now0 = Date.now();
      for (i = 0; i < active.length; i++) {
        var id0 = active[i].ev.eventId;
        if (!spoken[id0]) {
          spoken[id0] = { level: active[i].level, at: now0 };
        }
      }
      saveSpokenMap(spoken);
      voiceWriteSession(VOICE_BASELINED_KEY, '1');
      if (isVoiceEnabled() && active.length > 0 && !opts.silentBaseline) {
        enqueueVoice('当前有 ' + active.length + ' 起中度及以上待处置拥堵事件，请注意查看。', 'info');
      }
      return 0;
    }

    var toSpeak = [];
    var nowMs = Date.now();
    for (i = 0; i < active.length; i++) {
      var item = active[i];
      var eid = item.ev.eventId;
      var prev = spoken[eid];
      var escalated = !!(prev && prev.level === 'medium' && item.level === 'heavy');
      if (!prev || escalated || opts.forceSpeak) {
        toSpeak.push({ ev: item.ev, level: item.level, escalated: escalated });
        spoken[eid] = { level: item.level, at: nowMs };
      }
    }

    if (toSpeak.length === 0) { return 0; }
    saveSpokenMap(spoken);

    // 重度优先于中度播报
    toSpeak.sort(function (a, b) {
      return (b.level === 'heavy' ? 2 : 1) - (a.level === 'heavy' ? 2 : 1);
    });

    for (i = 0; i < toSpeak.length; i++) {
      var t = toSpeak[i];
      var text = buildEventSpeechText(t.ev, t.escalated);
      if (ui && typeof ui.toast === 'function') {
        ui.toast(text, t.level === 'heavy' ? 'danger' : 'warn');
      }
      if (isVoiceEnabled()) {
        enqueueVoice(text, t.level);
      }
    }
    return toSpeak.length;
  }

  function pollAnomalyVoice(silentBaseline) {
    if (!TRIP.api || !TRIP.api.events || typeof TRIP.api.events.list !== 'function') { return; }
    TRIP.api.events.list({ onlyUnhandled: true, pageSize: 50 }).then(function (res) {
      if (!res || !res.ok || !res.data) { return; }
      checkAnomalyEvents(res.data.items || [], { silentBaseline: !!silentBaseline });
    });
  }

  function syncVoiceButtonUi() {
    var wrap = document.getElementById('topbar-voice-wrap');
    var btn = document.getElementById('topbar-voice-toggle');
    if (!btn) { return; }
    var on = isVoiceEnabled();
    if (wrap) { wrap.classList.toggle('is-on', on); }
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('data-tooltip', on ? '中度及以上异常语音播报已开启（点击静音）' : '点击开启中度及以上异常语音播报');
    btn.innerHTML =
      '<svg class="icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        (on
          ? '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>'
          : '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line>') +
      '</svg><span>' + (on ? '语音播报' : '已静音') + '</span>' +
      (on ? '<span class="app-topbar__voice-dot" aria-hidden="true"></span>' : '');
  }

  function setVoiceEnabled(enabled, withFeedback) {
    voiceWriteStorage(VOICE_ENABLED_KEY, enabled ? '1' : '0');
    syncVoiceButtonUi();
    if (!enabled) {
      voiceQueue = [];
      voiceSpeaking = false;
      try { if (window.speechSynthesis) { window.speechSynthesis.cancel(); } } catch (e) { /* 忽略 */ }
      if (withFeedback && ui && typeof ui.toast === 'function') {
        ui.toast('已关闭异常语音播报。', 'info');
      }
      return;
    }
    playBeepPattern('info');
    if (withFeedback) {
      enqueueVoice('异常语音播报已开启，发现中度及以上拥堵将自动提醒。', 'info');
      if (ui && typeof ui.toast === 'function') {
        ui.toast('已开启中度及以上异常语音播报。', 'ok');
      }
    }
  }

  function testVoiceBroadcast() {
    var sample = '试听播报：注意，南京方向 K2105 加 735 发生重度拥堵，请及时核查处置。';
    playBeepPattern('heavy');
    enqueueVoice(sample, 'heavy');
    if (ui && typeof ui.toast === 'function') {
      ui.toast(sample, 'warn');
    }
  }

  function mountVoiceControls() {
    var refresh = document.getElementById('topbar-refresh');
    if (!refresh || !refresh.parentNode || document.getElementById('topbar-voice-wrap')) { return; }
    var wrap = document.createElement('div');
    wrap.id = 'topbar-voice-wrap';
    wrap.className = 'app-topbar__voice';
    wrap.innerHTML =
      '<button type="button" class="app-topbar__voice-btn" id="topbar-voice-toggle" aria-pressed="false"></button>' +
      '<span class="app-topbar__voice-sep" aria-hidden="true"></span>' +
      '<button type="button" class="app-topbar__voice-test" id="topbar-voice-test" data-tooltip="试听重度拥堵语音播报">' +
        '<svg class="icon" width="11" height="11" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>' +
        '<span>试听</span>' +
      '</button>';
    refresh.parentNode.insertBefore(wrap, refresh);
    syncVoiceButtonUi();

    document.getElementById('topbar-voice-toggle').addEventListener('click', function () {
      setVoiceEnabled(!isVoiceEnabled(), true);
    });
    document.getElementById('topbar-voice-test').addEventListener('click', function () {
      testVoiceBroadcast();
    });
  }

  var alertVoice = {
    isEnabled: isVoiceEnabled,
    setEnabled: setVoiceEnabled,
    test: testVoiceBroadcast,
    checkEvents: checkAnomalyEvents,
    clearHistory: function () {
      voiceWriteStorage(VOICE_SPOKEN_KEY, '{}');
      voiceWriteSession(VOICE_BASELINED_KEY, '0');
    }
  };

  function boot(opts) {
    opts = opts || {};
    var pageKey = opts.nav || document.body.getAttribute('data-page') || '';
    var active = activeKeyOf(pageKey, (window.location && window.location.hash) || '');
    /* 顶栏入口必须先于 renderNav 存在：syncSidebarUi 会在重绘时同步它的 aria */
    ensureSidebarControls();
    renderNav(active);
    bindSidebarToggle();
    bindSidebarDrawer();
    bindNavIntent();
    bindTactileRipple();
    initTooltipSystem();
    renderSource();
    trackSidebarMode();

    /*
     * 断点变化会改写默认收起态：触发器 aria 必须跟着实时同步；
     * 切回 rail 时自动收起 overlay；mode 变化放在最后处理，
     * 让本轮全部 class 变化都落在「无过渡」状态上，避免模式切换播放宽度动画。
     */
    window.addEventListener('resize', function () {
      if (!TRIP.sidebarState) { return; }
      if (sidebarDrawerOpen && !TRIP.sidebarState.isOverlay()) { closeSidebarDrawer(); }
      else { syncSidebarUi(); }
      trackSidebarMode();
    });

    /*
     * 页面首次进入：只播一次入场动画；后续轮询 / 静默刷新不会重播。
     * is-booting 与 fx-in 的摘挂必须在同一个任务里完成：两者对 .page__head /
     * .page__section 的 opacity:0 状态无缝交接，任何一帧都不会出现内容闪现。
     * 看门狗已先摘掉 is-booting（__bootOverdue）说明负载过慢，跳过动画直接显示。
     * via='vt'：本次换页由跨文档视图过渡完成，动画会与过渡快照打架（淡化结束后
     * 内容再跳出来），此时整套入场动画跳过，新页首帧即完整内容。
     */
    var viaNav = takeNavIntent();
    if (viaNav !== 'vt' && !TRIP.__bootOverdue) { ui.reveal(document.getElementById('main')); }
    document.documentElement.classList.remove('is-booting');

    /* 首屏完成后收尾进度条，并监听主区异步渲染以自动触发指标递增与卡片轻弹 */
    finishRouteProgress();
    var mainEl = document.getElementById('main');
    if (mainEl && window.MutationObserver && !mainEl.__tripFxObserved) {
      mainEl.__tripFxObserved = true;
      var fxRaf = null;
      var observer = new window.MutationObserver(function () {
        if (fxRaf) { return; }
        fxRaf = window.requestAnimationFrame(function () {
          fxRaf = null;
          if (ui.countUp) { ui.countUp(mainEl); }
          if (ui.stagger) { ui.stagger(mainEl); }
        });
      });
      observer.observe(mainEl, { childList: true, subtree: true });
    }

    /* hash 视图切换时同步导航高亮并播放平滑视图滑入动效 */
    window.addEventListener('hashchange', function () {
      startRouteProgress();
      renderNav(activeKeyOf(pageKey, window.location.hash || ''));
      if (opts.onHash) { opts.onHash(String(window.location.hash || '').replace(/^#/, '')); }
      if (mainEl && ui.fadeIn) { ui.fadeIn(mainEl); }
      setTimeout(finishRouteProgress, 120);
    });

    var refresh = document.getElementById('topbar-refresh');
    if (refresh) {
      refresh.addEventListener('click', function () {
        refresh.disabled = true;
        refresh.classList.add('is-spinning');
        startRouteProgress();
        var done = function () {
          refresh.disabled = false;
          refresh.classList.remove('is-spinning');
          finishRouteProgress();
        };
        Promise.all([pollStatus(true), opts.onRefresh ? opts.onRefresh() : null]).then(done, done);
      });
    }

    pollStatus(true);
    pollAnomalyVoice(true);
    var interval = (cfg().poll && cfg().poll.system) || 30000;
    statusTimer = setInterval(function () {
      if (document.hidden) { return; }
      pollStatus(true);
    }, interval);
    var voiceInterval = (cfg().poll && cfg().poll.events) || 10000;
    voiceTimer = setInterval(function () {
      if (document.hidden) { return; }
      pollAnomalyVoice(false);
    }, voiceInterval);

    /*
     * 全局快捷键：R 刷新当前页、/ 聚焦筛选框。输入中或有弹窗时不触发。
     * 弹窗优先级保持不变（模态层先判）；overlay 抽屉打开期间必须整段立即返回：
     * 此时背景已被 aria-hidden + inert 隔离，pointer-events:none 只挡真实指针，
     * 挡不住脚本 —— script-click 顶栏刷新会真的发起轮询，focus 背景筛选框会把焦点
     * 送出抽屉硬范围，两者都属于背景隔离泄漏。
     */
    document.addEventListener('keydown', function (ev) {
      if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) { return; }
      if (document.querySelector('.modal')) { return; }
      if (sidebarDrawerOpen || (TRIP.sidebarState && TRIP.sidebarState.get().drawerOpen)) { return; }
      var node = ev.target;
      var tag = node && node.tagName ? node.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (node && node.isContentEditable)) { return; }
      if (ev.key === 'r' || ev.key === 'R') {
        var btn = document.getElementById('topbar-refresh');
        if (btn && !btn.disabled) { ev.preventDefault(); btn.click(); }
      } else if (ev.key === '/') {
        var q = document.getElementById('f-q');
        if (q) { ev.preventDefault(); q.focus(); }
      }
    });

    window.addEventListener('beforeunload', function () {
      if (statusTimer) { clearInterval(statusTimer); }
      if (voiceTimer) { clearInterval(voiceTimer); }
    });
  }

  /* ================= 错误呈现策略 ================= */
  /*
   * present(err, ctx)
   *   ctx.region   局部容器（region / detail / badge / empty 用）
   *   ctx.retry    重试回调
   *   ctx.refresh  错误带 refresh 标记时的刷新回调（如 2002 / 4002）
   *   ctx.onDisableActions / ctx.onHighlightManual
   * 返回 true 表示已经呈现，页面无需再处理。
   */
  /*
   * 骨架屏兜底：任何呈现分支都不能把「正在加载…」永久留在页面上（验收 P1-2）。
   * 只接管「仍是骨架屏」的区域，不会覆盖已经渲染好的内容。
   */
  function clearSkeletonRegion(region, err, retry) {
    if (!region || !region.querySelector || !region.querySelector('.skeleton')) { return false; }
    if (err) { ui.renderError(region, err, { onRetry: retry }); }
    else { region.innerHTML = ''; }
    return true;
  }

  function present(err, ctx) {
    ctx = ctx || {};
    if (!err) { return false; }
    var p = err.presentation || 'toast';

    if (err.refresh && ctx.refresh) { ctx.refresh(); }
    if (err.disableActions && ctx.onDisableActions) { ctx.onDisableActions(err); }
    if (err.highlightManual && ctx.onHighlightManual) { ctx.onHighlightManual(err); }

    if (p === 'silent') {
      if (window.console && console.warn) { console.warn('[TRIP] ' + err.code + ' ' + err.message); }
      clearSkeletonRegion(ctx.region, null);
      return true;
    }

    if (p === 'banner') {
      ui.banner({
        level: err.level === 'danger' ? 'danger' : 'warn',
        title: err.title || err.message,
        detail: err.detail || '',
        traceId: err.traceId,
        actions: err.retryable && ctx.retry
          ? [{ label: '重试', primary: true, onClick: function () { ui.clearBanner(); ctx.retry(); } }]
          : [{ label: '知道了', onClick: function () { ui.clearBanner(); } }]
      });
      if (ctx.onBanner) { ctx.onBanner(err); }
      return true;
    }

    if (p === 'empty') {
      if (ctx.region) {
        ui.renderEmpty(ctx.region, {
          title: err.title || '暂无数据',
          desc: ctx.emptyDesc || err.detail || '',
          actionLabel: ctx.emptyActionLabel,
          onAction: ctx.emptyAction
        });
      }
      return true;
    }

    if (p === 'region' || p === 'detail' || p === 'badge') {
      if (ctx.region) {
        ui.renderError(ctx.region, err, { onRetry: err.retryable === false ? null : ctx.retry });
        return true;
      }
      /* 没有指定区域时退回 toast，避免错误被吞掉 */
      ui.toast(err.title || err.message, err.level === 'danger' ? 'danger' : 'warn',
               { detail: err.detail, traceId: err.traceId });
      return true;
    }

    /*
     * toast / inline：先清掉区域里的骨架屏（换成区域级错误态 + 重试按钮），
     * 再弹一次去重后的 toast —— 既不静默，也不会留下一片「正在加载…」。
     */
    clearSkeletonRegion(ctx.region, err, err.retryable === false ? null : ctx.retry);
    ui.toast(err.title || err.message, err.level === 'danger' ? 'danger' : (err.level === 'warn' ? 'warn' : 'info'),
             { detail: err.detail, traceId: err.traceId });
    return true;
  }

  /*
   * request(promise, handlers)
   *   handlers: { onOk(data, res), onErr(res), region, retry, refresh, ...present 的 ctx }
   * 接口层永不 reject，这里只做 then。
   */
  function request(promise, handlers) {
    handlers = handlers || {};
    return promise.then(function (res) {
      if (res.ok) {
        if (handlers.onOk) { handlers.onOk(res.data, res); }
        return res;
      }
      if (handlers.onErr) { handlers.onErr(res); return res; }
      present(res, handlers);
      return res;
    });
  }

  /* ================= 分页 ================= */
  function pagerHtml(page, pageSize, total) {
    var pages = Math.max(1, Math.ceil((total || 0) / (pageSize || 20)));
    var cur = Math.min(Math.max(1, page || 1), pages);
    var from = total ? (cur - 1) * pageSize + 1 : 0;
    var to = Math.min(total || 0, cur * pageSize);

    var h = '<nav class="pagination" aria-label="分页">' +
      '<span class="pagination__info">共 ' + (total || 0) + ' 条' +
      (total ? '，当前第 ' + from + '–' + to + ' 条' : '') + '</span>' +
      '<div class="pagination__pages">';
    h += '<button type="button" class="pagination__btn" data-page="' + (cur - 1) + '"' +
      (cur <= 1 ? ' disabled' : '') + ' aria-label="上一页">' + ui.icon('left', 14) + '</button>';

    var start = Math.max(1, cur - 2);
    var end = Math.min(pages, start + 4);
    start = Math.max(1, end - 4);
    for (var i = start; i <= end; i++) {
      h += '<button type="button" class="pagination__btn' + (i === cur ? ' is-active' : '') + '" data-page="' + i + '"' +
        (i === cur ? ' aria-current="page"' : '') + ' aria-label="第 ' + i + ' 页">' + i + '</button>';
    }
    h += '<button type="button" class="pagination__btn" data-page="' + (cur + 1) + '"' +
      (cur >= pages ? ' disabled' : '') + ' aria-label="下一页">' + ui.icon('right', 14) + '</button>';
    h += '</div></nav>';
    return h;
  }

  /* 事件委托只绑一次：容器会被反复重绘，但根节点不变，重复绑定会导致一次点击触发多次 */
  function bindOnce(root, key, type, selector, handler) {
    if (!root) { return; }
    root.__tripBound = root.__tripBound || {};
    if (root.__tripBound[key]) { return; }
    root.__tripBound[key] = true;
    D.delegate(root, type, selector, handler);
  }

  function bindPager(root, onPage) {
    return D.delegate(root, 'click', '.pagination__btn[data-page]', function (ev, node) {
      if (node.disabled) { return; }
      var p = Number(node.getAttribute('data-page'));
      if (isFinite(p) && p >= 1) { onPage(p); }
    });
  }

  /* ================= URL 查询状态（刷新可复现筛选条件） ================= */
  function query() {
    var out = {};
    var search = (window.location && window.location.search) || '';
    if (!search || !window.URLSearchParams) { return out; }
    var params = new URLSearchParams(search);
    params.forEach(function (v, k) { out[k] = v; });
    return out;
  }

  /* file:// 下 replaceState 可能抛 SecurityError，静默降级为「不写 URL」 */
  function setQuery(patch) {
    var cur = query();
    var k;
    for (k in patch) {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) { continue; }
      var v = patch[k];
      if (v === null || v === undefined || v === '' || v === false) { delete cur[k]; }
      else { cur[k] = String(v); }
    }
    var parts = [];
    for (k in cur) {
      if (Object.prototype.hasOwnProperty.call(cur, k)) {
        parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(cur[k]));
      }
    }
    var next = window.location.pathname + (parts.length ? '?' + parts.join('&') : '');
    try { window.history.replaceState(null, '', next); } catch (e) { /* file:// 降级 */ }
  }

  /* ================= 写操作弹窗 ================= */
  function fieldHtml(label, inner, hint, required) {
    return '<div class="field"><label class="field__label">' + esc(label) +
      (required ? '<span class="req">*</span>' : '') + '</label>' + inner +
      (hint ? '<div class="field__hint">' + esc(hint) + '</div>' : '') + '</div>';
  }

  function operatorHtml() {
    return fieldHtml('操作人', '<input class="input" type="text" value="' + esc(operator()) + '" readonly ' +
      'aria-readonly="true" id="op-operator">', '写操作会记入审计台账，操作人由登录态提供。', true);
  }

  /* O2 受理确认 */
  function ackFlow(eventId, onDone) {
    var m = ui.modal({
      title: '受理确认 · ' + eventId,
      size: 'sm',
      bodyHtml: operatorHtml() +
        fieldHtml('备注', '<textarea class="textarea" id="op-remark" maxlength="500" ' +
          'placeholder="选填，例如：已通知巡逻组前往查看"></textarea>', '', false),
      actions: [
        { label: '取消', kind: 'ghost' },
        {
          label: '确认受理', kind: 'primary', closeOnClick: false,
          onClick: function (close, api) {
            var remark = api.body.querySelector('#op-remark').value.replace(/^\s+|\s+$/g, '');
            api.setBusy(true, '提交中…');
            api.clearError();
            TRIP.api.operations.ack(eventId, { operator: operator(), remark: remark }).then(function (res) {
              api.setBusy(false);
              if (res.ok) {
                ui.toast('已受理 ' + eventId, 'ok');
                close('ok');
                if (onDone) { onDone(res.data); }
                return;
              }
              present(res, { onBanner: function (e) { api.setError(e.title, e.detail, e.traceId); } });
              api.setError(res.title || res.message, res.detail, res.traceId);
            });
          }
        }
      ]
    });
    return m;
  }

  /*
   * O3 登记下发
   * ⚠️ 语义（决策 6）：当前链路只把结果写盘，没有写回现场设备的通道。
   *    弹窗必须列出全部限速区间，并明确写出「当前为登记下发，未接入现场设备」，
   *    提交必须携带 acknowledgeMock:true。
   */
  function dispatchFlow(opts) {
    opts = opts || {};
    var eventId = opts.eventId;
    var planId = opts.planId;
    var actions = opts.actions || [];

    var rows = '';
    for (var i = 0; i < actions.length; i++) {
      var a = actions[i];
      rows += '<tr><td class="align-center">' + (i + 1) + '</td>' +
        '<td class="mono">' + esc(a.fromStake || F.DASH) + ' → ' + esc(a.toStake || F.DASH) + '</td>' +
        '<td class="align-right">' + esc(F.num(a.speedMps, 2)) + ' m/s</td>' +
        '<td class="align-right">' + esc(a.speedKmh === null || a.speedKmh === undefined ? F.DASH : a.speedKmh) + ' km/h</td>' +
        '<td>' + esc(a.reason || F.DASH) + '</td></tr>';
    }
    var table = actions.length
      ? '<div class="table-wrap"><table class="table"><thead><tr>' +
        '<th scope="col" class="align-center" style="width:48px">序</th>' +
        '<th scope="col">限速区间</th>' +
        '<th scope="col" class="align-right">限速</th>' +
        '<th scope="col" class="align-right">约合</th>' +
        '<th scope="col">依据</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      : ui.emptyState({ title: '该方案没有限速区间', desc: '无自动限速动作，仅做登记。' });

    var body = ui.callout({
      level: 'warn',
      title: '当前为登记下发，未接入现场设备',
      text: '本系统当前链路只把管控结果写入数据目录，没有写回可变情报板或现场设备的通道。' +
            '本次操作仅在台账中登记「谁在什么时间确认了哪套方案」，不会改变现场限速。'
    }) +
      '<div class="mt-4">' + fieldHtml('方案编号', '<input class="input mono" type="text" value="' + esc(planId || '') + '" readonly>', '', true) + '</div>' +
      '<div class="mt-3"><div class="field__label">全部限速区间（共 ' + actions.length + ' 段）</div>' + table + '</div>' +
      '<div class="mt-4">' + operatorHtml() + '</div>' +
      '<div class="mt-3">' + fieldHtml('备注', '<textarea class="textarea" id="op-remark" maxlength="500" ' +
        'placeholder="选填，例如：已电话同步指挥中心"></textarea>', '', false) + '</div>' +
      '<div class="mt-3"><label class="checkbox"><input type="checkbox" id="op-ack">' +
        '<span>我已知悉：当前为登记下发，未接入现场设备</span></label></div>';

    return ui.modal({
      title: '登记下发 · ' + eventId,
      size: 'lg',
      bodyHtml: body,
      actions: [
        { label: '取消', kind: 'ghost' },
        {
          label: '确认登记下发', kind: 'primary', closeOnClick: false,
          onClick: function (close, api) {
            var ackBox = api.body.querySelector('#op-ack');
            if (!ackBox.checked) {
              api.setError('请先确认已知悉', '必须勾选「我已知悉：当前为登记下发，未接入现场设备」后才能提交。');
              ackBox.focus();
              return;
            }
            var confirmed = [];
            for (var k = 0; k < actions.length; k++) {
              confirmed.push({
                fromStake: actions[k].fromStake,
                toStake: actions[k].toStake,
                speedMps: actions[k].speedMps
              });
            }
            var remark = api.body.querySelector('#op-remark').value.replace(/^\s+|\s+$/g, '');
            api.clearError();
            api.setBusy(true, '提交中…');
            TRIP.api.operations.dispatch(eventId, {
              operator: operator(),
              planId: planId,
              remark: remark,
              confirmedActions: confirmed,
              acknowledgeMock: true
            }).then(function (res) {
              api.setBusy(false);
              if (res.ok) {
                ui.toast('已登记下发 ' + eventId, 'ok', { detail: '方案 ' + planId + ' 已记入台账。' });
                close('ok');
                if (opts.onDone) { opts.onDone(res.data); }
                return;
              }
              api.setError(res.title || res.message, res.detail, res.traceId);
              if (res.highlightManual && opts.onHighlightManual) { opts.onHighlightManual(res); }
            });
          }
        }
      ]
    });
  }

  /* O4 撤销下发 */
  function revokeFlow(eventId, onDone) {
    return ui.modal({
      title: '撤销下发 · ' + eventId,
      size: 'sm',
      bodyHtml: ui.callout({
        level: 'info',
        text: '撤销只影响台账登记状态，同样不会改变现场设备。'
      }) + '<div class="mt-4">' + operatorHtml() + '</div>' +
        '<div class="mt-3">' + fieldHtml('撤销原因', '<textarea class="textarea" id="op-reason" maxlength="500" ' +
          'placeholder="必填，例如：现场已清障，限速无需继续"></textarea>', '撤销原因会写入审计台账。', true) + '</div>',
      actions: [
        { label: '取消', kind: 'ghost' },
        {
          label: '确认撤销', kind: 'danger', closeOnClick: false,
          onClick: function (close, api) {
            var reason = api.body.querySelector('#op-reason').value.replace(/^\s+|\s+$/g, '');
            if (!reason) {
              api.setError('请填写撤销原因', '撤销原因为必填项。');
              api.body.querySelector('#op-reason').focus();
              return;
            }
            api.clearError();
            api.setBusy(true, '提交中…');
            TRIP.api.operations.revoke(eventId, { operator: operator(), reason: reason }).then(function (res) {
              api.setBusy(false);
              if (res.ok) {
                ui.toast('已撤销下发 ' + eventId, 'ok');
                close('ok');
                if (onDone) { onDone(res.data); }
                return;
              }
              api.setError(res.title || res.message, res.detail, res.traceId);
            });
          }
        }
      ]
    });
  }

  /* O5 转人工处置 */
  function takeoverFlow(eventId, onDone) {
    var measures = TRIP.api.operations.MEASURE_TEXT || {};
    var boxes = '';
    for (var k in measures) {
      if (!Object.prototype.hasOwnProperty.call(measures, k)) { continue; }
      boxes += '<label class="checkbox"><input type="checkbox" name="op-measure" value="' + esc(k) + '">' +
        '<span>' + esc(measures[k]) + '</span></label>';
    }
    return ui.modal({
      title: '转人工处置 · ' + eventId,
      size: 'md',
      bodyHtml: operatorHtml() +
        '<div class="mt-3">' + fieldHtml('处置意见', '<textarea class="textarea" id="op-opinion" maxlength="1000" ' +
          'placeholder="必填，例如：三个候选均被拒，请指挥中心人工研判"></textarea>', '会写入审计台账。', true) + '</div>' +
        '<div class="mt-3"><div class="field__label">建议措施（可多选）</div><div class="chip-row">' + boxes + '</div></div>' +
        '<div class="mt-3"><div class="field__label">优先级</div>' +
        '<label class="radio"><input type="radio" name="op-priority" value="normal" checked><span>一般</span></label>' +
        '<label class="radio"><input type="radio" name="op-priority" value="urgent"><span>紧急</span></label></div>',
      actions: [
        { label: '取消', kind: 'ghost' },
        {
          label: '提交转人工', kind: 'primary', closeOnClick: false,
          onClick: function (close, api) {
            var opinion = api.body.querySelector('#op-opinion').value.replace(/^\s+|\s+$/g, '');
            if (!opinion) {
              api.setError('请填写处置意见', '处置意见为必填项。');
              api.body.querySelector('#op-opinion').focus();
              return;
            }
            var picked = [];
            var list = api.body.querySelectorAll('input[name="op-measure"]:checked');
            for (var i = 0; i < list.length; i++) { picked.push(list[i].value); }
            var pr = api.body.querySelector('input[name="op-priority"]:checked');
            api.clearError();
            api.setBusy(true, '提交中…');
            TRIP.api.operations.takeover(eventId, {
              operator: operator(),
              opinion: opinion,
              measures: picked,
              priority: pr ? pr.value : 'normal'
            }).then(function (res) {
              api.setBusy(false);
              if (res.ok) {
                ui.toast('已转人工处置 ' + eventId, 'ok');
                close('ok');
                if (onDone) { onDone(res.data); }
                return;
              }
              api.setError(res.title || res.message, res.detail, res.traceId);
            });
          }
        }
      ]
    });
  }

  /* ================= 小工具 ================= */
  function cameraText(cam) {
    if (!cam) { return F.DASH; }
    var parts = [];
    if (cam.cameraId) { parts.push(cam.cameraId); }
    if (cam.stake) { parts.push(cam.stake); }
    if (cam.travelDirection) { parts.push(cam.travelDirection); }
    return parts.length ? parts.join(' · ') : F.DASH;
  }

  function cellPrimary(main, sub) {
    return '<div class="table__primary">' + esc(main === null || main === undefined ? F.DASH : main) + '</div>' +
      (sub ? '<div class="table__sub">' + esc(sub) + '</div>' : '');
  }

  function linkButton(href, label, cls) {
    return '<a class="btn btn--sm ' + (cls || 'btn--ghost') + '" href="' + esc(href) + '">' + esc(label) + '</a>';
  }

  /* ================= 静默刷新（规格 3.2 / 8.1） ================= */
  /*
   * 后台刷新必须保留：滚动位置、展开态、选择与焦点。
   * 用法：page.silentRefresh(region, function () { region.innerHTML = html; });
   *   - 只在「非首次加载」时调用（首次加载走骨架屏）
   *   - 区域右上角显示小型「更新中」角标，不重建骨架屏
   */
  function captureView(region) {
    var scroller = document.querySelector('.app-main') || document.scrollingElement || document.documentElement;
    var view = { scrollTop: scroller ? scroller.scrollTop : 0, open: [], focusKey: null, checked: [] };
    if (!region) { return view; }
    var opened = region.querySelectorAll('[data-collapse-toggle][aria-expanded="true"]');
    for (var i = 0; i < opened.length; i++) {
      view.open.push(opened[i].getAttribute('data-collapse-toggle'));
    }
    var active = document.activeElement;
    if (active && region.contains(active)) {
      view.focusKey = active.getAttribute('data-focus-key') || active.getAttribute('id') || null;
    }
    var boxes = region.querySelectorAll('input[type="checkbox"][data-keep], input[type="radio"][data-keep]');
    for (var j = 0; j < boxes.length; j++) {
      if (boxes[j].checked) { view.checked.push(boxes[j].getAttribute('data-keep')); }
    }
    return view;
  }

  function restoreView(region, view) {
    if (!region || !view) { return; }
    for (var i = 0; i < view.open.length; i++) {
      var node = region.querySelector('[data-collapse-toggle="' + view.open[i] + '"]');
      if (node && node.getAttribute('aria-expanded') !== 'true') { ui.toggleCollapse(node); }
    }
    for (var j = 0; j < view.checked.length; j++) {
      var box = region.querySelector('[data-keep="' + view.checked[j] + '"]');
      if (box) { box.checked = true; }
    }
    if (view.focusKey) {
      var target = region.querySelector('[data-focus-key="' + view.focusKey + '"]') ||
        document.getElementById(view.focusKey);
      if (target && target.focus) { target.focus(); }
    }
    var scroller = document.querySelector('.app-main') || document.scrollingElement || document.documentElement;
    if (scroller && typeof view.scrollTop === 'number') { scroller.scrollTop = view.scrollTop; }
  }

  function silentRefresh(region, render) {
    if (!region) { return; }
    var view = captureView(region);
    region.setAttribute('data-refreshing', 'true');
    try { render(); } finally {
      restoreView(region, view);
      region.removeAttribute('data-refreshing');
    }
  }

  /* 统一轮询入口：禁止页面新增裸 setInterval（规格 1.2） */
  function createPoller(name, task, onResult, intervalMs) {
    var store = TRIP.store.create({});
    var p = TRIP.store.poller(store, {
      name: name,
      intervalMs: intervalMs || ((cfg().poll && cfg().poll.capture) || 5000),
      maxFailures: 3,
      task: task,
      onResult: onResult,
      onStop: function (info) {
        ui.toast('轮询已停止', 'warn', {
          detail: '「' + info.name + '」连续失败 ' + info.failures + ' 次，已停止自动刷新；可手动刷新重试。'
        });
      }
    });
    return p;
  }

  /* 写操作成功后通知顶栏 / KPI / chip / 队列立即刷新（规格 3.2） */
  function notifyRefresh(what) {
    TRIP.bus.emit('data:changed', { what: what || '' });
    pollStatus(true);
  }

  TRIP.page = TRIP.register('page', {
    NAV: NAV,
    NAV_MAIN: NAV_MAIN,
    NAV_SUB: NAV_SUB,
    NAV_GROUPS: NAV_GROUPS,
    activeKeyOf: activeKeyOf,
    boot: boot,
    operator: operator,
    renderNav: renderNav,
    renderSource: renderSource,
    syncSidebarUi: syncSidebarUi,
    lastStatus: function () { return lastStatus; },
    setNavCount: setNavCount,
    unhandledCount: unhandledCount,
    dataErrorCount: dataErrorCount,
    statKeyOf: statKeyOf,
    present: present,
    request: request,
    pagerHtml: pagerHtml,
    bindPager: bindPager,
    bindOnce: bindOnce,
    query: query,
    setQuery: setQuery,
    silentRefresh: silentRefresh,
    createPoller: createPoller,
    notifyRefresh: notifyRefresh,
    ackFlow: ackFlow,
    dispatchFlow: dispatchFlow,
    revokeFlow: revokeFlow,
    takeoverFlow: takeoverFlow,
    cameraText: cameraText,
    cellPrimary: cellPrimary,
    linkButton: linkButton,
    alertVoice: alertVoice
  });
})(window.TRIP = window.TRIP || {});
