# Task 4 报告：窄屏 overlay drawer

日期：2026-12-10
工作目录：`D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署`
基线快照：`.superpowers/sdd/2026-12-10-sidebar-collapsible/task-4-baseline/`
无 git，未做任何 commit。

---

## 1. 实现

### 1.1 `前端/web/js/pages/shared.js`

扩展既有 `bindSidebarToggle()` 的委托回调（`bindOnce` key 仍是 `sidebar-toggle`，**未重复绑定**）：

```js
bindOnce(host, 'sidebar-toggle', 'click', '[data-sidebar-toggle]', function () {
  if (!TRIP.sidebarState) { return; }
  if (TRIP.sidebarState.isOverlay()) { closeSidebarDrawer(); return; }
  runSidebarTransition(function () { TRIP.sidebarState.toggleCollapsed(); });
});
```

新增（全部 ES5，`var` / `function`，无箭头函数、`?.`、`??`）：

| 函数 | 作用 |
|---|---|
| `ensureSidebarControls()` | 在 `.app-topbar` 首个子节点前插入 `#topbar-sidebar-toggle`（`icon-btn app-topbar__sidebar-toggle`，`data-sidebar-topbar-toggle`，`aria-controls="app-nav"`，`aria-expanded`，`aria-label="打开导航"`，`ui.icon('sidebar',16)`）；在 `body` 末尾追加 `#sidebar-backdrop`。两个都幂等，不改七个页面 HTML。 |
| `openSidebarDrawer()` | overlay 下才生效；`D.rememberFocus()` → 置内存标记 → `TRIP.sidebarState.openDrawer()` → `syncSidebarUi()` → 焦点进入导航。 |
| `closeSidebarDrawer()` | `closeDrawer()` → `syncSidebarUi()`；**只有自己开过才 `D.restoreFocus()`**（焦点栈是全局共享的，弹窗/详情抽屉也压栈）；仍处于 overlay 时把焦点显式还给顶栏菜单按钮。 |
| `focusIntoSidebar()` | 先用 `D.focusFirst(nav)`，未落进导航时回退到首个 `a[href]/button`。 |
| `suppressSidebarTransition()` | 挂 `html.is-sidebar-mode-switch` → `void html.offsetWidth` 强制同步回流 → 立即摘掉。 |
| `trackSidebarMode()` | 记录 `overlay/rail`，仅在**模式真的变化**时抑制过渡。 |
| `bindSidebarDrawer()` | 顶栏按钮（开/关切换）、遮罩点击关闭、`document` 级 `keydown`：drawer 打开期间 Tab 交给 `D.trapFocus(#app-nav)`；Escape 仅在 `!document.querySelector('.modal')` 且 `!document.querySelector('#trip-drawer.is-open')` 时 `preventDefault()` 并关闭。三个监听都带一次性标记。 |

`boot()` 改动：`ensureSidebarControls()` 提前到 `renderNav()` 之前（让 `syncSidebarUi` 能同步顶栏按钮 aria）；`bindSidebarDrawer()`、`trackSidebarMode()` 在其后。`resize` 监听由「只同步 aria」改为：

```js
window.addEventListener('resize', function () {
  if (!TRIP.sidebarState) { return; }
  if (sidebarDrawerOpen && !TRIP.sidebarState.isOverlay()) { closeSidebarDrawer(); }
  else { syncSidebarUi(); }
  trackSidebarMode();   /* 放最后：本轮全部 class 变化都落在「无过渡」上 */
});
```

开关状态 `sidebarDrawerOpen` 只在内存里，**不写 localStorage**（持久化仍只由 Task 1 的 `trip.sidebar.collapsed` 负责）。

### 1.2 `前端/web/assets/css/layout.css`

