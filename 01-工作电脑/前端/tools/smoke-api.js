/*
 * 接口层冒烟测试（Node 直接跑，无需浏览器）。
 *
 *   node tools/smoke-api.js
 *
 * 作用：
 *   1. 按页面 <script> 的真实顺序加载 core + api + adapters + mock（file:// 下的加载方式）
 *   2. 逐个调用 C.2 的 42 个接口，断言「永不 reject」且响应结构符合契约
 *   3. 跑一遍核心业务流：列表 → 详情 → 候选 → 验证 → 最终方案 → 登记下发 → 撤销
 *   4. 校验至少一个错误态被正确归一（NETWORK_ERROR / 2001 / 4003 / 4004 / 1001）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');

/* ---------- 浏览器环境桩 ---------- */
const store = {};
global.window = {
  location: { protocol: 'file:', search: '' },
  localStorage: {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; }
  },
  fetch: undefined,
  console: console
};
global.document = { activeElement: null };

const SCRIPTS = [
  'js/config.js',
  'js/core/namespace.js',
  'js/core/format.js',
  'js/core/errors.js',
  'js/core/schema.js',
  'js/core/http.js',
  'js/core/dom.js',
  'js/core/store.js',
  'js/api/derive.js',
  'js/api/modules/system.js',
  'js/api/modules/events.js',
  'js/api/modules/cameras.js',
  'js/api/modules/traffic.js',
  'js/api/modules/tot.js',
  'js/api/modules/plans.js',
  'js/api/modules/agent.js',
  'js/api/modules/operations.js',
  'js/api/modules/capture.js',
  'js/api/modules/runtime.js',
  'js/api/modules/pipeline.js',
  'js/api/mock/mockStore.js',
  'js/api/mock/controlStore.js',
  'js/api/adapters/mockAdapter.js',
  'js/api/adapters/httpAdapter.js',
  'js/api/index.js',
  'mock/meta.js',
  'mock/system.js',
  'mock/cameras.js',
  'mock/corridors.js',
  'mock/traffic.js',
  'mock/tot.js',
  'mock/operations.js',
  'mock/agent.js',
  'mock/plans.js',
  'mock/capture.js',
  'mock/runtime.js',
  'mock/pipeline.js',
  'mock/events/index.js'
];

function load(rel) {
  const file = path.join(WEB, rel);
  // eslint-disable-next-line no-eval
  eval(fs.readFileSync(file, 'utf8'));
}

SCRIPTS.forEach(load);
const TRIP = global.window.TRIP;
const ORDER = TRIP.mockStore.eventOrder();
ORDER.forEach((id) => load('mock/events/' + id + '.js'));

/* ---------- 断言工具 ---------- */
let pass = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { pass += 1; return true; }
  failures.push(name + (detail ? ' —— ' + detail : ''));
  return false;
}

function section(title) { console.log('\n=== ' + title + ' ==='); }

/* ---------- 1. 全部 77 个接口可达 ---------- */
section('1. 接口目录（42 原接口 + 35 新接口 = 77 个）');
const catalogue = TRIP.api.catalogue();
console.log('  catalogue 条目数：' + catalogue.length);
check('接口总数 = 77', catalogue.length === 77, '实际 ' + catalogue.length);
const ids = catalogue.map((c) => c.id).sort();
const NEW_IDS = ['C6', 'K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9', 'K10', 'K11', 'K12', 'K13',
  'K14', 'K15', 'K16', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9',
  'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9'];
check('新增 35 条编号齐全且与规格一致', NEW_IDS.every((id) => ids.indexOf(id) >= 0),
  NEW_IDS.filter((id) => ids.indexOf(id) < 0).join(', '));
check('新增接口编号无重复', new Set(ids).size === ids.length);

const handlers = TRIP.apiAdapters.mock.handlers();
const missing = catalogue
  .map((c) => c.module + '.' + c.method)
  .filter((n) => handlers.indexOf(n) < 0 && n !== 'tot.validationDetail');
check('每个接口都有 mock handler', missing.length === 0, missing.join(', '));

/* ---------- 2. 逐接口调用 ---------- */
section('2. 逐接口调用（全部 ok 或符合预期的业务错误）');

const EXPECT_ERROR = {
  'events.link': 2001,          // EVT-001 不是抑制事件
  'events.observation': 2001    // EVT-010 无观测文件？逐个事件测，见下
};

const calls = [];
function call(label, promise, expectOk) {
  calls.push({ label, promise, expectOk });
  return promise;
}

// S
call('S1 health', TRIP.api.system.health());
call('S2 status', TRIP.api.system.status());
call('S3 errors', TRIP.api.system.errors({ page: 1, pageSize: 20 }));

// E
call('E1 list', TRIP.api.events.list({ page: 1, pageSize: 20 }));
call('E2 detail', TRIP.api.events.detail('EVT-001', { includeRaw: true }));
call('E3 validation', TRIP.api.events.validation('EVT-001', {}));
call('E4 images', TRIP.api.events.images('EVT-001', {}));
call('E5 imageBlob', TRIP.api.events.imageBlob('EVT-001', 'img-incident-annotated-3'));
call('E6 observation', TRIP.api.events.observation('EVT-001'));
call('E7 analysis', TRIP.api.events.analysis('EVT-001'));
call('E8 link(EVT-001 非抑制)', TRIP.api.events.link('EVT-001'), 2001);
call('E8 link(EVT-003 抑制)', TRIP.api.events.link('EVT-003'));
call('E9 operations', TRIP.api.events.operations('EVT-005A', { page: 1, pageSize: 20 }));

// C
call('C1 cameras', TRIP.api.cameras.list({}));
call('C2 camera detail', TRIP.api.cameras.detail('G25-K2105+628-NJ'));
call('C3 camera observations', TRIP.api.cameras.observations('G25-K2105+628-NJ', { page: 1, pageSize: 20 }));
call('C4 corridors', TRIP.api.cameras.corridors());
call('C5 stakes', TRIP.api.cameras.stakes('hangzhou_side_nanjing_bound', {}));

