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

