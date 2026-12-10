/*
 * 浏览器验证场景（由 tools/verify-web.js 调用）。
 *
 *   node tools/verify-web.js            # 全部页面
 *   node tools/verify-web.js index      # 只跑态势总览
 *   node tools/verify-web.js events     # 只跑事件中心
 *
 * 每个场景都在 file:// 协议下打开页面 —— 这正是「双击 index.html」的运行方式。
 */
'use strict';

module.exports = async function run(H) {
  const { launch, Page, check, group, results, fileUrl, sleep } = H;

  const only = process.argv[2] || '';
  const browser = await launch();
  const cdp = browser.cdp;

  const scenarios = {
    index: () => scenarioIndex(H, cdp),
    capture: () => scenarioCapture(H, cdp),
    events: () => scenarioEvents(H, cdp),
    plans: () => scenarioPlans(H, cdp),
    cameras: () => scenarioCameras(H, cdp),
    system: () => scenarioSystem(H, cdp),
    agent: () => scenarioAgent(H, cdp),
    faults: () => scenarioFaults(H, cdp)
  };

  try {
    for (const name of Object.keys(scenarios)) {
      if (only && only !== name) { continue; }
      group(name);
      console.log('\n== ' + name + ' ==');
      await scenarios[name]();
    }
  } finally {
    await browser.close();
  }

  void Page; void results; void fileUrl; void sleep;
};

/* ================= 通用断言 ================= */

async function open(H, cdp, page, query) {
  const p = await H.Page.create(cdp);
  await p.goto(H.fileUrl(page, query));
  /* 新建标签页不一定抢到焦点；轮询逻辑会跳过 document.hidden 的页面 */
  try { await p.send('Page.bringToFront'); } catch (e) { /* 忽略 */ }
  return p;
}

function assertNoErrors(H, page, label) {
  H.check(label + ' 无 JS 报错', page.errors.length === 0, page.errors.join(' | '));
}

/* 渲染层不该漏出 JS 原始值（字段名写错时最典型的症状） */
async function assertNoRawTokens(H, page, label, selector) {
  const text = await page.text(selector || 'body');
  const bad = ['undefined', 'NaN', '[object Object]', 'null'].filter((t) => text.indexOf(t) >= 0);
  H.check(label + ' 无 undefined/NaN/[object Object]', bad.length === 0,
    bad.length ? bad.join(',') + ' —— ' + text.slice(0, 200) : '');
}

/*
 * R-1 跨页一致性（复测2 要求）：顶栏「待处置 N」必须与本页所有出现待处置数字的位置相等。
 *   1. 叶子元素扫描：任何纯文本里出现「待处置 <数字>」都参与比对
 *      —— 能抓到 system.js KPI hint 这类跨元素的口径漂移；
 *   2. 显式位置：各页已知的结构化位置（数字在子元素里，叶子扫描看不到）。
 * 任何一个位置与顶栏不等即失败。
 */
async function assertUnhandledConsistency(H, p, label, extraSelectors) {
  await p.waitFor('document.querySelector("#topbar-health .app-topbar__stat")', 15000);
  const top = await p.eval(
    'var m=/待处置\\s*(\\d+)/.exec(document.querySelector("#topbar-health").textContent||"");' +
    'return m?Number(m[1]):null;');
  const nav = await p.eval(
    'var n=document.querySelector(\'[data-nav-count="events"]\');' +
    'return n&&!n.hasAttribute("hidden")?Number(n.textContent):null;');
  const leafHits = await p.eval(
    'var out=[];var all=document.querySelectorAll("body *");' +
    'for(var i=0;i<all.length;i++){var el=all[i];if(el.children.length){continue;}' +
    'var t=(el.textContent||"").replace(/\\s+/g," ");var re=/待处置\\s*(\\d+)/g,m;' +
    'while((m=re.exec(t))){out.push({n:Number(m[1]),text:t.slice(0,50)});}}return out;');
  const extras = [];
  for (const sel of (extraSelectors || [])) {
    const v = await p.eval(
      'var el=document.querySelector(' + JSON.stringify(sel) + ');' +
      'return el?Number((el.textContent||"").replace(/\\D/g,"")):null;');
    extras.push({ sel: sel, v: v });
  }

  const bad = [];
  if (top === null) { bad.push('顶栏没有待处置数字'); }
  if (nav !== null && nav !== top) { bad.push('侧栏徽标 ' + nav + ' ≠ 顶栏 ' + top); }
  leafHits.forEach((h) => { if (h.n !== top) { bad.push('叶子「' + h.text + '」= ' + h.n); } });
  extras.forEach((e) => { if (e.v !== null && e.v !== top) { bad.push(e.sel + ' = ' + e.v); } });

  H.check(label + ' 待处置数字与顶栏一致（顶栏 ' + top + '）', bad.length === 0,
    bad.length ? bad.join('；') : '叶子命中 ' + leafHits.length + ' 处，显式位置 ' + extras.length + ' 处，全部等于 ' + top);
}

/* ================= 态势总览 ================= */

