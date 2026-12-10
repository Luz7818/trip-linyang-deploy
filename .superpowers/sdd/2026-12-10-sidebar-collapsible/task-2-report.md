# Task 2 报告：Rail 布局、触发器与徽标

- 计划：`docs/superpowers/plans/2026-12-10-sidebar-collapsible.md`
- 简报：`.superpowers/sdd/2026-12-10-sidebar-collapsible/task-2-brief.md`
- 基线快照：`.superpowers/sdd/2026-12-10-sidebar-collapsible/task-2-baseline/`（5 个文件，改动前已逐一比对为 `SAME`）
- 工作目录：`D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署`（非 git 仓库，未创建任何 commit）
- 状态：完成（RED → GREEN；首轮 `verify-ui` 116/116，`check-compat` 12/12）
- **Fix Round 1（2026-12-10）**：完成（RED → GREEN；`verify-ui` **125/125**，`check-compat` **12/12**）—— 详见文末「Fix Round 1」章节

---

## 1. 实现内容

### 1.1 `前端/web/assets/css/tokens.css`（114 → 121 行）

在「尺寸」区新增 6 个侧栏 token，**保留** `--sidebar-w: 216px` 供旧规则兼容：

```css
--sidebar-w-expanded: 216px;
--sidebar-w-collapsed: 68px;
--sidebar-drawer-w: 280px;
--sidebar-drawer-max: 86vw;
--sidebar-overlay-z: 70;
--sidebar-badge-size: 18px;
```

未新增任何颜色 token；本任务所有颜色一律引用既有 token（`--danger` / `--text-on-accent` / `--text-secondary`）。

### 1.2 `前端/web/js/pages/shared.js`（788 → 856 行，纯 ES5）

- 新增 `NAV_GROUPS`（`main` = 主流程 / `resource` = 资源），**保留** `NAV` / `NAV_MAIN` / `NAV_SUB` / `activeKeyOf` / `setNavCount` 全部原有导出与语义。
- `navGroupHtml(group, activeKey)` 按简报 Step 4 改写：分组带 `data-nav-group`，菜单项带 `aria-label` / `title` / `data-nav-key`，文字 span 带 `style="--nav-index:N"`，徽标 key 兼容 `badge || count`，并支持未来 `disabled` 项（渲染为 `span role="link" aria-disabled="true"`）。
- 新增 `sidebarToggleHtml()`，`renderNav()` 输出两个分组后追加
  `<button type="button" class="app-sidebar__toggle" data-sidebar-toggle aria-controls="app-nav" aria-expanded="true">`（图标 `sidebar` 已存在于 `ui.js` 的 `ICONS`，无需新增）。
- 新增 `syncSidebarUi()`（简报 Step 5），在 `renderNav()` 末尾调用，保证 hash 重绘后 aria 仍然与 `html` class 同源。
- `setNavCount()` 同步菜单项 `aria-label`（见 §5 偏差 3）。
- 新增 `bindSidebarToggle()`：`bindOnce(#app-nav, 'sidebar-toggle', 'click', '[data-sidebar-toggle]', …)`，点击调用 `TRIP.sidebarState.toggleCollapsed()` + `syncSidebarUi()`；overlay 模式下直接返回（本任务不实现 overlay）。
- `boot()` 内新增 `bindSidebarToggle()` 与一个 `resize` 监听（只调 `syncSidebarUi()`，保证断点变化后触发器 aria 实时同步）。
- `TRIP.page` 追加导出 `NAV_GROUPS` / `renderNav` / `syncSidebarUi`（纯新增，未删除或改名任何既有导出）。

### 1.3 `前端/web/assets/css/layout.css`（241 → 256 行）

- `.app-sidebar` 改用 `--sidebar-w-expanded`；`.app-main` 由 `flex: 1 1 auto` 改为
  `flex: 0 0 calc(100% - var(--sidebar-w-expanded)); width: calc(100% - var(--sidebar-w-expanded)); min-width: 0;`，
  **保留** 原有 `opacity / transform` 过渡（既有断言依赖）。