- 删除 ≤640px 的旧横向导航条规则，替换为 overlay：`.app-body{display:block}`、`.app-sidebar` 改 `position:fixed; top:var(--topbar-h); bottom:0; left:0; z-index:var(--sidebar-overlay-z); width:var(--sidebar-drawer-w)(280px); max-width:var(--sidebar-drawer-max)(86vw); height:calc(100vh - var(--topbar-h)); flex:none; transform:translateX(-100%); visibility:hidden`，打开态 `translateX(0) + visible + transition-delay:0s`。
- `html.is-sidebar-drawer-open body { overflow: hidden; }`（打开期间锁滚动）。
- `.app-main` 在 overlay 下 `width:100%; flex:none`，过渡只留 opacity/transform —— **不参与宽度过渡**。
- 新增 `.app-sidebar-backdrop`（`fixed; top:var(--topbar-h); right/bottom/left:0; z-index:calc(var(--sidebar-overlay-z) - 1)` = 69；`--overlay` 底色；opacity/visibility 过渡）及打开态。
- 新增 `html.is-sidebar-mode-switch …{ transition:none !important }`（覆盖侧栏、主区、遮罩、导航项、触发器、徽标与文字节点）。
- ≤640px 顶栏/页头规则（`__meta`/`__status` 隐藏、`__source` 间距、标题字号、`page__head` 竖排等）原样保留。
- 未使用 `inset` / `gap` / `:focus-visible`。

### 1.3 `前端/web/assets/css/components.css`

- **删除** Task 2 临时加的 `@media (max-width:640px){ .app-sidebar__toggle{display:none} }` —— overlay 下侧栏底部按钮要显示「关闭导航」（规格 6.2）。
- 新增 `.app-topbar__sidebar-toggle{display:none; margin-right:var(--sp-2); flex:0 0 auto}` 与 `@media (max-width:640px){ .app-topbar__sidebar-toggle{display:inline-flex} }`。**必须放在 `.icon-btn`（第 74 行）之后** —— 两者同为单类选择器，靠源码顺序决定 `display`，写在 layout.css 会被 components.css 的 `.icon-btn{display:inline-flex}` 覆盖。
- 修掉一个与 overlay 直接冲突的既有 reduced-motion 规则：原 `prefers-reduced-motion` 块对 `.app-sidebar` 写了 `transform:none !important`，会把 overlay 的 `translateX(-100%)` 抹掉导致侧栏永远停在屏幕内。现把 `.app-sidebar` 拆出来只保留 `transition`/`transition-delay`，`transform:none !important` 只留给文字节点。

### 1.4 `前端/tools/verify-ui.js`

- `CLICKABLE`：≤640px 改为检查 `#topbar-sidebar-toggle`（`.nav-item` 在 overlay 关闭时必然离屏）。
- 两处 390 的 `GEO` 断言（视口循环内的 `else` 分支、1920 段里的 `np`）改为「侧栏仍有尺寸 + 整页无横向溢出 + 侧栏离屏（`sidebarLeft < 0`）+ 主内容 100% 宽」；`11 个 .nav-item` 的 DOM 断言保留。
- 新增 `=== 窄屏 overlay 抽屉 ===` 段（15 项）。

---

## 2. RED / GREEN 命令与关键输出

### RED（只改测试，未改实现）

```
cd 前端 && node tools/verify-ui.js
```

```
  ✘ 390 overlay 关闭时侧栏离屏且整页无横向溢出  —— 可见=true 溢出=0 sidebar.left=0 main.w=390 文档=390
  ✘ 390x844 overlay 关闭时侧栏离屏且不挤压主内容  —— 可见=true 溢出=0 sidebar.left=0 main.left=0 main.w=390 文档=390
=== 窄屏 overlay 抽屉 ===
  ✘ 390 侧栏默认离屏且主内容不被挤压  —— {"trigger":false,"backdrop":false,"left":0,"visibility":"visible","mainW":390}
  ✘ 验证过程未中断  —— 点不到元素：#topbar-sidebar-toggle
通过 131 项，失败 4 项
```

（新增段在第一条断言后因 `#topbar-sidebar-toggle` 不存在而中断，其余新断言尚未执行。）

### GREEN

```
cd 前端 && node tools/verify-ui.js
```

