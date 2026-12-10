# Task 5 报告：全量回归与视觉证据

- 计划：`docs/superpowers/plans/2026-12-10-sidebar-collapsible.md`
- 执行日期：2026-12-10
- 工作目录：`D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署`（无 `.git`，未做任何 commit）

---

## 1. 新增截图及路径

四张证据截图，全部使用新前缀 `UI-侧栏-`，未覆盖任何历史文件（`前端/验收截图/` 文件总数 272 → 276，恰好 +4）：

| 截图 | 绝对路径 | 大小 | 页面变量 |
|---|---|---|---|
| 展开态 1440×900 | `D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署\前端\验收截图\UI-侧栏-展开-1440x900.png` | 141612 B | `wide` |
| 收起态 1000×800 | `D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署\前端\验收截图\UI-侧栏-收起-1000x800.png` | 84188 B | `medium` |
| overlay 关闭 390×844 | `D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署\前端\验收截图\UI-侧栏-overlay关闭-390x844.png` | 50723 B | `narrow` |
| overlay 打开 390×844 | `D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署\前端\验收截图\UI-侧栏-overlay打开-390x844.png` | 31959 B | `overlay` |

### 逐张目检结论（Read 工具实际查看 PNG）

| 检查项 | 展开 1440×900 | 收起 1000×800 | overlay 关闭 390×844 | overlay 打开 390×844 |
|---|---|---|---|---|
| 顶栏未移动 | 通过（顶栏通栏贴顶，品牌/健康/待处置 5/12/数据异常 2/数据时间/模拟数据/刷新齐全） | 通过（顶栏同样通栏贴顶，rail 只压缩主区） | 通过（顶栏贴顶，最左为侧栏触发器） | 通过（顶栏仍在顶部，触发器可见可点） |
| 菜单顺序未变 | 通过（总览→截图→同步→YOLO 识别→大模型分析→仿真与 ToT→建议→事件中心→通道与桩号→智能体→系统，共 11 项 + 收起导航） | 通过（11 个图标顺序与展开态一致） | 不适用（侧栏按设计离屏） | 通过（11 项顺序与展开态一致，底部为「关闭导航」） |
| 事件数字可见 | 通过（事件中心右侧红色 `5`） | 通过（事件中心图标右上角红色 `5`） | 不适用（侧栏离屏，主区仍有「5 起 待处置事件」） | 通过（事件中心右侧红色 `5`） |
| 无文字换行 | 通过（导航文字单行；卡片内为既有自然换行） | 通过（rail 只剩图标，无文字） | 通过（顶栏品牌省略号截断，非换行） | 通过（导航文字全部单行） |
| 无横向溢出 | 通过 | 通过 | 通过 | 通过（抽屉 280px + 遮罩，主区未被挤压） |
| 流水线仅自然重排 | 通过（3 列） | 通过（2 列） | 通过（1 列） | 通过（1 列，被遮罩压暗） |

补充证据（字节级比对）：

- `UI-侧栏-收起-1000x800.png` 与本次运行产出的既有 `UI-严格-总览-1000x800.png` **字节完全一致**（`cmp` 无差异）。
- `UI-侧栏-overlay关闭-390x844.png` 与既有 `UI-严格-窄屏导航-390x844.png` **字节完全一致**。

即：新增证据与既已被断言覆盖的状态渲染完全相同，没有引入任何新渲染差异。

---

## 2. 命令与完整通过/失败计数

| # | 命令（工作目录 `前端/`） | 退出码 | 通过 | 失败 | 日志 |
|---|---|---|---|---|---|
| 1 | `node tools/verify-ui.js` | 0 | **158** | **0** | `.superpowers/sdd/2026-12-10-sidebar-collapsible/task-5-verify-ui.log` |
| 2 | `node tools/smoke-api.js` | 0 | **263** | **0** | `.../task-5-smoke-api.log` |
| 3 | `node tools/check-mock.js` | 0 | **22** | **0** | `.../task-5-check-mock.log` |
| 4 | `node tools/check-control-plane.js`（未加 `--screen`） | 0 | **90** | **0** | `.../task-5-check-control-plane.log` |
| 5 | `node tools/check-compat.js` | 0 | **12** | **0** | `.../task-5-check-compat.log` |
| 6 | `node tools/verify-web.js` | 0 | **218** | **0** | `.../task-5-verify-web.log` |