- 新增收起态规则：`html.is-sidebar-collapsed .app-sidebar / .app-main` 同步切到 68px 宽度。
- 按裁定拆分原 `@media (max-width: 1000px)`：
  - `≤1000px` 只保留 `.app-topbar__sub { display:none }`、`.page { padding: var(--sp-4) }` 与 grid 单列规则（**641–1000px 现在是 flex rail**）；
  - 横向导航条（`.app-body{display:block}` / `.app-sidebar` 静态横向 / 隐藏 group label 与 foot / `.nav-item` 32px）整体搬入 `≤640px`，并新增 `.app-main { flex: none; width: 100%; }`（见 §5 偏差 6）。

### 1.4 `前端/web/assets/css/components.css`（1213 → 1262 行）

按简报 Step 7 增加 `.app-sidebar__toggle` / `.app-sidebar__toggle-text` / 收起态图标居中 / 文字与分组标题隐藏 / 红色徽标规则，并追加两条：

- `html.is-sidebar-collapsed .nav-item .nav-item__count { color: var(--text-on-accent); }`（优先级修正，见 §5 偏差 4）；
- `@media (max-width: 640px) { .app-sidebar__toggle { display: none; } }`（裁定要求；放在 components.css 是因为基础 `display:flex` 规则在同文件、且 components.css 晚于 layout.css 加载）。

### 1.5 `前端/tools/verify-ui.js`（1022 → 1050 行，0 删除）

在「侧栏状态与持久化」之后新增 `section('Rail 布局、触发器与徽标')`，断言代码与简报 Step 1 **逐字一致**；section 末尾追加一次 `trip.sidebar.collapsed` 清理（触发器点击会写入偏好，避免污染后续任务）。

---

## 2. RED / GREEN 命令与关键输出

### 2.1 RED（先写失败测试，未实现）

命令：

```bash
cd 前端 && node tools/verify-ui.js
```

关键输出（退出码 1）：

```
=== Rail 布局、触发器与徽标 ===
  ✘ 验证过程未中断  —— eval 失败：TypeError: Cannot read properties of null (reading 'getAttribute')
    at <anonymous>:1:434
    at <anonymous>:1:469

通过 114 项，失败 1 项
```

说明：简报给定的 `railBefore` 表达式在 `[data-sidebar-toggle]` 不存在时会在 `querySelector(...).getAttribute(...)` 抛错，
因此 RED 表现为「section 抛错 → 外层 catch 记为失败并中止后续断言」，而非两条断言各自打叉。
原有 114 项（Task 1 全部断言 + 既有 101 项）保持通过，无回归。

### 2.2 GREEN（实现后）

命令：

```bash
cd 前端 && node tools/verify-ui.js
```

关键输出（退出码 0）：

```
=== Rail 布局、触发器与徽标 ===
  ✔ 展开态保留 216px 导航、完整主区和事件数字  —— {"sidebarW":216,"mainW":1224,"count":"5","countHidden":false,"toggle":true,"expanded":"true"}
  ✔ 收起态为 68px rail，图标与红色数字仍可见  —— {"sidebarW":68,"mainW":1372,"count":"5","countVisible":true,"label":"事件中心，5 项待处置","expanded":"false","textWhiteSpace":"nowrap"}

通过 116 项，失败 0 项
```

计数：原有 114 项 + 本任务新增 2 项 = 116 项，全部通过；`1000x800` / `768x900` / `390x844` 三个视口段落全部保持通过（rail 化后无横向溢出、无文字换行、768 仍为双列等宽）。

### 2.3 兼容性检查

命令：

```bash
cd 前端 && node tools/check-compat.js
```

退出码 0，`通过 12 项，失败 0 项`（含「JS 未使用 Chromium 80 禁用语法」「CSS 未使用禁用特性（inset / gap / aspect-ratio / :focus-visible）」「七个页面均同步引入 js/core/sidebarState.js 且无 defer/async」）。

辅助：`node --check web/js/pages/shared.js && node --check tools/verify-ui.js` → `SYNTAX OK`。

---

## 3. 修改文件