```
=== 窄屏 overlay 抽屉 ===
  ✔ 390 侧栏默认离屏且主内容不被挤压  —— {"trigger":true,"backdrop":true,"left":-280,"visibility":"hidden","mainW":390}
  ✔ 390 打开 overlay 后导航可见且不挤压主内容  —— {"left":0,"width":280,"visibility":"visible","expanded":"true","scrollLock":true}
  ✔ Escape 关闭 overlay
  ✔ 遮罩位于顶栏下方、打开时锁定页面滚动且按钮语义正确  —— {"backdropVisibility":"visible","backdropOpacity":1,"backdropTop":56,"navTop":56,"navBottom":844,"bodyOverflow":"hidden","triggerLabel":"关闭导航","controls":"app-nav","closeLabel":"关闭导航","closeDisplay":"flex"}
  ✔ 点击遮罩关闭 overlay
  ✔ 侧栏底部关闭按钮可关闭 overlay
  ✔ 打开 overlay 后焦点进入导航  —— {"open":true,"inNav":true,"key":"index"}
  ✔ overlay 打开期间 Tab 焦点被限制在导航内  —— {"forward":{"first":true,"last":false},"backward":{"first":false,"last":true}}
  ✔ 关闭 overlay 后焦点归还顶栏菜单按钮  —— {"open":false,"isTrigger":true}
  ✔ 存在弹窗时 Escape 让位给弹窗且 overlay 保持打开  —— {"drawer":true,"modal":0}
  ✔ 存在右侧详情抽屉时 Escape 让位且 overlay 保持打开  —— {"drawer":true,"detail":false}
  ✔ overlay 开关不持久化：新开页面默认关闭  —— {"drawer":false,"cls":false,"keys":""}
  ✔ 切回 rail 时自动关闭 overlay 且不播放宽度动画  —— {"samples":[280×10, 68×39],"drawer":false,"overlay":false,"collapsed":true,"triggerDisplay":"none"}
  ✔ rail 下顶栏侧栏按钮隐藏且 aria-expanded=false  —— {"exists":true,"display":"none","expanded":"false"}
  ✔ reduced-motion 下 overlay 仍可离屏与打开  —— {"closed":{"left":-280,"visibility":"hidden"},"open":{"left":0,"visibility":"visible","drawer":true}}

通过 148 项，失败 0 项
```

### 变异验证（证明「不播放宽度动画」断言有效）

临时注释掉 `trackSidebarMode()` 里的 `suppressSidebarTransition()` 调用后重跑：

```
  ✘ 切回 rail 时自动关闭 overlay 且不播放宽度动画  —— {"samples":[280,…,216,216,…,185,155,131,113,…,68],"drawer":false,…}
通过 147 项，失败 1 项
```

断言确实能抓住回归；随后已恢复原实现。

### 稳定性复跑（发现并修掉一处偶发失败）

首版断言只允许采样值落在 `{280, 68}`，复跑 5 次中有 1 次失败：

```
  ✘ 切回 rail 时自动关闭 overlay 且不播放宽度动画  —— {"samples":[280×10, 216, 68×39], …}
```

原因：视口变化与 `resize` 事件派发之间可能有一帧「新断点 + 旧 class」，此时侧栏是 rail 的默认展开宽 216px（`sidebarState` 的 `defaultCollapsed()` 要等 `resize` 里的 `apply()` 才落定）。测试里的 16ms 采样器会强制同步布局，把这一帧读出来 —— 它是 Task 1 的默认值语义，**不是过渡中间值**，真实渲染不会画出来（`resize` 在同一帧的 update-the-rendering 内先于绘制）。

处理：允许值集合放宽为 `{280, 216, 68}`，并在测试里写明原因。放宽后仍能抓住回归（变异复测依然失败，见上）。修完后连续 5 次运行全部 `通过 148 项，失败 0 项`。

### 其余基线（未回归）

```
cd 前端
node tools/check-compat.js       → 通过 12 项，失败 0 项
node tools/verify-web.js         → 通过 218 项，失败 0 项
node tools/smoke-api.js          → 通过 263 项，失败 0 项
node tools/check-mock.js         → D.4 自检 22 项全部通过
node tools/check-control-plane.js→ 通过 90 项，失败 0 项
```

---

## 3. 改动文件

| 文件 | 说明 |
|---|---|
| `前端/web/js/pages/shared.js` | overlay 开关、顶栏入口/遮罩注入、Escape、焦点陷阱与归还、模式切换过渡抑制 |
| `前端/web/assets/css/layout.css` | ≤640px 横向导航条 → overlay 抽屉；遮罩；`is-sidebar-mode-switch` 抑制规则 |
| `前端/web/assets/css/components.css` | 顶栏入口显示规则；移除 ≤640px 隐藏侧栏按钮的临时规则；修正 reduced-motion 对 `.app-sidebar` 的 `transform:none` 冲突 |
| `前端/tools/verify-ui.js` | 更新两处 390 断言 + `CLICKABLE` 入口；新增 15 项 overlay 断言 |

未改动：七个 HTML、`sidebarState.js`（Task 1）、`tokens.css`、菜单顺序/分组/href、顶栏状态、业务字段、接口、部署包。未新增依赖、未新增暗色主题。

