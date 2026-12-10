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

  function apply() {
    var html = root.document.documentElement;
    html.classList.toggle('is-sidebar-overlay', isOverlay());
    html.classList.toggle('is-sidebar-collapsed', !isOverlay() && collapsedValue());
    html.classList.toggle('is-sidebar-drawer-open', isOverlay() && drawerOpen);
  }

  function get() {
    return { mode: isOverlay() ? 'overlay' : 'rail', collapsed: collapsedValue(), drawerOpen: drawerOpen };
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
})(window);