- 六条命令全部 0 失败；所有日志中 `✘` 出现次数均为 0。
- verify-ui 的 158 项与 Task 4 结束时的 158/158 完全一致——本次只增加截图，没有新增或修改任何断言。
- 简报中的预期数字（原有 101 项 / check-compat 11 项）是计划编写时的旧基线；实际基线为 verify-ui 158、check-compat 12，与任务交接说明一致。
- Step 5「无暗色与无依赖回归」由第 5 行覆盖：外链、禁用语法、设备禁词、七个页面同步引入 `js/core/sidebarState.js` 均通过。

verify-ui 实际执行的 section（来自日志）：

```
视口 1920x1080 / 1366x768 / 1000x800 / 768x900 / 390x844
侧栏同页 hash 与跨页过渡 / 动效实测（采样 computed style） / 六项严格交互规则
侧栏状态与持久化 / Rail 布局、触发器与徽标 / 展开收起动效与连续切换
窄屏 overlay 抽屉 / 最终视觉证据
```

---

## 3. 文件

### 修改（唯一）

- `D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署\前端\tools\verify-ui.js`
  - 仅在 `finally` 之前的末尾（`await cleaner.eval(CLEAR_PREF);` 之后）**追加 23 行**，新增 `=== 最终视觉证据 ===` 段与四张截图调用。
  - `diff -u` 对比 `.superpowers/sdd/2026-12-10-sidebar-collapsible/task-5-baseline/tools/verify-ui.js`（基线快照，修改前已确认与工作副本字节一致）：**只有新增行，无任何删除或修改行**，未触碰任何 `check(...)`。

### 新增（测试产物）

- `前端/验收截图/UI-侧栏-展开-1440x900.png`
- `前端/验收截图/UI-侧栏-收起-1000x800.png`
- `前端/验收截图/UI-侧栏-overlay关闭-390x844.png`
- `前端/验收截图/UI-侧栏-overlay打开-390x844.png`

### 未改动（已核验）

- `前端/web/**`：用 `find web -newermt "2026-12-10 02:46"` 检查，结果为空——**没有任何生产代码被修改**。
- `前端/tools/` 下**源码文件**除 `verify-ui.js` 外无任何变更（`find` 按 mtime 核验）。
  - 修正说明：本轮此前写作「`前端/tools/` 下除 `verify-ui.js` 外无文件被修改」，该表述不准确——`前端/tools/.shots/` 下的 PNG 在基线运行中被重写。
  - `前端/tools/.shots/` 是 `verify-web.js` 的**常规重写产物**，不是源码：`verify-web.js` 中 `const SHOTS = path.join(ROOT, 'tools', '.shots')`，`verify-ui.js` 全文不引用 `.shots`。
  - 结论：源码层面仅 `verify-ui.js` 一处变更；`tools/.shots/` 属工具既有的同名覆盖行为，与本次改动无关。
- `前端/验收截图/` 中的历史文件（A1/B1/B2/C1…、UI-润色-* 等）未被覆盖或删除；`UI-严格-*` 25 张为 verify-ui 每次运行的常规重写产物（工具既有行为，非本次引入）。

### 证据日志（写入 sdd 任务目录，非生产代码）

`task-5-verify-ui.log` / `task-5-smoke-api.log` / `task-5-check-mock.log` / `task-5-check-control-plane.log` / `task-5-check-compat.log` / `task-5-verify-web.log`，均位于 `.superpowers/sdd/2026-12-10-sidebar-collapsible/`。

---

## 4. 自审

### 与简报的偏差（1 处，已披露）

简报给出的 5 行是：

```js
await shot(wide, 'UI-侧栏-展开-1440x900');
await shot(medium, 'UI-侧栏-收起-1000x800');
await shot(narrow, 'UI-侧栏-overlay关闭-390x844');
await overlay.click('#topbar-sidebar-toggle');
await shot(overlay, 'UI-侧栏-overlay打开-390x844');
```

实际落地为同一批截图名 + 同样四张图，但多了两类**非断言**的辅助行：

