# Task 1 报告：首帧状态与持久化模块

- 计划：`docs/superpowers/plans/2026-12-10-sidebar-collapsible.md`
- 简报：`.superpowers/sdd/2026-12-10-sidebar-collapsible/task-1-brief.md`
- 工作目录：`D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署`（非 git 仓库，未创建任何 commit）
- 状态：完成（RED → GREEN → 兼容性检查全部通过）

---

## 1. 实现内容

### 1.1 新增同步状态模块 `前端/web/js/core/sidebarState.js`（94 行）

严格逐字采用简报 Step 3 给出的源码（已用脚本比对简报代码块，**IDENTICAL: true**，94/94 行完全一致）。

- IIFE + `'use strict'`，纯 ES5：`var` / `function` / `try-catch`，无箭头函数、无可选链、无空值合并、无 async/await、无 ES Module（`check-compat` 已验证）。
- 断点常量：`OVERLAY_QUERY = '(max-width: 640px)'`，`MEDIUM_QUERY = '(min-width: 641px) and (max-width: 1199px)'`。
- 持久化键：`trip.sidebar.collapsed`，取值 `'1'` / `'0'` / 缺省（`null` 表示无偏好，走实时断点默认）。
- 读取/写入 localStorage 全程 try/catch 包裹，存储不可用时退化为内存状态，不抛错。
- 首帧同步：模块在 `</head>` 前以**无 defer / 无 async** 的普通 `<script>` 引入，脚本末尾立即 `apply()`，因此首帧即写入 `html` class，无 FOUC。
- 产出接口（7 个页面全部实测可见）：`TRIP.sidebarState.KEY / get / setCollapsed / toggleCollapsed / openDrawer / closeDrawer / isOverlay`。
- 产出 class：`html.is-sidebar-collapsed`、`html.is-sidebar-overlay`、`html.is-sidebar-drawer-open`。
- 语义：overlay 模式下 `setCollapsed` 为空操作（返回当前状态、不写存储、不加 collapsed class）；rail 模式下 `openDrawer` 为空操作；`resize` 时非 overlay 自动复位 `drawerOpen` 并重新 `apply()`。
- `apply()` 规则：`is-sidebar-collapsed = !isOverlay() && collapsedValue()`；`is-sidebar-drawer-open = isOverlay() && drawerOpen`。

### 1.2 七个页面 head 同步引入

在 `index / capture / events / cameras / plans / agent / system` 七页的 `</head>` 之前各插入一行（均为第 13 行）：

```html
<script src="js/core/sidebarState.js"></script>
```

未加 `defer`、未加 `async`；未改动 head 内其他任何标签，未改动菜单、顶栏、业务脚本与接口。

### 1.3 `前端/tools/verify-ui.js` 新增独立 section

在「六项严格交互规则」之后、`catch` 之前新增 `section('侧栏状态与持久化')`，含简报规定的三项默认状态断言（1440 展开 + 模块已加载 / 1000 收起且仍为 rail / 390 overlay 且 drawer 关闭），代码与简报 Step 1 逐字一致。

本任务**未**实现 rail 按钮、动画或 overlay 交互（属后续任务），也未新增任何 CSS。

---

## 2. RED / GREEN 命令与关键输出

### 2.1 RED（先写失败测试，未实现）

命令：

```bash
cd 前端 && node tools/verify-ui.js
```

关键输出（退出码 1）：

```
=== 侧栏状态与持久化 ===
  ✘ 1440 默认展开且状态模块已加载  —— {"api":false,"collapsed":false,"overlay":false,"drawer":false}
  ✘ 1000 默认收起且仍为 rail  —— {"collapsed":false,"overlay":false}
  ✘ 390 默认 overlay 且 drawer 关闭  —— {"collapsed":false,"overlay":false,"drawer":false}

通过 101 项，失败 3 项
```

与简报预期一致：新增三项失败（`api:false` / class 断言失败），原有 101 项保持通过。

### 2.2 GREEN（实现后）

命令：