---

## 4. 自审

- **硬约束逐条**
  - 严格 TDD：先改 `verify-ui.js` 跑出 4 项失败，再动实现。✅
  - overlay 固定在顶栏下方左侧、`280px / max 86vw`：实测 `left=0, width=280, navTop=56`。✅
  - 主内容 100% 宽不挤压：关闭态 `mainW=390`，`.app-main` 在 overlay 下 `width:100%; flex:none` 且无宽度过渡。✅
  - 顶栏左侧 sidebar 图标按钮 / 遮罩 / Escape / 侧栏关闭按钮：四种关闭与打开路径均有断言。✅
  - 焦点限制与归还：打开时焦点进导航，Tab/Shift+Tab 环绕，关闭后回到顶栏按钮。✅
  - modal / 右侧详情 drawer 时 Escape 让位：两项均有断言（drawer 保持打开，弹窗/详情抽屉自己处理 Escape）。✅
  - 模式切换关闭 overlay 且不播放宽度动画：resize 分支关闭 drawer；`is-sidebar-mode-switch` + 强制回流抑制；采样只有 280 与 68，无中间值（并经变异验证）。✅
  - 不持久化 drawer 开关：新开页面 `drawerOpen=false`、`localStorage` 无相关键。✅
  - 生产 JS ES5 / CSS 禁 `gap`、`inset`、`:focus-visible`：`check-compat` 12/12。✅
  - `bindOnce` key `sidebar-toggle` 未重复绑定：只扩展了原回调。✅
  - 未派发子代理、未 commit。✅

- **主动修复的两处隐患**
  1. `.app-topbar__sidebar-toggle` 的 `display:none` 若写在 layout.css，会被后加载的 components.css `.icon-btn{display:inline-flex}` 同特异性覆盖 → 按钮在 rail 下也常驻。改为写在 components.css 中 `.icon-btn` 之后，并加了「rail 下 display:none」的断言。
  2. 既有 reduced-motion 规则对 `.app-sidebar` 写 `transform:none !important`，会直接摧毁 overlay 的离屏定位。已把 `.app-sidebar` 拆出 `transform` 部分，并新增 reduced-motion 断言锁死。

- **与简报的偏差（有意）**
  - 简报 Step 5 把全部 overlay CSS 放在同一处；实现把 `.app-topbar__sidebar-toggle` 的 `display` 规则移到 components.css（原因见上，属简报未覆盖的层叠陷阱）。
  - 简报未提「模式切换不播放宽度动画」的具体做法；实现新增 `is-sidebar-mode-switch` class + 强制同步回流，并补了对应测试。
  - `closeSidebarDrawer()` 增加 `wasOpen` 保护，避免在抽屉未开时误弹全局共享的焦点栈（`TRIP.dom` 的 `focusStack` 被弹窗/详情抽屉共用）。

- **未做的（有意）**
  - 未在点击导航项后自动收起 overlay：规格 6.2 与简报都只列了遮罩 / Escape / 关闭按钮三种关闭方式，不擅自加行为。
  - 未截 overlay 打开/关闭截图：Task 5 统一产出视觉证据。

---

## 5. 风险 / 关注点

1. **焦点陷阱的作用域**：Tab 环绕只在焦点已位于导航内时生效。实现通过打开时 `focusIntoSidebar()` 保证焦点先进入导航；若外部脚本在 drawer 打开期间把焦点移到 `#app-nav` 之外（例如弹窗），陷阱不会强行拉回 —— 这是有意的，避免与模态层抢焦点。
2. **点击导航项不自动收起 drawer**：同页 hash 切换（如 `events.html#recognition`）后 drawer 保持打开。规格未要求，未实现；若验收希望「选中即收起」，需追加一条 nav 点击关抽屉的规则并补测试。
3. **模式切换抑制依赖同步回流**：`suppressSidebarTransition()` 用 `void html.offsetWidth` 让新断点终态在无过渡下落定。已用变异测试确认有效，但若未来有脚本在同一 resize 任务之后再次改写侧栏 class，可能重新触发过渡。
4. **`--sidebar-overlay-z`(70) 与现有层级**：顶栏 40 < 遮罩 69 < 侧栏 70 < 详情抽屉遮罩 89 < 抽屉 90 < 弹窗 100 < toast 120，overlay 不会盖住模态层。
5. **≤640px 不再有横向导航条**：任何仍假设「窄屏顶部有一条可横向滚动的导航」的外部脚本或截图基线需要更新；本次已同步修正 `verify-ui.js` 中受影响的两处断言，`verify-web` / `smoke-api` / `check-mock` / `check-control-plane` 全部无回归。
6. **Task 5 截图**：`UI-严格-窄屏导航-390x844` 现在拍到的是 overlay 关闭态（侧栏离屏），命名与画面语义已不一致，建议 Task 5 一并改名或补拍打开态。
7. **`verify-ui.js` 新增段有一个 216px 采样值属于预期**（见 2. 稳定性复跑）：若 Task 5 复跑时看到该值，不要误判为宽度动画回归。

