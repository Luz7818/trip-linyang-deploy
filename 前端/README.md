# 溧阳交警 TRIP 落地项目 · 前端

面向交警队的电脑端前端，零依赖、无构建、可离线运行。**后端尚未接入**，当前由内置模拟数据驱动；
但整套数据接口层已经按设计文档 `设计/前端设计方案.md` 实现完毕，接入真实数据时页面代码零改动。

---

## 1. 怎么跑

### 方式一（推荐，零依赖）：双击打开

直接双击 `web/index.html`。`file://` 协议下即可完整运行，不需要 Python、不需要联网、不需要任何服务。

### 方式二（可选）：本地静态服务

需要 http:// 环境的场景（统一地址、某些浏览器的安全策略）：

```
双击 启动-前端.bat
```

等价于 `python server/api_server.py --open`，默认监听 `http://127.0.0.1:8788`
（与现有「本地决策看板」的 8787 不冲突）。

> ⚠️ `server/api_server.py` **只是静态服务**，不是数据后端。它把 `web/` 发布出去，
> 并对所有 `/api/*` 返回统一响应包 `code=9003「数据源未就绪」`，
> 让页面在 `dataSource='live'` 时得到明确可读的错误态，而不是「响应格式不正确」或跨域失败。
> 没有 Python 时，`启动-前端.bat` 会自动退回方式一。

---

## 2. 浏览器基线

**Chromium 80 及以上**（Chrome / Edge / 360 极速模式等）。代码刻意保持保守：

| 不使用 | 原因 |
| --- | --- |
| `?.` / `??` / `\|\|=` / `&&=` | Chromium 80 之后才稳定支持 |
| ES Modules（`import` / `export`） | `file://` 下会被 CORS 拦截 |
| `async` / `await` | 统一用 Promise 链，兼容老环境 |
| `Array.prototype.flat` / `Object.fromEntries` | Chromium 69/73 才支持，保守起见不用 |
| CSS `inset` / flex `gap` / `aspect-ratio` / `<dialog>` | 老版本支持不全 |

全部脚本为经典 `<script>` + 全局命名空间 `window.TRIP`（IIFE 模式），无第三方库、无 CDN、无外部字体。

---

## 3. 目录结构

```
前端/
├─ 启动-前端.bat              可选启动方式（无 Python 时自动退回双击打开）
├─ README.md                 本文件
├─ server/
│   └─ api_server.py          Python 标准库静态服务（8788），/api/* 返回 9003
├─ tools/                    开发期自检工具，运行期不需要
│   ├─ gen-mock.js            模拟数据生成器（按真实 schema + 真实公式造数）
│   ├─ check-mock.js          设计文档 D.4 的 15 项 mock 自检
│   ├─ smoke-api.js           接口层冒烟测试（42 个接口 + 核心业务流）
│   ├─ verify-web.js          零依赖浏览器验证（Node 24 内置 WebSocket + 本机 Chrome）
│   ├─ verify-web.scenarios.js  六个页面 + 错误态的断言
│   ├─ verify-live.js         起静态服务，验证 dataSource='live' 通路
│   ├─ make_demo_images.py    一次性：加工三路球机标注图（需 Pillow，产物已随交付）
│   └─ .shots/                验证截图
└─ web/                      ← 交付物本体
    ├─ index.html             态势总览
    ├─ events.html            事件中心（列表 + 六阶段详情）★核心
    ├─ plans.html             方案台账
    ├─ cameras.html           球机与桩号
    ├─ agent.html             智能体研判
    ├─ system.html            系统状态（含接口目录、故障注入、数据源切换）
    ├─ js/
    │   ├─ config.js          ★运维唯一需要改的文件（dataSource / baseUrl / 超时 / 轮询）
    │   ├─ core/              namespace / format / errors / schema / http / dom / store / ui
    │   ├─ api/
    │   │   ├─ index.js       方法构造、参数校验、响应分发
    │   │   ├─ derive.js      ★六阶段状态、图片链、限速梯度、排名等全部推导（页面不做推导）
    │   │   ├─ modules/       8 个模块共 42 个接口的契约声明
    │   │   ├─ adapters/      mockAdapter.js / httpAdapter.js（同一组方法签名）
    │   │   └─ mock/mockStore.js  模拟数据的只读访问层
    │   └─ pages/             shared.js + 六个页面脚本
    ├─ mock/                  模拟数据（.js，挂 window.TRIP_MOCK，file:// 可读）
    └─ assets/
        ├─ css/               tokens / base / layout / components / pages
        └─ img/               8 张演示图片
```