```bash
cd 前端 && node tools/verify-ui.js
```

关键输出（退出码 0）：

```
=== 侧栏状态与持久化 ===
  ✔ 1440 默认展开且状态模块已加载  —— {"api":true,"collapsed":false,"overlay":false,"drawer":false}
  ✔ 1000 默认收起且仍为 rail  —— {"collapsed":true,"overlay":false}
  ✔ 390 默认 overlay 且 drawer 关闭  —— {"collapsed":false,"overlay":true,"drawer":false}

通过 104 项，失败 0 项
```

101 项原有断言 + 3 项新增断言 = 104 项，全部通过。

### 2.3 兼容性检查

命令：

```bash
cd 前端 && node tools/check-compat.js
```

关键输出（退出码 0）：

```
  ✔ JS 未使用 Chromium 80 禁用语法
  ✔ CSS 未使用禁用特性（inset / gap / aspect-ratio / :focus-visible）
  ✔ 无外链（仅允许 127.0.0.1:8788）
  ✔ 界面与数据无设备名称 / IP / 会话 / 远端路径
  ✔ 无外链图片
  ✔ 启动-控制面.bat 为 CRLF  —— LF=9 CRLF=9
  ✔ 启动-控制面.bat 为 GBK 且中文可解码
  ✔ 启动-控制面.bat 不含控制字符（尤其 BEL 0x07）
  ✔ 启动-控制面.bat 反斜杠数量 > 0  —— 0x5C 数量 2
  ✔ 启动-控制面.bat 含预期脚本路径 server\api_server.py
  ✔ 全部页面显式引入扩展契约与控制面 mock（Q-A1）

通过 11 项，失败 0 项
```

---

## 3. 修改文件

| 类型 | 文件（相对 `部署/`） | 变更 |
|---|---|---|
| 新增 | `前端/web/js/core/sidebarState.js` | 94 行，ES5 同步状态模块（UTF-8 无 BOM，LF，与 `js/core/` 现有文件一致） |
| 修改 | `前端/web/index.html` | head 第 13 行插入 script（+1 行） |
| 修改 | `前端/web/capture.html` | 同上 |
| 修改 | `前端/web/events.html` | 同上 |
| 修改 | `前端/web/cameras.html` | 同上 |
| 修改 | `前端/web/plans.html` | 同上 |
| 修改 | `前端/web/agent.html` | 同上 |
| 修改 | `前端/web/system.html` | 同上 |
| 修改 | `前端/tools/verify-ui.js` | 尾部新增「侧栏状态与持久化」section（+25 行，837 → 862 行） |

未新增任何依赖；未触碰 `01-视频网电脑-部署包`、`02-香橙派-部署包`、`前端/server`、业务 JS/CSS、接口与菜单/顶栏。

---

## 4. 自审

1. **与基线逐文件比对**：`.superpowers/.../task-1-baseline/` 快照与改动前工作区 8 个文件全部 `SAME`（说明改动期间无并发写入）。改动后 `diff -u` 结果：7 个 HTML 各仅 +1 行 `<script src="js/core/sidebarState.js"></script>`；`verify-ui.js` 仅在尾部追加新 section，未改动任何既有断言。`new-files.txt` 记录 `sidebarState.js absent at baseline`，与现状一致。
2. **源码一致性**：用脚本把简报 Step 3 代码块（第 60–153 行）与落盘文件逐行比对，结果 `IDENTICAL: true`（94 行）。
3. **ES5 合规**：`node --check` 通过；`check-compat` 的「JS 未使用 Chromium 80 禁用语法」通过；文件内无 `=>`、`?.`、`??`、`async/await`、`import/export`、`.flat(`、`Object.fromEntries`。
4. **引入方式**：7 页均为 `<script src="js/core/sidebarState.js"></script>`，无 `defer`/`async`，位于 `</head>` 之前；实测 7 页 `document.documentElement.className` 在 1440 下为空（未误加 class），`TRIP.sidebarState` 7 个方法齐全，页面 `errors=[]`（无异常、无 console.error、无 Log error）。
5. **命名空间安全**：`js/core/namespace.js` 使用 `global.TRIP = global.TRIP || {}`、`js/api/index.js` 使用 `window.TRIP = window.TRIP || {}`，均不会覆盖 head 阶段挂载的 `TRIP.sidebarState`；实测 7 页 `TRIP.sidebarState` 与 `TRIP.api` 共存正常。
6. **行为实测（临时浏览器 profile，不落盘任何仓库文件）**：
   - 1440 rail：`toggleCollapsed()` → `collapsed:true` 且 `stored:"1"`；`setCollapsed(false)` → `stored:"0"`；`openDrawer()` 在 rail 下为空操作。
   - 390 overlay：`get().mode === "overlay"`，`openDrawer()` → `is-sidebar-drawer-open` 为真，`closeDrawer()` 复位；`setCollapsed(true)` 在 overlay 下为空操作（class 不生效、存储不变）。
   - 1000 rail：默认 `collapsed:true`；`toggleCollapsed()` 后 `stored:"0"`。
   - 跨页持久化：写入 `stored:"1"` 后新开页面读到同一偏好并生效。
   - 全程 `errors []`。