| 类型 | 文件（相对 `部署/`） | 变更 |
|---|---|---|
| 修改 | `前端/web/assets/css/tokens.css` | 114 → 121 行；尺寸区 +6 个侧栏 token，保留 `--sidebar-w` |
| 修改 | `前端/web/assets/css/layout.css` | 241 → 256 行；rail 宽度 + 收起态宽度 + `@media (max-width:1000px)` 拆分 |
| 修改 | `前端/web/assets/css/components.css` | 1213 → 1262 行；触发器 / 收起态图标 / 徽标 / ≤640 隐藏触发器 |
| 修改 | `前端/web/js/pages/shared.js` | 788 → 856 行；`NAV_GROUPS`、`navGroupHtml(group,…)`、触发器、`syncSidebarUi`、`setNavCount` aria、点击绑定、导出 |
| 修改 | `前端/tools/verify-ui.js` | 1022 → 1050 行（+28，**0 删除**）；尾部新增「Rail 布局、触发器与徽标」section |

未新增任何文件到仓库；未触碰 7 个 HTML、`sidebarState.js`、业务 JS/CSS、接口、`前端/server`、`01-视频网电脑-部署包`、`02-香橙派-部署包`；未新增依赖；未派发子代理；无 git、未 commit。

---

## 4. 自审

1. **与基线逐文件比对**：`diff -u` 五个文件全部为纯增量/局部替换，`verify-ui.js` 删除行数为 0；改动前 5 个文件与 `task-2-baseline/` 全部 `SAME`（改动期间无并发写入）。
2. **ES5 合规**：`node --check` 通过；`check-compat` 语法基线通过；新增代码只用 `var` / `function` / 普通 `for`，无 `=>` / `?.` / `??` / `async` / `import` / `export` / `.flat(`。
3. **CSS 合规**：无 `gap` / `inset` / `aspect-ratio` / `:focus-visible`（`check-compat` 通过）；无新增硬编码颜色。
4. **菜单与顶栏未改**：11 个菜单项顺序、href、key、分组文案与 `data-nav-count` 全部保持；顶栏内容零改动；`verify-web.scenarios.js` 中依赖的 `#app-nav .nav-item === 11`、`#app-nav .app-sidebar__group === 2`、`:nth-child(1)` 分组文案顺序、`.nav-item.is-active` 文案、`[data-nav-count="events"]` 隐藏/文本语义均静态复核未受影响（触发器是第 3 个子元素，不影响 `:nth-child(1)`）。
5. **响应式实测**（临时浏览器 profile，探针脚本放在系统临时目录并已删除，未落盘任何仓库文件）：
   - 390：`toggleDisplay:"none"`、`sidebarPos:"static"`、侧栏与主区均 390px、11 项可达、group label 隐藏、横向溢出 0、`is-sidebar-collapsed` 为 false、`errors:[]` → 旧横向导航完全保留。
   - 1000：侧栏 68px / 主区 932px / `position:sticky` / 触发器文案「展开导航」/ `aria-expanded="false"` / 溢出 0；点击后 216px / 784px / `aria-expanded="true"` / 文案「收起导航」/ `stored:"0"` / 溢出 0，`errors:[]`。
   - 1440 收起态事件中心（`events.html` 选中项）：徽标 18×18、`rgb(255,255,255)` on `rgb(179,38,30)`、完整落在链接内、`aria-label="事件中心，5 项待处置"`、`errors:[]`。
6. **Task 3 RED 未被提前满足**（关键交接项）：实测收起过程采样 43 帧全部为 68px（无中间宽度），`.app-sidebar__label` / `.nav-item__text` 的 `transition-delay` 均为 `0s`，`is-sidebar-transitioning` 不存在 → Task 3 的「收起先保持宽度再缩窄」与「分组标题 80ms / 文字 35ms 错开」两条断言仍会失败；`.app-main` 过渡仍为 `opacity, transform / 0.14s`，既有断言不受影响。
7. **副作用知悉**：`verify-ui.js` 的既有 `shot()` 重写了 `前端/验收截图/` 下 25 个 `UI-严格-*.png`（文件名全部为脚本内固定常量；目录仍为 272 个文件，未新增任何文件名，未产生 `UI-侧栏-*`）。未触发任何部署包同步/清理。
8. **未越界**：未添加顶栏菜单按钮、遮罩、overlay、展开/收起文字动画、active 延迟；未改菜单顺序、顶栏内容、业务、接口、部署包；未引入依赖与暗色主题。

---