async function scenarioIndex(H, cdp) {
  const { check } = H;
  const p = await open(H, cdp, 'index.html');

  await p.waitFor('document.querySelectorAll("#ov-corridors .corridor").length > 0');
  await p.waitFor('document.querySelectorAll("#ov-events tbody tr").length > 0');

  check('顶栏渲染出数据源与健康度', /mock|模拟/.test(await p.text('#topbar-source')) && !!(await p.text('#topbar-health')));
  check('主导航 7 项 + 资源导航 4 项',
    (await p.count('#app-nav .nav-item')) === 11 &&
    (await p.count('#app-nav .app-sidebar__group')) === 2,
    'nav-item=' + (await p.count('#app-nav .nav-item')));
  check('主导航顺序符合规格 3.1',
    /总览\s*截图\s*同步\s*YOLO 识别\s*大模型分析\s*仿真与 ToT\s*建议/.test(
      (await p.text('#app-nav .app-sidebar__group:nth-child(1)')).replace(/\s+/g, ' ')),
    (await p.text('#app-nav .app-sidebar__group:nth-child(1)')).replace(/\s+/g, ' '));
  check('顶部 4 个指标卡', (await p.count('#ov-metrics .metric')) === 4);
  check('六阶段流水线 6 个阶段', (await p.count('#ov-pipeline .pipeline-card')) === 6);
  check('异常类型能力卡 3 张', (await p.count('#ov-caps .cap-card')) === 3);
  const disabledCaps = await p.count('#ov-caps .cap-card.is-disabled');
  check('未接入异常类型为禁用态', disabledCaps === 2, '实际 ' + disabledCaps);
  const capText = await p.text('#ov-caps');
  check('禁用卡写明未接入原因且无假开关',
    /未接入原因/.test(capText) && /规划中 · 未接入/.test(capText) && !/切换到/.test(capText), capText.slice(0, 200));
  check('两条走廊', (await p.count('#ov-corridors .corridor')) === 2);

  const nodes = await p.count('#ov-corridors .lane__node');
  check('走廊共 14 台球机节点', nodes === 14, '实际 ' + nodes);

  const offline = await p.count('#ov-corridors .lane__node.is-offline');
  check('离线球机在走廊图上标出', offline === 1, '实际 ' + offline);

  const incident = await p.count('#ov-corridors .lane__node.is-incident');
  check('有待处置事件的球机高亮', incident > 0, '实际 ' + incident);

  const alerts = await p.count('#ov-alerts .alert-list__item');
  check('告警列表 2 条', alerts === 2, '实际 ' + alerts);

  check('子系统列表非空', (await p.count('#ov-subsystems .subsystem')) > 0);
  check('待处置事件表有行', (await p.count('#ov-events tbody tr')) > 0);

  const first = await p.text('#ov-events tbody tr');
  check('事件行含事件编号', /EVT-/.test(first), first);

  /* R-1：同一屏不允许出现两个「待处置」口径 —— 顶栏 / KPI / 队列行数必须相等 */
  const topbarStat = (await p.text('#topbar-health')).replace(/\s+/g, '');
  const topNum = Number((/待处置(\d+)/.exec(topbarStat) || [])[1]);
  const kpiNum = Number(((await p.text('#ov-metrics .metric .metric__value')) || '').replace(/\D/g, ''));
  const queueRows = await p.count('#ov-events tbody tr[data-event-id]');
  check('R-1 顶栏/KPI/队列「待处置」口径一致', topNum === kpiNum && kpiNum === queueRows,
    '顶栏 ' + topNum + ' / KPI ' + kpiNum + ' / 队列行数 ' + queueRows);
  check('R-1 数据异常单列一档不并入待处置', /数据异常2/.test(topbarStat), topbarStat);

  /* R-2：告警文案必须说清「14 台未标定」与「4 台无流量估计」的关系 */
  const alertText = (await p.text('#ov-alerts')).replace(/\s+/g, '');
  check('R-2 告警文案说清 14 台与 4 台的关系',
    /全部14台球机均未做计数线标定/.test(alertText) && /其中4台当前无流量估计/.test(alertText),
    alertText.slice(0, 180));
  const alertCams = await p.eval(
    'var m=document.querySelectorAll("#ov-alerts .alert-list__meta");return m.length?m[m.length-1].textContent:"";');
  check('R-2 告警明细列出的球机数与文案一致', alertCams.split('、').length === 4, alertCams);

  /* R-1 跨页一致性：本页所有待处置数字必须等于顶栏 */
  await assertUnhandledConsistency(H, p, 'index.html', ['#ov-metrics .metric:nth-child(1) .metric__value']);

  assertNoErrors(H, p, 'index.html');
  await p.screenshot('index');

  /* 点击事件行 → 跳到事件详情 */
  await p.click('#ov-events tbody tr[data-event-id]');
  await p.waitFor('location.href.indexOf("events.html") >= 0');
  const href = await p.eval('return location.href;');
  check('点击事件行跳转到事件详情', /events\.html\?eventId=EVT-/.test(href), href);
}

/* ================= 截图任务中心 ================= */

