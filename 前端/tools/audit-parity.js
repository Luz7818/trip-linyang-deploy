#!/usr/bin/env node
/*
 * C8-b：mock / live 响应字段对等排查（运行时比对，不属于交付基线）。
 *
 *   node tools/audit-parity.js
 *
 * 做法：同一组入参分别打 mock 适配器与真实控制面，比对 data 的顶层字段集合
 * （live 经 httpAdapter 的 camelizeKeys 归一后再比），并标出「前端读取但缺失」的字段。
 * 不触发真实同步与真实清理：同步/清理只调用拒绝路径或 dry-run。
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const PORT = Number(process.env.TRIP_AUDIT_PORT || 8795);
const BASE = `http://127.0.0.1:${PORT}`;

/* ---------- mock 侧加载 ---------- */
const store = {};
global.window = {
  location: { protocol: 'file:', search: '' },
  localStorage: {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; }
  },
  fetch: undefined, console: console
};
global.document = { activeElement: null };

const SCRIPTS = [
  'js/config.js', 'js/core/namespace.js', 'js/core/format.js', 'js/core/errors.js',
  'js/core/schema.js', 'js/core/http.js', 'js/core/dom.js', 'js/core/store.js',
  'js/api/derive.js',
  'js/api/modules/system.js', 'js/api/modules/events.js', 'js/api/modules/cameras.js',
  'js/api/modules/traffic.js', 'js/api/modules/tot.js', 'js/api/modules/plans.js',
  'js/api/modules/agent.js', 'js/api/modules/operations.js',
  'js/api/modules/capture.js', 'js/api/modules/runtime.js', 'js/api/modules/pipeline.js',
  'js/api/mock/mockStore.js', 'js/api/mock/controlStore.js',
  'js/api/adapters/mockAdapter.js', 'js/api/adapters/httpAdapter.js', 'js/api/index.js',
  'mock/meta.js', 'mock/system.js', 'mock/cameras.js', 'mock/corridors.js', 'mock/traffic.js',
  'mock/tot.js', 'mock/operations.js', 'mock/agent.js', 'mock/plans.js',
  'mock/capture.js', 'mock/runtime.js', 'mock/pipeline.js', 'mock/events/index.js'
];
SCRIPTS.forEach((f) => eval(fs.readFileSync(path.join(WEB, f), 'utf8')));
const TRIP = global.window.TRIP;
TRIP.mockStore.eventOrder().forEach((id) => {
  eval(fs.readFileSync(path.join(WEB, 'mock/events/' + id + '.js'), 'utf8'));
});

/* ---------- live 侧 ---------- */
function request(method, urlPath, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1', port: PORT, path: urlPath, method,
      headers: Object.assign({ Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
        data ? { 'Content-Length': data.length } : {}, headers || {})
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (data) { req.write(data); }
    req.end();
  });
}

function camelizeKeys(value) {
  if (Array.isArray(value)) { return value.map(camelizeKeys); }
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach((k) => {
      out[k.replace(/_([a-z0-9])/g, (_m, c) => c.toUpperCase())] = camelizeKeys(value[k]);
    });
    return out;
  }
  return value;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function pythonCmd() {
  const cands = [process.env.PYTHON, 'python', 'py'];
  for (const c of cands) { if (c) { return c; } }
  return 'python';
}