---

# Fix Round 1（2026-12-10）

无 git，未做任何 commit。基线：`通过 148 项，失败 0 项`（修复前实测）。

## 6. 本轮修复

### 6.1 硬焦点范围（`前端/web/js/pages/shared.js`）

删除「只处理首尾」的软陷阱（`D.trapFocus(#app-nav, ev)`），改为 `trapDrawerFocus(ev)`：

| 新增 | 作用 |
|---|---|
| `DRAWER_FOCUSABLE` | 范围候选选择器：`a[href],button/input/select/textarea:not([disabled]),[tabindex]:not([tabindex="-1"])`。 |
| `drawerFocusable(node)` | 过滤 `disabled` / `aria-hidden="true"` / 无 client rect / `display:none` / `visibility:hidden`。用 `getClientRects()` 而非 `offsetParent`（固定定位子树里 `offsetParent` 判定不稳）。 |
| `drawerScope()` | 范围 = `#topbar-sidebar-toggle` + `#app-nav` 内全部可聚焦项，**按 DOM 顺序**（顶栏触发器在前，导航在后）。 |
| `focusNode(node)` | 聚焦并回读 `document.activeElement` 确认成功。 |
| `trapDrawerFocus(ev)` | **每次 Tab 都自己接管**：焦点不在范围内 → `preventDefault()` 并拉到范围首项；焦点在范围内 → 按 `shiftKey` 取前/后一项，越界即循环，**一律 `preventDefault()`**，不依赖浏览器默认顺序。 |

`keydown` 分支顺序调整为：drawer 未开 → 返回；存在 `.modal` 或 `#trip-drawer.is-open` → **Tab 与 Escape 一并让位**（原先只让 Escape，Tab 仍会与模态层抢焦点）；Tab → 硬范围；Escape → 关闭。

### 6.2 hash 重绘后焦点放回导航

`renderNav()` 在重绘前记下当前焦点项的 `data-nav-key`（`keepKey`），`host.innerHTML` 覆盖后若 `drawerOpen` 仍为真则立刻 `focusIntoSidebar(keepKey)`。`focusIntoSidebar(key)` 优先回到同名导航项，找不到才退回 `D.focusFirst(nav)` / 首个 `a[href],button`。函数声明提升，`renderNav` 定义在 `focusIntoSidebar` 之前不影响调用。

### 6.3 背景无障碍与交互隔离

新增 `isolatedNodes` + `isolateNode()` / `isolateBackground()` / `releaseBackground()`：

- 打开时对 `.app-main`、全部 `.skip-link`、`.app-topbar` 中**除 `#topbar-sidebar-toggle` 以外的全部直接子节点**设置 `aria-hidden="true"`；`('inert' in node)` 为真时同时置 `inert = true`。
- 每个节点先记录原值（`__tripSidebarPrev = { ariaHidden, inert }`）与已隔离标记，关闭时**按记录逐个还原**（原来没有 `aria-hidden` 就 `removeAttribute`，原来有就写回原值；`inert` 写回原布尔值），不留残留。
- `closeSidebarDrawer()` 无条件 `releaseBackground()`（幂等），resize 切回 rail 时同样释放。

`前端/web/assets/css/layout.css` 补两条指针隔离（遮罩 `top: var(--topbar-h)` 盖不到顶栏）：

```css
html.is-sidebar-drawer-open .app-topbar > *:not(.app-topbar__sidebar-toggle) { pointer-events: none; }
html.is-sidebar-drawer-open .app-topbar__sidebar-toggle { pointer-events: auto; }
```

### 6.4 overlay 高度改用 top + bottom

`layout.css` ≤640px 的 `.app-sidebar`：`height: calc(100vh - var(--topbar-h))` → `height: auto`（高度由 `top: var(--topbar-h)` + `bottom: 0` 决定）。