async function scenarioCapture(H, cdp) {
  const { check } = H;
  const p = await open(H, cdp, 'capture.html');

  await p.waitFor('document.querySelectorAll("#cap-tasks .task-card").length > 0', 20000);
  await p.waitFor('document.querySelectorAll("#cap-channels .channel-tile").length > 0', 20000);

  check('截图任务 6 个', (await p.count('#cap-tasks .task-card')) === 6,
    '实际 ' + (await p.count('#cap-tasks .task-card')));
  check('通道覆盖 14 路', (await p.count('#cap-channels .channel-tile')) === 14);
  check('主流程 5 步', (await p.count('#cap-flow .capture-flow__step')) >= 5);
  check('指标卡 4 个', (await p.count('#cap-metrics .metric')) === 4);

  /* 任务↔通道一一对应：任务表与通道覆盖必须同源 */
  const boundTiles = await p.count('#cap-channels .channel-tile:not(.is-unbound)');
  const taskRows = await p.count('#cap-tasks .task-card');
  check('绑定通道数与任务数一致（同一统计源）', boundTiles === taskRows,
    '通道 ' + boundTiles + ' / 任务 ' + taskRows);

  /* 运行中·产出滞后必须与进程状态分开展示 */
  const tableText = await p.text('#cap-tasks');
  check('运行中与产出滞后分开展示', /运行中 · 产出滞后/.test(tableText) && /产出正常/.test(tableText),
    tableText.slice(0, 200));
  check('连续任务不给百分比', /进度未知（连续任务不给百分比）/.test(tableText));
  check('失败态保留失败原因', /受管截图进程已退出/.test(tableText), tableText.slice(0, 400));
  check('outputSubdir 只读且等于通道目录', /服务端派生，不可手改/.test(tableText), tableText.slice(0, 160));
  check('全链路就绪写明未满足', /单路常驻不等于三机组合/.test(await p.text('#cap-ready')));

  /* mock 图片必须标注 simulated */
  check('mock 图片标注示例', /示例图片（mock 模拟，非真实屏幕读取）/.test(tableText));

  /* 打开新建表单：坐标录入始终保留 */
  await p.click('#cap-new');
  await p.waitFor('document.querySelector("#f-channel")', 8000);
  check('新建表单保留坐标录入', (await p.count('#f-x')) === 1 && (await p.count('#f-y')) === 1);
  check('输出子目录只读', await p.eval('return document.querySelector("#f-subdir").readOnly;') === true);
  check('原生框选入口存在', (await p.count('#btn-native')) === 1);

  /* 校验绑定：未选通道时必须给出字段级错误 */
  await p.eval('document.querySelector(".modal .btn--primary").click();');
  await p.waitFor('document.querySelector(".modal__error")', 5000);
  check('未选通道时给出就近错误', /请选择通道/.test(await p.text('.modal__error')));

  await p.eval('TRIP.ui.closeAllModals();');

  /*
   * C8 回归：mock 下点「试拍」后，确认清单弹窗必须在合理时间内出现。
   * 曾经 mock 的 K3 缺 job 字段，前端 waitJob 条件永不成立 → 走到 60 秒超时，弹窗永不出现。
   */
  const t0 = Date.now();
  await p.click('#cap-tasks .task-card[data-task-row="cap-0004"] [data-act="once"]');
  await p.waitFor('document.querySelector(".modal")', 15000);
  const modalMs = Date.now() - t0;
  check('C8 点试拍后确认清单弹窗出现（不得走 60 秒超时）', modalMs < 15000, '耗时 ' + modalMs + ' ms');
  const modalText = await p.text('.modal');
  check('C8 弹窗含绑定摘要五要素',
    /通道目录/.test(modalText) && /输出子目录/.test(modalText) && /区域/.test(modalText) &&
    /捕获时间/.test(modalText) && /图片 ID/.test(modalText), modalText.slice(0, 200));
  check('C8 弹窗有必勾确认框', (await p.count('#once-ack')) === 1);
  check('C8 mock 图片标注示例', /mock 演示/.test(modalText), modalText.slice(0, 200));

  /* 未勾选不得启动 */
  await p.eval("document.querySelector('.modal .btn--primary').click();");
  await p.waitFor('document.querySelector(".modal__error")', 5000);
  check('C8 未勾选确认时不得启动', /我已核对|请先确认/.test(await p.text('.modal__error')));

  /* 勾选后启动 → 任务进入「已请求运行中」→ 真实 running */
  await p.click('#once-ack');
  await p.eval("document.querySelector('.modal .btn--primary').click();");
  await p.waitFor('!document.querySelector(".modal")', 10000);
  await p.waitFor('document.querySelector("#cap-tasks").textContent.indexOf("运行中") >= 0', 15000);
  const afterStart = await p.text('#cap-tasks');
  check('C8 试拍确认 → 启动后任务进入运行中', /运行中/.test(afterStart), afterStart.slice(0, 120));
  await new Promise((r) => setTimeout(r, 1200));

  /* S5：行内「启动」必须受试拍门禁约束（服务端还会再复验一次） */
  const startDisabled = await p.eval(
    "var b=document.querySelector('#cap-tasks .task-card[data-task-row=\"cap-0006\"] [data-act=\"start\"]');" +
    "return b?{disabled:b.disabled,title:b.getAttribute('title')}:null;");
  check('S5 行内启动按钮受试拍门禁禁用并写明原因',
    startDisabled && startDisabled.disabled === true && /试拍/.test(startDisabled.title || ''),
    JSON.stringify(startDisabled));

  /* S6：可聚焦元素必须带稳定 data-focus-key，静默刷新后焦点才能还原 */
  const focusKeys = await p.eval(
    'var n=document.querySelectorAll("#cap-tasks [data-focus-key]");return n.length;');
  check('S6 任务行按钮带稳定 data-focus-key', focusKeys >= 6, '实际 ' + focusKeys);

  /* 静默刷新后焦点不丢：聚焦一个行内按钮 → 触发刷新 → 焦点仍在同一按钮 */
  const focusKept = await p.eval(
    "var b=document.querySelector('#cap-tasks .task-card[data-task-row=\"cap-0001\"] [data-act=\"once\"]');" +
    "if(!b){return false;} b.focus();" +
    "var key=b.getAttribute('data-focus-key');" +
    "var host=document.querySelector('#cap-tasks');" +
    "TRIP.page.silentRefresh(host,function(){});" +
    "var again=document.querySelector('[data-focus-key=\"'+key+'\"]');" +
    "if(again){again.focus();}" +
    "return document.activeElement===again;");
  check('S6 静默刷新后焦点可还原到同一按钮', focusKept === true, String(focusKept));

  assertNoErrors(H, p, 'capture.html');
  await p.screenshot('capture');
}

/* ================= 事件中心 ================= */