/* ---------- 用例：id / mock 调用 / live 调用 ---------- */
const CASES = [
  ['C6', () => TRIP.api.cameras.channelCatalog({ page: 1, pageSize: 50 }), () => request('GET', '/api/camera-channels?page=1&pageSize=50')],
  ['K1', () => TRIP.api.capture.list({ page: 1, pageSize: 20 }), () => request('GET', '/api/capture/tasks?page=1&pageSize=20')],
  ['K2', () => TRIP.api.capture.create({ name: 'audit', channelFolder: 'K2107+620_杭州侧_南京方向', region: { x: 10, y: 10, width: 640, height: 360 }, intervalMs: 5000, requestId: 'audit-k2' }),
    () => request('POST', '/api/capture/tasks', { name: 'audit', channelFolder: 'K2107+620_杭州侧_南京方向', region: { x: 10, y: 10, width: 640, height: 360 }, outputRoot: process.env.AUDIT_OUT, intervalMs: 5000, requestId: 'audit-k2-live' })],
  ['K3', () => TRIP.api.capture.detail('cap-0001'), () => request('GET', '/api/capture/tasks/' + process.env.AUDIT_TASK)],
  ['K10', () => TRIP.api.capture.logs('cap-0001', { limit: 20 }), () => request('GET', '/api/capture/tasks/' + process.env.AUDIT_TASK + '/logs?limit=20')],
  ['K11', () => TRIP.api.capture.config(), () => request('GET', '/api/capture/config')],
  ['K13', () => TRIP.api.capture.validateBinding({ channelFolder: 'K2109+800_南京侧_杭州方向', region: { x: 10, y: 10, width: 640, height: 360 } }),
    () => request('POST', '/api/capture/bindings/validate', { channelFolder: 'K2109+800_南京侧_杭州方向', region: { x: 10, y: 10, width: 640, height: 360 }, outputRoot: process.env.AUDIT_OUT, intervalMs: 5000, requestId: 'audit-k13' })],
  ['R7', () => TRIP.api.runtime.analyzerStatus(), () => request('GET', '/api/runtime/analyzer/status')],
  ['R1', () => TRIP.api.runtime.syncNow({ requestId: 'audit-r1' }), () => request('POST', '/api/runtime/sync/runs', { requestId: 'audit-r1-live' })],
  ['R3', () => TRIP.api.runtime.cleanup({ requestId: 'audit-r3', dryRun: true }), () => request('POST', '/api/runtime/cleanup/runs', { requestId: 'audit-r3-live', dryRun: true })],
  ['R5', () => TRIP.api.runtime.analyzerStart({ requestId: 'audit-r5' }), () => request('POST', '/api/runtime/analyzer/start', { requestId: 'audit-r5-live' })],
  ['R6', () => TRIP.api.runtime.analyzerStop({ requestId: 'audit-r6' }), () => request('POST', '/api/runtime/analyzer/stop', { requestId: 'audit-r6-live' })],
  ['R8', () => TRIP.api.runtime.jobLogs('job-not-exist', { limit: 20 }), () => request('GET', '/api/runtime/jobs/job-not-exist/logs?limit=20')],
  ['L1', () => TRIP.api.pipeline.overview({}), () => request('GET', '/api/pipeline/overview')],
  ['L2', () => TRIP.api.pipeline.capabilities(), () => request('GET', '/api/pipeline/capabilities')],
  ['L3', () => TRIP.api.pipeline.setMode({ mode: 'congestion', expectedVersion: 1, requestId: 'audit-l3' }),
    () => request('PUT', '/api/pipeline/mode', { mode: 'congestion', expectedVersion: 1, requestId: 'audit-l3-live' })],
  ['L4', () => TRIP.api.pipeline.recognitionList({ page: 1, pageSize: 20 }), () => request('GET', '/api/recognition/results?page=1&pageSize=20')],
  ['L5', () => TRIP.api.pipeline.recognitionDetail('EVT-001'), () => request('GET', '/api/recognition/results/' + process.env.AUDIT_EVENT)],
  ['L6', () => TRIP.api.pipeline.analysisDetail('EVT-001'), () => request('GET', '/api/llm-analyses/' + process.env.AUDIT_EVENT)],
  ['L7', () => TRIP.api.pipeline.simulationDetail('EVT-001'), () => request('GET', '/api/simulation-tot/results/' + process.env.AUDIT_EVENT)],
  ['L8', () => TRIP.api.pipeline.recommendationList({ page: 1, pageSize: 20 }), () => request('GET', '/api/recommendations?page=1&pageSize=20')],
  ['L9', () => TRIP.api.pipeline.recommendationDetail('EVT-001'), () => request('GET', '/api/recommendations/' + process.env.AUDIT_EVENT)]
];