7. **回归**：原有 101 项断言在 GREEN 运行中全部通过；新模块只写 `html` class，当前无任何 CSS 消费这三个 class，因此不产生视觉变化。
8. **未越界**：未实现 rail 按钮/动画/overlay 交互；未改菜单、顶栏、业务、接口、部署包；未新增依赖；未派发子代理，未做独立 reviewer。

---

## 5. 问题 / 风险

1. **测试副作用（需知悉）**：`verify-ui.js` 的既有 `shot()` 会把截图写入 `前端/验收截图/`。RED 与 GREEN 两次运行共重写 25 个 `UI-严格-*.png`（均为既有文件名，无新增文件名）。这是简报强制要求的验证命令的固有行为，未触发任何部署包同步/清理动作。
2. **`get().collapsed` 在 overlay 下仍返回偏好值**：`collapsedValue()` 不感知 overlay，故 390 下 `get()` 可能返回 `{mode:'overlay', collapsed:true}`，而 `is-sidebar-collapsed` class 不会加。后续任务（Task 3/4）判定「是否收起」应读取 `mode` / class，而非直接用 `get().collapsed`。
3. **偏好只在模块加载时读一次**：未监听 `storage` 事件，多标签页同时修改偏好不会实时同步到已打开页面（当前无任何调用方写入，属预期；如后续需要跨标签同步需另行扩展）。
4. **持久化键全局共享**：`trip.sidebar.collapsed` 为 file:// 同源共享，7 页共用同一偏好（符合设计）；`setCollapsed` 一旦被后续任务接入，测试若在同一浏览器 profile 内写入偏好，会影响后续页面的默认状态断言——新增测试需注意清理或使用独立 profile。
5. **首帧 class 与未来 CSS 的耦合**：目前三个 class 无消费者；Task 3/4 接入 CSS 后需保证 641–1199 与 ≤640 的断点常量与 CSS 媒体查询保持一致，否则会出现状态与样式错位。
6. **未做真实设备/部署包验证**：按约束未执行任何真实截图、同步或清理操作，部署包内容与改动前完全一致。

---

## 6. Fix Round 1（审查项修复）

- 状态：完成。4 项审查项全部修复；`node tools/verify-ui.js` 通过 114 项 / 失败 0 项，`node tools/check-compat.js` 通过 12 项 / 失败 0 项。
- 本轮基线快照：`.superpowers/sdd/2026-12-10-sidebar-collapsible/task-1-fix-baseline/`（改动前的 `sidebarState.js` / `verify-ui.js` / `check-compat.js` 副本）。
- 非 git 仓库，未创建任何 commit；未派发子代理；未引入依赖。

### 6.1 审查项 1：`get()` 在 overlay 下与 class 语义不一致

`前端/web/js/core/sidebarState.js`（94 → 103 行）新增两个「生效值」函数，`apply()` 与 `get()` 改为共用同一来源，保证返回值与 `html` class 永远同源：