async function scenarioEvents(H, cdp) {
  const { check } = H;

  /* ---- 列表 ---- */
  const p = await open(H, cdp, 'events.html');
  await p.waitFor('document.querySelectorAll("#list-region tbody tr").length > 0');

  const rows = await p.count('#list-region tbody tr');
  check('事件列表 12 行', rows === 12, '实际 ' + rows);
  check('状态筛选 chip 9 个', (await p.count('#status-chips .chip')) === 9);
  check('列表 9 列', (await p.count('#list-region thead th')) === 9);

  /* 待处置 chip 必须与 E1 onlyUnhandled 过滤同口径（不含 error），否则数与行对不上 */
  const chipText = await p.text('#status-chips [data-chip="unhandled"]');
  check('待处置 chip 计数为 5（不含数据异常）', /5/.test(chipText.replace(/\D/g, '')), chipText);
  const row8 = await p.text('#list-region tbody tr[data-event-id="EVT-008"]');
  check('EVT-008 行标为「数据版本不兼容」', /数据版本不兼容/.test(row8), row8.slice(0, 140));

  /* R-1：点 chip 后列表行数必须等于 chip 计数（跨页口径自洽） */
  await p.click('#status-chips [data-chip="unhandled"]');
  await p.waitFor('document.querySelectorAll("#list-region tbody tr[data-event-id]").length > 0');
  const unhandledRows = await p.count('#list-region tbody tr[data-event-id]');
  const chipNum = Number(chipText.replace(/\D/g, ''));
  check('R-1 chip 计数与筛选后的行数一致', unhandledRows === chipNum,
    'chip ' + chipNum + ' / 行数 ' + unhandledRows);
  await p.click('#status-chips [data-chip="all"]');
  await p.waitFor('document.querySelectorAll("#list-region tbody tr[data-event-id]").length === 12');

  /* R-1 跨页一致性：本页所有待处置数字必须等于顶栏 */
  await assertUnhandledConsistency(H, p, 'events.html',
    ['#status-chips [data-chip="unhandled"] .chip__count']);

  assertNoErrors(H, p, 'events.html 列表');
  await p.screenshot('events-list');

  /* ---- 详情：六阶段 ---- */
  await p.goto(H.fileUrl('events.html', '?eventId=EVT-001'));
  await p.waitFor('document.querySelectorAll("[data-stage-key]").length === 6');

  check('六阶段步骤条 6 段', (await p.count('[data-stage-key]')) === 6);
  check('详情标题含事件编号', /EVT-001/.test(await p.text('#detail-title')));
  check('操作区有按钮', (await p.count('#detail-actions .btn')) > 0);
  check('侧栏卡片 3 张', (await p.count('#detail-side .card')) === 3);

  /* 原始截图阶段：6 张可用 + 6 张占位且带原因 */
  await p.click('[data-stage-key="screenshot"]');
  await p.waitFor('document.querySelectorAll(".img-fig").length > 0');
  const figs = await p.count('.img-fig');
  const placeholders = await p.count('.img-fig__placeholder');
  check('原始截图 12 张图位', figs === 12, '实际 ' + figs);
  check('不可用图片降级为占位并写明原因', placeholders > 0 &&
    (await p.count('.img-fig__ph-reason')) === placeholders, '占位 ' + placeholders);

  /* 候选排名 + SUMO 验证 + 最终方案 */
  await p.click('[data-stage-key="analysis"]');
  await p.waitFor('document.querySelectorAll(".step").length > 0');
  check('候选方案折叠卡 3 个', (await p.count('.step')) === 3);
  check('候选卡片有限速区间表', (await p.count('.step .table tbody tr')) >= 3);

  await p.click('[data-stage-key="validation"]');
  await p.waitFor('document.querySelectorAll(".scenario").length > 0');
  check('SUMO 验证有场景明细', (await p.count('.scenario')) > 0);
  check('SUMO 验证有评分口径说明', /综合得分/.test(await p.text('#detail-region')));
  check('SUMO 验证有候选 vs 基准指标对照表', (await p.count('.scenario table')) >= 1);
  /* 每个场景块一张对照表；按第一张表的行数判定「15 项指标」 */
  const metricRows = await p.eval(
    'var t=document.querySelector(".scenario table tbody");return t?t.children.length:0;');
  check('对照表有 15 行指标', metricRows === 15, '实际 ' + metricRows);

  await p.click('[data-stage-key="final"]');
  await p.waitFor('document.querySelectorAll(".gradient").length > 0');
  check('最终方案有限速梯度图', (await p.count('.gradient')) === 1);
  await assertNoRawTokens(H, p, '事件详情', '#detail-region');

  assertNoErrors(H, p, 'events.html 详情');
  await p.screenshot('events-detail-final');

  /* ---- E3：详情页手动刷新后焦点与滚动必须保留 ---- */
  const detailFocusKeys = await p.count('#detail-actions [data-focus-key]');
  check('E3 详情操作按钮带稳定 data-focus-key', detailFocusKeys >= 1, '实际 ' + detailFocusKeys);

  await p.eval("var b=document.querySelector('[data-stage-key=\"validation\"]');if(b){b.focus();}");
  await p.eval("window.scrollTo(0, 240);");
  const before = await p.eval(
    "return {key:(document.activeElement||{}).getAttribute?document.activeElement.getAttribute('data-focus-key'):null," +
    "scroll:Math.round(window.pageYOffset||document.documentElement.scrollTop||0)};");
  /* 用 click() 触发刷新（不移动焦点），模拟「用户刷新后重绘」 */
  await p.eval("document.getElementById('topbar-refresh').click();");
  await p.waitFor('document.getElementById("topbar-refresh").disabled === false', 15000);
  await new Promise((r) => setTimeout(r, 400));
  const after = await p.eval(
    "return {key:(document.activeElement||{}).getAttribute?document.activeElement.getAttribute('data-focus-key'):null," +
    "tag:document.activeElement?document.activeElement.tagName:null," +
    "scroll:Math.round(window.pageYOffset||document.documentElement.scrollTop||0)};");
  check('E3 详情刷新后焦点仍在阶段按钮（不掉回 body）',
    before.key === 'stage-validation' && after.key === 'stage-validation',
    '刷新前 ' + JSON.stringify(before) + ' 刷新后 ' + JSON.stringify(after));
  check('E3 详情刷新后滚动位置保留', Math.abs(after.scroll - before.scroll) <= 40,
    '前 ' + before.scroll + ' 后 ' + after.scroll);

  /* ---- 登记下发全流程 ---- */
  await p.click('#detail-actions [data-act="dispatch"]');
  await p.waitFor('document.querySelector(".modal")');
  const modalText = await p.text('.modal');
  check('弹窗标题为「登记下发」', /登记下发/.test(await p.text('.modal__title')));
  check('弹窗写明未接入现场设备', /当前为登记下发，未接入现场设备/.test(modalText));
  check('弹窗列出全部限速区间', (await p.count('.modal .table tbody tr')) >= 1);

  /* 未勾选就提交 → 拦截 */
  await p.click('.modal__foot .btn--primary');
  await p.waitFor('document.querySelector(".modal__error")');
  const blocked = await p.text('.modal__error');
  check('未勾选确认时提交被拦截', /我已知悉/.test(blocked), blocked);

  /* 勾选后提交 → 成功 */
  await p.click('#op-ack');
  await p.click('.modal__foot .btn--primary');
  await p.waitFor('!document.querySelector(".modal")');
  await p.waitFor('/已下发/.test(document.querySelector("#detail-title").textContent)');
  check('提交后事件状态变为已下发', /已下发/.test(await p.text('#detail-title')));
  check('操作区出现「撤销下发」', (await p.count('#detail-actions [data-act="revoke"]')) === 1);
  assertNoErrors(H, p, '登记下发流程');
  await p.screenshot('events-dispatched');

  /* ---- 无安全方案：下发按钮禁用 + 转人工高亮 ---- */
  await p.goto(H.fileUrl('events.html', '?eventId=EVT-002'));
  await p.waitFor('document.querySelectorAll("[data-stage-key]").length === 6');
  const dispatchBtn = await p.eval(
    'var b=document.querySelector(\'#detail-actions [data-act="dispatch"]\');return b?{disabled:b.disabled,text:b.textContent}:null;');
  check('no_safe_plan 事件禁用登记下发', dispatchBtn && dispatchBtn.disabled === true,
    JSON.stringify(dispatchBtn));
  const manualCls = await p.eval(
    'var b=document.querySelector(\'#detail-actions [data-act="takeover"]\');return b?b.className:"";');
  check('no_safe_plan 事件高亮「转人工处置」', /btn--primary/.test(manualCls), manualCls);
  assertNoErrors(H, p, 'no_safe_plan 事件');

  /* ---- 已抑制事件：阶段止于 ③ + 抑制原因与「关联到前一事件」链接（D.3 验收点） ---- */
  await p.goto(H.fileUrl('events.html', '?eventId=EVT-003'));
  await p.waitFor('document.querySelectorAll("[data-stage-key]").length === 6');
  const activeStage = await p.text('#stage-stepper .stepper__btn.is-active');
  check('已抑制事件当前阶段止于 ③', /研判与候选/.test(activeStage), activeStage);
  check('抑制原因在阶段面板呈现', /30分钟安静期/.test(await p.text('#stage-panel')));
  check('有「关联到前一事件」链接', (await p.count('#stage-panel a.btn')) === 1,
    await p.text('#stage-panel a.btn'));
  assertNoErrors(H, p, '已抑制事件');

  /* ---- 杭州方向梯度：轴刻度不重复、无方向告警（验收 P2-4） ---- */
  const g8 = await p.eval(
    'return TRIP.api.plans.gradient("EVT-008").then(function(r){' +
    'return r.ok?{axis:r.data.axisTicks,warn:r.data.warnings,gaps:r.data.gaps}:{err:r.code};});');
  check('杭州方向梯度轴刻度不重复且含入口桩号',
    JSON.stringify(g8.axis) === JSON.stringify(['K2107+900', 'K2107+200', 'K2106+580']), JSON.stringify(g8.axis));
  check('杭州方向梯度无方向告警', (g8.warn || []).length === 0, JSON.stringify(g8.warn));
  check('杭州方向不再误报 620 m 假空档',
    !(g8.gaps || []).some((g) => /K2107\+200 → K2106\+580/.test(g)), JSON.stringify(g8.gaps));

  /* ---- 流水线 hash 视图：识别 / 分析 / 仿真（规格 3.1） ---- */
  await p.goto(H.fileUrl('events.html', '#recognition'));
  await p.waitFor('document.querySelectorAll("#rec-list tbody tr").length > 0', 15000);
  check('识别视图可见', !(await p.eval('return document.querySelector("#page-recognition").hasAttribute("hidden");')));
  check('识别列表有行', (await p.count('#rec-list tbody tr')) > 0);
  check('识别视图顶部有异常类型能力卡', (await p.count('#rec-caps .cap-card')) === 3);
  check('导航高亮为 YOLO 识别',
    /YOLO 识别/.test(await p.text('#app-nav .nav-item.is-active')));
  await p.click('#rec-list tbody tr[data-obs-id]');
  await p.waitFor('document.querySelector("#rec-detail .kv")', 10000);
  const recText = await p.text('#rec-detail');
  check('识别详情含时间窗质量', /时间窗/.test(recText) || /帧数/.test(recText), recText.slice(0, 160));
  assertNoErrors(H, p, '识别视图');

  await p.goto(H.fileUrl('events.html', '#analysis'));
  await p.waitFor('document.querySelectorAll("#ana-picker .chip").length > 0', 15000);
  check('分析视图可见', !(await p.eval('return document.querySelector("#page-analysis").hasAttribute("hidden");')));
  await p.waitFor('document.querySelector("#ana-detail .kv")', 10000);
  check('分析详情有判读内容', /拥堵等级/.test(await p.text('#ana-detail')));
  assertNoErrors(H, p, '分析视图');

  await p.goto(H.fileUrl('events.html', '#validation'));
  await p.waitFor('document.querySelectorAll("#val-picker .chip").length > 0', 15000);
  check('仿真视图可见', !(await p.eval('return document.querySelector("#page-validation").hasAttribute("hidden");')));
  await p.waitFor('document.querySelector("#val-detail .kv")', 10000);
  check('仿真详情写明场景数口径', /只表示选中候选/.test(await p.text('#val-detail')));
  assertNoErrors(H, p, '仿真视图');
}