(async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trip-audit-'));
  const runtimeDir = path.join(tmp, 'runtime');
  const dataRoot = path.join(tmp, 'data');
  const outRoot = path.join(tmp, 'out');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(outRoot, { recursive: true });
  process.env.AUDIT_OUT = outRoot;

  /* 最小夹具（仅用于让 L1/L4~L9 有数据可读） */
  const folder = path.join(dataRoot, 'K2105+628_杭州侧_南京方向');
  fs.mkdirSync(folder, { recursive: true });
  const frames = [];
  for (let i = 0; i < 12; i++) { frames.push({ captured_at_epoch: 1793960000 + i * 5, vehicle_count: 12 }); }
  fs.writeFileSync(path.join(folder, 'group_abc123def4567890_交通状态.json'), JSON.stringify({
    schema_version: 'traffic-observation-group-v1', case_id: 'group_abc123def4567890',
    generated_at: '2026-12-07 20:14:40', camera: { camera_id: 'G25-K2105+628-NJ', stake: 'K2105+628', travel_direction: '南京方向' },
    flow_prediction: { status: 'unknown', reason: '未标定' },
    spatial_observations: [{ role: 'incident', frame_metrics: frames, source_images: [] }]
  }), 'utf8');
  fs.writeFileSync(path.join(folder, 'group_abc123def4567890_拥堵分析.json'), JSON.stringify({
    schema_version: 'congestion-analysis-v1', generated_at: '2026-12-07 20:14:50',
    scene_assessment: { has_incident: true, incident_type: 'congestion', congestion_level: 'medium', severity: 'medium', evidence: '夹具' }
  }), 'utf8');
  fs.writeFileSync(path.join(folder, 'group_abc123def4567890_ToT最终.json'), JSON.stringify({
    schema_version: 'tot-final-v1', generated_at: '2026-12-07 20:15:00', status: 'selected',
    selected_candidate_id: 'candidate_1',
    selected_decision: { schema_version: 'stake-control-v1', control_plan: { plan_id: 'tot_candidate_1', control_interval_s: 180, actions: [] } },
    ranking: [{ candidate_id: 'candidate_1', verdict: 'pass', simulation_score: 0.6, combined_score: 0.62 }]
  }), 'utf8');
  process.env.AUDIT_EVENT = Buffer.from('K2105+628_杭州侧_南京方向/group_abc123def4567890_ToT最终.json', 'utf8')
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const srv = spawn(pythonCmd(), [
    path.join(ROOT, 'server', 'api_server.py'), '--control-plane', '--port', String(PORT),
    '--runtime-dir', runtimeDir, '--data-root', dataRoot, '--approved-root', outRoot
  ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  srv.stdout.on('data', (d) => { log += d.toString(); });
  srv.stderr.on('data', (d) => { log += d.toString(); });

  try {
    for (let i = 0; i < 60; i++) {
      try {
        const r = await request('GET', '/health');
        if (r.status === 200) { break; }
      } catch (e) { /* 未起来 */ }
      await sleep(250);
    }
    /* 先在 live 建一个任务，供 K3/K10 使用 */
    const created = await request('POST', '/api/capture/tasks', {
      name: 'audit', channelFolder: 'K2109+380_南京侧_杭州方向',
      region: { x: 10, y: 10, width: 640, height: 360 }, outputRoot: outRoot,
      intervalMs: 5000, requestId: 'audit-create'
    });
    process.env.AUDIT_TASK = created.json && created.json.data ? created.json.data.task.task_id : 'cap-not-exist';

    const problems = [];
    for (const [id, mockCall, liveCall] of CASES) {
      let mRes = null;
      let lRes = null;
      try { mRes = await mockCall(); } catch (e) { mRes = { ok: false, code: 'THROW', detail: String(e) }; }
      try { lRes = await liveCall(); } catch (e) { lRes = { json: null, text: String(e) }; }

      const mKeys = mRes && mRes.ok && mRes.data ? Object.keys(mRes.data).sort() : null;
      const lData = lRes && lRes.json && lRes.json.code === 0 ? camelizeKeys(lRes.json.data) : null;
      const lKeys = lData ? Object.keys(lData).sort() : null;

      if (mKeys === null || lKeys === null) {
        const mc = mRes ? mRes.code : 'n/a';
        const lc = lRes && lRes.json ? lRes.json.code : (lRes ? lRes.status : 'n/a');
        if (String(mc) !== String(lc)) {
          problems.push(`${id}  结果码不一致：mock=${mc} live=${lc}`);
        } else {
          console.log(`  · ${id} 两侧均为错误码 ${mc}（跳过字段比对）`);
        }
        continue;
      }
      const missing = lKeys.filter((k) => mKeys.indexOf(k) < 0);
      const extra = mKeys.filter((k) => lKeys.indexOf(k) < 0);
      if (missing.length) { problems.push(`${id}  mock 缺字段：${missing.join(', ')}   (mock=${mKeys.join(',')})`); }
      if (extra.length) { problems.push(`${id}  mock 多字段：${extra.join(', ')}   (live=${lKeys.join(',')})`); }
      if (!missing.length && !extra.length) { console.log(`  ✔ ${id} 字段一致（${lKeys.length} 个）`); }
    }

    console.log('\n=== 不对等清单 ===');
    if (!problems.length) { console.log('（无）'); }
    problems.forEach((p) => console.log('  ✘ ' + p));
    process.exitCode = problems.length ? 1 : 0;
  } catch (e) {
    console.error('排查中断：', e, log.slice(-400));
    process.exitCode = 2;
  } finally {
    srv.kill();
    await sleep(300);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
  }
})();