---

## 4. 六个页面

| 页面 | 内容 | 关键交互 |
| --- | --- | --- |
| `index.html` 态势总览 | 待处置事件、两条走廊 14 台球机态势、告警、子系统健康 | 点事件行 → 事件详情 |
| `events.html` 事件中心 | 列表（9 档状态 chip + 多维筛选 + 分页）＋ 详情（**六阶段时间轴为主骨架**） | 受理确认 / 登记下发 / 撤销下发 / 转人工处置 |
| `plans.html` 方案台账 | 6 档统计 chip + 筛选 + 列表 + 详情抽屉 | 导出 CSV / JSON |
| `cameras.html` 球机与桩号 | 14 台球机卡片（按走廊分组）+ 走廊桩号分布（C5）+ 详情抽屉（C2/C3） | 点卡片看邻居、近期事件、观测记录 |
| `agent.html` 智能体研判 | 会话列表 + 对话记录 + **三段折叠管控建议卡** | 发送（A4）、2 秒增量轮询（A5）、新建/关闭会话；5001 降级为只读研判摘要 |
| `system.html` 系统状态 | 环境信息、6 个子系统、异常文件、42 条接口目录 | 故障注入演示、数据源切换、重置演示数据 |

---

## 5. 接口层

### 5.1 统一响应包

```json
{ "code": 0, "message": "OK", "data": {}, "traceId": "trp-...", "timestamp": "2026-12-07 20:15:03" }
```

**接口方法永不 reject**：
成功返回 `{ok:true, code:0, data, message, traceId, timestamp}`，
失败返回 `{ok:false, code, message, title, detail, presentation, level, traceId, retryable, ...}`。
页面只判断 `res.ok`，不需要 `try/catch`，也不会出现 unhandled rejection。

### 5.2 错误码

- **业务码（20 个）**：`1001 1002 1003 / 2001 2002 2003 2004 / 3001 3002 / 4001 4002 4003 4004 / 5001 5002 / 9001 9002 9003 9004`
- **本地码（6 个）**：`NETWORK_ERROR / TIMEOUT / BAD_RESPONSE / SCHEMA_MISMATCH / EMPTY / FIELD_MISSING`
- **传输码（3 个）**：`HTTP_5XX / HTTP_4XX / ABORTED`（仅用于重试判定，不直接展示）

呈现策略由接口层给出，页面只执行：`inline / toast / banner / region / detail / badge / empty / silent`。
六个页面对同一个错误码的呈现方式完全一致（集中在 `js/pages/shared.js` 的 `present()`）。

### 5.3 适配器

`mockAdapter` 与 `httpAdapter` 实现同一组方法签名（`call(ctx)`），
切换数据源只改 `web/js/config.js` 一行：

```js
dataSource: 'mock'   // 'mock' = 内置模拟数据；'live' = 真实后端 HTTP
baseUrl: 'http://127.0.0.1:8788'
```

`httpAdapter` 不含任何业务逻辑：路径、参数校验、响应包解析分别在
`api/modules/*.js`、`api/index.js`、`core/http.js` 里。

### 5.4 接口清单（42 个）

**系统状态（3）**

| 编号 | HTTP | 路径 | 方法 |
| --- | --- | --- | --- |
| S1 | GET | `/api/health` | `system.health` |
| S2 | GET | `/api/system/status` | `system.status` |
| S3 | GET | `/api/system/errors` | `system.errors` |