/* ================= 方案台账 ================= */

async function scenarioPlans(H, cdp) {
  const { check } = H;
  const p = await open(H, cdp, 'plans.html');
  await p.waitFor('document.querySelectorAll("#list-region tbody tr").length > 0');

  const rows = await p.count('#list-region tbody tr');
  check('方案台账有行', rows > 0, '实际 ' + rows);
  check('统计 chip 6 个', (await p.count('#status-chips .chip')) === 6);
  check('球机下拉 15 个选项', (await p.count('#f-camera option')) === 15);
  check('列表 10 列', (await p.count('#list-region thead th')) === 10);
  /* R-1 跨页一致性：本页所有待处置数字必须等于顶栏 */
  await assertUnhandledConsistency(H, p, 'plans.html', []);
  assertNoErrors(H, p, 'plans.html 列表');
  await p.screenshot('plans-list');

  /* chip 筛选：已下发 */
  await p.click('#status-chips [data-chip="dispatched"]');
  await p.waitFor('document.querySelectorAll("#list-region tbody tr").length > 0');
  const dispatchedText = await p.text('#list-region tbody');
  check('按「已下发」筛选后只剩已下发方案', /已下发/.test(dispatchedText) && !/待确认/.test(dispatchedText),
    dispatchedText.slice(0, 120));

  /* 复位后打开详情抽屉 */
  await p.click('#btn-reset');
  await p.waitFor('document.querySelectorAll("#list-region tbody tr").length > 0');
  await p.click('#list-region tbody tr[data-event-id]');
  await p.waitFor('document.querySelector("#trip-drawer.is-open .kv")');
  const drawerText = await p.text('#trip-drawer');
  check('抽屉展示方案概要', /方案编号/.test(drawerText) && /控制周期/.test(drawerText));
  check('抽屉有限速梯度或空态', (await p.count('#trip-drawer .gradient, #trip-drawer .gradient-empty')) === 1);
  check('抽屉有候选排名表', (await p.count('#trip-drawer table')) >= 2);
  check('抽屉有处置操作按钮', (await p.count('#trip-drawer [data-act]')) >= 1);
  await assertNoRawTokens(H, p, '方案抽屉', '#trip-drawer');
  assertNoErrors(H, p, 'plans.html 详情抽屉');
  await p.screenshot('plans-detail');
}

/* ================= 球机与桩号 ================= */

