# 可收起/展开动效侧栏实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 TRIP 七个页面增加可持久化的 expanded/collapsed rail 与窄屏 overlay 导航，同时保持顶栏、菜单、业务数据和现有视觉 token 不变。

**Architecture:** 新增同步加载的 `sidebarState.js` 负责首帧 class、断点模式和 `localStorage`；`shared.js` 继续从现有菜单配置生成导航，并增加触发器、徽标、overlay 与焦点管理；CSS 在现有 flex 外壳上同步过渡侧栏与主内容区宽度。项目保持原生多页 HTML、ES5、零依赖，不引入组件框架或暗色主题。

**Tech Stack:** 原生 HTML5、CSS3、ES5 JavaScript、Node.js CDP 验证、现有 `TRIP` 全局命名空间与内联 SVG 图标。

**Spec:** `docs/superpowers/specs/2026-12-10-sidebar-collapsible-design.md`

## Global Constraints

- 菜单顺序、分组、href、顶栏状态、业务字段、接口和部署包不得修改。
- 不新增暗色主题、`trip.theme`、搜索框、头像、通知图、权限系统或动画库。
- 新增生产 JavaScript 必须使用 ES5：`var`、`function`，禁止箭头函数、`?.`、`??`、async/await、ES Module。
- 新增 CSS 禁止 `gap`、`inset`、`aspect-ratio`、`:focus-visible`。
- 宽屏 `>=1200px` 默认展开；中屏 `641–1199px` 默认收起；窄屏 `<=640px` 使用 overlay。
- 持久化 key 固定为 `trip.sidebar.collapsed`，值为 `'1'`/`'0'`；窄屏不持久化 drawer 开关。
- 颜色只能引用现有 token；不得新增硬编码颜色。
- 现有 `verify-ui` 101 项与五项基线不得放宽。
- 当前目录不是 git 仓库；每个任务以测试命令作为检查点，不执行 git commit。

---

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

### Task 2: Rail 布局、触发器与徽标

**Files:**
- Modify: `前端/web/js/pages/shared.js`
- Modify: `前端/web/assets/css/tokens.css`
- Modify: `前端/web/assets/css/layout.css`
- Modify: `前端/web/assets/css/components.css`
- Test: `前端/tools/verify-ui.js`

**Interfaces:**
- Consumes: `TRIP.sidebarState` from Task 1.
- Produces: `NAV_GROUPS`, `renderNav(activeKey)`, `[data-sidebar-toggle]`, `[data-sidebar-topbar-toggle]`, `[data-sidebar-backdrop]`.
- Preserves: `NAV`, `NAV_MAIN`, `NAV_SUB`, `activeKeyOf`, `setNavCount`.

- [ ] **Step 1: 写 rail 与徽标失败测试**

在 `前端/tools/verify-ui.js` 新增：