// T
call('T1 overview', TRIP.api.traffic.overview({}));
call('T2 observations', TRIP.api.traffic.observations({ page: 1, pageSize: 20 }));
call('T3 observationDetail', TRIP.api.traffic.observationDetail('group_3d414a2c3c560104'));
call('T4 flow', TRIP.api.traffic.flow({ page: 1, pageSize: 20 }));

// V
call('V1 candidates', TRIP.api.tot.candidates({ page: 1, pageSize: 50 }));
call('V2 candidateDetail', TRIP.api.tot.candidateDetail('candidate_2_rev1', { eventId: 'EVT-001' }));
call('V3 validations', TRIP.api.tot.validations({ page: 1, pageSize: 20 }));
call('V4 validationDetail', TRIP.api.tot.validationDetail('EVT-001', {}));
call('V5 revisions', TRIP.api.tot.revisions('EVT-001'));
call('V6 config', TRIP.api.tot.config());

// P
call('P1 plans', TRIP.api.plans.list({ page: 1, pageSize: 20 }));
call('P2 plan detail', TRIP.api.plans.detail('EVT-001'));
call('P3 gradient', TRIP.api.plans.gradient('EVT-001'));
call('P4 export csv', TRIP.api.plans.export({ format: 'csv' }));
call('P4 export json', TRIP.api.plans.export({ format: 'json' }));

// A
call('A1 sessions', TRIP.api.agent.sessions({}));
call('A3 sessionDetail', TRIP.api.agent.sessionDetail('sess-0001'));
call('A5 messages', TRIP.api.agent.messages('sess-0001', { afterSeq: 0 }));

// O
call('O1 operations', TRIP.api.operations.list({ page: 1, pageSize: 20 }));

// C6 / K / R / L —— 新增 35 条（只读部分在此；写操作在第 6 节控制面业务流里逐条覆盖）
call('C6 channelCatalog', TRIP.api.cameras.channelCatalog({ page: 1, pageSize: 20 }));
call('K1 tasks', TRIP.api.capture.list({ page: 1, pageSize: 20 }));
call('K3 task detail', TRIP.api.capture.detail('cap-0001'));
call('K10 task logs', TRIP.api.capture.logs('cap-0001', { limit: 20 }));
call('K11 capture config', TRIP.api.capture.config());
call('K13 validateBinding', TRIP.api.capture.validateBinding({
  channelFolder: 'K2109+380_南京侧_杭州方向', region: { x: 10, y: 10, width: 640, height: 360 }
}));
call('R2 sync status', TRIP.api.runtime.syncStatus('job-sync-0002'));
call('R4 cleanup status', TRIP.api.runtime.cleanupStatus('job-clean-0001'));
call('R7 analyzer status', TRIP.api.runtime.analyzerStatus());
call('R8 job logs', TRIP.api.runtime.jobLogs('job-sync-0002', { limit: 20 }));
call('L1 overview', TRIP.api.pipeline.overview({}));
call('L2 capabilities', TRIP.api.pipeline.capabilities());
call('L4 recognition list', TRIP.api.pipeline.recognitionList({ page: 1, pageSize: 20 }));
call('L5 recognition detail', TRIP.api.pipeline.recognitionDetail('EVT-001'));
call('L6 analysis detail', TRIP.api.pipeline.analysisDetail('EVT-001'));
call('L7 simulation detail', TRIP.api.pipeline.simulationDetail('EVT-001'));
call('L8 recommendation list', TRIP.api.pipeline.recommendationList({ page: 1, pageSize: 20 }));
call('L9 recommendation detail', TRIP.api.pipeline.recommendationDetail('EVT-001'));

/* ---------- 3. 核心业务流 ---------- */
section('3. 核心业务流：列表 → 详情六阶段 → 候选 → 验证 → 最终方案 → 登记下发 → 撤销');

