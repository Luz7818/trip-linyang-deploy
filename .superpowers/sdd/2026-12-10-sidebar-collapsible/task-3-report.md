# Task 3 报告：展开/收起动效与连续切换

- 计划：`docs/superpowers/plans/2026-12-10-sidebar-collapsible.md`（Task 3）
- 工作目录：`D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署`
- 状态：**完成**（严格 TDD：先 RED 后 GREEN；无 git，无 commit）

---

## 1. 实现

### 1.1 动效 token（`前端/web/assets/css/tokens.css`）

在 `--dur-fast / --dur-normal` 之后新增 6 个侧栏专用 token：

```css
--sidebar-expand-dur: 360ms;      /* 展开：宽度立即开始 */
--sidebar-collapse-dur: 320ms;    /* 收起：宽度收窄时长 */
--sidebar-label-out-dur: 150ms;   /* 收起：文字淡出时长，同时也是宽度动画的延迟 */
--sidebar-label-in-delay: 80ms;   /* 展开：分组标题 / 文字起步延迟 */
--sidebar-item-stagger: 35ms;     /* 展开：菜单文字逐项错开 */
--sidebar-text-shift: 8px;        /* 文字位移量 */
```

### 1.2 文字与分组标题时序（`前端/web/assets/css/components.css`）

- 展开态基础规则给 `.app-sidebar__label` / `.nav-item__text` / `.app-sidebar__toggle-text`
  声明 `opacity` + `transform` 过渡（`--dur-normal`），并用
  `max-width 0s linear <delay>` / `margin-left 0s linear <delay>`
  把「占位变化」钉到淡入开始的那一刻，避免文字在宽度到位前先撑开布局。
- `.app-sidebar__label` 的 `transition-delay` = 80ms；
  `.nav-item__text` 的 `transition-delay` = `calc(80ms + --nav-index × 35ms)`
  （`--nav-index` 由 Task 2 的 `navGroupHtml()` 写在每个文字节点上）。
- 收起态规则改为 `opacity / transform` 150ms + `max-width / margin-left` 在 150ms 处瞬时归零，
  并加上 `transform: translateX(var(--sidebar-text-shift))`（8px 位移）。
- 基础规则额外声明 `white-space: nowrap; overflow: hidden`（原先只在收起态声明）。
  原因：展开时 `max-width: 0` 在 80ms+35ms×n 的延迟期内仍然生效，若此时允许换行，
  文字会先被压成多行再弹回，产生一次不可见的行高跳变。

### 1.3 侧栏 / 主区宽度同步（`前端/web/assets/css/layout.css`）

`@media (min-width: 641px)` 内补上两个方向的宽度过渡（方向由「目标态」决定，
因此连续切换会从当前值重定向）：

| 方向 | `flex-basis` / `width` | 说明 |
|---|---|---|
| 展开（目标 = 展开态） | `360ms ease`，延迟 0 | 立即开始 |
| 收起（目标 = 收起态） | `320ms ease`，延迟 150ms | 先让文字淡出，合计 470ms |

`.app-main` 同步声明 `flex-basis` + `width` 过渡（保留原有 `opacity` / `transform`
跨页退出过渡），任意一帧 `侧栏宽 + 主区宽 == 文档宽`。

### 1.4 active 延迟与单 timer（`前端/web/js/pages/shared.js`）

新增模块级 `var sidebarTimer = null` 与 `runSidebarTransition(change)`（ES5）：

- 先 `clearTimeout` 上一个定时器，保证**全局只有一个** timer、不排队；
- `prefers-reduced-motion: reduce` 下**不挂** `is-sidebar-transitioning`，直接改状态；
- 否则挂 `html.is-sidebar-transitioning` → 改状态 → `syncSidebarUi()` → 700ms 后摘 class。

`bindSidebarToggle()` 的委托 handler **改写为**调用
`runSidebarTransition(function () { TRIP.sidebarState.toggleCollapsed(); })`，
`bindOnce(host, 'sidebar-toggle', ...)` 的 key 未变，**没有重复绑定**。

配套 CSS（`components.css`）：

```css
html.is-sidebar-transitioning .nav-item.is-active { background: transparent; color: var(--text-secondary); }
html.is-sidebar-transitioning .nav-item.is-active .nav-item__icon { color: inherit; }
html.is-sidebar-transitioning:not(.is-sidebar-collapsed) .nav-item.is-active .nav-item__count { color: var(--text-tertiary); }
```