```js
const rail = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
await rail.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
await rail.waitFor('document.querySelector("[data-nav-count=events]:not([hidden])").textContent === "5"', 20000);
const railBefore = await rail.eval(
  'var s=document.querySelector("#app-nav"),m=document.querySelector("#main"),r=s.getBoundingClientRect(),mr=m.getBoundingClientRect();' +
  'var count=document.querySelector("[data-nav-count=events]");' +
  'return {sidebarW:Math.round(r.width),mainW:Math.round(mr.width),count:count.textContent,countHidden:count.hasAttribute("hidden"),' +
  'toggle:!!s.querySelector("[data-sidebar-toggle]"),expanded:s.querySelector("[data-sidebar-toggle]").getAttribute("aria-expanded")};');
check('展开态保留 216px 导航、完整主区和事件数字',
  railBefore.sidebarW === 216 && railBefore.count === '5' && !railBefore.countHidden && railBefore.toggle && railBefore.expanded === 'true',
  JSON.stringify(railBefore));
await rail.click('#app-nav [data-sidebar-toggle]');
await sleep(500);
const railAfter = await rail.eval(
  'var s=document.querySelector("#app-nav"),m=document.querySelector("#main"),r=s.getBoundingClientRect(),mr=m.getBoundingClientRect();' +
  'var count=document.querySelector("[data-nav-count=events]"),link=count.closest(".nav-item");' +
  'return {sidebarW:Math.round(r.width),mainW:Math.round(mr.width),count:count.textContent,countVisible:getComputedStyle(count).display!=="none",' +
  'label:link.getAttribute("aria-label"),expanded:s.querySelector("[data-sidebar-toggle]").getAttribute("aria-expanded"),' +
  'textWhiteSpace:getComputedStyle(link.querySelector(".nav-item__text")).whiteSpace};');
check('收起态为 68px rail，图标与红色数字仍可见',
  railAfter.sidebarW === 68 && railAfter.count === '5' && railAfter.countVisible && /事件中心/.test(railAfter.label) &&
  railAfter.expanded === 'false' && railAfter.textWhiteSpace === 'nowrap', JSON.stringify(railAfter));
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: 触发器、68px、徽标和 aria 断言失败。

- [ ] **Step 3: 增加侧栏尺寸 token**

在 `tokens.css` 的尺寸区加入：

```css
--sidebar-w-expanded: 216px;
--sidebar-w-collapsed: 68px;
--sidebar-drawer-w: 280px;
--sidebar-drawer-max: 86vw;
--sidebar-overlay-z: 70;
--sidebar-badge-size: 18px;
```

保留现有 `--sidebar-w: 216px` 供旧规则兼容。

- [ ] **Step 4: 扩展菜单分组与渲染**

在 `shared.js` 保留现有数组并新增：

```js
var NAV_GROUPS = [
  { key: 'main', label: '主流程', items: NAV_MAIN },
  { key: 'resource', label: '资源', items: NAV_SUB }
];
```

`navGroupHtml(group, activeKey)` 使用 group 的 `items`；每个 item 保留现有 `count` 字段，并兼容未来 `badge` 字段：

```js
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
      ' aria-label="' + esc(n.label) + '" title="' + esc(n.label) + '" data-nav-key="' + esc(n.key) + '">' +
      ui.icon(n.icon, 16, 'nav-item__icon') +
      '<span class="nav-item__text" style="--nav-index:' + index + '">' + esc(n.label) + '</span>' +
      (badgeKey ? '<span class="nav-item__count" data-nav-count="' + esc(badgeKey) + '" hidden></span>' : '') +
      '</' + tag + '>';
  }
  return h + '</div>';
}

`renderNav()` 输出两个 group 后追加：

```js
'<button type="button" class="app-sidebar__toggle" data-sidebar-toggle aria-controls="app-nav" aria-expanded="true">' +
ui.icon('sidebar', 16) + '<span class="app-sidebar__toggle-text">收起导航</span></button>'
```

- [ ] **Step 5: 同步按钮与事件中心 aria**

新增：

```js
function syncSidebarUi() {
  var state = TRIP.sidebarState.get();
  var toggle = document.querySelector('#app-nav [data-sidebar-toggle]');
  var top = document.querySelector('[data-sidebar-topbar-toggle]');
  var expanded = state.mode === 'overlay' ? state.drawerOpen : !state.collapsed;
  if (toggle) {
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    toggle.setAttribute('aria-label', state.mode === 'overlay' ? '关闭导航' : (state.collapsed ? '展开导航' : '收起导航'));
    toggle.setAttribute('title', toggle.getAttribute('aria-label'));
    var text = toggle.querySelector('.app-sidebar__toggle-text');
    if (text) { text.textContent = toggle.getAttribute('aria-label'); }
  }
  if (top) {
    top.setAttribute('aria-expanded', state.drawerOpen ? 'true' : 'false');
    top.setAttribute('aria-label', state.drawerOpen ? '关闭导航' : '打开导航');
  }
}
```

`setNavCount()` 同步更新事件中心链接：