## 5. 与简报的偏差（全部为必要修正，逐条说明）

1. **未添加宽度过渡与收起态 `transition-duration/delay`**。简报 Step 6 的 CSS 引用 `--sidebar-expand-dur` / `--sidebar-collapse-dur` / `--sidebar-label-out-dur`，而这些 token 由 **Task 3 Step 4** 定义。Task 2 直接引用会让整条 `transition` 声明「计算值时无效」，从而连带干掉 `.app-main` 现有的 `opacity/transform` 过渡，导致既有断言「侧栏跳页先呈现可感知的主区退出过渡」失败；若改用现有 token 加过渡，又会让 Task 3 的「收起先保持宽度再缩窄」在 RED 阶段就通过，破坏 TDD。因此本任务按裁定只做瞬时宽度切换，动效整体留给 Task 3。
2. **`syncSidebarUi()` 增加 `if (!TRIP.sidebarState) { return; }` 守卫**。`renderNav()` 末尾会调用它，模块缺失时不应让整页 boot 抛错。
3. **`setNavCount()` 的 aria 同步以菜单项 `title` 为基名，且仅在徽标可见时追加「，N 项待处置」**。简报片段硬编码「事件中心」且无条件拼接，隐藏态会得到「事件中心，null 项待处置」这类错误读屏文案；当前实现对可见态输出与简报完全一致的 `事件中心，5 项待处置`，隐藏态回落到纯菜单名。
4. **新增一条优先级修正规则** `html.is-sidebar-collapsed .nav-item .nav-item__count { color: var(--text-on-accent); }`。既有 `.nav-item.is-active .nav-item__count`（0,3,0）会压过简报的 `html.is-sidebar-collapsed .nav-item__count`（0,2,1），导致 events.html 收起态徽标变成深蓝字压红底；已实测修正后为白字红底。
5. **≤640 隐藏触发器的规则放在 `components.css` 而非 `layout.css`**：基础 `display:flex` 规则在 components.css，且 components.css 晚于 layout.css 加载，同优先级下放 layout.css 会被覆盖。
6. **≤640 块新增 `.app-main { flex: none; width: 100%; }`**：本任务把 `.app-main` 改成 `width: calc(100% - 216px)` 后，390 横向导航（`.app-body` 为 block）下主区会被压到 174px；该规则把 ≤640 恢复为整行宽度（实测 390 主区 390px）。
7. **新增触发器点击绑定**（简报 Step 1 的测试要求点击后收起，但 Step 4/5 只给了标记与同步函数）。使用 `bindOnce(..., 'sidebar-toggle', ...)`；**Task 3/4 必须直接改写该 handler 函数体，不能用同一个 key 再次 `bindOnce`**（`bindOnce` 按 key 幂等，重复绑定会被静默忽略）。
8. **测试 section 末尾追加一次偏好清理**（触发器点击会写 `trip.sidebar.collapsed`），避免后续任务继承。

---

## 6. 风险 / 关注点

1. **交接给 Task 3/4 的绑定 key**：`#app-nav` 上的 `sidebar-toggle` 委托已占用；后续任务应改写 `bindSidebarToggle()` 内的 handler（例如包一层 `runSidebarTransition`），而不是重复 `bindOnce`。
2. **收起态分组标题仍占位**：`html.is-sidebar-collapsed .app-sidebar__label` 只收窄宽度与透明度，保留 `padding-bottom`，因此收起态分组之间仍留约 26px 空白（与计划 Task 3 的 CSS 行为一致）。若视觉上需要完全贴合，Task 3 可再补 `height/padding` 收拢。
3. **收起态宽度为瞬时切换**：在 Task 3 接入动效前，点击触发器是硬切（已实测 43 帧全为 68px）。这是刻意保留的中间态，不是缺陷。
4. **Task 3 的「连续切换 20 次终态稳定」断言在当前实现下已可满足**（宽度恒为 68/216、无换行、无溢出、无 `is-sidebar-transitioning`）。Task 3 仍有两条真实失败的 RED 断言（宽度采样与 delay），不影响其 TDD 推进，但该条的 RED 信号会偏弱。
5. **hash 重绘会重置徽标**：`renderNav()` 在 `hashchange` 时重绘，事件中心计数会回到 `hidden` 直到下一次轮询（30s）。这是改动前既有行为，本任务未改变；如需修复应另开任务。
6. **菜单项新增 `title`**：展开态下鼠标悬停会出现与可见文字相同的原生提示（简报要求，用于收起态图标提示）。若验收认为展开态多余，可在 Task 3/4 改为仅收起态设置。
7. **未运行五项基线**（`smoke-api` / `check-mock` / `check-control-plane` / `verify-web`）：按任务边界与「不触发真实截图/同步/清理」约束，本任务只跑 `verify-ui` 与 `check-compat`；已静态复核 `verify-web.scenarios.js` 的 7 处导航相关断言不受影响。