```js
/* 生效值必须与 class 语义一致：overlay 下既不加 collapsed class，也不加 drawer-open class */
function effectiveCollapsed() { return !isOverlay() && collapsedValue(); }
function effectiveDrawerOpen() { return isOverlay() && drawerOpen; }
```

- `get().collapsed` 现与 `html.is-sidebar-collapsed` 完全一致：overlay 下恒为 `false`，rail 下返回真实值（持久化偏好或断点默认）。
- `get().drawerOpen` 一并改为 `isOverlay() && drawerOpen`，与 `html.is-sidebar-drawer-open` 同源（此前返回原始内存值，在「overlay 变 rail 但 resize 事件尚未派发」的窗口内会与 class 不符）。
- `setCollapsed` / `toggleCollapsed` / `openDrawer` / `closeDrawer` 的 overlay/rail 空操作语义、写入语义、resize 复位逻辑、断点常量、持久化键均**未改动**；仍是纯 ES5（`var` / `function` / `try-catch`，无 `=>` / `?.` / `??` / `async`），`check-compat` 语法基线通过。
- 原报告第 5 节风险 2「`get().collapsed` 在 overlay 下仍返回偏好值」**已关闭**。

### 6.2 审查项 2：断言前清除 `trip.sidebar.collapsed`

`前端/tools/verify-ui.js` 的 `section('侧栏状态与持久化')` 开头新增 `cleaner` 页面（`index.html`，1440×900），在任何断言之前执行
`localStorage.removeItem("trip.sidebar.collapsed")` 并断言删除结果（`断言前已清除 trip.sidebar.collapsed 持久化偏好`）。
模块只在加载时读一次偏好，所以清理必须发生在被测页面 `open()` 之前——这正是后续任务写入偏好后不再产生顺序依赖的原因。
section 末尾再用同一个 `cleaner` 页面清一次，避免本轮写入的偏好泄漏给后续任务。

### 6.3 审查项 3：新增 10 项真实自动化断言

全部为浏览器内实时读取 `classList` / `localStorage` / `TRIP.sidebarState.get()`，并含跨页面导航，不是静态字符串比对：

| # | 断言 | 覆盖点 |
|---|---|---|
| 1 | `断言前已清除 trip.sidebar.collapsed 持久化偏好` | 审查项 2 |
| 2 | `无持久化时 resize 1440→1000→390→1440 默认 class 实时变化` | 同一页面 `setViewport` 连续四档，断言 `collapsed/overlay/drawer` 逐档翻转且 `stored` 全程为 `null`（证明 resize 不写存储） |
| 3 | `overlay 下 setCollapsed / toggleCollapsed 为空操作` | 390 下调用后 `get()`、三个 class、`stored` 全部不变 |
| 4 | `openDrawer / closeDrawer 与 get() 结构符合契约` | `openDrawer→drawerOpen:true` 且 class 为真；`closeDrawer` 复位；`Object.keys(get()).sort()` 为 `collapsed,drawerOpen,mode`；类型 `string,boolean,boolean`；7 个导出成员类型与 `KEY` 字符串 |
| 5 | `rail 下 setCollapsed(true) 写入 "1" 且 class 生效` | `stored==="1"`、class 为真；同页顺带证明 rail 下 `openDrawer()` 为空操作 |
| 6 | `跨页面读取到 setCollapsed(true) 的持久化偏好（rail 保持真实值）` | 另开 `capture.html` 读到 `stored:"1"` 且 `get().collapsed===true` |
| 7 | `overlay 下即使持久化 collapsed=1，get().collapsed 与 class 均为 false` | 另开 `events.html`（390）：`stored:"1"` 但 `get().collapsed===false`、class 为假 —— 审查项 1 的回归护栏 |
| 8 | `rail 下 setCollapsed(false) 写入 "0" 且 class 复位` | `stored==="0"`、class 复位 |
| 9 | `跨页面读取到 setCollapsed(false) 的持久化偏好` | 另开 `agent.html` 读到 `stored:"0"` 且 `get().collapsed===false` |
| 10 | `localStorage getter 抛错时 setCollapsed 不抛错且 class 正确` | 用 `Object.defineProperty(window,"localStorage",{get(){throw}})` 屏蔽存储：先证明 getter 确实抛错（`blocked:true`），再证明 `setCollapsed(true/false)` 不抛错（`threw:false`）且 class 依次为真/假，最后用原始描述符还原 |