```js
var link = node.closest('.nav-item');
if (link) { link.setAttribute('aria-label', '事件中心，' + value + ' 项待处置'); }
```

- [ ] **Step 6: 实现 rail 宽度与主内容同步**

先删除 `layout.css` 现有 `@media (max-width: 1000px)` 中把 `.app-body` 改为 block、把 `.app-sidebar` 改为横向导航条及隐藏 group label/foot 的规则；保留 `.page`、grid 和 `.app-topbar__sub { display:none; }` 的既有窄屏策略。641–1199px 继续使用 flex rail，不使用横向导航。

在 `layout.css` 将 rail 规则改为：

```css
.app-sidebar {
  flex: 0 0 var(--sidebar-w-expanded);
  width: var(--sidebar-w-expanded);
  transition: flex-basis var(--sidebar-expand-dur) var(--ease),
              width var(--sidebar-expand-dur) var(--ease);
}
.app-main {
  flex: 0 0 calc(100% - var(--sidebar-w-expanded));
  width: calc(100% - var(--sidebar-w-expanded));
  min-width: 0;
  transition: width var(--sidebar-expand-dur) var(--ease),
              opacity var(--dur-fast) var(--ease),
              transform var(--dur-fast) var(--ease);
}
html.is-sidebar-collapsed .app-sidebar {
  flex-basis: var(--sidebar-w-collapsed);
  width: var(--sidebar-w-collapsed);
  transition-duration: var(--sidebar-collapse-dur);
  transition-delay: var(--sidebar-label-out-dur);
}
html.is-sidebar-collapsed .app-main {
  flex-basis: calc(100% - var(--sidebar-w-collapsed));
  width: calc(100% - var(--sidebar-w-collapsed));
  transition-duration: var(--sidebar-collapse-dur), var(--dur-fast), var(--dur-fast);
  transition-delay: var(--sidebar-label-out-dur), 0s, 0s;
}
```

- [ ] **Step 7: 实现收起态图标、徽标和触发器**

在 `components.css` 增加：

```css
.app-sidebar__toggle {
  display: flex;
  align-items: center;
  width: 100%;
  height: 36px;
  margin-top: var(--sp-4);
  padding: 0 var(--sp-3);
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.app-sidebar__toggle-text { margin-left: var(--sp-3); white-space: nowrap; }
html.is-sidebar-collapsed .nav-item,
html.is-sidebar-collapsed .app-sidebar__toggle { justify-content: center; padding-left: 0; padding-right: 0; }
html.is-sidebar-collapsed .nav-item__text,
html.is-sidebar-collapsed .app-sidebar__label,
html.is-sidebar-collapsed .app-sidebar__toggle-text {
  max-width: 0;
  margin-left: 0;
  opacity: 0;
  overflow: hidden;
  white-space: nowrap;
  pointer-events: none;
}
html.is-sidebar-collapsed .nav-item { position: relative; }
html.is-sidebar-collapsed .nav-item__count {
  position: absolute;
  top: 2px;
  right: 2px;
  min-width: var(--sidebar-badge-size);
  height: var(--sidebar-badge-size);
  padding: 0 4px;
  border-radius: var(--radius-pill);
  background: var(--danger);
  color: var(--text-on-accent);
  font-size: var(--fs-11);
  line-height: var(--sidebar-badge-size);
  text-align: center;
}
```

- [ ] **Step 8: 运行测试确认通过**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: rail 宽度、主内容宽度、徽标和 aria 断言通过。

---

### Task 3: 展开/收起动效与连续切换

**Files:**
- Modify: `前端/web/js/pages/shared.js`
- Modify: `前端/web/assets/css/tokens.css`
- Modify: `前端/web/assets/css/components.css`
- Modify: `前端/web/assets/css/layout.css`
- Test: `前端/tools/verify-ui.js`

**Interfaces:**
- Consumes: `TRIP.sidebarState.toggleCollapsed()` and rail markup from Task 2.
- Produces: `html.is-sidebar-transitioning`, animation tokens, no queued transition timers.