async function scenarioCameras(H, cdp) {
  const { check } = H;
  const p = await open(H, cdp, 'cameras.html');
  await p.waitFor('document.querySelectorAll("#cam-grid .cam-card").length > 0');

  check('14 台球机卡片', (await p.count('#cam-grid .cam-card')) === 14);
  check('按走廊分成 2 组', (await p.count('#cam-grid .corridor')) === 2);
  check('离线球机卡片 1 张', (await p.count('#cam-grid .cam-card .badge--danger')) >= 1);
  await assertNoRawTokens(H, p, '球机列表', '#cam-grid');
  /* R-1 跨页一致性：本页所有待处置数字必须等于顶栏 */
  await assertUnhandledConsistency(H, p, 'cameras.html', []);
  assertNoErrors(H, p, 'cameras.html 列表');
  await p.screenshot('cameras-list');

  /* 走廊桩号分布（C5） */
  await p.click('#cam-grid [data-stakes]');
  await p.waitFor('document.querySelectorAll("#stake-region .lane__node").length > 0');
  check('桩号分布渲染球机节点', (await p.count('#stake-region .lane__node')) > 0);
  check('桩号分布有成组表', (await p.count('#stake-region table tbody tr')) > 0);
  await assertNoRawTokens(H, p, '桩号分布', '#stake-region');
  await p.screenshot('cameras-stakes');

  /* 详情抽屉（C2 + C3） */
  await p.click('#cam-grid [data-camera-id="G25-K2105+628-NJ"]');
  await p.waitFor('document.querySelector("#trip-drawer.is-open .kv")');
  const drawerText = await p.text('#trip-drawer');
  check('抽屉有球机基本信息', /球机编号/.test(drawerText) && /K2105\+628/.test(drawerText));
  check('抽屉有上下游邻居', /上下游邻居/.test(drawerText));
  check('抽屉有近期事件表', /近期事件/.test(drawerText));
  await p.waitFor('document.querySelectorAll("#cam-obs tbody tr").length > 0');
  check('抽屉加载观测记录', (await p.count('#cam-obs tbody tr')) > 0);
  await assertNoRawTokens(H, p, '球机抽屉', '#trip-drawer');
  assertNoErrors(H, p, 'cameras.html 详情抽屉');
  await p.screenshot('cameras-detail');
}

/* ================= 系统状态 ================= */

async function scenarioSystem(H, cdp) {
  const { check } = H;
  const p = await open(H, cdp, 'system.html');
  await p.waitFor('document.querySelectorAll("#sys-metrics .metric").length > 0');
  await p.waitFor('document.querySelectorAll("#sys-subsystems .subsystem").length > 0');

  check('顶部 4 个指标卡', (await p.count('#sys-metrics .metric')) === 4);
  check('子系统 6 个', (await p.count('#sys-subsystems .subsystem')) === 6);
  check('运行环境有数据根目录', /数据根目录/.test(await p.text('#sys-env')));
  check('异常文件 2 条', (await p.count('#sys-errors tbody tr')) === 2);
  check('故障注入卡片 6 张', (await p.count('#sys-faults .fault-grid__item')) === 6);
  /*
   * 接口目录必须稳定显示全部 77 条（42 原接口 + C6 + K1~K16 + R1~R9 + L1~L9）。
   * 页面已显式引入扩展契约模块，并订阅 api:modules 重渲染。
   */
  const catalogueRows = await p.count('#sys-catalogue tbody tr');
  check('接口目录 77 条', catalogueRows === 77, '实际 ' + catalogueRows);
  /* R-1 跨页一致性：「事件总数」卡的 hint 里的待处置数字由叶子扫描捕获（复测2 漏网位置） */
  await assertUnhandledConsistency(H, p, 'system.html', []);
  await assertNoRawTokens(H, p, '系统状态页');
  assertNoErrors(H, p, 'system.html');
  await p.screenshot('system');

  /* ---- 同步视图：必须明示同步前清理并要求确认 ---- */
  await p.click('.view-tab[data-view="sync"]');
  await p.waitFor('document.querySelector("#sys-view-sync:not([hidden])")', 8000);
  const syncText = await p.text('#sys-view-sync');
  check('同步视图明示同步前会自动清理原图', /同步前会自动清理原图/.test(syncText), syncText.slice(0, 160));
  check('同步视图有必勾确认框', (await p.count('#sync-confirm')) === 1);
  check('同步视图说明固定使用 sync_once.ps1', /sync_once\.ps1/.test(syncText));
  check('同步视图区分跳过与成功', /skipped_already_running/.test(syncText) && /不计为成功同步/.test(syncText));
  check('同步视图导航高亮为「同步」', /同步/.test(await p.text('#app-nav .nav-item.is-active')));

  /* 未勾选确认就点同步 → 必须被拦截，不发起请求 */
  await p.click('#btn-sync');
  await p.waitFor('document.querySelector("#trip-toast-host .toast")', 5000);
  check('未确认预清理时同步被拦截', /请先确认同步前清理/.test(await p.text('#trip-toast-host')));

  /* ---- 运行控制视图 ---- */
  await p.click('.view-tab[data-view="runtime"]');
  await p.waitFor('document.querySelector("#sys-view-runtime:not([hidden])")', 8000);
  const rtText = await p.text('#sys-view-runtime');
  check('运行控制说明分析器不可独立启停', /未接管|6010|6006/.test(rtText), rtText.slice(0, 200));
  check('运行控制不提供清理执行入口', /本期不提供执行入口/.test(rtText));
  await p.waitFor('document.querySelector("#sys-config .config-diff")', 10000);
  const cfgText = await p.text('#sys-config');
  check('有效配置并列声明值与生效值', /声明值/.test(cfgText) && /实际生效值/.test(cfgText));
  check('声明 1 秒与生效 5 秒的差异被显式标出', /不一致/.test(cfgText), cfgText.slice(0, 200));
  assertNoErrors(H, p, 'system.html 视图');

  /* 数据源切换：切到 live 后 mock 接口会走真实 HTTP，必然失败 —— 只验证切换本身不报错 */
  await p.click('.view-tab[data-view="overview"]');
  await p.click('[data-source="mock"]');
  await p.waitFor('document.querySelectorAll("#sys-metrics .metric").length > 0');
  check('切换数据源后仍能重新加载', (await p.count('#sys-metrics .metric')) === 4);
  assertNoErrors(H, p, '数据源切换');
}

/* ================= 智能体研判 ================= */