active 高亮在整个动画窗口内隐去，700ms 后随 class 摘除恢复。

### 1.5 reduced-motion 降级

`components.css`：

```css
@media (prefers-reduced-motion: reduce) {
  .app-sidebar, .app-sidebar__label, .nav-item__text, .app-sidebar__toggle-text {
    transition: opacity 120ms linear !important;
    transition-delay: 0s !important;
    transform: none !important;
  }
}
```

`layout.css`（**本次修正项**，见 §4 自审）：

```css
@media (prefers-reduced-motion: reduce) { .app-main { transition: none !important; } }
```

### 1.6 未触碰

六阶段卡片 / `pipeline-card` / `fx-*` / `stream-char` 的 CSS 一行未改（无新增 stagger）。
菜单项、顶栏、业务逻辑、接口、部署包、依赖、暗色主题均未改动；未实现 overlay。

---

## 2. 测试

### 2.1 新增断言（`前端/tools/verify-ui.js`，新 section「展开/收起动效与连续切换」）

| # | 断言 | 来源 |
|---|---|---|
| 1 | 收起先保持宽度再缩窄 | 简报 Step 1 |
| 2 | 收起过程中主内容宽度与侧栏逐帧同步 | 本任务补充（硬约束「主内容宽度同步」需要证据） |
| 3 | 展开分组标题延迟 80ms，菜单文字逐项错开 35ms | 简报 Step 1 |
| 4 | 连续切换 20 次终态稳定且无文字换行 | 简报 Step 2 |

附带两处测试稳定性调整（不改断言语义）：

- 既有 `Rail 布局、触发器与徽标` 里点击后的 `sleep(500)` → `sleep(700)`
  （收起动画现在是 150+320=470ms，500ms 只剩 30ms 余量）；
- 每个新子用例开页前先经 `cleaner` 清掉 `trip.sidebar.collapsed`，
  保证页面一定从「展开态」起步，时序断言不依赖上一段点击留下的值；段末同样清一次。

### 2.2 RED

```
cd 前端 && node tools/verify-ui.js
```

关键输出（末段）：

```
=== 展开/收起动效与连续切换 ===
  ✘ 收起先保持宽度再缩窄  —— [68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68]
  ✘ 收起过程中主内容宽度与侧栏逐帧同步  —— [[68,1372,1440],[68,1372,1440],...]
  ✘ 展开分组标题延迟 80ms，菜单文字逐项错开 35ms  —— {"labelDelay":"0s","firstDelay":"0s","secondDelay":"0s","duration":"0s"}
  ✔ 连续切换 20 次终态稳定且无文字换行  —— {"width":216,"wrapped":0,"overflow":0,"transitioning":false,"active":"index"}

通过 126 项，失败 3 项
```

说明：简报 Step 3 预期「20 次稳定性断言」也失败，实际上它在无动效的旧实现下本来就成立
（宽度瞬时到位、无 transitioning class、active 一直是 index）。
该断言在 GREEN 阶段仍然保留并通过，作为「连续切换不劣化」的回归护栏。

### 2.3 GREEN

```
cd 前端 && node tools/verify-ui.js
```

关键输出（末段）：

```
=== Rail 布局、触发器与徽标 ===
  ✔ 展开态保留 216px 导航、完整主区和事件数字  —— {"sidebarW":216,"mainW":1224,"count":"5","countHidden":false,"toggle":true,"expanded":"true"}
  ✔ 收起态为 68px rail，图标与红色数字仍可见  —— {"sidebarW":68,"mainW":1372,"count":"5","countVisible":true,"label":"事件中心，5 项待处置","expanded":"false","textWhiteSpace":"nowrap"}

=== 展开/收起动效与连续切换 ===
  ✔ 收起先保持宽度再缩窄  —— [216,216,216,216,216,216,216,216,216,216,216,185,155,131,113,100,92,86,81,78,75,73,72,70,70,69,69,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68,68]
  ✔ 收起过程中主内容宽度与侧栏逐帧同步  —— [[216,1224,1440],[216,1224,1440],[216,1224,1440],[216,1224,1440],[216,1224,1440],[216,1224,1440],[216,1224,1440],[216,1224,1440]]
  ✔ 展开分组标题延迟 80ms，菜单文字逐项错开 35ms  —— {"labelDelay":"0.08s","firstDelay":"0.08s","secondDelay":"0.115s","duration":"0.36s, 0.36s"}
  ✔ 连续切换 20 次终态稳定且无文字换行  —— {"width":216,"wrapped":0,"overflow":0,"transitioning":false,"active":"index"}

通过 129 项，失败 0 项
```