**事件（9）**

| 编号 | HTTP | 路径 | 方法 |
| --- | --- | --- | --- |
| E1 | GET | `/api/events` | `events.list` |
| E2 | GET | `/api/events/{eventId}` | `events.detail` |
| E3 | GET | `/api/events/{eventId}/validation` | `events.validation` |
| E4 | GET | `/api/events/{eventId}/images` | `events.images` |
| E5 | GET | `/api/events/{eventId}/images/{imageId}` | `events.imageBlob` |
| E6 | GET | `/api/events/{eventId}/observation` | `events.observation` |
| E7 | GET | `/api/events/{eventId}/analysis` | `events.analysis` |
| E8 | GET | `/api/events/{eventId}/link` | `events.link` |
| E9 | GET | `/api/events/{eventId}/operations` | `events.operations` |

**球机与桩号（5）**

| 编号 | HTTP | 路径 | 方法 |
| --- | --- | --- | --- |
| C1 | GET | `/api/cameras` | `cameras.list` |
| C2 | GET | `/api/cameras/{cameraId}` | `cameras.detail` |
| C3 | GET | `/api/cameras/{cameraId}/observations` | `cameras.observations` |
| C4 | GET | `/api/corridors` | `cameras.corridors` |
| C5 | GET | `/api/corridors/{corridorId}/stakes` | `cameras.stakes` |

**交通态势（4）**

| 编号 | HTTP | 路径 | 方法 |
| --- | --- | --- | --- |
| T1 | GET | `/api/traffic/overview` | `traffic.overview` |
| T2 | GET | `/api/traffic/observations` | `traffic.observations` |
| T3 | GET | `/api/traffic/observations/{caseId}` | `traffic.observationDetail` |
| T4 | GET | `/api/traffic/flow` | `traffic.flow` |

**候选与验证（6）**

| 编号 | HTTP | 路径 | 方法 |
| --- | --- | --- | --- |
| V1 | GET | `/api/tot/candidates` | `tot.candidates` |
| V2 | GET | `/api/tot/candidates/{candidateId}` | `tot.candidateDetail` |
| V3 | GET | `/api/tot/validations` | `tot.validations` |
| V4 | GET | `/api/tot/validations/{eventId}` | `tot.validationDetail` |
| V5 | GET | `/api/tot/revisions/{eventId}` | `tot.revisions` |
| V6 | GET | `/api/tot/config` | `tot.config` |

**管控方案（4）**

| 编号 | HTTP | 路径 | 方法 |
| --- | --- | --- | --- |
| P1 | GET | `/api/plans` | `plans.list` |
| P2 | GET | `/api/plans/{eventId}` | `plans.detail` |
| P3 | GET | `/api/plans/{eventId}/gradient` | `plans.gradient` |
| P4 | GET | `/api/plans/export` | `plans.export` |

**智能体（6）**

| 编号 | HTTP | 路径 | 方法 |
| --- | --- | --- | --- |
| A1 | GET | `/api/agent/sessions` | `agent.sessions` |
| A2 | POST | `/api/agent/sessions` | `agent.createSession` |
| A3 | GET | `/api/agent/sessions/{sessionId}` | `agent.sessionDetail` |
| A4 | POST | `/api/agent/sessions/{sessionId}/messages` | `agent.sendMessage` |
| A5 | GET | `/api/agent/sessions/{sessionId}/messages` | `agent.messages` |
| A6 | POST | `/api/agent/sessions/{sessionId}/close` | `agent.closeSession` |

**人工处置与下发（5）**

| 编号 | HTTP | 路径 | 方法 |
| --- | --- | --- | --- |
| O1 | GET | `/api/operations` | `operations.list` |
| O2 | POST | `/api/events/{eventId}/ack` | `operations.ack` |
| O3 | POST | `/api/events/{eventId}/dispatch` | `operations.dispatch` |
| O4 | POST | `/api/events/{eventId}/revoke` | `operations.revoke` |
| O5 | POST | `/api/events/{eventId}/takeover` | `operations.takeover` |