实现细节（踩坑记录）：

- **resize 断言必须等事件真正派发**。实测 `Emulation.setDeviceMetricsOverride` 返回后立刻 `eval`，读到的是上一档的滞后状态（`innerWidth` 已更新但模块的 `resize` 监听尚未执行）。因此在页面内挂一个 `window.__sbResizes` 计数器（注册在模块监听之后），每档 `setViewport` 后 `waitFor('window.__sbResizes >= N')` 再取样，避免断言被时序掩盖。
- **还原 `localStorage` 不能用 `delete`**。Chrome 中 `localStorage` 是 `window` 的自有可配置访问器，`delete window.localStorage` 会把访问器整体删掉（之后 `typeof window.localStorage === "undefined"`）。改为保存 `Object.getOwnPropertyDescriptor` 再 `Object.defineProperty` 还原，断言里同时校验 `restored === "object"`。
- 断言顺序刻意安排为「默认状态 → resize → overlay 空操作 → drawer → 写入/跨页读取 → 存储抛错」，写入类操作排在所有默认态断言之后，section 末尾统一清理。

### 6.4 审查项 4：7 页同步引入的静态护栏

`前端/tools/check-compat.js` 尾部追加第 8 项（161 → 184 行），**未改动、未放宽任何既有 11 项**（顺序、名称、判定逻辑均逐字保留）：

- 校验 `web/js/core/sidebarState.js` 模块文件存在；
- 逐一读取 `index / capture / events / cameras / plans / agent / system` 七页，用 `/<script\b[^>]*\bsrc\s*=\s*["'][^"']*sidebarState\.js["'][^>]*>/gi` 抓取引入标签；
- 缺失记为「未引入」；任一标签命中 `/\s(defer|async)(\s*=|\s|>)/i` 记为「使用了 defer/async」。

护栏非空转已实测：临时给 `cameras.html` 的标签加 `defer` 后，`check-compat` 输出
`✘ 七个页面均同步引入 js/core/sidebarState.js 且无 defer/async —— cameras.html 使用了 defer/async：<script src="js/core/sidebarState.js" defer>`，
`通过 11 项，失败 1 项`，退出码 1；还原后恢复 `通过 12 项，失败 0 项`。

### 6.5 覆盖测试命令与输出

```bash
cd 前端 && node tools/verify-ui.js
```

退出码 0。`侧栏状态与持久化` section 全部输出：