---

# Fix Round 1（2026-12-10）

针对 Task 2 评审提出的 4 项必须修复项。状态：**完成（RED → GREEN；`verify-ui` 125/125，`check-compat` 12/12）**。
本轮未新增任何文件、未引入依赖、未派发子代理、无 git、未 commit。§6 关注点 5「hash 重绘会重置徽标」已在本轮修复并删除。

## F1. 修复内容

### F1.1 `前端/web/js/pages/shared.js`（856 → 869 行，纯 ES5）

新增 `replayNavCount()`，并在 `renderNav()` 末尾（`syncSidebarUi()` 之后）调用：

```js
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
  ...
  host.innerHTML = html + sidebarToggleHtml();
  syncSidebarUi();
  replayNavCount();
}
```

要点：

- **零新增请求**：只读内存里的 `lastStatus` 快照，接口调用次数与改动前完全一致（仍只有 `pollStatus` 的首帧 + 30s 轮询）。
- 口径与 `renderTopbar()` 逐字一致（`total > 0 ? unhandledCount(ev) : 0`），徽标与顶栏「待处置」不会分叉；空态（`?scenario=empty`）下 `total = 0` 仍隐藏徽标，与既有 P3-15 语义一致。
- `setNavCount()` 内部同步写回菜单项 `aria-label`，因此 hash 重绘后 aria 也不会退回无数字的「事件中心」。
- `lastStatus` 为 `null`（首帧、轮询未返回）时直接 return，不改变首帧行为；`var lastStatus` 声明提升，调用时机晚于模块初始化，无 TDZ 风险。
- 未新增导出（`TRIP.page` 导出表不变），未改动 `NAV` / `NAV_MAIN` / `NAV_SUB` / `NAV_GROUPS` / `activeKeyOf` / `setNavCount` / `syncSidebarUi` 的签名与语义。

### F1.2 `前端/web/assets/css/layout.css`（256 → 259 行）

两条 collapsed 规则整体包进 `@media (min-width: 641px)`：

```css
/* 收起态：侧栏与主区宽度同步收窄（宽度动效由后续任务接入，本任务不做过渡）。
   只在 >640px 生效：≤640px 暂留横向导航条，不能被 68px rail 规则覆盖。 */
@media (min-width: 641px) {
  html.is-sidebar-collapsed .app-sidebar {
    flex-basis: var(--sidebar-w-collapsed);
    width: var(--sidebar-w-collapsed);
  }
  html.is-sidebar-collapsed .app-main {
    flex-basis: calc(100% - var(--sidebar-w-collapsed));
    width: calc(100% - var(--sidebar-w-collapsed));
  }
}
```

原因：`html.is-sidebar-collapsed .app-sidebar / .app-main` 的优先级是（0,2,1），高于 `@media (max-width: 640px)` 块里 `.app-sidebar / .app-main` 的（0,1,0）。只要 html 上出现 collapsed class，≤640 的临时横向导航条就会被压成 68px rail、主区被压成 `100% - 68px`（实测见 F2.3）。断点与 `sidebarState.js` 的 `MEDIUM_QUERY = (min-width: 641px) and (max-width: 1199px)` 同源。

未使用 `gap` / `inset` / `aspect-ratio` / `:focus-visible`；未改动 ≤640 块、≤1000 块、`.page` / grid / 顶栏任何既有规则。

### F1.3 `前端/tools/verify-ui.js`（1050 → 1111 行，0 删除）