> 每一行在浏览器里也能看到：打开 `system.html` → 「接口目录」表格（由契约自动生成，含参数名）。

### 5.5 「下发」的语义（重要）

现有链路只把结果写盘，**没有写回现场设备的通道**。因此：

- 按钮文案统一为「**登记下发**」，不叫「下发」；
- 二次确认弹窗列出**全部限速区间**，并明确写出「**当前为登记下发，未接入现场设备**」；
- 提交必须携带 `acknowledgeMock: true`，弹窗里对应一个必勾的确认框；
- `no_safe_plan` 事件禁用登记下发，并高亮「转人工处置」。

---

## 6. 模拟数据

### 6.1 位置与形式

`web/mock/*.js`，每个文件形如：

```js
(function (M) { M.events = M.events || {}; M.events["EVT-001"] = { /* 真实 schema 的原始文件 */ }; })
  (window.TRIP_MOCK = window.TRIP_MOCK || {});
```

**必须用 `.js` 而不是 `.json`**：`file://` 下 `fetch()` 读 JSON 会被浏览器拦截，双击打开就跑不起来。
`mockAdapter` 从全局对象 `window.TRIP_MOCK` 读数据，不发任何网络请求。

| 文件 | 内容 |
| --- | --- |
| `meta.js` | 参考时间 `refNow`、mock 说明、前端补充字段声明 |
| `system.js` | 子系统、同步状态、球机在线情况 |
| `cameras.js` / `corridors.js` | 真实 14 台球机与两条走廊（逐字段取自只读配置） |
| `traffic.js` / `tot.js` | 交通观测、流量、候选与验证 |
| `plans.js` / `operations.js` / `agent.js` | 方案台账、操作记录、智能体会话 |
| `events/index.js` + `events/EVT-*.js` | 12 个事件的各阶段原始文件 |

### 6.2 覆盖的边界场景（设计文档 D.3）

| 事件 | 场景 |
| --- | --- |
| EVT-001 | 完整六阶段 + 一次修订 + 已下发（主流程样板） |
| EVT-002 | `no_safe_plan`：三个候选全被拒，禁用下发、高亮转人工 |
| EVT-003 | 已抑制（`suppressed`） |
| EVT-004 | 轻度事件（`light`），不产出候选文件 |
| EVT-005A/B/C | 同一组观测的三种结局（已下发 / 转人工 / 处理中） |
| EVT-007 | 流水线阻塞（`blocked`） |
| EVT-008 | 数据异常：`_ToT最终.json` 的 `schema_version` 为 `tot-final-v2`，不在白名单 |
| EVT-009 | 数据异常：`_ToT候选.json` 文件损坏（JSON 解析失败） |
| EVT-010 | 已撤销（`revoked`） |
| EVT-011 | 待处理（`pending`，只走到前几阶段） |

另有 1 台球机（`G25-K2108+895-HZ`）离线、2 个异常文件、2 条告警。

### 6.3 重新生成与自检

```
node tools/gen-mock.js     # 重新生成 web/mock/*.js（开发期）
node tools/check-mock.js   # 设计文档 D.4 的 15 项自检
```

分数不是编的：`gen-mock.js` 用与 `tot_sumo/pi_tot/simulation.py`、
`tot_candidate_runner.py` 相同的公式现算，保证「数值自洽」。

---

## 7. 接入真实数据时要改哪些文件

**页面代码、接口层、组件层一行都不用改。** 需要动的只有下面这些：

