# 最终审查修复报告 — 可收起/展开动效侧栏

- 日期：2026-12-10
- 范围：最终审查 Important I-1 / I-2 / I-3 的一次性修复 wave
- 工作目录：`D:\东南大学\项目\课题组\TRIP\溧阳交警TRIP落地\部署`
- 允许修改的文件：`前端/web/js/pages/shared.js`、`前端/tools/verify-ui.js`（仅此两个）
- 提交：无（目录不是 git 仓库，按账本约定不 commit）

## 1. 结论

Status：**完成，全部通过**。

| 项 | 结果 |
|---|---|
| `node tools/verify-ui.js` | 通过 164 项，失败 0 项（基线 158 → 新增 6，原 158 项零改动、零放宽） |
| `node tools/check-compat.js` | 通过 12 项，失败 0 项 |
| 生产 JS ES5 | 通过（仅 `var` / `&&` / `||` / 属性访问；check-compat 语法基线全绿） |
| 新增依赖 / 暗色 | 无 |
| 菜单 / 顶栏状态 / 业务 / 接口 / 部署包 | 未改动 |
| 子代理派发 / git commit | 无 |

## 2. 修复 I-1 — overlay 打开时全局 `R` / `/` 快捷键必须立即返回

### 问题

`shared.js` 的全局 keydown handler 在 overlay drawer 打开期间仍会：

- `R` → `document.getElementById('topbar-refresh').click()`：script-click 绕过 `pointer-events:none` 与 `inert`，真的发起一次 `pollStatus`，背景被重新激活；
- `/` → `document.getElementById('f-q').focus()`：把焦点送进已被 `aria-hidden="true"` + `inert` 的背景输入框，焦点逃出抽屉硬范围。

两者都是背景隔离泄漏（账本 Task 4 minor 已记录，最终审查判定为 Important）。

### 改动

`前端/web/js/pages/shared.js`（`boot()` 内的全局 keydown handler，约 584–605 行）：

```js
document.addEventListener('keydown', function (ev) {
  if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) { return; }
  if (document.querySelector('.modal')) { return; }
  if (sidebarDrawerOpen || (TRIP.sidebarState && TRIP.sidebarState.get().drawerOpen)) { return; }
  var node = ev.target;
  ...
```

- **modal 优先级保留**：`document.querySelector('.modal')` 仍在 overlay 守卫之前判断，模态层先于抽屉让位。
- **立即 return**：overlay 抽屉打开时在读 `ev.target`、判断输入框、script-click、focus 之前整段返回。
- **双来源守卫**：本地 `sidebarDrawerOpen` 与状态模块 `TRIP.sidebarState.get().drawerOpen`（后者是 `isOverlay() && drawerOpen` 的生效值）任一为真即让位；直接调 `TRIP.sidebarState.openDrawer()` 打开的抽屉同样被覆盖。
- 注释写明了「pointer-events:none 只挡真实指针，挡不住脚本」的根因。
- 生产 JS 保持 ES5：无箭头函数、无可选链、无空值合并。

### 验证

新增回归断言（见 §5）：同一轮里 overlay 打开时按 `R` / `/` → 刷新点击计数 `0`、焦点不在 `#f-q`；Escape 关闭后再按 `R` → 计数 `1`。一次运行内同时证明「守卫生效」与「守卫没有把既有快捷键一并关掉」，非空断言。

## 3. 修复 I-2 — overlay 打开态事件中心数字 5 可见断言

### 改动

`前端/tools/verify-ui.js`，新增于「窄屏 overlay 抽屉」段、抽屉正处于打开态的位置（纯只读 eval，不改变任何状态，不影响后续隔离与最终证据段落）。

断言 `overlay 打开态事件中心数字 5 可见且 aria-label 含事件中心` 同时要求：

- `TRIP.sidebarState.get().drawerOpen === true`（确实是打开态）；
- 徽标节点在 `#app-nav` 内；
- 文本为 `'5'`；
- 未带 `hidden` 属性、`display !== 'none'`、`visibility === 'visible'`、`opacity > 0`、盒子 `width > 0 && height > 0`；
- 所属链接 `aria-label` 含「事件中心」。

先 `waitFor` 徽标文本为 `5` 再断言，避免把「轮询还没到」误判成通过。

实测：`{"open":true,"inNav":true,"text":"5","hidden":false,"display":"block","visibility":"visible","opacity":"1","width":8,"height":20,"label":"事件中心，5 项待处置"}`

## 4. 修复 I-3 — rail reduced-motion 断言

### 改动

`前端/tools/verify-ui.js`，新增独立 section「Rail reduced-motion」（位于「展开/收起动效与连续切换」之后、「窄屏 overlay 抽屉」之前）。

流程：

1. `cleaner.eval(CLEAR_PREF)` 清掉 `trip.sidebar.collapsed`，保证从展开态起步；
2. 打开 `index.html` @ 1440×900；
3. `Emulation.setEmulatedMedia({features:[{name:'prefers-reduced-motion',value:'reduce'}]})`；
4. **`waitFor` 确认 `matchMedia('(prefers-reduced-motion: reduce)').matches === true`**，否则后续「无动画」断言会退化为空断言；
5. 安装 `MutationObserver`（记录 `is-sidebar-transitioning` 是否出现过）+ 16ms 宽度采样器；
6. 点触发器（收起）→ 立刻读一次 class → 等 600ms 读终态 → 再点一次（展开）→ 等 500ms 读终态并停采样。

三条断言：