1. **`GEO` 增加侧栏宽度**（并顺带补 `sidebarRight` / `mainW` / `scrollY`，供后续断言复用）：
   `out.sidebarW = Math.round(r.width); out.sidebarRight = Math.round(r.right);`、
   `out.mainW = Math.round(mr.width);`、`out.scrollY = Math.round(window.pageYOffset || de.scrollTop || 0);`
2. **新增 `RAIL_GEO` 常量**：一次取回 `collapsed` / `overlay` / `sidebarW` / `sidebarRight` / `mainW` / `mainLeft` / `docW` / `toggle` / `aria-expanded` / `aria-label`。
3. **sticky 分支 `vp.w > 1000` → `vp.w > 640`**：641px 以上（含 1000×800 / 768×900）现在真实走「滚动后侧栏仍固定在顶栏下方」+「侧栏不盖住主内容」两条断言；390×844 仍走横向导航条分支。
4. **主内容左缘按实际 sidebar width 断言**：
   `g1.mainLeft >= g1.sidebarLeft + 100` → `Math.abs(g1.mainLeft - (g1.sidebarLeft + g1.sidebarW)) <= 2`（不再用写死的 100px 阈值）。
5. **1000x800 / 768x900 新增三条真实断言**（滚动前 2 条 + 滚动后 1 条）：
   - `默认收起为 68px rail 且触发器 aria-expanded=false`：`collapsed && !overlay && toggle && expanded === 'false' && sidebarW === 68`；
   - `主内容左缘与宽度和侧栏实际宽度同步`：`mainLeft ≈ sidebarRight` 且 `mainW + sidebarW ≈ docW`；
   - `实际滚动后 68px rail 仍 sticky 且位置不变`：`scrollY > 0 && position === 'sticky' && sidebarW === 68 && top 不变`（`scrollY > 0` 保证是真实滚动，不是页面太短导致假通过）。
6. **新增「events.html hash 切换后事件中心数字仍为 5 且可见」断言**（`侧栏同页 hash 与跨页过渡` section）：切换前先 `waitFor` 徽标文本为 `5`（避免把「切换后仍为 5」误判成通过），点击切到 `#analysis` 后**立即**取值（不等下一次轮询），断言 `text === '5' && !hidden && display !== 'none' && width > 0 && /事件中心/.test(aria-label)`。

## F2. 命令与输出

### F2.1 RED（临时回退 `replayNavCount()` 调用后跑，验证新断言是真的）

命令：

```bash
cd 前端 && node tools/verify-ui.js
```

关键输出（退出码 1）：

```
  ✘ events.html hash 切换后事件中心数字仍为 5 且可见  —— {"text":"","hidden":true,"display":"none","width":0,"label":"事件中心"}

通过 124 项，失败 1 项
```

说明：回退后徽标文本为空、`hidden=true`、`display:none`、`aria-label` 退回纯菜单名，正是评审指出的「hash 切换后徽标与 aria 被重置」。验证完毕已把 `shared.js` / `layout.css` 从备份原样恢复（已 `grep` 复核 `replayNavCount();` 与 `@media (min-width: 641px)` 均在位）。

### F2.2 GREEN（修复后）

命令：

```bash
cd 前端 && node tools/verify-ui.js
```

关键输出（退出码 0）：