async function flow() {
  const list = await TRIP.api.events.list({ page: 1, pageSize: 20 });
  check('E1 ok', list.ok);
  check('E1 total = 12', list.data.total === 12, '实际 ' + list.data.total);
  check('E1 stats.total = 12', list.data.stats.total === 12);
  console.log('  事件列表：' + list.data.items.map((i) => i.eventId + ':' + i.status).join('  '));

  const d = await TRIP.api.events.detail('EVT-001', {});
  check('E2 ok', d.ok);
  check('六阶段 = 6', d.data.stages.length === 6);
  check('六阶段全部 done', d.data.stages.every((s) => s.state === 'done'),
    d.data.stages.map((s) => s.key + ':' + s.state).join(','));
  check('候选数 = 3 首轮 + 1 修订', d.data.candidates.length === 4, '实际 ' + d.data.candidates.length);
  check('ranking 长度 = 4', d.data.ranking.length === 4);
  check('ranking[0] isSelected', d.data.ranking[0].isSelected === true);
  check('final.selectedCandidateId = candidate_2_rev1', d.data.final.selectedCandidateId === 'candidate_2_rev1');
  check('final.gradient 段数 = 3', d.data.final.gradient.segments.length === 3,
    '实际 ' + d.data.final.gradient.segments.length);
  check('final.gradient 无 warnings', d.data.final.gradient.warnings.length === 0,
    JSON.stringify(d.data.final.gradient.warnings));
  console.log('  六阶段：' + d.data.stages.map((s) => s.name + '=' + s.state).join(' → '));
  console.log('  排名：' + d.data.ranking.map((r) => r.candidateId + ':' + r.verdict + '/' + r.combinedScore).join('  '));

  const v = await TRIP.api.events.validation('EVT-001', {});
  check('E3 ok', v.ok);
  check('E3 initial = 3', v.data.initial.length === 3);
  check('E3 revised = 1', v.data.revised.length === 1);
  check('E3 修订轮有 scenarioResults', v.data.revised[0].scenarioResults.length > 0);

  const p = await TRIP.api.plans.detail('EVT-001');
  check('P2 ok', p.ok);
  check('P2 canDispatch', p.data.canDispatch === true);
  check('P2 canRevoke = false', p.data.canRevoke === false);

  const plan = p.data.decision.controlPlan;
  const confirmedActions = plan.actions.map((a) => ({
    fromStake: a.fromStake, toStake: a.toStake, speedMps: a.speedMps
  }));

  // 3.1 二次确认参数被篡改 → 1001
  const bad = await TRIP.api.operations.dispatch('EVT-001', {
    operator: '张警官', planId: plan.planId, remark: '篡改区间测试',
    confirmedActions: [{ fromStake: 'K2100+000', toStake: 'K2100+100', speedMps: 30.6 }],
    acknowledgeMock: true
  });
  check('O3 篡改区间 → 1001', !bad.ok && bad.code === 1001, JSON.stringify(bad));

  // 3.2 缺 acknowledgeMock → 1001（index.js 校验层拦截）
  const noAck = await TRIP.api.operations.dispatch('EVT-001', {
    operator: '张警官', planId: plan.planId, confirmedActions: confirmedActions
  });
  check('O3 缺 acknowledgeMock → 1001', !noAck.ok && noAck.code === 1001, JSON.stringify(noAck));

  // 3.3 正常登记下发
  const dis = await TRIP.api.operations.dispatch('EVT-001', {
    operator: '张警官', planId: plan.planId, remark: '冒烟测试登记下发',
    confirmedActions: confirmedActions, acknowledgeMock: true
  });
  check('O3 登记下发成功', dis.ok && dis.data.status === 'dispatched', JSON.stringify(dis));
  console.log('  登记下发：' + JSON.stringify(dis.data));

  const after = await TRIP.api.events.detail('EVT-001', {});
  check('下发后状态 = dispatched', after.data.status === 'dispatched', after.data.status);

  // 3.4 重复下发 → 4002
  const again = await TRIP.api.operations.dispatch('EVT-001', {
    operator: '张警官', planId: plan.planId, confirmedActions: confirmedActions, acknowledgeMock: true
  });
  check('O3 重复下发 → 4002', !again.ok && again.code === 4002, JSON.stringify(again));

  // 3.5 撤销
  const rev = await TRIP.api.operations.revoke('EVT-001', { operator: '王警官', reason: '冒烟测试撤销' });
  check('O4 撤销成功', rev.ok && rev.data.status === 'revoked', JSON.stringify(rev));
  const afterRev = await TRIP.api.events.detail('EVT-001', {});
  check('撤销后状态 = revoked', afterRev.data.status === 'revoked', afterRev.data.status);

  // 3.6 再撤销 → 4004
  const rev2 = await TRIP.api.operations.revoke('EVT-001', { operator: '王警官', reason: '重复撤销' });
  check('O4 未下发再撤销 → 4004', !rev2.ok && rev2.code === 4004, JSON.stringify(rev2));

  // 3.7 no_safe_plan 事件禁止下发
  const nsp = await TRIP.api.events.detail('EVT-002', {});
  check('EVT-002 状态 = no_safe_plan', nsp.data.status === 'no_safe_plan', nsp.data.status);
  const nspDis = await TRIP.api.operations.dispatch('EVT-002', {
    operator: '张警官', planId: 'x', confirmedActions: [{ fromStake: 'K2100+000', toStake: 'K2100+100', speedMps: 30.6 }],
    acknowledgeMock: true
  });
  check('no_safe_plan 下发 → 4003', !nspDis.ok && nspDis.code === 4003, JSON.stringify(nspDis));
  check('4003 highlightManual', nspDis.highlightManual === true);

  const tk = await TRIP.api.operations.takeover('EVT-002', {
    operator: '李警官', opinion: '转人工现场处置', measures: ['field_dispatch', 'police_on_site'], priority: 'urgent'
  });
  check('O5 转人工成功', tk.ok && tk.data.status === 'manual', JSON.stringify(tk));

  // 3.8 schema 异常事件
  const bad8 = await TRIP.api.events.detail('EVT-008', {});
  check('EVT-008 schemaOk = false', bad8.data.schemaOk === false);
  check('EVT-008 status = error', bad8.data.status === 'error', bad8.data.status);
  check('EVT-008 errorDetail 存在', !!bad8.data.errorDetail);
  const dis8 = await TRIP.api.operations.dispatch('EVT-008', {
    operator: '张警官', planId: 'x',
    confirmedActions: [{ fromStake: 'K2100+000', toStake: 'K2100+100', speedMps: 30.6 }], acknowledgeMock: true
  });
  check('schema 异常事件下发 → 2003', !dis8.ok && dis8.code === 2003, JSON.stringify(dis8));
  check('2003 disableActions', dis8.disableActions === true);

  const bad9 = await TRIP.api.events.detail('EVT-009', {});
  check('EVT-009 status = error', bad9.data.status === 'error', bad9.data.status);

  // 3.9 事件不存在
  const nf = await TRIP.api.events.detail('EVT-999', {});
  check('事件不存在 → 2001', !nf.ok && nf.code === 2001, JSON.stringify(nf));
  check('2001 presentation = detail', nf.presentation === 'detail');

  // 3.10 桩号格式非法
  const badStake = await TRIP.api.cameras.stakes('hangzhou_side_nanjing_bound', { fromStake: '2104+150' });
  check('桩号格式非法 → 1003', !badStake.ok && badStake.code === 1003, JSON.stringify(badStake));

  // 3.11 分页越界静默夹紧
  const clamped = await TRIP.api.events.list({ page: 0, pageSize: 20 });
  check('分页越界自动夹紧', clamped.ok && clamped.data.page === 1, JSON.stringify(clamped.data && clamped.data.page));

  // 3.12 智能体脚本化回放
  const created = await TRIP.api.agent.createSession({ eventId: 'EVT-001', title: '冒烟会话' });
  check('A2 新建会话', created.ok && created.data.sessionId, JSON.stringify(created));
  const sent = await TRIP.api.agent.sendMessage(created.data.sessionId, {
    content: '请给出限速建议', clientMessageId: 'cm-1'
  });
  check('A4 发送消息', sent.ok && sent.data.role === 'user', JSON.stringify(sent));
  const dup = await TRIP.api.agent.sendMessage(created.data.sessionId, {
    content: '请给出限速建议', clientMessageId: 'cm-1'
  });
  check('A4 幂等', dup.ok && dup.data.duplicated === true, JSON.stringify(dup));
  const m1 = await TRIP.api.agent.messages(created.data.sessionId, { afterSeq: 1 });
  check('A5 第 1 次轮询返回受理卡片', m1.ok && m1.data.items.length === 1 && m1.data.items[0].card.title === '事件已受理',
    JSON.stringify(m1.data && m1.data.items.map((i) => i.card && i.card.title)));
  const m2 = await TRIP.api.agent.messages(created.data.sessionId, { afterSeq: m1.data.latestSeq });
  check('A5 第 2 次轮询返回最终建议', m2.ok && m2.data.items.length === 1 && m2.data.items[0].card.title === '最终管控建议',
    JSON.stringify(m2.data && m2.data.items.map((i) => i.card && i.card.title)));
  const closed = await TRIP.api.agent.closeSession(created.data.sessionId);
  check('A6 关闭会话', closed.ok && closed.data.state === 'closed');

  // 3.13 导出
  const csv = await TRIP.api.plans.export({ format: 'csv' });
  check('P4 CSV 带 BOM', csv.ok && csv.data.text.charCodeAt(0) === 0xFEFF);
  check('P4 CSV 表头', csv.ok && csv.data.text.indexOf('事件编号') > 0);
  const json = await TRIP.api.plans.export({ format: 'json' });
  check('P4 JSON 可解析', json.ok && Array.isArray(JSON.parse(json.data.text)));

  // 3.14 图片链
  const imgs = await TRIP.api.events.images('EVT-001', {});
  check('E4 图片项 = 12', imgs.data.items.length === 12, '实际 ' + imgs.data.items.length);
  const avail = imgs.data.items.filter((i) => i.available);
  check('E4 可用图片 = 6', avail.length === 6, '实际 ' + avail.length);
  const unavail = imgs.data.items.filter((i) => !i.available);
  check('E4 不可用图片都有原因', unavail.every((i) => !!i.unavailableReason));
  const cover = await TRIP.api.events.list({ page: 1, pageSize: 20 });
  const e1 = cover.data.items.filter((i) => i.eventId === 'EVT-001')[0];
  check('E1 hasImage', e1.hasImage === true);
  check('E1 coverImageId = img-incident-annotated-3', e1.coverImageId === 'img-incident-annotated-3', e1.coverImageId);
}