- [ ] **Step 1: 写动画时序失败测试**

新增测试采样：

```js
const anim = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
await anim.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
await anim.eval('window.__sidebarSamples=[];window.__sidebarTimer=setInterval(function(){' +
  'var s=document.querySelector("#app-nav").getBoundingClientRect();window.__sidebarSamples.push(Math.round(s.width));},16);return true;');
await anim.click('#app-nav [data-sidebar-toggle]');
await sleep(700);
const collapseAnim = await anim.eval('clearInterval(window.__sidebarTimer);return window.__sidebarSamples;');
check('收起先保持宽度再缩窄', collapseAnim[0] >= 210 && collapseAnim[collapseAnim.length - 1] === 68 &&
  collapseAnim.some(function (w) { return w > 68 && w < 216; }), JSON.stringify(collapseAnim));

const expand = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
await expand.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
await expand.eval('TRIP.sidebarState.setCollapsed(true);return true;');
await sleep(450);
await expand.click('#app-nav [data-sidebar-toggle]');
await sleep(500);
const expandAnim = await expand.eval(
  'var label=document.querySelector(".app-sidebar__label"),first=document.querySelector(".nav-item__text"),second=document.querySelectorAll(".nav-item__text")[1];' +
  'return {labelDelay:getComputedStyle(label).transitionDelay,firstDelay:getComputedStyle(first).transitionDelay,' +
  'secondDelay:getComputedStyle(second).transitionDelay,duration:getComputedStyle(document.querySelector("#app-nav")).transitionDuration};');
check('展开分组标题延迟 80ms，菜单文字逐项错开 35ms',
  /0\.08s/.test(expandAnim.labelDelay) && /0\.08s/.test(expandAnim.firstDelay) && /0\.115s/.test(expandAnim.secondDelay),
  JSON.stringify(expandAnim));
```

- [ ] **Step 2: 写 20 次切换与 active 延迟测试**

```js
const toggle = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
await toggle.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
for (let i = 0; i < 20; i++) {
  await toggle.click('#app-nav [data-sidebar-toggle]');
  await sleep(i % 2 ? 90 : 420);
}
await sleep(700);
const stable = await toggle.eval(
  'var s=document.querySelector("#app-nav"),r=s.getBoundingClientRect(),texts=s.querySelectorAll(".nav-item__text");' +
  'var wrapped=0;for(var i=0;i<texts.length;i++){if(texts[i].getBoundingClientRect().height>parseFloat(getComputedStyle(texts[i]).fontSize)*2.2){wrapped+=1;}}' +
  'return {width:Math.round(r.width),wrapped:wrapped,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,' +
  'transitioning:document.documentElement.classList.contains("is-sidebar-transitioning"),active:document.querySelector(".nav-item.is-active").getAttribute("data-nav-key")};');
check('连续切换 20 次终态稳定且无文字换行',
  (stable.width === 68 || stable.width === 216) && stable.wrapped === 0 && stable.overflow <= 1 &&
  !stable.transitioning && stable.active === 'index', JSON.stringify(stable));
```

- [ ] **Step 3: 运行测试确认失败**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: 动效采样、delay 与 20 次稳定性断言失败。

- [ ] **Step 4: 增加动效 token**

```css
--sidebar-expand-dur: 360ms;
--sidebar-collapse-dur: 320ms;
--sidebar-label-out-dur: 150ms;
--sidebar-label-in-delay: 80ms;
--sidebar-item-stagger: 35ms;
--sidebar-text-shift: 8px;
```

- [ ] **Step 5: 实现文字与分组标题时序**

