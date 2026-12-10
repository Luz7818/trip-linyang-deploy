# 可收起/展开动效侧栏设计规格

- 日期：2026-12-10
- 项目：溧阳交警 · TRIP 路网安全智能体
- 范围：前端应用外壳左侧导航
- 状态：已确认，进入实施计划

## 1. 目标

把现有左侧导航改造成可收起/展开的动效侧栏，同时保持当前公安交管蓝白后台的视觉方向、顶栏、业务数据和菜单顺序。

必须满足：

- 宽屏可切换展开/收起，中屏默认收起，窄屏使用 overlay drawer。
- 展开/收起状态跨页面、跨刷新持久化。
- 图标、事件中心数字徽标、active 状态和键盘操作始终可用。
- 主内容区只随侧栏宽度自然重排，不改变业务数据，不给六阶段卡片增加 stagger。
- 保持零依赖、原生多页 HTML、ES5 和 Chromium 80+ 兼容基线。

## 2. 当前架构事实

- 7 个页面共用同一外壳：顶栏、空的 `#app-nav`、主内容区。
- `shared.js` 的 `NAV_MAIN/NAV_SUB` 是唯一菜单配置，`renderNav()` 负责生成导航，`activeKeyOf()` 决定 active。
- 项目没有 AppLayout、SideNav、Menu、路由框架、权限模块或图标库；图标由 `ui.js` 内联 SVG 提供。
- 项目没有暗色 token、`data-theme` 或 `prefers-color-scheme` 规范。
- 跨页面导航是整页跳转；同页视图使用 hash。
- `localStorage` 已有安全探测和降级模式，UI 偏好尚无持久化 key。

## 3. 非目标

- 不移动顶栏系统名、桩号、状态、数据时间、值班人、数据源或刷新按钮。
- 不修改菜单顺序、分组、业务字段、接口或部署包。
- 不新增搜索框、用户头像、通知图、权限系统或暗色主题。
- 不引入 Framer Motion 等动画库。
- 不把多页项目改造成 SPA。

## 4. 状态模型

```text
mode: rail | overlay
collapsed: boolean
drawerOpen: boolean
```

- `rail`：视口宽度大于 640px。
- `overlay`：视口宽度小于等于 640px。
- `collapsed`：仅 rail 模式使用。
- `drawerOpen`：仅 overlay 模式使用，不持久化。

### 4.1 断点与默认值

| 视口 | 模式 | 无持久化默认值 |
|---|---|---|
| 大于等于 1200px | rail | expanded |
| 641–1199px | rail | collapsed |
| 小于等于 640px | overlay | drawer closed |

用户手动切换后，宽屏和中屏优先使用 `trip.sidebar.collapsed`。窄屏忽略该值。

### 4.2 持久化

- key：`trip.sidebar.collapsed`
- 值：`'1'` 表示 collapsed，`'0'` 表示 expanded。
- 所有读写使用 `try/catch`；存储不可用时使用断点默认值。
- `trip.theme` 不实现，因为项目没有暗色规范。

### 4.3 首帧状态

新增 `web/js/core/sidebarState.js`，在 7 个页面的 `<head>` 中同步加载。脚本在 body 解析前写入：

- `html.is-sidebar-collapsed`
- `html.is-sidebar-overlay`
- `html.is-sidebar-drawer-open`

状态 class 只挂在 `html`，不依赖 `#app-nav` 的子节点，因此 hash 导航重绘不会丢失状态。

### 4.4 状态 API

```text
TRIP.sidebarState.get()
TRIP.sidebarState.setCollapsed(boolean)
TRIP.sidebarState.toggleCollapsed()
TRIP.sidebarState.openDrawer()
TRIP.sidebarState.closeDrawer()
TRIP.sidebarState.isOverlay()
```

`setCollapsed()` 写入持久化并更新 class；overlay 的打开/关闭只更新 class，不持久化。

## 5. 菜单数据与渲染

