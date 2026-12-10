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