采样可读出时序：前 11 帧保持 216px（≈160ms 文字淡出期），随后 185→155→131→…→68 收窄，
与「文字 150ms 后宽度 320ms」一致；`duration` 实测 `0.36s, 0.36s`（展开 360ms）。

### 2.4 兼容性静态自检

```
cd 前端 && node tools/check-compat.js
```

```
  ✔ JS 未使用 Chromium 80 禁用语法
  ✔ CSS 未使用禁用特性（inset / gap / aspect-ratio / :focus-visible）
  ...
通过 12 项，失败 0 项
```

### 2.5 一次性探针（reduced-motion / active / 单 timer）

用同一套 CDP harness 跑了一段临时探针（脚本写在系统临时目录，验证后已删除，未入库）：

```
  OK  reduced-motion 收起无宽度动画（16ms 采样直接跳变）  -- [68,68,68,...]
  OK  reduced-motion 侧栏只剩 120ms 透明度（无 flex-basis / width / transform）  -- opacity 0.12s
  OK  reduced-motion 文字无位移、延迟归零、仅 120ms 透明度  -- opacity 0.12s 0s none
  OK  reduced-motion 不挂 is-sidebar-transitioning，active 高亮保留
  OK  reduced-motion 主区过渡仍为 0s（既有断言不回归）  -- 0s
  OK  动画期间 active 高亮隐去（背景透明 + 次级文字色）  -- {"bg":"rgba(0, 0, 0, 0)","color":"rgb(75, 94, 112)","icon":"rgb(75, 94, 112)","transitioning":true}
  OK  动画结束后 active 高亮恢复且 transitioning 摘除  -- {"bg":"rgb(234, 242, 253)","color":"rgb(23, 89, 196)","transitioning":false}
  OK  连续切换只创建 5 个定时器（每次一个，无排队）且终态干净  -- {"count":5,"transitioning":false,"w":68}

探针通过 8 项，失败 0 项
```

> 首轮探针暴露了一个真实缺陷（reduced-motion 下主区仍在跑 320ms 宽度动画），
> 已修复后复跑全绿。详见 §4。

---

## 3. 文件

| 文件 | 改动 |
|---|---|
| `前端/web/assets/css/tokens.css` | +11 行：6 个侧栏动效 token |
| `前端/web/assets/css/components.css` | +53/-2 行：展开/收起文字时序、active 延迟、reduced-motion 降级 |
| `前端/web/assets/css/layout.css` | +25/-3 行：侧栏/主区宽度过渡；reduced-motion `.app-main` 加 `!important` |
| `前端/web/js/pages/shared.js` | +27/-2 行：`sidebarTimer` + `runSidebarTransition()`，改写 toggle handler |
| `前端/tools/verify-ui.js` | +68/-1 行：新 section 4 条断言、`sleep(700)`、`CLEAR_PREF` |

基线快照：`.superpowers/sdd/2026-12-10-sidebar-collapsible/task-3-baseline/`
差异包：`.superpowers/sdd/2026-12-10-sidebar-collapsible/task-3-review-package.txt`（301 行）
`find web tools -newermt <baseline>` 确认**只有上述 5 个文件**被修改。

---

## 4. 自审

**与简报 / 计划的偏离（3 处，均为必要修正）**

1. **reduced-motion 规则不包含 `.app-main`。**
   简报 Step 7 的选择器列了 `.app-main` 并用 `transition: opacity 120ms linear !important`。
   这会让既有断言「reduced-motion 下跨页退出过渡降为 0ms」（要求 `#main` 的
   `transitionDuration` 每一项 `parseFloat === 0`）失败，RED 会变成 4 项失败，
   与简报 Step 3 的预期不符。`.app-main` 保持 `transition: none`；
   由于 reduced-motion 下 `bindPageTransitions()` 本来就 early-return，
   `.is-page-leaving` 永远不会挂上，所以这条 120ms 透明度对主区**没有任何功能影响**。