**同时必须复位 `align-self`**：基础规则的 `align-self: flex-start` 会让「`height:auto` + `top`/`bottom`」的绝对定位盒子按内容收缩。实测去掉它之前抽屉高度只有 `575px`（`navBottom=631`），补上 `align-self: auto` 后恢复 `788px`（`navBottom=844`）。这条是移除 `calc(100vh …)` 后才会暴露的层叠陷阱，已在 CSS 注释里写明。

### 6.5 顶栏菜单触发器补 `title`

`ensureSidebarControls()` 初始 `title="打开导航"`；`syncSidebarUi()` 与 `aria-label` 同源改写（打开时 `关闭导航`，关闭时 `打开导航`）。

## 7. 本轮命令与输出

### GREEN

```
cd 前端 && node tools/verify-ui.js
```

```
=== 窄屏 overlay 抽屉 ===
  ✔ 390 侧栏默认离屏且主内容不被挤压  —— {"trigger":true,"backdrop":true,"left":-280,"visibility":"hidden","mainW":390}
  ✔ 390 打开 overlay 后导航可见且不挤压主内容  —— {"left":0,"width":280,"visibility":"visible","expanded":"true","scrollLock":true}
  ✔ 390 下 overlay 宽度精确为 280px  —— {"left":0,"width":280,"visibility":"visible","expanded":"true","scrollLock":true}
  ✔ Escape 关闭 overlay
  ✔ 遮罩位于顶栏下方、打开时锁定页面滚动且按钮语义正确  —— {…"navBottom":844,"navHeight":788,"triggerTitle":"关闭导航"…}
  ✔ 顶栏菜单触发器带 title 且与 aria-label 同源  —— {…"triggerLabel":"关闭导航","triggerTitle":"关闭导航"…}
  ✔ overlay 高度由 top+bottom 决定并贴到视口底部（关闭按钮不被 100vh 裁掉）  —— {"navTop":56,"navBottom":844,"navHeight":788…}
  ✔ overlay 打开时背景被 aria-hidden + inert 隔离且菜单触发器保持可交互  —— {"count":8,"bad":[],"triggerHidden":null,"triggerInert":false}
  ✔ overlay 打开时顶栏刷新不可点击  —— {"pos":{"x":364,"y":28,"pe":"none","w":28},"result":{"clicks":0,"open":true}}
  ✔ 真实鼠标点击遮罩可见区域（x > 侧栏宽度）关闭 overlay  —— {"sidebarW":280,"x":335,"y":422}
  ✔ 关闭 overlay 后背景 aria-hidden / inert 完整恢复且顶栏刷新恢复可点  —— {"iso":{"bad":[],"refreshPe":"auto"},"clicks":1}
  ✔ 侧栏底部关闭按钮可关闭 overlay
  ✔ 打开 overlay 后焦点进入导航  —— {"open":true,"inNav":true,"key":"index"}
  ✔ 焦点在范围外时 Tab 被 preventDefault 并拉回范围首项  —— {"wasBody":true,"prevented":true,"isFirst":true}
  ✔ 真实 Tab / Shift+Tab 无法逃出抽屉范围且首尾循环  —— {"len":13,"forward":[1,2,…,12,0,1,2,3],"backward":[2,1,0,12,11,…,1,0]}
  ✔ 关闭 overlay 后焦点归还顶栏菜单按钮  —— {"open":false,"isTrigger":true,"title":"打开导航"}
  ✔ 关闭后顶栏菜单触发器 title 回到「打开导航」  —— {"open":false,"isTrigger":true,"title":"打开导航"}
  ✔ 存在弹窗时 Escape 让位给弹窗且 overlay 保持打开  —— {"drawer":true,"modal":0}
  ✔ 存在右侧详情抽屉时 Escape 让位且 overlay 保持打开  —— {"drawer":true,"detail":false}
  ✔ overlay 开关不持久化：新开页面默认关闭  —— {"drawer":false,"cls":false,"keys":""}
  ✔ 切回 rail 时自动关闭 overlay 且不播放宽度动画  —— {"samples":[280×10, 68×39],"drawer":false,"overlay":false,"collapsed":true,"triggerDisplay":"none"}
  ✔ rail 下顶栏侧栏按钮隐藏且 aria-expanded=false  —— {"exists":true,"display":"none","expanded":"false"}
  ✔ reduced-motion 下 overlay 仍可离屏与打开  —— {"closed":{"left":-280,"visibility":"hidden"},"open":{"left":0,"visibility":"visible","drawer":true}}
  ✔ hash 导航重绘后抽屉仍打开且焦点立刻回到导航  —— {"open":true,"inNav":true,"key":"events","active":true}
  ✔ 重绘后焦点掉出范围时真实 Tab 仍被拉回范围首项  —— {"inScope":true,"idx":0,"len":13,"key":null}

通过 158 项，失败 0 项
```

