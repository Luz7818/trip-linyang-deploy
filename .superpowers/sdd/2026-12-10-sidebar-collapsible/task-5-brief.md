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