2. **`layout.css` 的 reduced-motion `.app-main` 改为 `transition: none !important`。**
   首轮探针发现：收起态的 `html.is-sidebar-collapsed .app-main`（0,2,0）会压过
   `@media (prefers-reduced-motion: reduce) { .app-main { transition: none; } }`（0,1,0），
   导致 reduced-motion 下侧栏瞬时收窄（components.css 有 `!important`）而主区还在跑 320ms
   宽度动画 —— 违反「reduced-motion 无宽度动画」。加 `!important` 后探针实测 `mainDur = "0s"`。
3. **展开态基础规则新增 `white-space: nowrap; overflow: hidden`。**
   原先只在收起态声明；展开时 `max-width: 0` 在 80ms+35ms×n 延迟期内仍生效，
   允许换行会造成一次不可见的行高跳变（且可能让侧栏短暂出现滚动条）。

**超出简报的补充（2 处）**

- 新增断言「收起过程中主内容宽度与侧栏逐帧同步」——硬约束「主内容宽度同步」需要证据。
- 新增 `html.is-sidebar-transitioning:not(.is-sidebar-collapsed) .nav-item.is-active .nav-item__count`
  ——否则 active 底色隐去期间计数仍是主色蓝，与文字色不一致；用 `:not()` 限定，
  保证收起态红底白字徽标不受影响。

**硬约束逐条核对**

| 约束 | 证据 |
|---|---|
| 展开 360ms | `duration: "0.36s, 0.36s"` |
| 收起文字 150ms 后宽度 320ms | 采样前 11 帧恒 216，随后收窄到 68 |
| 分组标题 80ms | `labelDelay: "0.08s"` |
| 菜单文字 35ms stagger | `firstDelay "0.08s"` / `secondDelay "0.115s"` |
| 8px 位移 | `--sidebar-text-shift: 8px` + `translateX(...)` |
| active 整个动画结束后恢复 | 探针：动画期间 `rgba(0,0,0,0)`，900ms 后回到 `rgb(234,242,253)` |
| 连续切换从当前值重定向、只有一个 timer | 20 次切换断言 + 探针 `timerCount === 5` |
| reduced-motion 无位移/宽度、仅 120ms 透明度 | 探针 4 项全绿 |
| 主内容宽度同步 | 逐帧 `侧栏 + 主区 == 文档宽`（容差 2px）全帧成立 |
| 六阶段卡片不增加 stagger | `components.css` 差异中无 `pipeline-card` / `fx-*` / `stream-char` |
| 生产 JS ES5 | `check-compat` 第 1 项通过；`shared.js` 只用 `var` / `function` |
| CSS 禁 gap / inset / :focus-visible | `check-compat` 第 2 项通过 |
| 不实现 overlay | 未新增 `is-sidebar-overlay` / drawer 相关代码 |
| 不改菜单 / 顶栏 / 业务 / 接口 / 部署包 | 仅 5 个文件变更，其余 mtime 未动 |
| 不引入依赖 / 暗色 | 无 |
| 无 git、不 commit | 无 `.git`，未执行任何 git 命令 |

---

## 5. 风险

1. **`flex-basis` 的 `calc()` 插值。** 主区宽度用 `calc(100% - X)` ↔ `calc(100% - Y)` 过渡，
   依赖 Chromium 对 calc 的插值能力。已在本机 Chrome（headless）逐帧实测通过；
   尚未在真正的 Chromium 80 老版本上验证。若目标环境不支持，
   退路是把 `.app-main` 改成 `flex: 1 1 auto`（由 flex 容器自动补齐剩余空间，无需 calc 过渡）。
2. **`max-width: none` → `0` 是离散过渡。** 依赖「`0s` 时长 + 延迟」在延迟结束时翻转取值的标准行为。
   采样已证实延迟期内宽度保持 216px，但该行为在极端情况下（如浏览器在延迟期内重算样式）
   仍可能提前翻转，届时会出现一次宽度跳变。
3. **`is-sidebar-transitioning` 的 700ms 与动画时长耦合。** 动画最长 470ms（收起），
   展开含文字错开为 80+35×6+200 ≈ 490ms，700ms 留有余量。
   若后续任务加长动画或增加菜单项数量（当前每组最多 7 项），需要同步调大该定时器。