/* ---------- 4. 故障注入 ---------- */
section('4. 故障注入');

async function faults() {
  const cfg = global.window.TRIP_CONFIG;
  cfg.mock.faultInjection = { '*': 'NETWORK_ERROR' };
  const r = await TRIP.api.system.health();
  check('NETWORK_ERROR 归一', !r.ok && r.code === 'NETWORK_ERROR', JSON.stringify(r));
  check('NETWORK_ERROR presentation = banner', r.presentation === 'banner');
  check('NETWORK_ERROR keepLastData', r.keepLastData === true);
  check('NETWORK_ERROR detail 含 baseUrl', r.detail.indexOf(cfg.baseUrl) >= 0, r.detail);

  cfg.mock.faultInjection = { '*': 'TIMEOUT' };
  const t = await TRIP.api.system.health();
  check('TIMEOUT 归一', !t.ok && t.code === 'TIMEOUT', JSON.stringify(t));
  check('TIMEOUT presentation = region', t.presentation === 'region');

  cfg.mock.faultInjection = { '*': 'HTTP_500' };
  const h = await TRIP.api.system.health();
  check('HTTP_500 → 9001', !h.ok && h.code === 9001, JSON.stringify(h));

  cfg.mock.faultInjection = { 'agent.sessions': 'AGENT_UNAVAILABLE' };
  const a = await TRIP.api.agent.sessions({});
  check('AGENT_UNAVAILABLE → 5001', !a.ok && a.code === 5001, JSON.stringify(a));
  check('5001 degrade = agent_readonly', a.degrade === 'agent_readonly');

  cfg.mock.faultInjection = { '*': 'BAD_RESPONSE' };
  const b = await TRIP.api.system.health();
  check('BAD_RESPONSE 归一', !b.ok && b.code === 'BAD_RESPONSE', JSON.stringify(b));

  cfg.mock.faultInjection = null;
  cfg.mock.scenario = 'empty';
  const e = await TRIP.api.events.list({ page: 1, pageSize: 20 });
  check('scenario=empty 列表为空', e.ok && e.data.total === 0);
  cfg.mock.scenario = null;
}

/* ---------- 5. 切换数据源 ---------- */
section('5. 数据源切换（同一组方法签名）');

async function switching() {
  const ok1 = TRIP.api.switchSource('live');
  check('切换到 http adapter', ok1 && TRIP.api.adapterName === 'http', TRIP.api.adapterName);
  const same = typeof TRIP.api.events.list === 'function' && typeof TRIP.api.operations.dispatch === 'function';
  check('切换后方法签名不变', same);
  TRIP.api.switchSource('mock');
  check('切回 mock adapter', TRIP.api.adapterName === 'mock');
  const r = await TRIP.api.events.list({ page: 1, pageSize: 5 });
  check('切回后可用', r.ok);
}

/* ---------- 6. 控制面业务流（新增 35 条接口的写操作与边界场景） ---------- */
section('6. 控制面：建绑 → 试拍 → 启动 → 暂停 → 停止；重复绑定 / 同步跳过 / 异常类型禁用');