稳定性：连续复跑 4 次，全部 `通过 158 项，失败 0 项`。

```
cd 前端 && node tools/check-compat.js
```

```
通过 12 项，失败 0 项
```

其余基线（未回归）：

```
node tools/verify-web.js          → 通过 218 项，失败 0 项
node tools/smoke-api.js           → 通过 263 项，失败 0 项
node tools/check-mock.js          → D.4 自检 22 项全部通过
node tools/check-control-plane.js → 通过 90 项，失败 0 项
```

### 变异验证（证明本轮新断言有效）

**变异 A**：把 `trapDrawerFocus(ev)` 换回软陷阱 `D.trapFocus(#app-nav, ev)`。

```
  ✘ 焦点在范围外时 Tab 被 preventDefault 并拉回范围首项  —— {"wasBody":true,"prevented":false,"isFirst":false}
  ✘ 真实 Tab / Shift+Tab 无法逃出抽屉范围且首尾循环  —— {"len":13,"forward":[2,…,12,1,2,…,5],"backward":[4,3,2,1,12,…,1]}
  ✘ 重绘后焦点掉出范围时真实 Tab 仍被拉回范围首项  —— {"inScope":true,"idx":9,"len":13,"key":"cameras"}
通过 155 项，失败 3 项
```

**变异 B**：删掉 `releaseBackground()`、`renderNav` 的焦点放回、以及两条 `pointer-events` CSS。

```
  ✘ overlay 打开时顶栏刷新不可点击  —— {"pos":{…"pe":"auto"…},"result":{"clicks":0,"open":true}}
  ✘ 关闭 overlay 后背景 aria-hidden / inert 完整恢复且顶栏刷新恢复可点  —— {"iso":{"bad":["skip-link","app-topbar__brand","app-topbar__spacer","topbar-health","topbar-meta","topbar-source","topbar-refresh","main"],"refreshPe":"auto"},"clicks":0}
  ✘ hash 导航重绘后抽屉仍打开且焦点立刻回到导航  —— {"open":true,"inNav":false,"key":null,"active":true}
通过 155 项，失败 3 项
```

两组变异后均已恢复原实现并复跑 `通过 158 项，失败 0 项`。

## 8. 本轮改动文件

| 文件 | 说明 |
|---|---|
| `前端/web/js/pages/shared.js` | 硬焦点范围（`drawerScope` / `trapDrawerFocus` / `focusNode`）；背景 `aria-hidden` + `inert` 隔离与还原；`renderNav` 重绘后焦点放回；Tab 与 Escape 一并向模态层让位；顶栏触发器 `title` |
| `前端/web/assets/css/layout.css` | overlay 高度改 `top + bottom`（`height:auto` + `align-self:auto`）；新增两条顶栏 `pointer-events` 隔离规则 |
| `前端/tools/verify-ui.js` | 遮罩改为真实鼠标点击可见区域；硬焦点范围 3 项断言；背景隔离 / 还原 2 项；顶栏刷新打开时不可点 + 关闭后可点；390 overlay 宽度精确 280；高度贴底；触发器 `title` 开关两态；hash 重绘后焦点回导航 |

未改动：七个 HTML、`sidebarState.js`、`dom.js`、`ui.js`、`tokens.css`、`components.css`、rail 布局与动效、菜单顺序/分组/href、顶栏状态、业务字段、接口、部署包。未新增依赖、未新增暗色主题。

## 9. 本轮自审