保留 `NAV_MAIN`、`NAV_SUB` 和 `NAV` 兼容导出，新增统一分组视图：

```text
group: { key, label, items }
item: { key, href, label, icon, badge, disabled }
```

- 分组仍为“主流程”和“资源”。
- 菜单顺序与 href 不变。
- active 继续由 `activeKeyOf(pageKey, hash)` 决定。
- active 输出保持 `is-active` 和 `aria-current="page"`。
- 禁用项输出 `aria-disabled="true"`，不生成可聚焦链接；当前没有禁用项。
- 链接始终提供完整 `aria-label` 和 `title`，供收起态识别。

### 5.1 事件中心徽标

- 展开态保留当前文字与数字布局。
- 收起态在图标右上角显示红色数字 `5`。
- 颜色使用 `--danger` 和 `--text-on-accent`，不硬编码。
- 链接无障碍名称包含数量，例如“事件中心，5 项待处置”。
- 数量为 0 时继续隐藏。

## 6. 触发入口

### 6.1 宽屏与中屏

侧栏底部放置低调按钮：

- 使用现有 `sidebar` 图标。
- 展开态显示“收起导航”。
- 收起态只显示图标，并提供 `title` 与 `aria-label`。
- 使用 `<button>`、`aria-controls="app-nav"` 和准确的 `aria-expanded`。

### 6.2 窄屏

- 顶栏左侧增加同一图标的菜单按钮。
- overlay 打开后，侧栏底部按钮显示“关闭导航”。
- 遮罩、Escape 和关闭按钮均可关闭。
- 关闭后焦点回到顶栏菜单按钮。

## 7. 视觉令牌

| 变量 | 值 | 用途 |
|---|---:|---|
| `--sidebar-w-expanded` | `216px` | 保持当前展开宽度 |
| `--sidebar-w-collapsed` | `68px` | 收起 rail |
| `--sidebar-drawer-w` | `280px` | overlay 宽度 |
| `--sidebar-drawer-max` | `86vw` | overlay 最大宽度 |
| `--sidebar-expand-dur` | `360ms` | 展开宽度 |
| `--sidebar-collapse-dur` | `320ms` | 收起宽度 |
| `--sidebar-label-out-dur` | `150ms` | 收起文字淡出 |
| `--sidebar-label-in-delay` | `80ms` | 分组标题延迟 |
| `--sidebar-item-stagger` | `35ms` | 菜单文字错开 |
| `--sidebar-text-shift` | `8px` | 文字入场位移 |
| `--sidebar-overlay-z` | `70` | 高于顶栏、低于详情抽屉 |
| `--sidebar-badge-size` | `18px` | 收起态数字徽标 |

颜色全部复用现有 token：

- 侧栏：`--surface-2`
- hover：`--surface-3`
- active：`--primary-soft`、`--primary-text`
- 徽标：`--danger`、`--text-on-accent`
- 遮罩：`--overlay`

## 8. 动效

### 8.1 展开

1. 侧栏和主内容区宽度同步 `360ms ease-out` 变宽。
2. 分组标题延迟 `80ms` 淡入。
3. 菜单文字按 `--nav-index` 每项错开 `35ms`。
4. 文字从 `translateX(8px) + opacity:0` 到正常。
5. 图标和徽标始终可见。

### 8.2 收起

1. 菜单文字和分组标题 `150ms` 淡出。
2. 侧栏和主内容区随后 `320ms` 缩窄。
3. 图标和徽标始终可见。

### 8.3 active

- 切换期间在 `html` 添加 `is-sidebar-transitioning`，active 暂时使用中性色。
- 动画结束后移除标记，恢复现有蓝色高亮。
- 首次加载和路由切换不延迟 active。

### 8.4 连续切换

- 动画中再次点击时从当前计算值重定向。
- 不排队，不累计 timer。
- 菜单文字保持 `white-space: nowrap`。

### 8.5 reduced-motion