```css
.app-sidebar__label,
.nav-item__text,
.app-sidebar__toggle-text {
  opacity: 1;
  transform: translateX(0);
  transition: opacity var(--dur-normal) var(--ease),
              transform var(--dur-normal) var(--ease),
              max-width 0s linear var(--sidebar-label-in-delay),
              margin-left 0s linear var(--sidebar-label-in-delay);
}
.app-sidebar__label { transition-delay: var(--sidebar-label-in-delay); }
.nav-item__text {
  transition-delay: calc(var(--sidebar-label-in-delay) + var(--nav-index, 0) * var(--sidebar-item-stagger));
}
html.is-sidebar-collapsed .app-sidebar__label,
html.is-sidebar-collapsed .nav-item__text,
html.is-sidebar-collapsed .app-sidebar__toggle-text {
  opacity: 0;
  transform: translateX(var(--sidebar-text-shift));
  transition: opacity var(--sidebar-label-out-dur) var(--ease),
              transform var(--sidebar-label-out-dur) var(--ease),
              max-width 0s linear var(--sidebar-label-out-dur),
              margin-left 0s linear var(--sidebar-label-out-dur);
}
```

- [ ] **Step 6: 实现 active 延迟与单 timer**

在 `shared.js` 增加：

```js
var sidebarTimer = null;
function runSidebarTransition(change) {
  var html = document.documentElement;
  if (sidebarTimer) { clearTimeout(sidebarTimer); sidebarTimer = null; }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    change();
    syncSidebarUi();
    return;
  }
  html.classList.add('is-sidebar-transitioning');
  change();
  syncSidebarUi();
  sidebarTimer = setTimeout(function () {
    html.classList.remove('is-sidebar-transitioning');
    sidebarTimer = null;
  }, 700);
}
```

toggle 点击调用：

```js
runSidebarTransition(function () { TRIP.sidebarState.toggleCollapsed(); });
```

CSS：

```css
html.is-sidebar-transitioning .nav-item.is-active {
  background: transparent;
  color: var(--text-secondary);
}
html.is-sidebar-transitioning .nav-item.is-active .nav-item__icon { color: inherit; }
```

- [ ] **Step 7: reduced-motion 降级**

```css
@media (prefers-reduced-motion: reduce) {
  .app-sidebar,
  .app-main,
  .app-sidebar__label,
  .nav-item__text,
  .app-sidebar__toggle-text {
    transition: opacity 120ms linear !important;
    transition-delay: 0s !important;
    transform: none !important;
  }
}
```

JS 在 reduced-motion 下不添加 `is-sidebar-transitioning`。

- [ ] **Step 8: 运行测试确认通过**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: 展开/收起时序、20 次切换和 active 断言通过。

---

### Task 4: 窄屏 overlay drawer

**Files:**
- Modify: `前端/web/js/pages/shared.js`
- Modify: `前端/web/assets/css/layout.css`
- Modify: `前端/web/assets/css/components.css`
- Test: `前端/tools/verify-ui.js`

**Interfaces:**
- Consumes: `TRIP.sidebarState.openDrawer()/closeDrawer()/isOverlay()`.
- Produces: `#topbar-sidebar-toggle`, `#sidebar-backdrop`, overlay focus handling.

- [ ] **Step 1: 写 overlay 失败测试**

```js
const overlay = await open(cdp, 'index.html', '', { w: 390, h: 844 });
await overlay.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
const overlayClosed = await overlay.eval(
  'var s=document.querySelector("#app-nav"),r=s.getBoundingClientRect();' +
  'return {trigger:!!document.querySelector("#topbar-sidebar-toggle"),backdrop:!!document.querySelector("#sidebar-backdrop"),' +
  'left:Math.round(r.left),visibility:getComputedStyle(s).visibility,mainW:Math.round(document.querySelector("#main").getBoundingClientRect().width)};');
check('390 侧栏默认离屏且主内容不被挤压',
  overlayClosed.trigger && overlayClosed.backdrop && overlayClosed.left < 0 && overlayClosed.visibility === 'hidden' &&
  overlayClosed.mainW === 390, JSON.stringify(overlayClosed));
await overlay.click('#topbar-sidebar-toggle');
await sleep(300);
const overlayOpen = await overlay.eval(
  'var s=document.querySelector("#app-nav"),r=s.getBoundingClientRect();' +
  'return {left:Math.round(r.left),width:Math.round(r.width),visibility:getComputedStyle(s).visibility,' +
  'expanded:document.querySelector("#topbar-sidebar-toggle").getAttribute("aria-expanded"),' +
  'scrollLock:document.documentElement.classList.contains("is-sidebar-drawer-open")};');
check('390 打开 overlay 后导航可见且不挤压主内容',
  overlayOpen.left === 0 && overlayOpen.width <= 336 && overlayOpen.visibility === 'visible' &&
  overlayOpen.expanded === 'true' && overlayOpen.scrollLock, JSON.stringify(overlayOpen));
await overlay.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
await overlay.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
await sleep(300);
check('Escape 关闭 overlay', (await overlay.eval('return TRIP.sidebarState.get().drawerOpen;')) === false);
```