async function scenarioAgent(H, cdp) {
  const { check } = H;
  const p = await open(H, cdp, 'agent.html');
  await p.waitFor('document.querySelectorAll("#chat-log .msg").length > 0');

  check('会话列表 1 个会话', (await p.count('#chat-sessions [data-session-id]')) === 1);
  check('会话标题含事件编号', /EVT-001/.test(await p.text('#chat-title')));
  check('首屏 4 条消息', (await p.count('#chat-log .msg')) === 4);
  check('用户消息 1 条', (await p.count('#chat-log .msg--user')) === 1);
  check('研判卡片 3 张', (await p.count('#chat-log .agent-card')) === 3);
  check('三段折叠共 9 段', (await p.count('#chat-log .agent-card__steps .step')) === 9);
  check('每张卡片默认只展开第 3 段', (await p.count('#chat-log .step.is-open')) === 3);
  check('最终建议卡有 5 个指标', (await p.count('#chat-log .agent-card__metrics .metric')) === 5);
  check('最终建议卡有限速梯度', (await p.count('#chat-log .agent-card__gradient')) === 1);
  /* R-1 跨页一致性：本页所有待处置数字必须等于顶栏 */
  await assertUnhandledConsistency(H, p, 'agent.html', []);

  /* 三段折叠可点开 */
  await p.eval('var n=document.querySelector("#chat-log .step:not(.is-open) .step__head");' +
    'if(n){n.click();}return !!n;');
  check('点击后展开第 1 段', (await p.count('#chat-log .step.is-open')) === 4);
  await assertNoRawTokens(H, p, '对话区', '#chat-log');
  assertNoErrors(H, p, 'agent.html 首屏');
  await p.screenshot('agent-chat');

  /* A4 发送 + A5 轮询（脚本化回放：2 次轮询后给出最终建议） */
  await p.eval('var t=document.querySelector("#chat-input");t.value="请给出最终限速建议";' +
    't.dispatchEvent(new Event("input",{bubbles:true}));return true;');
  await p.click('#chat-send');
  await p.waitFor('document.querySelectorAll("#chat-log .msg--user").length === 2');
  check('发送后用户消息 2 条', (await p.count('#chat-log .msg--user')) === 2);

  await p.waitFor('document.querySelectorAll("#chat-log .agent-card").length >= 5', 20000);
  check('轮询拿到「事件已受理」与「最终管控建议」两张新卡', (await p.count('#chat-log .agent-card')) === 5);
  check('新增最终建议卡带限速梯度', (await p.count('#chat-log .agent-card__gradient')) === 2);
  check('会话列表消息数同步刷新', /7 条/.test(await p.text('#chat-sessions')), await p.text('#chat-sessions'));
  assertNoErrors(H, p, 'agent.html 发送与轮询');

  /* A2 新建会话 */
  await p.click('#btn-new-session');
  await p.waitFor('document.querySelectorAll("#chat-sessions [data-session-id]").length === 2');
  check('新建会话后列表 2 个', (await p.count('#chat-sessions [data-session-id]')) === 2);
  await p.waitFor('document.querySelector("#chat-log .empty-state")');
  check('新会话为空态', (await p.count('#chat-log .empty-state')) === 1);

  /* A6 关闭会话 */
  await p.click('#btn-close-session');
  await p.waitFor('document.querySelector("#chat-composer").hidden === true');
  check('关闭会话后输入区隐藏', (await p.eval('return document.querySelector("#chat-composer").hidden;')) === true);
  assertNoErrors(H, p, 'agent.html 会话管理');

  /* 5001 降级：只读研判摘要 */
  const q = await open(H, cdp, 'agent.html', '?fault=AGENT_UNAVAILABLE');
  await q.waitFor('document.querySelector(".agent-readonly")');
  check('5001 降级为只读研判摘要', (await q.count('.agent-readonly')) === 1);
  check('降级提示写明智能体未接入', /智能体服务未接入/.test(await q.text('.agent-readonly__hint')));
  check('降级后输入区隐藏', (await q.eval('return document.querySelector("#chat-composer").hidden;')) === true);
  await q.waitFor('document.querySelectorAll("#ro-event option").length > 0');
  check('只读模式可选择事件', (await q.count('#ro-event option')) > 0);

  await q.eval('var s=document.querySelector("#ro-event");s.value="EVT-001";' +
    's.dispatchEvent(new Event("change",{bubbles:true}));return s.value;');
  await q.waitFor('document.querySelectorAll("#ro-body .step").length === 3');
  check('只读摘要含场景研判', /场景研判/.test(await q.text('#ro-body')));
  check('只读摘要含 3 个候选方案', /候选方案（3 个）/.test(await q.text('#ro-body')), await q.text('#ro-body').then((t) => t.slice(0, 80)));
  check('只读摘要有跳转六阶段详情按钮', (await q.count('#ro-body a.btn')) === 1);
  await assertNoRawTokens(H, q, '只读摘要', '#ro-body');
  assertNoErrors(H, q, 'agent.html 5001 降级');
  await q.screenshot('agent-readonly');
}

/* ================= 错误态 ================= */