1. 每个页面截图前 `Page.send('Page.bringToFront')`。
   原因：`wide` / `medium` / `narrow` / `overlay` 都是本轮早已打开、之后被新 target 挤到后台的标签页；`shot()` 只 sleep 后直接 `Page.captureScreenshot`，后台标签页的合成帧不可靠，证据可能失真。`open()` 本身对每个新页面都做了 `bringToFront`，这里只是把同一保证补齐。
2. `overlay` 在点击前先发一次真实 Escape 关闭。
   原因：套件末尾 `overlay` 仍停在「抽屉打开」态（上面「Escape 让位给弹窗」「Escape 让位给右侧详情抽屉」两段都要求 overlay 保持打开）。若直接按简报点击触发器，实际效果是**关闭**抽屉，`UI-侧栏-overlay打开` 证据会变成关闭态。补的 Escape 走的是 `closeSidebarDrawer()` 完整路径（释放背景隔离、归还焦点），随后再按简报真实点击 `#topbar-sidebar-toggle` 打开。

两处都不新增、不删除、不放宽任何断言（`diff` 中无 `check(` 改动），仅保证证据语义正确。

### 硬约束逐条核对

| 约束 | 结果 |
|---|---|
| 按简报增加四张证据截图 | 完成（前缀 `UI-侧栏-`，4 张） |
| 完整运行 verify-ui | 完成，158/0，exit 0 |
| 完整运行五项基线 | 完成，263 / 22 / 90 / 12 / 218，全部 0 失败 |
| 不得放宽任何断言 | 满足，`diff` 仅有新增行，无 `check(` 改动；通过数与 Task 4 相同（158） |
| 不触发真实截图/同步/清理 | 满足，`check-control-plane.js` 未加 `--screen`；未执行任何真实截图/同步/清理动作 |
| 不派发子代理 | 满足，全程本会话直接执行 |
| 无 git 不 commit | 满足，目录无 `.git`，未执行任何 git 命令 |
| 截图使用新前缀、不覆盖历史 | 满足，目录文件数 272 → 276，恰好 +4 |
| 只允许修改 `前端/tools/verify-ui.js` | 满足，生产代码零改动（`find` 核验） |

### 证据可信度

- 截图由真实无头 Chrome 渲染后落盘，并由 Read 工具逐张目检，非推断。
- 两张新截图与既有断言覆盖的截图字节一致，交叉印证渲染无差异。
- 六条命令的日志完整保留，可复核。

---

## 5. 风险

1. **证据块依赖执行顺序**：`wide` / `medium` / `narrow` / `overlay` 是套件中途打开且一直未关闭的页面。若后续任务在这些页面打开后新增交互、或提前关闭它们，末尾的证据块会截到别的状态甚至抛错。当前把证据块放在整个 `try` 的最后、且只新增不改动断言，风险被限制在「证据截图」层面，不影响任何断言结果。
2. **`bringToFront` 依赖**：若未来 Chrome 行为变化导致后台标签页截图需要额外参数，证据可能变空白。当前四张均已目检确认内容正确。
3. **overlay 打开证据依赖 Escape 可用**：末尾状态无弹窗、无右侧详情抽屉，Escape 可正常关闭。若后续在末尾之前遗留模态层，Escape 会让位而不关闭，随后的点击就会把抽屉关掉，证据会变成关闭态（且不会有断言失败提示）。当前状态已核验。
4. **1000×800 顶栏品牌被省略号截断**（`溧阳交警 · TRIP 路网…`）：顶栏通栏、不受 rail 宽度影响，属既有响应式行为，非侧栏回归；`UI-严格-顶栏-1000x800` 相关断言全部通过。
5. **Task 4 遗留的次要问题仍未处理**（本次范围外）：overlay 打开时全局 `R` / `/` 快捷键仍可能脚本点击或聚焦背景；hash 重绘后的焦点恢复未显式向更高层模态让位；焦点陷阱在「聚焦下一个节点失败」时会吞掉 Tab。
6. **`UI-严格-*` 25 张截图被本次运行重写**：这是 verify-ui 的既有行为（同名覆盖），非本次改动引入；如需保留某一轮的历史 `UI-严格-*` 快照，需在跑之前另存副本。

---

## 6. Fix Round 1（2026-12-10）

范围：仅 `前端/tools/verify-ui.js`；不修改生产代码；不新增/删除/放宽断言；不覆盖历史截图；未派发子代理；目录无 `.git`，未执行任何 git 命令。