| 断言 | 判定 |
|---|---|
| `reduced-motion 下切换 rail 不添加 is-sidebar-transitioning` | 切换前 / 点击后立即 / 收起后 / 展开后四处 class 均为 false，MutationObserver 全程 `seen === false` |
| `reduced-motion 下 sidebar / main 无宽度过渡且文字无 transform 动画` | `sidebarProp` 不含 `width` / `flex-basis`；`mainProp === 'none'` 且时长全为 0；文字与分组标题 `transitionProperty` 不含 `transform` 且 computed `transform === 'none'`；全程宽度采样只有 216 / 68 |
| `reduced-motion 下切换终态宽度正确（216→68→216，无中间值）` | 216 → 68 → 216；`main + sidebar == docW`（±2px）；采样里出现过 68 且末值为 216 |

实测：`sidebarProp:"opacity"`、`sidebarDur:"0.12s"`、`sidebarDelay:"0s"`、`mainProp:"none"`、`mainDur:"0s"`、`textProp:"opacity"`、`textDur:"0.12s"`、`textTransform:"none"`、`labelTransform:"none"`，宽度采样 `[68…68, 216…216]` 无中间值。

与规格 8.5「取消宽度动画、位移与 stagger，仅保留约 120ms 透明度；最终状态与持久化行为不变」一致。

## 5. 新增断言清单（158 → 164）

| # | 断言 | 位置 |
|---|---|---|
| 1 | `reduced-motion 下切换 rail 不添加 is-sidebar-transitioning` | verify-ui.js:1327 |
| 2 | `reduced-motion 下 sidebar / main 无宽度过渡且文字无 transform 动画` | verify-ui.js:1342 |
| 3 | `reduced-motion 下切换终态宽度正确（216→68→216，无中间值）` | verify-ui.js:1349 |
| 4 | `overlay 打开态事件中心数字 5 可见且 aria-label 含事件中心` | verify-ui.js:1429 |
| 5 | `overlay 打开期间 R / / 快捷键整段让位（不触发背景刷新、不聚焦背景筛选框）` | verify-ui.js:1708 |
| 6 | `overlay 关闭后 R 快捷键恢复生效（守卫只在抽屉打开时生效）` | verify-ui.js:1720 |

第 5、6 项是本轮为 I-1 追加的回归断言（任务书只要求 I-2 / I-3 两项），用于让生产侧修复有可执行证据；不修改、不放宽任何既有断言。

## 6. 不放宽证明

- `diff -u final-fix-baseline/tools/verify-ui.js 前端/tools/verify-ui.js`：三个 hunk（`@@ -1259,6 +1259,106 @@`、`@@ -1309,6 +1409,29 @@`、`@@ -1555,6 +1678,48 @@`），**删除行数为 0** —— 纯追加，原 158 项断言一字未动。
- `diff -u final-fix-baseline/web/js/pages/shared.js 前端/web/js/pages/shared.js`：单个 hunk，仅新增 1 行守卫 + 注释块，无删除、无行为改写。
- 运行前基线：`node tools/verify-ui.js` 通过 158 项 / 失败 0 项（修复前实测确认）。
- 运行后：`node tools/verify-ui.js` 通过 164 项 / 失败 0 项。

## 7. 约束核对

| 约束 | 状态 |
|---|---|
| 生产 JS ES5 | 通过（`shared.js` 仅用 `var` / `&&` / `||`；`check-compat` 语法基线全绿） |
| 不新增依赖 | 通过（`verify-ui.js` 只用已有 CDP 客户端 `verify-web.js`） |
| 不新增暗色 | 通过（未触碰 `trip.theme` / `data-theme` / `prefers-color-scheme` 配色） |
| 不改菜单、顶栏状态、业务、接口、部署包 | 通过（`NAV_MAIN` / `NAV_SUB` / `renderTopbar` / 业务页脚本 / `server` / `.bat` 均未改） |
| 不放宽现有 158 项 | 通过（diff 删除行 0，158 项全绿） |
| 不派发子代理 | 通过 |
| 无 git 不 commit | 通过（目录无 `.git`，未执行任何 git 写操作） |
| 只改两个文件 | 通过（`shared.js`、`verify-ui.js`；另按任务要求写出本报告） |

## 8. 关注点 / 遗留

1. **未修改 `progress.md`**：任务限定只允许改两个文件，账本状态行未更新；如需归档请在后续 wave 处理。
2. **I-1 守卫的范围**：`R` / `/` 在 overlay 抽屉打开期间整段让位，包括抽屉打开时的顶栏触发器自身（焦点可能停在 `#topbar-sidebar-toggle`）。这符合规格 11「不新增键盘快捷键，避免与现有 R、/ 冲突」与背景隔离要求；关闭后立即恢复（已由第 6 项断言覆盖）。
3. **右侧详情抽屉 / 弹窗不受影响**：`#trip-drawer.is-open` 仍只让位 Escape/Tab，未纳入本轮守卫范围 —— 任务只要求 overlay 打开态。
4. **既有 minor 仍未处理**（账本 Task 4 已记为 deferred，本轮不在范围）：hash 重绘焦点恢复未显式让位更高层 modal；焦点陷阱在 `focusNode` 失败时会吞掉 Tab。
5. **reduced-motion 段使用独立页面**，并在段末 `CLEAR_PREF` 收尾；`最终视觉证据` 段的 `guardEvidence` 仍全部通过，说明新段落没有污染既有页面状态。
6. **验证环境**：`verify-ui.js` 依赖本机 Chrome（`verify-web.js` 的 `findChrome()`）；本次在 headless Chrome 下全绿。

## 9. 复现命令

```bash
cd "D:/东南大学/项目/课题组/TRIP/溧阳交警TRIP落地/部署/前端"
node tools/verify-ui.js      # 通过 164 项，失败 0 项
node tools/check-compat.js   # 通过 12 项，失败 0 项
```

基线快照（修复前）：`.superpowers/sdd/2026-12-10-sidebar-collapsible/final-fix-baseline/`