- **硬约束逐条**
  - 硬焦点范围：`#app-nav` + `#topbar-sidebar-toggle`，范围外 Tab 一律 `preventDefault` 并拉回首项，范围内首尾循环；已删除软陷阱调用。实测 `prevented=true`、16 次正反向真实 Tab 全部留在 13 项范围内并完整绕一圈。✅
  - hash 重绘后焦点回导航：`events.html#analysis` 触发 `renderNav` 后抽屉仍开、焦点立刻回到 `data-nav-key="events"`（并保留原项而非跳首项）。✅
  - 背景隔离：打开时 8 个节点全部 `aria-hidden="true"` + `inert=true`，菜单触发器两属性均未设置；关闭后无残留且顶栏刷新恢复可点（真实鼠标点击计数 0 → 1）。✅
  - 高度：`navTop=56 / navBottom=844 / navHeight=788`，`calc(100vh - …)` 已移除。✅
  - 触发器 `title`：打开态 `关闭导航`、关闭态 `打开导航`，与 `aria-label` 同源。✅
  - 测试：遮罩用 `Input.dispatchMouseEvent` 点在 `x=335 > 侧栏宽 280`；Tab 用真实 `Input.dispatchKeyEvent`（已确认 CDP 的 Tab 默认会移动焦点——探测得 `topbar-sidebar-toggle → topbar-refresh`，因此「不逃逸」断言有区分度）；重绘后掉出范围再按真实 Tab 仍被拉回首项。✅
  - 生产 JS ES5 / CSS 禁 `gap`、`inset`、`:focus-visible`：`check-compat` 12/12。✅
  - 未改 rail、菜单、顶栏状态、业务、接口、部署包；未派发子代理；无 git 未 commit。✅

- **主动发现并修掉的隐患**
  1. 移除 `height: calc(100vh - var(--topbar-h))` 后抽屉高度塌成内容高 `575px`（`align-self: flex-start` 抑制了绝对定位的 top/bottom 拉伸）。已补 `align-self: auto` 并新增「贴到视口底」断言锁死。
  2. 原实现只在焦点已位于导航内时才限制 Tab；焦点被 `renderNav` 重绘摘掉后落回 `body`，Tab 不会拉回。已由硬范围 + 重绘后立即放回双保险覆盖。
  3. 原实现弹窗打开时只让位 Escape、Tab 仍抢焦点；已改为 Tab 与 Escape 一并让位，避免与模态层冲突。
  4. `inert` 在不支持的浏览器上不生效，因此额外加了 CSS `pointer-events` 隔离，断言同时校验 `pe === 'none'` 与点击计数。

- **与简报的偏差（有意）**
  - 范围首项取 DOM 顺序首项（顶栏触发器），即从导航末项 Tab 会先到触发器再到导航首项；这是真实 Tab 顺序，改动最小且与「范围内首尾循环」一致。
  - `renderNav` 重绘后优先回到原 `data-nav-key` 项而非导航首项，避免键盘操作时焦点跳位。
  - 新增 hash 重绘测试放在 overlay 段末尾（会新开 target），避免影响后续对同一页面的真实按键。

- **未做的（有意）**
  - 未在点击导航项后自动收起 overlay（规格 6.2 只列了遮罩 / Escape / 关闭按钮三种关闭方式）。
  - 未截 overlay 打开/关闭截图：Task 5 统一产出视觉证据。

## 10. 本轮关注点

1. **范围顺序**：范围首项是顶栏触发器（DOM 顺序在前），不是导航首项。若验收期望「导航末项 Tab 直接回到导航首项」，需把 `drawerScope()` 的拼接顺序改成导航在前，并同步改 `verify-ui.js` 里的 `SCOPE_POS`。
2. **直接调用 `TRIP.sidebarState.openDrawer()` 不走隔离**：`isolateBackground()` 只挂在 `openSidebarDrawer()` 上。外部脚本若绕过顶栏触发器直接调状态模块，背景不会被隔离（但硬焦点范围仍生效，因为 keydown 只看 `get().drawerOpen`）。目前项目内无此调用。
3. **`inert` 依赖**：`inert` 需 Chromium 102+。低版本只有 `aria-hidden` + CSS `pointer-events`，键盘 Tab 仍会被硬范围拦住，不会逃逸。
4. **`align-self: auto` 是 overlay 专属**：只写在 `@media (max-width: 640px)` 的 `.app-sidebar` 内，rail 布局与动效未受影响（rail 段断言全绿）。
5. **Task 5 截图**：`UI-严格-窄屏导航-390x844` 仍是 overlay 关闭态，命名与画面语义不一致，建议一并改名或补拍打开态。
6. **`verify-ui.js` 的 216px 采样值属于预期**（见第 2 节稳定性复跑），不是宽度动画回归。