```
=== 侧栏状态与持久化 ===
  ✔ 断言前已清除 trip.sidebar.collapsed 持久化偏好  —— true
  ✔ 1440 默认展开且状态模块已加载  —— {"api":true,"collapsed":false,"overlay":false,"drawer":false}
  ✔ 1000 默认收起且仍为 rail  —— {"collapsed":true,"overlay":false}
  ✔ 390 默认 overlay 且 drawer 关闭  —— {"collapsed":false,"overlay":true,"drawer":false}
  ✔ 无持久化时 resize 1440→1000→390→1440 默认 class 实时变化  —— [{"w":1440,"resizes":0,"collapsed":false,"overlay":false,"drawer":false,"stored":null},{"w":1000,"resizes":1,"collapsed":true,"overlay":false,"drawer":false,"stored":null},{"w":390,"resizes":2,"collapsed":false,"overlay":true,"drawer":false,"stored":null},{"w":1440,"resizes":3,"collapsed":false,"overlay":false,"drawer":false,"stored":null}]
  ✔ overlay 下 setCollapsed / toggleCollapsed 为空操作  —— {"before":{"mode":"overlay","collapsed":false,"drawerOpen":false},"afterSet":{"mode":"overlay","collapsed":false,"drawerOpen":false},"afterToggle":{"mode":"overlay","collapsed":false,"drawerOpen":false},"collapsedClass":false,"overlayClass":true,"drawerClass":false,"stored":null}
  ✔ openDrawer / closeDrawer 与 get() 结构符合契约  —— {"opened":{"mode":"overlay","collapsed":false,"drawerOpen":true},"openClass":true,"closed":{"mode":"overlay","collapsed":false,"drawerOpen":false},"closedClass":false,"keys":"collapsed,drawerOpen,mode","types":"string,boolean,boolean","api":"string,function,function,function,function,function,function","key":"trip.sidebar.collapsed","isOverlay":true}
  ✔ rail 下 setCollapsed(true) 写入 "1" 且 class 生效  —— {"state":{"mode":"rail","collapsed":true,"drawerOpen":false},"cls":true,"drawerCls":false,"railDrawerOpen":false,"stored":"1"}
  ✔ 跨页面读取到 setCollapsed(true) 的持久化偏好（rail 保持真实值）  —— {"state":{"mode":"rail","collapsed":true,"drawerOpen":false},"cls":true,"stored":"1"}
  ✔ overlay 下即使持久化 collapsed=1，get().collapsed 与 class 均为 false  —— {"state":{"mode":"overlay","collapsed":false,"drawerOpen":false},"cls":false,"overlayCls":true,"stored":"1"}
  ✔ rail 下 setCollapsed(false) 写入 "0" 且 class 复位  —— {"state":{"mode":"rail","collapsed":false,"drawerOpen":false},"cls":false,"stored":"0"}
  ✔ 跨页面读取到 setCollapsed(false) 的持久化偏好  —— {"state":{"mode":"rail","collapsed":false,"drawerOpen":false},"cls":false,"stored":"0"}
  ✔ localStorage getter 抛错时 setCollapsed 不抛错且 class 正确  —— {"blocked":true,"threw":false,"err":null,"before":false,"afterTrue":true,"afterFalse":false,"restored":"object"}

通过 114 项，失败 0 项
```

计数：原有 101 项 + Task 1 原有 3 项 + 本轮新增 10 项 = 114 项，全部通过。

```bash
cd 前端 && node tools/check-compat.js
```

退出码 0：

```
  ✔ JS 未使用 Chromium 80 禁用语法
  ✔ CSS 未使用禁用特性（inset / gap / aspect-ratio / :focus-visible）
  ✔ 无外链（仅允许 127.0.0.1:8788）
  ✔ 界面与数据无设备名称 / IP / 会话 / 远端路径
  ✔ 无外链图片
  ✔ 启动-控制面.bat 为 CRLF  —— LF=9 CRLF=9
  ✔ 启动-控制面.bat 为 GBK 且中文可解码
  ✔ 启动-控制面.bat 不含控制字符（尤其 BEL 0x07）
  ✔ 启动-控制面.bat 反斜杠数量 > 0  —— 0x5C 数量 2
  ✔ 启动-控制面.bat 含预期脚本路径 server\api_server.py
  ✔ 全部页面显式引入扩展契约与控制面 mock（Q-A1）
  ✔ 七个页面均同步引入 js/core/sidebarState.js 且无 defer/async

通过 12 项，失败 0 项
```

辅助命令：`node --check web/js/core/sidebarState.js && node --check tools/verify-ui.js && node --check tools/check-compat.js` → `SYNTAX OK`。

### 6.6 本轮修改文件

| 类型 | 文件（相对 `部署/`） | 变更 |
|---|---|---|
| 修改 | `前端/web/js/core/sidebarState.js` | 94 → 103 行；新增 `effectiveCollapsed` / `effectiveDrawerOpen`，`apply()` 与 `get()` 共用（审查项 1） |
| 修改 | `前端/tools/verify-ui.js` | 862 → 1022 行（+160，**0 删除**）；仅在「侧栏状态与持久化」section 内追加清理页与 10 项断言（审查项 2、3） |
| 修改 | `前端/tools/check-compat.js` | 161 → 184 行（+23）；尾部追加第 8 项静态护栏（审查项 4） |