```
=== 视口 1000x800 ===
  ✔ 1000x800 默认收起为 68px rail 且触发器 aria-expanded=false  —— {"exists":true,"collapsed":true,"overlay":false,"sidebarW":68,"sidebarRight":68,"mainW":932,"mainLeft":68,"docW":1000,"toggle":true,"expanded":"false","label":"展开导航"}
  ✔ 1000x800 主内容左缘与宽度和侧栏实际宽度同步  —— {"exists":true,"collapsed":true,"overlay":false,"sidebarW":68,"sidebarRight":68,"mainW":932,"mainLeft":68,"docW":1000,"toggle":true,"expanded":"false","label":"展开导航"}
  ✔ 1000x800 滚动后侧栏仍固定在顶栏下方  —— 滚动前 top=56 滚动后 top=56 position=sticky
  ✔ 1000x800 侧栏不盖住主内容  —— sidebar.left=0 sidebar.w=68 main.left=68
  ✔ 1000x800 实际滚动后 68px rail 仍 sticky 且位置不变  —— scrollY=600 position=sticky sidebar.w=68 top 56→56

=== 视口 768x900 ===
  ✔ 768x900 默认收起为 68px rail 且触发器 aria-expanded=false  —— {"exists":true,"collapsed":true,"overlay":false,"sidebarW":68,"sidebarRight":68,"mainW":700,"mainLeft":68,"docW":768,"toggle":true,"expanded":"false","label":"展开导航"}
  ✔ 768x900 主内容左缘与宽度和侧栏实际宽度同步  —— {"exists":true,"collapsed":true,"overlay":false,"sidebarW":68,"sidebarRight":68,"mainW":700,"mainLeft":68,"docW":768,"toggle":true,"expanded":"false","label":"展开导航"}
  ✔ 768x900 滚动后侧栏仍固定在顶栏下方  —— 滚动前 top=56 滚动后 top=56 position=sticky
  ✔ 768x900 侧栏不盖住主内容  —— sidebar.left=0 sidebar.w=68 main.left=68
  ✔ 768x900 实际滚动后 68px rail 仍 sticky 且位置不变  —— scrollY=600 position=sticky sidebar.w=68 top 56→56

=== 侧栏同页 hash 与跨页过渡 ===
  ✔ events.html hash 切换后事件中心数字仍为 5 且可见  —— {"text":"5","hidden":false,"display":"block","width":8,"label":"事件中心，5 项待处置"}

=== Rail 布局、触发器与徽标 ===
  ✔ 展开态保留 216px 导航、完整主区和事件数字  —— {"sidebarW":216,"mainW":1224,"count":"5","countHidden":false,"toggle":true,"expanded":"true"}
  ✔ 收起态为 68px rail，图标与红色数字仍可见  —— {"sidebarW":68,"mainW":1372,"count":"5","countVisible":true,"label":"事件中心，5 项待处置","expanded":"false","textWhiteSpace":"nowrap"}

通过 125 项，失败 0 项
```

计数：本轮前 116 项 + 本轮净增 9 项 = 125 项，全部通过。净增明细：1000/768 各新增 3 条显式断言（+6）、hash 徽标 1 条（+1）、sticky 分支由 `> 1000` 改为 `> 640` 后 1000/768 从「窄屏导航条」1 条切换为「滚动后 sticky + 侧栏不盖住主内容」2 条（各 +1，共 +2）。1920 / 1366 / 390 三个视口段落与 Task 1、既有断言零回归。

### F2.3 ≤640 保护实测（一次性探针，脚本写在系统临时目录、跑完已删除，未落盘任何仓库文件）

在 390×844 打开 `index.html`，强行给 `html` 加 `is-sidebar-collapsed` 后量侧栏 / 主区：

| layout.css 状态 | sidebarW | sidebarPos | mainW | 横向溢出 | 菜单项 |
|---|---|---|---|---|---|
| 修复后（`@media (min-width: 641px)`） | 390 | static | 390 | 0 | 11 |
| 回退（规则无媒体查询） | **68** | static | **322** | 0 | 11 |

结论：媒体查询确实把 68px rail 规则挡在 ≤640 之外，横向导航条不再被覆盖。

### F2.4 兼容性检查

命令：

```bash
cd 前端 && node tools/check-compat.js
```

退出码 0，`通过 12 项，失败 0 项`（含「JS 未使用 Chromium 80 禁用语法」「CSS 未使用禁用特性（inset / gap / aspect-ratio / :focus-visible）」「七个页面均同步引入 js/core/sidebarState.js 且无 defer/async」）。

辅助：`node --check web/js/pages/shared.js && node --check tools/verify-ui.js` → `SYNTAX OK`。

## F3. 本轮修改文件

| 类型 | 文件（相对 `部署/`） | 变更 |
|---|---|---|
| 修改 | `前端/web/js/pages/shared.js` | 856 → 869 行；新增 `replayNavCount()`，`renderNav()` 末尾调用 |
| 修改 | `前端/web/assets/css/layout.css` | 256 → 259 行；两条 collapsed 规则包进 `@media (min-width: 641px)` |
| 修改 | `前端/tools/verify-ui.js` | 1050 → 1111 行（0 删除）；`GEO` 增 sidebar width 等、新增 `RAIL_GEO`、sticky 分支改 `> 640`、主区左缘按实际宽度断言、1000/768 三条真实断言、hash 徽标断言 |