4. **`justify-content` / `padding-right` 不可动画。** `.nav-item` 的居中→左对齐切换是瞬时的，
   展开时图标会先跳到位再等文字淡入；这是 CSS 可动画属性的固有限制，未做 JS 补偿。
5. **≤640px 不适用。** 宽度过渡与收起态规则都在 `min-width: 641px` 内，
   ≤640px 仍是旧横向导航条。Task 4 引入 overlay 时需要自行决定抽屉的过渡，
   并注意 `is-sidebar-transitioning` 在该档位不会挂上（JS 已 early-return）。
6. **reduced-motion 下 `.app-main` 无 120ms 透明度。** 与简报字面不同（见 §4 第 1 条），
   若评审要求主区也保留 120ms 透明度，需同步修改既有断言
   「reduced-motion 下跨页退出过渡降为 0ms」。

---

## 6. Fix round 1（评审 Important 1–2）

状态：**完成**（无 git、无 commit；`layout.css` 本轮未改）。
基线快照：`.superpowers/sdd/2026-12-10-sidebar-collapsible/task-3-fix-baseline/`（开改前 5 个文件原样）。

### 6.1 修复逐条

**Fix 1 — `verify-ui.js` 断言精确时长 / 延迟（不再只打印）**

新增两条断言，全部用 `===` 精确比较，不接受「打印出来看着对」：

| 断言 | 条件 |
|---|---|
| 收起侧栏宽度过渡精确为 320ms 且延迟 150ms，文字淡出 150ms | `duration === '0.32s, 0.32s'` && `delay === '0.15s, 0.15s'` && `textOpacityDur === '0.15s'` |
| 展开侧栏宽度过渡精确为 360ms 且无延迟，触发器文案延迟 80ms | `duration === '0.36s, 0.36s'` && `delay === '0s, 0s'` && `/0\.08s/.test(toggleDelay)` |

`transitionDuration` 是逗号列表，新增 `DUR_OF` helper 按 `transitionProperty` 对位取时长
（`durOf(cs, 'opacity')`），避免「第一项恰好是 opacity」这种隐含假设。

**Fix 2 — 保持期（150ms）内图标 / 徽标不提前跳位**

`components.css`：

- 删掉 `html.is-sidebar-collapsed .nav-item, .app-sidebar__toggle { justify-content: center; padding-left: 0; padding-right: 0; }`
  —— `justify-content` 不可过渡，一挂 class 图标就在保持期里先跳到位。
  改为**可过渡的 padding 居中**（`--sidebar-rail-pad: 13.5px` = (43 − 16) / 2），
  收起时 `padding-left/right` 用 `320ms + 150ms 延迟`（与宽度同起同止），展开时 `360ms + 0 延迟`。
  终态图标坐标与旧实现完全一致（实测 `iconL = 25.5`）。
- 事件数字在 **expanded / collapsed 都是 `position: absolute`**，只过渡 `top` / `right`
  （展开 `9px / var(--sp-3)`，收起 `2px / 2px`）；两态盒子尺寸完全一致
  （`min-width` / `height` / `padding` / `border-radius` / `line-height` / `text-align` 共用），
  因此保持期内位置与尺寸都不变。
- 底色 / 字色 / 字号用「`0s` + 延迟」在同一点翻转（收起 150ms、展开 80ms），
  不会出现「白字但底色还没变红」的不可见帧 —— 数字始终可见。
- 新增断言「收起宽度保持期内图标与事件数字不提前跳位且始终可见」：
  点击后 120ms 内的全部采样（≥4 帧）`w / iconL / countL / countT / countR / countW` 必须与首帧完全相同，
  全程 `iconW > 0`、`countW > 0`、`display !== 'none'`，且全帧 `position === 'absolute'`；
  末帧必须真的动过（`w === 68` 且 `countT` 上移）。

**Fix 3 — `.app-sidebar__toggle-text` 展开延迟 80ms**

```css
.app-sidebar__toggle-text { transition-delay: var(--sidebar-label-in-delay); }
```

与 `.app-sidebar__label` 同一拍；实测展开态 `toggleDelay = "0.08s"`（收起态仍为 `0s, 0s, 0.15s, 0.15s`）。

**Fix 4 — `runSidebarTransition()` 异常安全**