未改动：7 个 HTML（`cameras.html` 的临时 `defer` 注入已还原）、业务 JS/CSS、接口、菜单/顶栏、`前端/server`、`01-视频网电脑-部署包`、`02-香橙派-部署包`。未新增任何文件到仓库（探针脚本全部用 `node -e` 内联执行，浏览器 profile 为系统临时目录并已自动清理）。

### 6.7 自审

1. **与本轮基线逐文件比对**（`diff -u` 对 `task-1-fix-baseline/`）：
   - `sidebarState.js`：仅 `apply()` / `get()` 与新增两个函数，9 行新增、4 行替换，无其他改动；
   - `check-compat.js`：单个 hunk `@@ -156,6 +156,29 @@`，纯追加，既有 11 项的名称、顺序、判定逻辑逐字未动；
   - `verify-ui.js`：两个 hunk `@@ -828,6 +828,19 @@` 与 `@@ -850,6 +863,153 @@`，**删除行数为 0**——原有 101 项断言与 Task 1 原有 3 项断言逐字保留。
2. **`cameras.html` 还原复核**：与 `task-1-baseline/web/cameras.html` 做 `diff -u`，结果仍只有 `+<script src="js/core/sidebarState.js"></script>` 一行，护栏负例测试未残留任何改动。
3. **ES5 合规**：`node --check` 通过；`check-compat` 的「JS 未使用 Chromium 80 禁用语法」通过；模块内无 `=>` / `?.` / `??` / `async` / `import` / `export` / `.flat(` / `Object.fromEntries`。
4. **断言非空转**：护栏用临时 `defer` 注入证明会失败（退出码 1）；新断言 2/7 分别从「resize 实时性」与「overlay + 持久化 true」两个方向覆盖审查项 1，若把 `get()` 改回 `collapsedValue()`，第 7 项与第 3 项会立即失败。
5. **回归**：114 项全部通过，无一项既有断言退化；新模块只写 `html` class，当前仍无 CSS 消费这三个 class，不产生视觉变化。
6. **副作用知悉**：`verify-ui.js` 的既有 `shot()` 会重写 `前端/验收截图/` 下的 25 个 `UI-严格-*.png`（文件名全部为脚本内固定常量，本次运行未新增任何文件名；目录当前共 272 个文件）。这是强制验证命令的固有行为，未触发任何部署包同步/清理。
7. **未越界**：未实现 rail 按钮 / 动画 / overlay 交互 / 任何 CSS；未改业务、接口、部署包；未新增依赖；未派发子代理；无 git、未 commit。
8. **class 无消费者复核**：全仓搜索 `is-sidebar-collapsed` / `is-sidebar-overlay` / `is-sidebar-drawer-open`，仅 `sidebarState.js` 三处写入，无任何 CSS / HTML 消费方，因此本轮改动不产生视觉变化。

### 6.8 本轮遗留关注点

1. **`get()` 与 class 现已同源**：`get().collapsed` / `get().drawerOpen` 可直接作为「是否收起 / 抽屉是否打开」的判定依据，后续任务（Task 3/4）无需再绕开 `get()` 读 class。
2. **偏好仍只在模块加载时读一次**：未监听 `storage` 事件，多标签页不实时同步（当前无调用方写入，属预期）。
3. **跨页断言依赖 file:// 同源共享 localStorage**：已实测成立；若未来把页面改为 http 同源或加 `--disable-local-storage`，第 6/7/9 项需要相应调整。
4. **断点常量仍需与未来 CSS 对齐**：`OVERLAY_QUERY = '(max-width: 640px)'`、`MEDIUM_QUERY = '(min-width: 641px) and (max-width: 1199px)'` 尚无 CSS 消费者，Task 3/4 接入样式时必须保持一致。