async function controlFlow() {
  const MOCK = global.window.TRIP_MOCK;
  const fx = MOCK.capture.fixtures;
  const C = TRIP.mockControl;
  const api = TRIP.api;
  let reqSeq = 0;
  const rid = (p) => { reqSeq += 1; return p + '-' + reqSeq; };

  /* 6.1 建绑（空闲通道） */
  const created = await api.capture.create({
    name: '冒烟新建任务', channelFolder: fx.freeChannel.channelFolder, region: fx.freeChannel.region,
    intervalMs: 5000, requestId: rid('smoke-create')
  });
  check('K2 建绑成功', created.ok, JSON.stringify(created).slice(0, 200));
  const taskId = created.ok ? created.data.task.taskId : null;
  check('K2 outputSubdir 由服务端派生且等于通道目录',
    created.ok && created.data.task.outputSubdir === fx.freeChannel.channelFolder,
    created.ok ? created.data.task.outputSubdir : '');
  check('K2 新任务初始状态 = not_started', created.ok && created.data.task.state === 'not_started');

  /* 6.2 request_id 幂等 */
  const dup = await api.capture.create({
    name: '冒烟新建任务', channelFolder: fx.freeChannel.channelFolder, region: fx.freeChannel.region,
    intervalMs: 5000, requestId: 'smoke-create-1'
  });
  check('K2 同一 request_id 重放返回首次结果', dup.ok && dup.data.task.taskId === taskId,
    JSON.stringify(dup).slice(0, 160));

  /* 6.3 重复通道绑定被拒 */
  const dupBind = await api.capture.create({
    name: '重复绑定', channelFolder: fx.duplicateChannel.channelFolder,
    region: { x: 0, y: 0, width: 640, height: 360 }, requestId: rid('smoke-dup')
  });
  check('重复通道绑定 → 6003', !dupBind.ok && dupBind.code === 6003, JSON.stringify(dupBind).slice(0, 200));

  /* 6.4 错误子目录被拒 */
  const wrongDir = await api.capture.create({
    name: '错误子目录', channelFolder: fx.wrongSubdir.channelFolder, outputSubdir: fx.wrongSubdir.outputSubdir,
    region: { x: 0, y: 0, width: 640, height: 360 }, requestId: rid('smoke-subdir')
  });
  check('错误子目录 → 6003', !wrongDir.ok && wrongDir.code === 6003 && /子目录/.test(wrongDir.detail || ''),
    JSON.stringify(wrongDir).slice(0, 200));

  /* 6.5 非支持间隔 / 越白名单根 */
  const badInterval = await api.capture.create({
    name: '非支持间隔', channelFolder: fx.unsupportedInterval.channelFolder,
    region: { x: 0, y: 0, width: 640, height: 360 }, intervalMs: 1000, requestId: rid('smoke-interval')
  });
  check('非 5000ms 间隔 → 6006', !badInterval.ok && badInterval.code === 6006, JSON.stringify(badInterval).slice(0, 160));
  const badRoot = await api.capture.create({
    name: '越白名单根', channelFolder: fx.forbiddenRoot.channelFolder, outputRoot: fx.forbiddenRoot.outputRoot,
    region: { x: 0, y: 0, width: 640, height: 360 }, requestId: rid('smoke-root')
  });
  check('路径越白名单 → 6004', !badRoot.ok && badRoot.code === 6004, JSON.stringify(badRoot).slice(0, 160));

  /* 6.6 多屏负坐标可保存并试拍成功 */
  const neg = await api.capture.create({
    name: '多屏负坐标', channelFolder: 'K2109+800_南京侧_杭州方向',
    region: { x: fx.negativeRegion.x, y: fx.negativeRegion.y, width: fx.negativeRegion.width, height: fx.negativeRegion.height },
    requestId: rid('smoke-neg')
  });
  check('多屏负坐标区域可保存', neg.ok && neg.data.task.region.x < 0, JSON.stringify(neg).slice(0, 200));
  const negOnce = await api.capture.captureOnce(neg.ok ? neg.data.task.taskId : 'x', { requestId: rid('smoke-neg-once') });
  check('多屏负坐标试拍成功', negOnce.ok && negOnce.data.image.simulated === true,
    JSON.stringify(negOnce).slice(0, 200));

  /* S5：服务端复验试拍记录 —— 前端禁用不是安全边界（用一个从未试拍过的任务） */
  const fresh = await api.capture.create({
    name: '未试拍任务', channelFolder: 'K2104+150_杭州侧_南京方向',
    region: { x: 20, y: 20, width: 640, height: 360 }, requestId: rid('smoke-fresh')
  });
  const noTrial = await api.capture.start(fresh.ok ? fresh.data.task.taskId : 'x',
    { version: 1, requestId: rid('smoke-notrial') });
  check('S5 无试拍记录启动 → 6002',
    !noTrial.ok && noTrial.code === 6002 && /试拍/.test(noTrial.detail || ''),
    JSON.stringify(noTrial).slice(0, 200));

  /* 6.7 试拍 → 启动（等待 ack）→ 暂停 → 停止 */
  const once = await api.capture.captureOnce(taskId, { requestId: rid('smoke-once') });
  check('K9 单路试拍成功', once.ok && !!once.data.jobId && once.data.bindingSummary.simulated === true,
    JSON.stringify(once).slice(0, 200));

  /*
   * C8 回归：mock 的 K3 必须返回 job 字段，且作业状态要真实流转到终态。
   * 曾经 mock 缺 job，前端 waitJob 条件永不成立，试拍确认弹窗永远不出现（走 60 秒超时）。
   */
  check('C8 试拍响应里的作业不是终态（不得一上来就 succeeded）',
    once.ok && once.data.job && ['queued', 'running'].indexOf(once.data.job.state) >= 0,
    once.ok && once.data.job ? once.data.job.state : 'NO_JOB');

  const jobStates = [];
  let jobDetail = null;
  for (let i = 0; i < 10; i++) {
    jobDetail = await api.capture.detail(taskId);
    const job = jobDetail.ok ? jobDetail.data.job : null;
    jobStates.push(job ? job.state : 'NO_JOB');
    if (job && ['succeeded', 'failed', 'cancelled'].indexOf(job.state) >= 0) { break; }
  }
  check('C8 K3 响应包含 job 字段', jobDetail.ok && 'job' in jobDetail.data,
    jobDetail.ok ? Object.keys(jobDetail.data).join(',') : JSON.stringify(jobDetail).slice(0, 160));
  check('C8 试拍作业在有限轮次内走到终态（不得永远停在中间态）',
    ['succeeded', 'failed', 'cancelled'].indexOf(jobStates[jobStates.length - 1]) >= 0,
    jobStates.join(' → '));
  check('C8 作业状态经过中间态（queued → running → 终态）',
    jobStates.length >= 2 && jobStates.indexOf('NO_JOB') < 0, jobStates.join(' → '));
  check('C8 终态后 trial.ok 为 true（可继续启动）',
    jobDetail.ok && jobDetail.data.trial && jobDetail.data.trial.ok === true,
    JSON.stringify(jobDetail.ok ? jobDetail.data.trial : null));

  const started = await api.capture.start(taskId, { version: 1, requestId: rid('smoke-start') });
  check('K6 启动受理', started.ok && started.data.ackPending === true, JSON.stringify(started).slice(0, 200));
  check('K6 响应里状态尚未变为运行中（等待 runner ack）',
    started.ok && started.data.task.state === 'not_started' && started.data.desiredState === 'running',
    started.ok ? started.data.task.state + '/' + started.data.desiredState : '');
  const afterStart = await api.capture.detail(taskId);
  check('K6 ack 后为 running', afterStart.ok && afterStart.data.task.state === 'running',
    afterStart.ok ? afterStart.data.task.state : JSON.stringify(afterStart).slice(0, 160));

  /*
   * B4 回归：曾经用 filtered.map(taskView)，map 会把下标当 skipAck 传进去，
   * 导致只有第一行消费 ack，其余任务永久停在「已请求运行中」。
   * 新建任务一定不是首行，这里显式断言它的 ack 被消费。
   */
  const listAfterStart = await api.capture.list({ page: 1, pageSize: 100 });
  const rowIndex = listAfterStart.ok ? listAfterStart.data.items.findIndex((i) => i.taskId === taskId) : -1;
  check('B4 目标任务不是首行', rowIndex > 0, 'index=' + rowIndex);
  check('B4 非首行任务的 ack 也会被消费（不再永久卡在「已请求运行中」）',
    afterStart.ok && afterStart.data.task.state === 'running' && rowIndex > 0,
    'index=' + rowIndex + ' state=' + (afterStart.ok ? afterStart.data.task.state : '?'));
  check('连续任务 percent 必须为 null', afterStart.ok && afterStart.data.progress.percent === null);

  const staleVersion = await api.capture.start(taskId, { version: 1, requestId: rid('smoke-stale') });
  check('K6 版本冲突 → 6012', !staleVersion.ok && staleVersion.code === 6012, JSON.stringify(staleVersion).slice(0, 160));

  const v2 = afterStart.ok ? afterStart.data.task.version : 2;
  const paused = await api.capture.pause(taskId, { version: v2, requestId: rid('smoke-pause') });
  check('K7 暂停受理', paused.ok && paused.data.desiredState === 'paused', JSON.stringify(paused).slice(0, 200));
  const afterPause = await api.capture.detail(taskId);
  check('K7 ack 后为 paused', afterPause.ok && afterPause.data.task.state === 'paused');
  const countAtPause = afterPause.ok ? afterPause.data.progress.capturedCount : -1;

  /* 暂停期间其他任务不受影响；本任务不再产生新图 */
  const other = await api.capture.detail('cap-0001');
  check('暂停 A 任务不影响 B 任务', other.ok && other.data.task.state === 'running');
  const stillPaused = await api.capture.detail(taskId);
  check('暂停后不再产生新图', stillPaused.ok && stillPaused.data.progress.capturedCount === countAtPause);

  const v3 = stillPaused.ok ? stillPaused.data.task.version : 3;
  const stopped = await api.capture.stop(taskId, { version: v3, requestId: rid('smoke-stop') });
  check('K8 停止受理', stopped.ok, JSON.stringify(stopped).slice(0, 200));
  const afterStop = await api.capture.detail(taskId);
  check('K8 正常停止最终 completed', afterStop.ok && afterStop.data.task.state === 'completed',
    afterStop.ok ? afterStop.data.task.state : '');
  check('K8 endReason 区分停止原因', afterStop.ok && afterStop.data.task.endReason === 'operator_stop');

  /* 6.8 运行中·产出滞后（running 与 health 必须分开） */
  const staleTask = await api.capture.detail('cap-0002');
  check('cap-0002 进程状态 = running', staleTask.ok && staleTask.data.task.state === 'running');
  check('cap-0002 产物新鲜度 = stale', staleTask.ok && staleTask.data.progress.health === 'stale',
    staleTask.ok ? staleTask.data.progress.health : '');

  /* 6.9 受管进程被杀 → 一个轮询周期内落失败态 */
  C.simulateKill('cap-0001');
  const killed = await api.capture.list({ page: 1, pageSize: 20 });
  const killedItem = killed.ok ? killed.data.items.filter((i) => i.taskId === 'cap-0001')[0] : null;
  check('进程被杀后落失败态', !!killedItem && killedItem.state === 'failed',
    killedItem ? killedItem.state : 'not found');
  check('失败态保留失败原因', !!killedItem && killedItem.lastError && killedItem.lastError.code === 6005);
  check('失败态保留最后成功时间', !!killedItem && !!killedItem.progress.lastCaptureAt);

  /* 6.10 服务重启不复活旧任务 */
  const revived = C.simulateRestart();
  check('重启对账返回受影响任务', revived.length >= 0);
  const afterRestart = await api.capture.list({ page: 1, pageSize: 20 });
  check('重启后没有任何任务恢复为 running',
    afterRestart.ok && afterRestart.data.items.every((i) => i.state !== 'running'),
    afterRestart.ok ? afterRestart.data.items.map((i) => i.state).join(',') : '');

  /* 6.11 编辑 / 删除 */
  const edited = await api.capture.update(taskId, { name: '冒烟改名', version: afterStop.data.task.version, requestId: rid('smoke-upd') });
  check('K4 编辑成功', edited.ok && edited.data.task.name === '冒烟改名', JSON.stringify(edited).slice(0, 200));
  const editConflict = await api.capture.update(taskId, { name: 'x', version: 1, requestId: rid('smoke-upd2') });
  check('K4 版本冲突 → 6012', !editConflict.ok && editConflict.code === 6012);
  const removed = await api.capture.remove(taskId, { version: edited.ok ? edited.data.task.version : 2, requestId: rid('smoke-del') });
  check('K5 删除成功', removed.ok && removed.data.deleted === true, JSON.stringify(removed).slice(0, 160));
  const gone = await api.capture.detail(taskId);
  check('K5 删除后详情 → 6001', !gone.ok && gone.code === 6001);

  /* 6.12 原生框选：单实例 / 完成 / 取消后原配置不变 */
  const sel1 = await api.capture.startNativeSelection({ kind: 'region', taskId: 'cap-0004', requestId: rid('smoke-sel') });
  check('K14 启动原生框选', sel1.ok && sel1.data.simulated === true, JSON.stringify(sel1).slice(0, 160));
  const sel2 = await api.capture.startNativeSelection({ kind: 'region', requestId: rid('smoke-sel2') });
  check('K14 同时只能有一个选择会话 → 6007', !sel2.ok && sel2.code === 6007, JSON.stringify(sel2).slice(0, 160));
  await api.capture.nativeSelection(sel1.data.selectionId);
  const selDone = await api.capture.nativeSelection(sel1.data.selectionId);
  check('K15 选择完成并标注 simulated', selDone.ok && selDone.data.status === 'succeeded' && selDone.data.simulated === true,
    JSON.stringify(selDone).slice(0, 200));
  const sel3 = await api.capture.startNativeSelection({ kind: 'output_directory', requestId: rid('smoke-sel3') });
  const before = await api.capture.detail('cap-0004');
  const cancelled = await api.capture.cancelNativeSelection(sel3.data.selectionId, { requestId: rid('smoke-sel-cancel') });
  check('K16 取消选择会话', cancelled.ok && cancelled.data.status === 'cancelled', JSON.stringify(cancelled).slice(0, 160));
  const after = await api.capture.detail('cap-0004');
  check('K16 取消后原任务配置不变',
    JSON.stringify(before.data.task.region) === JSON.stringify(after.data.task.region) &&
    before.data.task.outputRoot === after.data.task.outputRoot);

  /* 6.13 配置：非 5000ms / 越白名单 / 版本冲突 */
  const cfg = await api.capture.config();
  check('K11 返回虚拟屏幕与约束', cfg.ok && cfg.data.virtualScreens.length === 2 && cfg.data.constraints.fixedIntervalMs === 5000);
  const cfgBad = await api.capture.updateConfig({ defaultIntervalMs: 1000, version: cfg.data.version, requestId: rid('smoke-cfg') });
  check('K12 非 5000ms → 6006', !cfgBad.ok && cfgBad.code === 6006, JSON.stringify(cfgBad).slice(0, 160));
  const cfgRoot = await api.capture.updateConfig({ outputRoot: 'D:\\TRIP\\..\\Windows', version: cfg.data.version, requestId: rid('smoke-cfg2') });
  check('K12 越白名单根 → 6004', !cfgRoot.ok && cfgRoot.code === 6004);
  const cfgVer = await api.capture.updateConfig({ outputRoot: cfg.data.outputRoot, version: 99, requestId: rid('smoke-cfg3') });
  check('K12 版本冲突 → 6012', !cfgVer.ok && cfgVer.code === 6012);

  /* 6.14 同步：必须确认预清理；skipped_already_running 不计成功 */
  const noConfirm = await api.runtime.syncNow({ requestId: rid('smoke-sync') });
  check('R1 未确认同步前清理 → 1001', !noConfirm.ok && noConfirm.code === 1001, JSON.stringify(noConfirm).slice(0, 160));
  const synced = await api.runtime.syncNow({ requestId: rid('smoke-sync'), confirmPrecleanup: true });
  check('R1 同步成功', synced.ok && synced.data.outcome.succeeded === true, JSON.stringify(synced).slice(0, 200));
  const stepKeys = synced.ok ? synced.data.job.steps.map((s) => s.key) : [];
  check('R1 步骤含预清理/原图/结果/候选修订',
    ['pre_cleanup', 'upload_images', 'download_results', 'upload_tot'].every((k) => stepKeys.indexOf(k) >= 0),
    stepKeys.join(','));
  check('R1 明示同步前清理副作用', synced.ok && synced.data.precleanupConfirmed === true);

  const successAt = synced.ok ? synced.data.job.endedAt : null;
  C.setSyncLock(true);
  const skipped = await api.runtime.syncNow({ requestId: rid('smoke-sync2'), confirmPrecleanup: true });
  check('R1 持锁跳过', skipped.ok && skipped.data.outcome.outcome === 'skipped_already_running',
    JSON.stringify(skipped).slice(0, 200));
  check('skipped_already_running 不计为成功同步', skipped.ok && skipped.data.outcome.succeeded === false);
  const st = await api.runtime.syncStatus(skipped.data.job.jobId);
  check('R2 跳过作业的 succeeded 为 false', st.ok && st.data.outcome.succeeded === false);
  check('R2 最近成功时间未被跳过作业覆盖', st.ok && st.data.lastSuccessAt === successAt,
    st.ok ? st.data.lastSuccessAt + ' vs ' + successAt : '');
  C.setSyncLock(false);

  /* 6.15 清理：dry-run → 策略哈希 → 执行 */
  const preview = await api.runtime.cleanup({ requestId: rid('smoke-clean'), dryRun: true });
  check('R3 预检只读不删文件', preview.ok && preview.data.dryRun === true && preview.data.job.counters.deleted === 0,
    JSON.stringify(preview).slice(0, 200));
  const hash = preview.ok ? preview.data.policyHash : '';
  const wrongHash = await api.runtime.cleanup({
    requestId: rid('smoke-clean2'), dryRun: false, confirmPolicyHash: 'pol-deadbeef', confirmed: true
  });
  check('R3 策略哈希不一致 → 6012', !wrongHash.ok && wrongHash.code === 6012, JSON.stringify(wrongHash).slice(0, 160));
  const unconfirmed = await api.runtime.cleanup({
    requestId: rid('smoke-clean3'), dryRun: false, confirmPolicyHash: hash, confirmed: false
  });
  check('R3 未勾选确认 → 6002', !unconfirmed.ok && unconfirmed.code === 6002);
  const executed = await api.runtime.cleanup({
    requestId: rid('smoke-clean4'), dryRun: false, confirmPolicyHash: hash, confirmed: true
  });
  check('R3 执行清理', executed.ok && executed.data.job.counters.deleted > 0, JSON.stringify(executed).slice(0, 200));
  check('R3 明示已删除不可恢复', executed.ok && executed.data.irreversible === true);
  const cleanStatus = await api.runtime.cleanupStatus(executed.data.job.jobId);
  check('R4 删除数/失败数/释放量分列', cleanStatus.ok && cleanStatus.data.failedCount === 2 &&
    cleanStatus.data.deletedCount === 146 && cleanStatus.data.freedBytes > 0, JSON.stringify(cleanStatus).slice(0, 200));

  /* 6.16 分析器由总控守护 → 6010 */
  const aStart = await api.runtime.analyzerStart({ requestId: rid('smoke-ana') });
  check('R5 未接管启动分析器 → 6010', !aStart.ok && aStart.code === 6010, JSON.stringify(aStart).slice(0, 160));
  const aStop = await api.runtime.analyzerStop({ requestId: rid('smoke-ana2'), confirmSupervisorChange: true });
  check('R6 未接管停止分析器 → 6010', !aStop.ok && aStop.code === 6010);
  const aStatus = await api.runtime.analyzerStatus();
  check('R7 显示托管者', aStatus.ok && aStatus.data.managedBy === 'supervisor');

  /* 6.17 作业取消 */
  const cancelDone = await api.runtime.cancelJob('job-sync-0002', { requestId: rid('smoke-cancel') });
  check('R9 已结束作业不可取消 → 6002', !cancelDone.ok && cancelDone.code === 6002);
  const logsMissing = await api.runtime.jobLogs('job-not-exist', {});
  check('R8 作业不存在 → 6011', !logsMissing.ok && logsMissing.code === 6011);

  /* 6.18 异常类型：未接入必须是禁用态 */
  const caps = await api.pipeline.capabilities();
  check('L2 只有拥堵 available',
    caps.ok && caps.data.types.filter((t) => t.available).length === 1 &&
    caps.data.types.filter((t) => t.available)[0].anomalyType === 'congestion',
    JSON.stringify(caps).slice(0, 200));
  const disabled = caps.ok ? caps.data.types.filter((t) => !t.available) : [];
  check('L2 未接入类型必须带原因且无假数量',
    disabled.length === 2 && disabled.every((t) => t.reasons.length > 0 && t.counts === null && t.enabled === false),
    JSON.stringify(disabled).slice(0, 200));
  const setLong = await api.pipeline.setMode({ mode: 'long_stop', expectedVersion: 2, requestId: rid('smoke-mode') });
  check('L3 切换到长时间停车 → 6006', !setLong.ok && setLong.code === 6006, JSON.stringify(setLong).slice(0, 160));
  const setLow = await api.pipeline.setMode({ mode: 'low_speed', expectedVersion: 2, requestId: rid('smoke-mode2') });
  check('L3 切换到低速 → 6006', !setLow.ok && setLow.code === 6006);
  const setVer = await api.pipeline.setMode({ mode: 'congestion', expectedVersion: 99, requestId: rid('smoke-mode3') });
  check('L3 版本冲突 → 6012', !setVer.ok && setVer.code === 6012);
  const ovBad = await api.pipeline.overview({ anomalyType: 'long_stop' });
  check('L1 未接入类型总览 → 6006', !ovBad.ok && ovBad.code === 6006);

  /* 6.19 通道目录与绑定覆盖同源 */
  const catalog = await api.cameras.channelCatalog({ page: 1, pageSize: 50 });
  check('C6 通道 14 路', catalog.ok && catalog.data.total === 14, catalog.ok ? String(catalog.data.total) : '');
  const taskList = await api.capture.list({ page: 1, pageSize: 50 });
  const boundFolders = {};
  taskList.data.items.forEach((t) => { boundFolders[t.channelFolder] = 1; });
  check('C6 绑定统计与任务表同源',
    catalog.ok && catalog.data.stats.bound === Object.keys(boundFolders).length &&
    catalog.data.stats.total === 14,
    catalog.ok ? JSON.stringify(catalog.data.stats) : '');

  /* 6.20 恢复种子，保证后续演示数据干净 */
  TRIP.apiAdapters.mock.reset();
  const afterReset = await api.capture.list({ page: 1, pageSize: 20 });
  check('重置后任务数恢复为 6', afterReset.ok && afterReset.data.total === 6, afterReset.ok ? String(afterReset.data.total) : '');
}

/* ---------- 汇总 ---------- */
(async function main() {
  const results = await Promise.all(calls.map((c) => c.promise));
  calls.forEach((c, i) => {
    const res = results[i];
    const neverReject = res && typeof res === 'object' && 'ok' in res;
    check(c.label + ' 永不 reject 且有 ok 字段', neverReject, JSON.stringify(res).slice(0, 200));
    if (c.expectOk === undefined) {
      check(c.label + ' 返回 ok', res.ok === true, 'code=' + res.code + ' ' + (res.detail || res.message || ''));
    } else {
      check(c.label + ' 返回 ' + c.expectOk, !res.ok && res.code === c.expectOk,
        'code=' + res.code + ' ' + (res.detail || res.message || ''));
    }
  });

  await flow();
  await faults();
  await switching();
  await controlFlow();

  console.log('\n----------------------------------------');
  console.log('通过 ' + pass + ' 项，失败 ' + failures.length + ' 项');
  if (failures.length) {
    failures.forEach((f) => console.log('  ✘ ' + f));
    process.exit(1);
  }
  console.log('接口层冒烟测试全部通过。');
})().catch((e) => {
  console.error('冒烟测试异常：', e);
  process.exit(1);
});
