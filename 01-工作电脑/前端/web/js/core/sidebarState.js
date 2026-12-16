(function (root) {
  'use strict';

  var KEY = 'trip.sidebar.collapsed';
  var OVERLAY_QUERY = '(max-width: 640px)';
  var MEDIUM_QUERY = '(min-width: 641px) and (max-width: 1199px)';

  function storage() {
    try { return root.localStorage; } catch (e) { return null; }
  }

  function matches(query) {
    return !!(root.matchMedia && root.matchMedia(query).matches);
  }

  function readPreference() {
    var store = storage();
    if (!store) { return null; }
    try {
      var value = store.getItem(KEY);
      return value === '1' ? true : (value === '0' ? false : null);
    } catch (e) { return null; }
  }

  function writePreference(value) {
    var store = storage();
    if (!store) { return; }
    try { store.setItem(KEY, value ? '1' : '0'); } catch (e) { /* 存储不可用时保持内存状态 */ }
  }

  function isOverlay() { return matches(OVERLAY_QUERY); }

  function defaultCollapsed() {
    return !isOverlay() && matches(MEDIUM_QUERY);
  }

  var preference = readPreference();
  var drawerOpen = false;

  function collapsedValue() {
    return preference === null ? defaultCollapsed() : preference;
  }

  /* 生效值必须与 class 语义一致：overlay 下既不加 collapsed class，也不加 drawer-open class */
  function effectiveCollapsed() {
    return !isOverlay() && collapsedValue();
  }

  function effectiveDrawerOpen() {
    return isOverlay() && drawerOpen;
  }

  function apply() {
    var html = root.document.documentElement;
    html.classList.toggle('is-sidebar-overlay', isOverlay());
    html.classList.toggle('is-sidebar-collapsed', effectiveCollapsed());
    html.classList.toggle('is-sidebar-drawer-open', effectiveDrawerOpen());
  }

  function get() {
    return { mode: isOverlay() ? 'overlay' : 'rail', collapsed: effectiveCollapsed(), drawerOpen: effectiveDrawerOpen() };
  }

  function setCollapsed(value) {
    if (isOverlay()) { return get(); }
    preference = !!value;
    writePreference(preference);
    apply();
    return get();
  }

  function toggleCollapsed() { return setCollapsed(!collapsedValue()); }

  function openDrawer() {
    if (!isOverlay()) { return get(); }
    drawerOpen = true;
    apply();
    return get();
  }

  function closeDrawer() {
    drawerOpen = false;
    apply();
    return get();
  }

  root.addEventListener('resize', function () {
    if (!isOverlay()) { drawerOpen = false; }
    apply();
  });

  root.TRIP = root.TRIP || {};
  root.TRIP.sidebarState = {
    KEY: KEY,
    get: get,
    setCollapsed: setCollapsed,
    toggleCollapsed: toggleCollapsed,
    openDrawer: openDrawer,
    closeDrawer: closeDrawer,
    isOverlay: isOverlay
  };
  apply();

  /*
   * 首帧预隐藏（修复切换页面时的闪烁）：
   * 入场动画 fx-rise 要到 DOMContentLoaded 后的 boot 才挂上。defer 脚本在慢机器上
   * 执行晚于首次绘制时，页面会先画出完整内容，动画挂上后又被拉回 opacity:0 重演 ——
   * 视觉上就是「闪一下再切过来」。在 head 里先挂 is-booting，让隐藏态从首帧生效，
   * boot 里挂上动画后立即摘除。看门狗兜底：脚本异常导致 boot 未执行时不能永远隐藏。
   * 例外：3 秒内刚发生过点击换页且浏览器支持跨文档视图过渡（trip.nav.via='vt'）时，
   * 换页由交叉淡化完成，新页首帧必须是完整内容，不能预隐藏。
   */
  var viaNav = null;
  var viaAt = 0;
  try {
    viaNav = root.sessionStorage.getItem('trip.nav.via');
    viaAt = Number(root.sessionStorage.getItem('trip.nav.via.at') || 0);
  } catch (e) { viaNav = null; }
  var viaVt = viaNav === 'vt' && viaAt && (Date.now() - viaAt < 3000);
  if (!viaVt) {
    root.document.documentElement.classList.add('is-booting');
    root.setTimeout(function () {
      var html = root.document.documentElement;
      if (!html.classList.contains('is-booting')) { return; }
      html.classList.remove('is-booting');
      root.TRIP = root.TRIP || {};
      root.TRIP.__bootOverdue = true;
    }, 3000);
  }
})(window);