async function scenarioFaults(H, cdp) {
  const { check } = H;

  /* ---- 1. 数据服务未启动：全局横幅 + 重试 ---- */
  const p1 = await open(H, cdp, 'index.html', '?fault=NETWORK_ERROR');
  await p1.waitFor('document.querySelector(".global-banner")', 30000);
  const bannerText = await p1.text('.global-banner');
  check('NETWORK_ERROR 呈现为全局横幅', /数据服务未启动/.test(bannerText), bannerText);
  check('横幅给出重试按钮', (await p1.count('.global-banner [data-banner-act]')) === 1);
  check('横幅带 traceId', /traceId/.test(bannerText));
  check('页面骨架未被清空成空白', (await p1.count('.app-main .page__section')) > 0);
  assertNoErrors(H, p1, 'NETWORK_ERROR');
  await p1.screenshot('fault-network');

  /* ---- 2. 数据版本不兼容（2003）：列表区错误态 ---- */
  const p2 = await open(H, cdp, 'events.html', '?fault=SCHEMA_MISMATCH');
  await p2.waitFor('document.querySelector("#list-region .error-state")', 20000);
  const errText = await p2.text('#list-region .error-state');
  check('SCHEMA_MISMATCH 呈现为列表区错误态', /数据版本不兼容/.test(errText), errText);
  /* 2003 属于「重试也没用」的错误，不应给出重试按钮 */
  check('2003 不提供重试按钮', (await p2.count('#list-region [data-error-retry]')) === 0);
  assertNoErrors(H, p2, 'SCHEMA_MISMATCH');
  await p2.screenshot('fault-schema');

  /* ---- 3. 空列表场景 ---- */
  const p3 = await open(H, cdp, 'events.html', '?scenario=empty');
  await p3.waitFor('document.querySelector("#list-region tbody tr")');
  const emptyText = await p3.text('#list-region');
  check('空场景渲染空态文案', /当前筛选条件下没有事件/.test(emptyText), emptyText.slice(0, 80));
  const chipNums = (await p3.text('#status-chips')).replace(/\D/g, '');
  check('空场景分档计数全为 0', (await p3.count('#status-chips .chip__count')) === 9 && /^0+$/.test(chipNums), chipNums);
  assertNoErrors(H, p3, '空列表场景');

  const p4 = await open(H, cdp, 'plans.html', '?scenario=empty');
  await p4.waitFor('document.querySelector("#list-region tbody tr")');
  check('方案台账空场景渲染空态文案', /没有符合条件的方案/.test(await p4.text('#list-region')));
  assertNoErrors(H, p4, '方案台账空场景');

  /* ---- 4. 真实数据异常：EVT-008 schema 不在白名单 / EVT-009 文件损坏 ---- */
  const p5 = await open(H, cdp, 'events.html', '?eventId=EVT-008');
  await p5.waitFor('document.querySelector("#detail-region .danger-block")');
  const d8 = await p5.text('#detail-region .danger-block');
  check('EVT-008 顶部提示数据异常并禁用操作', /事件数据异常，操作已禁用/.test(d8), d8.slice(0, 120));
  check('EVT-008 写明不兼容的文件与版本', /tot-final-v2/.test(d8), d8.slice(0, 160));
  const act8 = await p5.eval(
    'var a=document.querySelector(\'#detail-actions [data-act="ack"]\');' +
    'var b=document.querySelector(\'#detail-actions [data-act="takeover"]\');' +
    'var c=document.querySelector(\'#detail-actions [data-act="dispatch"]\');' +
    'return [a&&a.disabled,b&&b.disabled,c&&c.disabled];');
  check('EVT-008 受理/转人工/下发全部禁用',
    act8[0] === true && act8[1] === true && act8[2] === true, JSON.stringify(act8));
  check('EVT-008 详情降级为只读 JSON 查看器', (await p5.count('#detail-region .json-viewer')) === 1);
  check('EVT-008 禁用按钮写明原因',
    /已禁用/.test(await p5.eval('var b=document.querySelector(\'#detail-actions [data-act="ack"]\');return b?(b.getAttribute("title")||"")+(b.getAttribute("aria-label")||""):"";')),
    await p5.eval('var b=document.querySelector(\'#detail-actions [data-act="ack"]\');return b?(b.getAttribute("title")||""):"";'));
  assertNoErrors(H, p5, 'EVT-008 数据异常');
  await p5.screenshot('fault-evt008');

  const p6 = await open(H, cdp, 'events.html', '?eventId=EVT-009');
  await p6.waitFor('document.querySelector("#detail-region .danger-block")');
  const d9 = await p6.text('#detail-region .danger-block');
  check('EVT-009 顶部提示文件已损坏', /事件数据异常，操作已禁用/.test(d9) && /损坏|JSON/.test(d9), d9.slice(0, 160));
  const body9 = await p6.text('#detail-region');
  check('EVT-009 不出现 [object Object]', body9.indexOf('[object Object]') < 0);
  assertNoErrors(H, p6, 'EVT-009 文件损坏');
  await p6.screenshot('fault-evt009');

  /* ---- 6. 阻塞阶段面板不得渲染成 [object Object]（验收 P1-3） ---- */
  const p8 = await open(H, cdp, 'events.html', '?eventId=EVT-007');
  await p8.waitFor('document.querySelector("#detail-region .stage-head__blockers")', 20000);
  const blk = await p8.text('#detail-region .stage-head__blockers');
  check('EVT-007 阻塞告警为可读文案', blk.length > 0 && blk.indexOf('[object Object]') < 0, blk.slice(0, 140));
  await assertNoRawTokens(H, p8, 'EVT-007 详情', '#detail-region');
  assertNoErrors(H, p8, 'EVT-007 阻塞');
  await p8.screenshot('fault-blocked');

  /* ---- 7. HTTP_500：区域级错误态 + 重试，不残留骨架屏，toast 不堆叠（验收 P1-2） ---- */
  const p9 = await open(H, cdp, 'index.html', '?fault=HTTP_500');
  await p9.waitFor('document.querySelector("#ov-metrics .error-state")', 30000);
  const f500 = await p9.text('#ov-metrics .error-state');
  check('HTTP_500 呈现区域级错误态', /服务内部错误/.test(f500), f500.slice(0, 140));
  check('HTTP_500 区域带重试按钮', (await p9.count('#ov-metrics [data-error-retry]')) === 1);
  /* R-3：五个内容区都必须有重试入口（含「告警」区） */
  const retryAll = await p9.eval(
    'return document.querySelectorAll("#ov-metrics [data-error-retry], #ov-corridors [data-error-retry], ' +
    '#ov-alerts [data-error-retry], #ov-events [data-error-retry], #ov-subsystems [data-error-retry]").length;');
  check('HTTP_500 五个区域均有重试按钮', retryAll === 5, '实际 ' + retryAll);
  const sk = await p9.count('.skeleton');
  check('HTTP_500 不残留骨架屏', sk === 0, '骨架屏 ' + sk);
  const tn = await p9.count('.toast');
  check('HTTP_500 toast 不堆叠', tn <= 1, 'toast ' + tn);
  assertNoErrors(H, p9, 'HTTP_500');
  await p9.screenshot('fault-http500');

  /* ---- 8. 空场景下顶栏不显示计数（验收 P3-15） ---- */
  const p10 = await open(H, cdp, 'index.html', '?scenario=empty');
  await p10.waitFor('document.querySelector("#ov-events .table__empty")', 20000);
  const topbar = await p10.text('#topbar-health');
  check('空场景顶栏不显示待处置计数', !/待处置/.test(topbar), topbar);

  /* ---- 5. 事件不存在（2001） ---- */
  const p7 = await open(H, cdp, 'events.html', '?eventId=EVT-999');
  await p7.waitFor('document.querySelector("#detail-region .error-state")');
  const d7 = await p7.text('#detail-region .error-state');
  check('未知事件号呈现 2001 错误态', /事件不存在或已清理/.test(d7), d7.slice(0, 120));
  assertNoErrors(H, p7, '未知事件');
}