### 6.1 修复内容

1. **四张证据截图前增加真实状态守卫**（末尾「最终视觉证据」块内）：
   - 新增 `EVIDENCE_STATE` 表达式与 `guardEvidence(page, label, expect)`，读页面**真实运行态** `TRIP.sidebarState.get()`（`mode` / `collapsed` / `drawerOpen`），并与 `html` 上三个 class 交叉核对（`is-sidebar-collapsed` / `is-sidebar-overlay` / `is-sidebar-drawer-open` 必须与 API 自洽，自洽不成立同样算不符）。
   - 守卫紧贴每张 `shot()` 之前（`Page.bringToFront` 之后，守卫之后只剩截图）：
     - `wide` → `mode=rail` 且 `collapsed=false`（展开/rail）
     - `medium` → `mode=rail` 且 `collapsed=true`（收起/rail）
     - `narrow` → `mode=overlay` 且 `drawerOpen=false`（overlay 关闭）
     - `overlay` → `mode=overlay` 且 `drawerOpen=true`（overlay 打开）
   - 不符即 `throw new Error('证据前置状态不符：' + label + ' 期望 …，实际 …')`，由**现有** `catch` 记为「验证过程未中断」失败；正常路径不新增任何 `check()`，通过总数仍为 **158**。
   - overlay 分支在点击触发器后补 `await sleep(320)` 再守卫，避免读到过渡中间态。
2. **证据块注释写明前置条件**：断言之后 `wide` / `medium` / `narrow` 不再被触碰（只做 `Page.captureScreenshot`，不点击、不改视口、不写偏好）；当前 `sidebarState` 只监听 `resize`，**没有 `storage` 事件监听**，因此其它标签页清/写 `localStorage`（含上面 `cleaner` 的 `CLEAR_PREF`）不会同步到它们；**后续若给 `sidebarState` 增加跨标签（storage 事件）同步，必须重新验证本证据块的前置状态**。
3. **报告表述修正**：第 3 节「`前端/tools/` 下除 `verify-ui.js` 外无文件被修改」已改为——源码仅 `verify-ui.js` 变更；`前端/tools/.shots/` 为 `verify-web.js` 的常规重写产物（`verify-web.js` 中 `SHOTS = path.join(ROOT, 'tools', '.shots')`，`verify-ui.js` 全文不引用 `.shots`）。

### 6.2 命令与输出（工作目录 `前端/`）

| # | 命令 | 退出码 | 通过 | 失败 | 日志 |
|---|---|---|---|---|---|
| 1 | `node tools/verify-ui.js`（修复后） | 0 | **158** | **0** | `.../task-5-fix-verify-ui.log` |
| 2 | `node tools/verify-ui.js`（守卫负向自测：故意把 `wide` 期望写成 `collapsed=true`） | 1 | 158 | **1** | `.../task-5-fix-guard-negative.log` |
| 3 | `node tools/verify-ui.js`（负向自测回滚后复跑，**最终态**） | 0 | **158** | **0** | `.../task-5-fix-verify-ui.log` |

第 3 次（最终态）尾部输出：

```
=== 最终视觉证据 ===

通过 158 项，失败 0 项
```

`✘` 出现次数 0；`✔/✘` 行数 158（与修复前基线完全一致）。

第 2 次（负向自测）输出，证明守卫真的 `throw` 且被现有 `catch` 记录：

```
✘ 验证过程未中断  —— 证据前置状态不符：NEGTEST-故意写错的期望 期望 {"mode":"rail","collapsed":true,"drawerOpen":false}，实际 {"mode":"rail","collapsed":false,"drawerOpen":false,"cCollapsed":false,"cOverlay":false,"cDrawer":false,"w":1440}

通过 158 项，失败 1 项
```

负向自测在第一张证据之前就中断，未落盘任何 `UI-侧栏-*`（四张时间戳保持 02:59，直到最终态运行才重写为 03:02）。自测后已回滚，`cmp` 与回滚前备份字节一致（`RESTORED IDENTICAL`），文件内 `NEGTEST` 残留计数为 0。

四张证据（最终态 03:02 重写，字节大小与修复前完全一致，已用 Read 逐张复检）：

