### Task 1: 首帧状态与持久化模块

**Files:**
- Create: `前端/web/js/core/sidebarState.js`
- Modify: `前端/web/index.html`
- Modify: `前端/web/capture.html`
- Modify: `前端/web/events.html`
- Modify: `前端/web/cameras.html`
- Modify: `前端/web/plans.html`
- Modify: `前端/web/agent.html`
- Modify: `前端/web/system.html`
- Test: `前端/tools/verify-ui.js`

**Interfaces:**
- Produces: `TRIP.sidebarState.get()`, `setCollapsed(boolean)`, `toggleCollapsed()`, `openDrawer()`, `closeDrawer()`, `isOverlay()`.
- Produces: `html.is-sidebar-collapsed`, `html.is-sidebar-overlay`, `html.is-sidebar-drawer-open`。
- Consumes: `window.matchMedia`、`window.localStorage`、`document.documentElement.classList`。

- [ ] **Step 1: 写状态模块失败测试**

在 `前端/tools/verify-ui.js` 的“六项严格交互规则”之后新增独立 section：

```js
section('侧栏状态与持久化');
const wide = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
await wide.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
const wideState = await wide.eval(
  'return {api:!!TRIP.sidebarState,collapsed:document.documentElement.classList.contains("is-sidebar-collapsed"),' +
  'overlay:document.documentElement.classList.contains("is-sidebar-overlay"),drawer:document.documentElement.classList.contains("is-sidebar-drawer-open")};');
check('1440 默认展开且状态模块已加载',
  wideState.api && !wideState.collapsed && !wideState.overlay && !wideState.drawer, JSON.stringify(wideState));

const medium = await open(cdp, 'index.html', '', { w: 1000, h: 800 });
await medium.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
const mediumState = await medium.eval(
  'return {collapsed:document.documentElement.classList.contains("is-sidebar-collapsed"),' +
  'overlay:document.documentElement.classList.contains("is-sidebar-overlay")};');
check('1000 默认收起且仍为 rail', mediumState.collapsed && !mediumState.overlay, JSON.stringify(mediumState));

const narrow = await open(cdp, 'index.html', '', { w: 390, h: 844 });
await narrow.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
const narrowState = await narrow.eval(
  'return {collapsed:document.documentElement.classList.contains("is-sidebar-collapsed"),' +
  'overlay:document.documentElement.classList.contains("is-sidebar-overlay"),drawer:document.documentElement.classList.contains("is-sidebar-drawer-open")};');
check('390 默认 overlay 且 drawer 关闭',
  !narrowState.collapsed && narrowState.overlay && !narrowState.drawer, JSON.stringify(narrowState));
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: 新增三项失败，`api:false` 或 class 断言失败；原有 101 项保持通过。

- [ ] **Step 3: 创建同步状态模块**

创建 `前端/web/js/core/sidebarState.js`：

```js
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
```

- [ ] **Step 4: 在七个页面同步引入模块**

在每个页面 `</head>` 前加入：

```html
<script src="js/core/sidebarState.js"></script>
```

该脚本不得使用 `defer` 或 `async`。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: 三项新状态断言通过；`check-compat` 后续可解析 ES5。

- [ ] **Step 6: 运行兼容性检查**

Run: `cd 前端 && node tools/check-compat.js`

Expected: 11 项通过，0 失败。

---