- 取消宽度动画、位移和 stagger。
- 仅保留约 `120ms` 的透明度切换。
- 最终状态和持久化行为不变。

## 9. 布局同步

- rail 模式继续使用 `.app-body` flex 布局。
- 侧栏过渡 `flex-basis` 与 `width`。
- 主内容区使用与当前侧栏宽度同步的 `width: calc(100% - 侧栏宽度)`。
- 展开时主内容区无延迟；收起时与侧栏一样延迟 `150ms`。
- `.app-main` 保持 `min-width: 0`。
- 六阶段流水线只随内容宽度自然重排，不增加卡片级动画。

overlay 模式：

- 侧栏固定在顶栏下方左侧。
- 主内容区保持 100% 宽度，不被挤压。
- 遮罩位于顶栏下方。
- 打开时锁定页面滚动。

## 10. 响应式切换

- 从窄屏切回 rail 时自动关闭 overlay。
- 再按持久化值或断点默认值恢复 rail 状态。
- 模式切换不播放宽度动画，避免布局跳变叠加。

## 11. 可访问性

- 导航继续使用 `<nav>` 和原生 `<a>`。
- 触发器使用 `<button>`、`aria-controls` 和 `aria-expanded`。
- active 使用 `aria-current="page"`。
- 收起态链接保留完整 `aria-label`。
- overlay 打开期间限制焦点在导航与关闭按钮内。
- Escape 仅在 overlay 打开且没有 modal/右侧详情抽屉时处理。
- 关闭 overlay 后恢复原焦点。
- 不新增键盘快捷键，避免与现有 `R`、`/` 冲突。

## 12. 改动文件

1. `前端/web/js/core/sidebarState.js`：新增。
2. `前端/web/index.html`：引入状态模块。
3. `前端/web/capture.html`：引入状态模块。
4. `前端/web/events.html`：引入状态模块。
5. `前端/web/cameras.html`：引入状态模块。
6. `前端/web/plans.html`：引入状态模块。
7. `前端/web/agent.html`：引入状态模块。
8. `前端/web/system.html`：引入状态模块。
9. `前端/web/js/pages/shared.js`：分组视图、按钮、overlay、徽标与事件委托。
10. `前端/web/assets/css/tokens.css`：侧栏变量。
11. `前端/web/assets/css/layout.css`：rail、overlay、宽度同步、响应式、reduced-motion。
12. `前端/web/assets/css/components.css`：导航文字、徽标和触发按钮动效。
13. `前端/tools/verify-ui.js`：新增验收断言。

不修改 `ui.js`、业务页面脚本、接口、顶栏状态或部署包。

## 13. 验证

新增断言：

- 1920/1366 默认展开。
- 1000/768 默认收起。
- 390 默认 overlay 关闭。
- 手动收起后刷新仍收起。
- 跨页与 hash 切换后 active 正确。
- 事件中心数字 `5` 在 expanded、collapsed、overlay 中可见。
- 连续切换 20 次后宽度终态稳定。
- 无文字换行、无横向溢出。
- 主内容区与侧栏宽度同步。
- 流水线只重排，不播放卡片 stagger。
- 窄屏遮罩、Escape、关闭按钮和焦点归还有效。
- reduced-motion 下无位移和宽度动画。

保持现有 101 项 `verify-ui` 与五项基线，不放宽断言。

## 14. 风险与约束

- 7 页是整页跳转，侧栏动画只作用于当前页面；目标页面从持久化状态直接落位，不重播切换动画。
- 状态模块必须同步加载，否则可能出现首帧状态闪动。
- 新增 JavaScript 必须使用 ES5；CSS 禁止 `gap`、`inset`、`:focus-visible` 等当前兼容基线禁用特性。
- 侧栏宽度动画期间会触发 flex 重排；不增加卡片动画，避免重排与 stagger 叠加。
- 项目没有暗色 token，本轮不实现主题切换。