| # | 文件 | 改什么 |
| --- | --- | --- |
| 1 | `web/js/config.js` | `dataSource: 'mock'` → `'live'`；`baseUrl` 改成真实后端地址；`operator` 换成登录态提供的值班人 |
| 2 | 后端 `/api/*` | 按 5.4 的 42 条契约实现，返回统一响应包 `{code, message, data, traceId, timestamp}`；错误码用 5.2 的业务码 |
| 3 | 后端读文件逻辑 | `web/js/api/derive.js` 目前在**前端**从原始文件推导六阶段状态 / 图片链 / 限速梯度 / 排名。真实后端可以继续返回原始文件让前端推导，也可以自己算好再返回 —— 两种都能跑，但**必须二选一**，不要两边各算一半 |
| 4 | `web/js/core/schema.js` | 真实链路上线了新 schema 版本时，把 `schema_version` 加进白名单；否则前端会判 2003 并禁用操作 |
| 5 | 后端 CORS / 编码 | 若页面以 `file://` 打开并跨域访问后端，后端需放行 `Access-Control-Allow-Origin`；`X-Operator` 请求头已由前端做百分号编码，后端需 `unquote`（Python: `urllib.parse.unquote`） |
| 6 | `web/js/api/adapters/httpAdapter.js` | 仅当后端需要额外请求头 / 鉴权时才改（当前只发 `Accept`、`X-Request-Id`、`X-Operator`） |
| 7 | `server/api_server.py` | 把 `handle_api()` 里的 9003 换成真实实现，或直接弃用本脚本改用后端自己的服务 |
| 8 | `web/mock/` | 真实数据接通后可以整体删除（页面不再引用）；保留也不影响 |
| 9 | `README.md` | 更新本文的第 1、7 节 |

验证顺序建议：先 `node tools/verify-live.js`（确认通路、CORS、编码没问题），
再逐个模块对照 `system.html` 的「接口目录」表格联调。

---

## 8. 冒烟检查清单（人工，5 分钟）

1. 双击 `web/index.html`：能渲染，顶栏显示「模拟数据」，左侧 6 项导航，无红色报错。
2. 点「事件中心」→ 列表 12 行；点任一行进入详情，能看到**六阶段步骤条**。
3. 详情里依次点六个阶段：原始截图有图也有带原因的占位；候选排名有 3 张折叠卡；
   SUMO 验证有场景明细；最终方案有限速梯度图。
4. 回到 EVT-001，点「登记下发」→ 弹窗列出全部限速区间并写明「未接入现场设备」；
   不勾选直接提交会被拦截；勾选后提交，状态变「已下发」，出现「撤销下发」。
5. 打开 EVT-002：「登记下发」是灰的，「转人工处置」是主色按钮。
6. 打开 `plans.html`：能筛选、能导出；点行打开抽屉。
7. 打开 `cameras.html`：14 张卡片，点卡片出抽屉。
8. 打开 `agent.html`：能发消息，约 2 秒后出现「最终管控建议」卡片。
9. 打开 `system.html`：能看到 42 条接口目录；点任一故障卡片能看到对应错误态。
10. 断网/改错 `baseUrl` 后切到 `?source=live`：页面给出明确错误态，而不是白屏。
11. `?fault=HTTP_500`：主内容区出现**区域级错误态 + 「重试」按钮**（不是永久骨架屏），且只弹 1 个 toast。
12. 打开 EVT-007 / EVT-009：阶段面板的阻塞告警是中文说明，**不出现 `[object Object]`**。
13. 打开 EVT-008：详情降级为只读 JSON 查看器，三个处置按钮全禁用并带禁用原因。
14. 打开 EVT-003：阶段面板显示抑制原因与「关联到前一事件」链接；当前阶段停在 ③ 而不是「最终方案」。

**快捷键**：`R` 刷新当前页、`/` 聚焦筛选框（输入框内与弹窗打开时不触发）。

---

## 9. 自动化自检（开发期）

```
node tools/smoke-api.js        # 接口层：42 个接口 + 核心业务流 + 错误归一
node tools/check-mock.js       # 模拟数据：D.4 的 15 项自检
node tools/verify-web.js       # 浏览器：六个页面 + 错误态（file://，需要本机 Chrome）
node tools/verify-web.js events  # 只跑某一组：index/events/plans/cameras/system/agent/faults
node tools/verify-live.js      # 起静态服务，验证 dataSource='live' 通路（需要 Python）
```