| 截图 | 大小 | 目检结论 |
|---|---|---|
| `UI-侧栏-展开-1440x900.png` | 141612 B | 侧栏展开、11 项导航文字单行、事件中心红色 `5`、顶栏通栏贴顶、流水线 3 列 |
| `UI-侧栏-收起-1000x800.png` | 84188 B | rail 仅剩图标、图标右上角红色 `5`、顶栏未移动、流水线 2 列 |
| `UI-侧栏-overlay关闭-390x844.png` | 50723 B | 侧栏离屏、顶栏最左为触发器、主区 1 列无横向溢出 |
| `UI-侧栏-overlay打开-390x844.png` | 31959 B | 抽屉 280px + 遮罩、11 项顺序不变、底部「关闭导航」、焦点在「总览」 |

`前端/验收截图/` 文件总数仍为 **276**（未新增、未删除、未覆盖历史文件）。

### 6.3 文件

**修改（唯一源码变更）**

- `D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署\前端\tools\verify-ui.js`
  - 相对修复前快照 `.superpowers/sdd/2026-12-10-sidebar-collapsible/task-5-fix-baseline/tools/verify-ui.js`：**+38 行 / -0 行**，全部集中在末尾证据块；行数 1591 → 1634。
  - 实际 `check(` **调用**数 110 → 110（唯一新增的 `check(` 字样位于注释文本内），未新增/删除/放宽任何断言。
  - `node --check` 语法检查通过。

**产物（工具常规重写，非源码）**

- `前端/验收截图/UI-侧栏-*.png` 4 张（同名重写，字节大小与修复前逐张一致）。
- `前端/验收截图/UI-严格-*.png`：verify-ui 既有同名覆盖行为。
- `前端/tools/.shots/*.png`：`verify-web.js` 的常规重写产物；本轮 fix 未运行 verify-web，`.shots` 内文件时间仍为 02:50（上一轮基线运行）。

**核验**

- `find . -newermt "2026-12-10 02:57" -type f -not -path "./验收截图/*"` → 仅 `./tools/verify-ui.js`；生产代码零改动。

**日志与快照（写入 sdd 任务目录，非生产代码）**

- `task-5-fix-verify-ui.log`（最终态 158/0）、`task-5-fix-guard-negative.log`（负向自测 158/1）。
- `task-5-fix-baseline/tools/verify-ui.js`（修复前）、`task-5-fix-baseline/tools/verify-ui.fixed.js`（修复后快照，与工作副本 `cmp` 一致）。

### 6.4 自审

| 约束 | 结果 |
|---|---|
| 四张证据前加真实状态守卫，不符即 throw | 满足，且经负向自测验证真的走 `throw` → `catch` |
| 正常路径不新增 `check()`，总数仍 158 | 满足（最终态 158/0；`check(` 调用数不变） |
| 注释写明三页不再被触碰 / 无 storage 监听 / 后续跨标签同步须复验 | 满足（证据块注释已写） |
| 修正「tools 下仅 verify-ui 修改」表述 | 满足（第 3 节已改，区分源码与 `tools/.shots/` 产物） |
| 不修改生产代码 | 满足（`find` 核验，仅 `tools/verify-ui.js`） |
| 不新增/删除/放宽断言 | 满足（diff 仅新增行；通过数与基线同为 158） |
| 不覆盖历史截图 | 满足（目录仍 276，`UI-侧栏-*` 同名重写字节大小不变） |
| 不派发子代理 / 无 git 不 commit | 满足 |

补充说明：

- 守卫只读页面状态，不点击、不改视口、不写偏好，因此不改变证据语义；`EVIDENCE_STATE` 返回的 `w`（`innerWidth`）仅用于失败信息诊断，不参与判定，避免把守卫写成新的布局断言。
- 原第 5 节风险 3「Escape 若让位，证据会变成关闭态且不会有断言失败提示」在本次修复后**不再成立**：该情形会被 overlay 守卫拦下并记为「验证过程未中断」失败。
- 原风险 1（证据块依赖执行顺序）仍存在，但已被守卫收窄：状态漂移不再静默产出错误证据，而是显式失败。
- 守卫读的是运行态而非「预期即事实」，因此若未来页面被改为不再暴露 `TRIP.sidebarState`（或 class 与 API 不再自洽），证据块会失败而不是产出失真证据。