- [ ] **Step 2: 更新现有 390 断言并确认失败**

现有 `CLICKABLE` 在每个视口都要求第一个 `.nav-item` 位于视口内；390 overlay 关闭时该断言不再成立。修改为：

```js
const clickableExpr = vp.w <= 640
  ? CLICKABLE.replace("'.nav-item'", "'#topbar-sidebar-toggle'")
  : CLICKABLE;
const clickable = await cp.eval(clickableExpr);
```

390 的 `GEO` 断言改为同时检查 `sidebarVisible`、无横向溢出和 overlay 关闭；11 个 `.nav-item` 仍必须保留在 DOM。

Run: `cd 前端 && node tools/verify-ui.js`

Expected: 顶栏触发器、遮罩、离屏和 Escape 断言失败。

- [ ] **Step 3: 创建顶栏触发器与遮罩**

在 `shared.js` 增加：

```js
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
```

- [ ] **Step 4: 绑定 overlay 行为**

```js
var sidebarDrawerOpen = false;
function openSidebarDrawer() {
  TRIP.dom.rememberFocus();
  sidebarDrawerOpen = true;
  TRIP.sidebarState.openDrawer();
  syncSidebarUi();
}
function closeSidebarDrawer() {
  sidebarDrawerOpen = false;
  TRIP.sidebarState.closeDrawer();
  syncSidebarUi();
  TRIP.dom.restoreFocus();
}
window.addEventListener('resize', function () {
  if (sidebarDrawerOpen && !TRIP.sidebarState.isOverlay()) { closeSidebarDrawer(); }
  syncSidebarUi();
});
```

事件：

```js
page.bindOnce(document.getElementById('app-nav'), 'sidebar-toggle', 'click', '[data-sidebar-toggle]', function () {
  if (TRIP.sidebarState.isOverlay()) { closeSidebarDrawer(); }
  else { runSidebarTransition(function () { TRIP.sidebarState.toggleCollapsed(); }); }
});
document.getElementById('topbar-sidebar-toggle').addEventListener('click', function () {
  if (TRIP.sidebarState.get().drawerOpen) { closeSidebarDrawer(); } else { openSidebarDrawer(); }
});
document.getElementById('sidebar-backdrop').addEventListener('click', closeSidebarDrawer);
```

Escape 仅在无 modal 和右侧详情抽屉时处理：

```js
document.addEventListener('keydown', function (ev) {
  if (ev.key !== 'Escape' || !TRIP.sidebarState.get().drawerOpen) { return; }
  if (document.querySelector('.modal') || document.querySelector('#trip-drawer.is-open')) { return; }
  ev.preventDefault();
  closeSidebarDrawer();
});
```

打开期间焦点限制：

```js
if (TRIP.sidebarState.get().drawerOpen) { TRIP.dom.trapFocus(document.getElementById('app-nav'), ev); }
```

- [ ] **Step 5: 实现 overlay CSS**