`shared.js` 改为 `try / finally`：class 挂上后无论 `change()` / `syncSidebarUi()` 是否抛错，
`finally` 都会排上摘 class 的定时器，active 高亮不会永久消失（ES5 语法，`check-compat` 通过）。
新增断言「change 抛错时仍会摘掉 is-sidebar-transitioning 并恢复 active 高亮」：
把 `TRIP.sidebarState.toggleCollapsed` 换成抛错函数后点击，
点击后立即 `transitioning === true`，900ms 后 `transitioning === false` 且 active 底色回到 `rgb(234, 242, 253)`。

**Fix 5 — 从 collapsed 起步的等待 ≥ 520ms**

展开用例 `setCollapsed(true)` 后的 `sleep(450)` → `sleep(520)`
（收起动画合计 470ms，450ms 时仍在收窄途中，点击会量到中间态）。

### 6.2 命令与输出

```
cd 前端 && node tools/verify-ui.js
```

```
=== Rail 布局、触发器与徽标 ===
  ✔ 展开态保留 216px 导航、完整主区和事件数字  —— {"sidebarW":216,"mainW":1224,"count":"5","countHidden":false,"toggle":true,"expanded":"true"}
  ✔ 收起态为 68px rail，图标与红色数字仍可见  —— {"sidebarW":68,"mainW":1372,"count":"5","countVisible":true,"label":"事件中心，5 项待处置","expanded":"false","textWhiteSpace":"nowrap"}

=== 展开/收起动效与连续切换 ===
  ✔ 收起先保持宽度再缩窄  —— [216,216,216,216,216,216,216,216,216,216,216,185,155,131,113,100,92,86,81,78,75,73,72,70,70,69,69,68,68,68,...]
  ✔ 收起侧栏宽度过渡精确为 320ms 且延迟 150ms，文字淡出 150ms  —— {"duration":"0.32s, 0.32s","delay":"0.15s, 0.15s","textOpacityDur":"0.15s"}
  ✔ 收起宽度保持期内图标与事件数字不提前跳位且始终可见  —— {"base":{...,"w":216,"iconL":24,"countL":173,"countT":422.2,"countR":191,"countW":18,"countPos":"absolute"},"window":[8 帧全部同值],"last":{...,"w":68,"iconL":25.5,"countL":35,"countT":415.2,"countR":53}}
  ✔ 收起过程中主内容宽度与侧栏逐帧同步  —— [[216,1224,1440],...]
  ✔ 展开分组标题延迟 80ms，菜单文字逐项错开 35ms  —— {"labelDelay":"0.08s","firstDelay":"0.08s","secondDelay":"0.115s","toggleDelay":"0.08s","duration":"0.36s, 0.36s","delay":"0s, 0s"}
  ✔ 展开侧栏宽度过渡精确为 360ms 且无延迟，触发器文案延迟 80ms  —— {"labelDelay":"0.08s","firstDelay":"0.08s","secondDelay":"0.115s","toggleDelay":"0.08s","duration":"0.36s, 0.36s","delay":"0s, 0s"}
  ✔ 连续切换 20 次终态稳定且无文字换行  —— {"width":216,"wrapped":0,"overflow":0,"transitioning":false,"active":"index"}
  ✔ change 抛错时仍会摘掉 is-sidebar-transitioning 并恢复 active 高亮  —— {"during":true,"after":{"transitioning":false,"active":"index","bg":"rgb(234, 242, 253)"}}

通过 133 项，失败 0 项
```

（129 → 133：新增 4 条断言；原有 129 条无一回归。）

```
cd 前端 && node tools/check-compat.js
```

```
  ✔ JS 未使用 Chromium 80 禁用语法
  ✔ CSS 未使用禁用特性（inset / gap / aspect-ratio / :focus-visible）
  ...
通过 12 项，失败 0 项
```

一次性探针（脚本写在系统临时目录，验证后已删除，未入库）复核 reduced-motion 未被本轮改动破坏：

```
  OK  reduced-motion 侧栏只剩 120ms 透明度  -- opacity | 0.12s | 0s | none
  OK  reduced-motion nav-item / 事件数字 / 触发器 均无过渡  -- none | 0s | 0s | none
  OK  reduced-motion 文字仅 120ms 透明度、无位移、延迟归零
  OK  reduced-motion 主区无过渡
  OK  reduced-motion 收起无宽度动画（26 帧全部 68）
  OK  reduced-motion 不挂 is-sidebar-transitioning 且 active 高亮保留  -- rgb(234, 242, 253)
  OK  reduced-motion 收起后图标居中（iconL 25.5）、红色数字仍可见（18px / rgb(179, 38, 30)）
```