`verify-web.js` 用 Node 24 内置的 `WebSocket` 直连本机 Chrome 的 DevTools Protocol，
不引入任何第三方依赖；找不到 Chrome 时用环境变量 `CHROME_PATH` 指定路径。

---

## 10. 已知偏差与主动降级

| 项 | 说明 |
| --- | --- |
| 第 11 个状态 `no_safe_plan` | 设计文档状态枚举里没有，但真实链路 `_ToT最终.json` 会产出 `no_safe_plan`。前端单独处理：禁用下发、高亮转人工 |
| `combined_score` | 公式与设计文档示例值有出入时，以**公式现算**为准（`gen-mock.js` 用的就是公式） |
| `detections` 精简 | 为控制体积，只在每个 role 的最后一帧保留完整检测框，其余帧为空数组；真实链路每帧都带 |
| `eventId` vs `case_id` | 演示用 `EVT-xxx`，真实链路的 `case_id` 是 `group_<16hex>`，两者同时提供 |
| 固定 `refNow` | 参考时间固定为 `2026-12-07 20:15:03`，10/15/30 分钟阈值推导结果不随真实时钟漂移 |
| EVT-008 拆成两个事件 | 原设计一个「数据异常」事件，实际拆成 EVT-008（版本不兼容）+ EVT-009（文件损坏），以便分别验证 2003 / 2004 |
| 轻度事件无候选文件 | EVT-004（`light`）按设计不产出 `_ToT候选.json`，界面显示空态并写明原因 |
| E5 图片接口 | mock 模式下直接返回 `assets/img/` 里的静态图，不走二进制通道 |
| `scenario` / `note` 字段 | E1/E2 上的**前端补充字段**，仅用于演示说明，真实链路不需要（见 `mock/meta.js` 的 `frontEndOnlyFields`） |
| C3 观测聚合 | `aggregate` 是 role 级（每台球机一个），不是帧级 |
| `?fault=` 的重试延迟 | `NETWORK_ERROR` / `TIMEOUT` / `HTTP_5XX` 会按 `retry.backoffMs` 重试 3 次，页面大约 4 秒后才出错误态 |
| 图片取不到时 | 一律降级为占位图 + 写明原因（如「原图仅保留 30 分钟」），**绝不静默空白** |
| `scenario_count` 恒为 1 | 按设计文档 R2：当前链路 `tot_runtime_config.json` 的 `profiles: []` 且 `tot_candidate_runner.py` 要求 `len(profiles)==1`，界面只写「SUMO 验证（当前交通流场景）」，不出现「多场景」表述。**真实链路在拿不到实时流量数据时会改跑 600 / 1200 / 1800 veh/h 三档预设流量，届时需要扩展接口**：V3 / V4 的 `scenarioResults` 与 `scenario_count` 由 1 改为多档，④阶段面板已按 `scenarioResults` 循环渲染，接口扩档后无需改页面 |
| 数据异常详情降级 | `schemaOk=false`（数据版本不兼容 / 文件损坏）时，详情页不再渲染排名与方案，降级为**只读 JSON 查看器**（带 `includeRaw:true` 重取一次），处置按钮全部禁用并写明原因 |
| 只读 JSON 体量大（待改进） | EVT-008 / EVT-009 的原始 JSON 分别约 **20 万 / 10 万字符**，一次性全量渲染在 `<pre>` 里（滚动容器内，无溢出、无报错，功能正常），但值班员难以在这么长的文本里定位限速区间。**已列为后续改进项**：按文件分栏折叠，或提供「仅看限速区间」的摘要视图 |

---

## 11. 硬约束

- **不得修改** `../01-视频网电脑-部署包/` 与 `../02-香橙派-部署包/` 内的任何文件（只读）。
  模拟数据里的球机、桩号、评分配置都是从这两个目录**读出来**的。
- 不得修改 `设计/前端设计方案.md`、`杂/`、`输出目录(1).docx`。
- 代码里除真实后端地址（`http://127.0.0.1:8788`）外不得出现任何外链；图标全部为内联 SVG。