```css
.app-topbar__sidebar-toggle { display: none; margin-right: var(--sp-2); }
.app-sidebar-backdrop {
  position: fixed;
  top: var(--topbar-h);
  right: 0;
  bottom: 0;
  left: 0;
  z-index: calc(var(--sidebar-overlay-z) - 1);
  background: var(--overlay);
  opacity: 0;
  visibility: hidden;
  transition: opacity var(--dur-normal) var(--ease), visibility 0s linear var(--dur-normal);
}
@media (max-width: 640px) {
  .app-body { display: block; }
  .app-topbar__sidebar-toggle { display: inline-flex; }
  .app-sidebar {
    position: fixed;
    top: var(--topbar-h);
    bottom: 0;
    left: 0;
    z-index: var(--sidebar-overlay-z);
    width: var(--sidebar-drawer-w);
    max-width: var(--sidebar-drawer-max);
    height: calc(100vh - var(--topbar-h));
    flex: none;
    transform: translateX(-100%);
    visibility: hidden;
    transition: transform var(--dur-normal) var(--ease), visibility 0s linear var(--dur-normal);
  }
  html.is-sidebar-drawer-open .app-sidebar { transform: translateX(0); visibility: visible; transition-delay: 0s; }
  html.is-sidebar-drawer-open .app-sidebar-backdrop { opacity: 1; visibility: visible; transition-delay: 0s; }
  html.is-sidebar-drawer-open body { overflow: hidden; }
  .app-main { width: 100%; flex: none; transition: opacity var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease); }
}
```

- [ ] **Step 6: 运行测试确认通过**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: overlay 打开、遮罩、Escape、主内容宽度断言通过。

---

### Task 5: 全量回归与视觉证据

**Files:**
- Modify: `前端/tools/verify-ui.js`
- Modify: `前端/验收截图/` via test output only

**Interfaces:**
- Consumes: all sidebar behavior from Tasks 1–4.
- Produces: `UI-侧栏-*.png` evidence and final pass/fail counts.

- [ ] **Step 1: 增加最终证据截图**

在 `verify-ui.js` 增加：

```js
await shot(wide, 'UI-侧栏-展开-1440x900');
await shot(medium, 'UI-侧栏-收起-1000x800');
await shot(narrow, 'UI-侧栏-overlay关闭-390x844');
await overlay.click('#topbar-sidebar-toggle');
await shot(overlay, 'UI-侧栏-overlay打开-390x844');
```

- [ ] **Step 2: 运行完整 UI 验证**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: 原有 101 项与新增侧栏断言全部通过，0 失败。

- [ ] **Step 3: 运行五项基线**

Run:

```bash
cd 前端
node tools/smoke-api.js
node tools/check-mock.js
node tools/check-control-plane.js
node tools/check-compat.js
node tools/verify-web.js
```

Expected: 263 / 22 / 90 / 11 / 218 项通过，0 失败。

- [ ] **Step 4: 逐张检查截图**

使用 Read 检查：

- `前端/验收截图/UI-侧栏-展开-1440x900.png`
- `前端/验收截图/UI-侧栏-收起-1000x800.png`
- `前端/验收截图/UI-侧栏-overlay关闭-390x844.png`
- `前端/验收截图/UI-侧栏-overlay打开-390x844.png`

确认：顶栏未移动、菜单顺序未变、事件数字可见、无文字换行、无横向溢出、流水线仅自然重排。

- [ ] **Step 5: 检查无暗色与无依赖回归**

Run: `cd 前端 && node tools/check-compat.js`

Expected: 无外链、无禁用语法、无设备禁词，11 项通过。

## 自检记录

- 规格覆盖：状态、持久化、rail、徽标、动效、overlay、可访问性、响应式、验证均有对应任务。
- 占位扫描：计划不含 TBD/TODO；所有任务给出文件、接口、测试命令和预期结果。
- 接口一致性：全程使用 `TRIP.sidebarState` 的六个方法与三个 `html` class。
- 仓库限制：当前目录无 `.git`，计划不包含 commit 步骤。