### 6.3 文件

| 文件 | 本轮改动 |
|---|---|
| `前端/web/assets/css/tokens.css` | +4 行：新增 `--sidebar-rail-pad: 13.5px` |
| `前端/web/assets/css/components.css` | +64/−17 行：padding 居中 + 数字双态绝对定位 + toggle 文案延迟 + reduced-motion 列表补 `.app-sidebar__toggle` / `.nav-item__count` |
| `前端/web/js/pages/shared.js` | +11/−9 行：`runSidebarTransition()` 改 `try/finally` |
| `前端/tools/verify-ui.js` | +79/−2 行：`DUR_OF` helper、4 条新断言、`sleep(450)` → `sleep(520)` |
| `前端/web/assets/css/layout.css` | **未改**（宽度时序本轮无需调整） |

`find web tools -newermt <fix-baseline>` 确认只有上述 4 个文件被修改。

### 6.4 自审

**硬约束逐条核对（本轮）**

| 约束 | 证据 |
|---|---|
| 展开 360ms / 收起 320ms + 150ms 延迟 / 文字淡出 150ms | 新断言 `===` 精确匹配 `0.36s, 0.36s` / `0.32s, 0.32s` + `0.15s, 0.15s` / `0.15s` |
| 保持期内图标与徽标不跳位 | 8 帧保持期采样位置/尺寸完全同值；末帧才移动 |
| 数字始终可见 | 全帧 `countW = 18`、`display !== 'none'`；底色与字色同点翻转，无白字透明底帧 |
| toggle 文案 80ms | `toggleDelay = "0.08s"`（断言） |
| 抛错也摘 class | 抛错探针：`during true` → 900ms 后 `false` + active 底色恢复 |
| 测试等待 ≥ 520ms | 展开用例 `sleep(520)` |
| 生产 JS ES5 | `check-compat` 第 1 项通过；只新增 `var` / `try-finally` |
| CSS 禁 gap / inset / :focus-visible | `check-compat` 第 2 项通过（新增规则只用到 padding / top / right / background-color） |
| 不改 Task 4 overlay / 菜单 / 顶栏 / 业务 / 接口 / 部署包 | 新规则限定在 `@media (min-width: 641px)`，≤640px 横向导航条与 overlay 逻辑一行未动；仅 4 个文件变更 |
| 无依赖 / 暗色 / git commit | 无 |

**本轮引入的已知代价（3 处，均为必要取舍）**

1. **展开态数字从「右对齐裸文本」变成「18px 透明胶囊里的居中文本」。**
   为了让两种状态盒子尺寸完全一致（否则 `min-width` 从 auto 变 18px 会在保持期结束时把左缘甩 10px），
   展开态也套用了 `min-width / height / padding / border-radius / text-align`。
   右缘位置不变（仍是 `right: 12px`），文字因此左移约 5px；顶栏与其它徽标未受影响。
2. **rail 模式下 hover 的 2px 缩进动画由 200ms 变为 360ms。**
   `padding-left` 的过渡必须与宽度同步（展开方向 360ms），hover 复用同一条 transition。
   ≤640px 档位不受影响（仍是 `--dur-normal`）。
3. **`--sidebar-rail-pad: 13.5px` 是小数且依赖几何推导。**
   68px rail − 1px 右边框 − 2×12px 侧栏内边距 = 43px 内容宽，图标 16px → 13.5px。
   若后续改 `--sidebar-w-collapsed`、侧栏内边距或图标尺寸，必须同步改这个 token，
   否则收起态图标不再居中（本轮已实测 `iconL = 25.5`，与旧 `justify-content: center` 完全一致）。

**遗留风险（沿用 §5 并更新）**

- §5 第 4 条「`justify-content` / `padding-right` 不可动画」**已解决**（改为 padding 方案）。
- §5 第 3 条仍成立：`is-sidebar-transitioning` 的 700ms 与动画时长耦合，菜单项增多或动画加长时需同步调大。
- 新增：数字的 `top` / `right` 与侧栏宽度同步收窄，若将来给侧栏加 `transition` 之外的宽度来源（如 JS 改宽度），
  数字会与图标不同步，需要一并处理。