未新增任何文件到仓库；未触碰 `tokens.css`、`components.css`、7 个 HTML、`sidebarState.js`、业务 JS/CSS、接口、`前端/server`、两个部署包；未引入依赖与暗色主题；未派发子代理；无 git、未 commit。

## F4. 自审

1. **ES5 合规**：`node --check` 通过；`check-compat` 语法基线通过；`replayNavCount()` 只用 `var` / `function` / 早返回，无 `=>` / `?.` / `??` / `async` / `import` / `export`。
2. **CSS 合规**：新增媒体查询内无 `gap` / `inset` / `aspect-ratio` / `:focus-visible`；无新增硬编码颜色；`check-compat` 通过。
3. **不新增请求**：`replayNavCount()` 不触碰 `TRIP.api`，只读闭包内的 `lastStatus`；`renderNav()` 的调用点（`boot()` 首帧 + `hashchange`）数量与改动前一致。
4. **无回归**：125/125 全绿；`390x844` 仍走横向导航条分支（`sidebarVisible` + 溢出 0）；`1000` / `768` 截图任务中心、任务列表、卡片等既有断言全部保持通过。
5. **新断言是真的**：F2.1 已用「回退源码 → 跑测试 → 恢复」证明 hash 徽标断言会红；F2.3 用探针证明 ≤640 保护在回退后会退化成 68px / 322px。恢复后已 `grep` 复核两处源码在位，并重跑 GREEN 确认。
6. **副作用知悉**：`verify-ui.js` 的既有 `shot()` 重写了 `前端/验收截图/` 下 25 个 `UI-严格-*.png`（文件名全部为脚本内固定常量；目录仍为 272 个文件，未新增任何文件名）。未触发任何部署包同步 / 清理。
7. **未越界**：未实现 Task 3 动效（宽度仍为瞬时切换、无 `is-sidebar-transitioning`、无 transition-delay）与 Task 4 overlay（≤640 仍为横向导航条、无顶栏触发器、无遮罩）；未改菜单顺序、顶栏、业务、接口、部署包。

## F5. 关注点（本轮新增 / 更新）

1. **原 §6 关注点 5「hash 重绘会重置徽标」已修复并移除**：`renderNav()` 现在会用 `lastStatus` 重放徽标与 aria。若后续出现「徽标该显示却没显示」，先确认 `lastStatus` 是否已由 `pollStatus` 写入（首帧轮询返回前 `replayNavCount()` 是空操作）。
2. **collapsed 规则现在带断点**：Task 3 若要改写收起态宽度 / 过渡，必须把新规则同样放进 `@media (min-width: 641px)`，否则会重新压坏 ≤640 横向导航条（探针已证明无媒体查询时 390 会被压成 68px）。
3. **`components.css` 里的 collapsed 规则仍是全局的**（收起态文字隐藏 / 徽标绝对定位）：本轮按要求只收窄了 `layout.css` 的 sidebar/main 宽度规则。默认状态下 ≤640 不会带 collapsed class（`sidebarState.effectiveCollapsed()` 在 overlay 下恒为 false），所以当前无实际影响；Task 4 接 overlay 抽屉时需要一并决定这些规则是否也要加断点。
4. **1000 / 768 现在有真实 sticky 断言**：`vp.w > 640` 分支要求 `scrollY > 0`，若未来某页在 1000/768 下内容变短到无法滚动 600px，该断言会失败并提示（这是有意的真实信号，不是误报）。
5. **hash 徽标断言依赖切换前徽标已就绪**：已加 `waitFor(... textContent === "5")` 前置条件；若 mock 数据的待处置数不再是 5，需要同步更新该常量（与 Rail section 的 `count === '5'` 同源）。
6. **Task 3 / Task 4 交接项不变**：`#app-nav` 上的 `sidebar-toggle` 委托 key 仍被占用（需改写 `bindSidebarToggle()` 内的 handler，不能重复 `bindOnce`）；收起态宽度仍为瞬时切换；分组标题收起态仍占位约 26px。

