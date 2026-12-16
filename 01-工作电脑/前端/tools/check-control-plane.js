/*
 * 控制面自检（零依赖：Node 内置能力 + 本机 Python）。
 *
 *   node tools/check-control-plane.js            # 只读自检（不触发任何真实截图/同步/清理执行）
 *   node tools/check-control-plane.js --screen   # 额外实测一次真实截图（需要交互桌面）
 *
 * 验证目标：
 *   1. 控制面服务可启动，/health 与静态服务正常；
 *   2. 35 条新增接口的契约形状正确（统一响应包 / snake_case / 错误码），且永不出现 9001；
 *   3. 未启用控制面时行为不变（/api/* 仍返回 9003，verify-live.js 不回归）；
 *   4. 部署包（01/02）任何文件未被修改（内容哈希前后对比）；
 *   5. 新增 .bat 为 CRLF + GBK；
 *   6. 服务端只使用 Python 标准库。
 */
'use strict';

const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEPLOY = path.resolve(ROOT, '..');
const WITH_SCREEN = process.argv.indexOf('--screen') >= 0;
const WITH_KILL = process.argv.indexOf('--kill') >= 0;
const PORT = Number(process.env.TRIP_CP_PORT || 8793);
const PORT_STATIC = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const BASE_STATIC = `http://127.0.0.1:${PORT_STATIC}`;

/* B3 单元脚本：只调用纯判定路径，不启动任何真实同步/清理 */
const UNIT_SYNC = `
import sys, tempfile
from pathlib import Path
root = Path(sys.argv[1])
sys.path.insert(0, str(root / 'server'))
from control.jobs import JobStore, JobRunner, MutexGroups
from control.runtime_service import RuntimeService
from control.core import AuditLog

tmp = Path(tempfile.mkdtemp())
store = JobStore(tmp / 'state')
groups = MutexGroups()
svc = RuntimeService(tmp, root, tmp, store, JobRunner(store, groups), groups,
                     AuditLog(tmp / 'audit.jsonl'))

job = store.create('sync', [{'key': 'pre_cleanup', 'detail': 'x'}], {})
svc._finish_sync(job['job_id'], ['Local screenshot source: D:/x (3 image files)'], 1)
j = store.get(job['job_id'])
assert j['outcome'] == 'failed', j
assert j['state'] == 'failed', j
assert j['exit_code'] == 1, j
assert j['last_error'] and j['last_error']['code'] == 6005, j
assert svc._last_success_at is None, svc._last_success_at
assert svc._sync_outcome(j)['succeeded'] is False

job2 = store.create('sync', [{'key': 'pre_cleanup', 'detail': 'x'}], {})
svc._finish_sync(job2['job_id'], ['Another TRIP sync is running; this invocation exits.'], 0)
j2 = store.get(job2['job_id'])
assert j2['outcome'] == 'skipped_already_running', j2
assert svc._sync_outcome(j2)['succeeded'] is False
assert svc._last_success_at is None

job3 = store.create('sync', [{'key': 'pre_cleanup', 'detail': 'x'}], {})
svc._finish_sync(job3['job_id'], ['ok'], 0)
j3 = store.get(job3['job_id'])
assert j3['outcome'] == 'succeeded', j3
assert svc._sync_outcome(j3)['succeeded'] is True
assert svc._last_success_at is not None

# ---- B2：health 阈值单位（秒 vs 毫秒） ----
from datetime import datetime, timedelta
from control.capture_service import CaptureService

class StubAdapter:
    def __init__(self, age_s):
        self.age_s = age_s
    def runner_state(self, task_id):
        return {'last_capture_at': (datetime.now() - timedelta(seconds=self.age_s)).strftime('%Y-%m-%d %H:%M:%S')}

svc2 = CaptureService.__new__(CaptureService)
task = {'task_id': 't1', 'state': 'running', 'interval_ms': 5000}

svc2.adapter = StubAdapter(40)          # 40 秒无新图 > 15 秒阈值
h_stale = CaptureService._health(svc2, task)
assert h_stale['health'] == 'stale', h_stale
assert h_stale['threshold_ms'] == 15000, h_stale

svc2.adapter = StubAdapter(5)           # 5 秒 < 15 秒阈值
h_ok = CaptureService._health(svc2, task)
assert h_ok['health'] == 'normal', h_ok

print('UNIT_OK')
`;

/*
 * S2：取消作业假成功的结构性回归。
 * 用 stub 脚本起一个真实长时作业（PowerShell 再拉起一个子进程），
 * 调取消后必须**复查整棵进程树确实消失**；终止失败/未跟踪到进程时作业不得被标为已取消。
 * 全程不触碰真实同步与真实清理。
 */
const UNIT_CANCEL = `
import sys, tempfile, time, json
from pathlib import Path
root = Path(sys.argv[1])
sys.path.insert(0, str(root / 'server'))
from control import procs
from control.jobs import JobStore, JobRunner, MutexGroups, run_script
from control.core import AuditLog, ApiError, Ctx
from control.runtime_service import RuntimeService

EOL = chr(13) + chr(10)
tmp = Path(tempfile.mkdtemp())
# stub：拉起一个子进程后长睡，用于验证「杀进程树」
stub = tmp / 'stub_long.py'
stub.write_text(
    "import subprocess, sys, time" + EOL +
    "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)'])" + EOL +
    "time.sleep(120)" + EOL, encoding='utf-8')

store = JobStore(tmp / 'state')
groups = MutexGroups()
runner = JobRunner(store, groups)
svc = RuntimeService(tmp, root, tmp, store, runner, groups, AuditLog(tmp / 'audit.jsonl'))

job = store.create('sync', [{'key': 'pre_cleanup', 'detail': 'x'}], {})
job_id = job['job_id']

def work(doc):
    run_script([sys.executable, str(stub)], cwd=tmp, timeout_s=120,
               job_id=job_id, runner=runner)

runner.submit(job, work, timeout_s=180)

# 1) 进程必须被注册（S2-a：run_script 必须立刻注册句柄）
deadline = time.time() + 30
proc = None
while time.time() < deadline:
    with runner._lock:
        proc = runner._procs.get(job_id)
    if proc is not None and proc.poll() is None:
        break
    time.sleep(0.2)
assert proc is not None, '受管进程未注册（register_proc 仍未生效）'

# 2) 等 stub 真正拉起子进程（否则无法验证「杀进程树」）
tree_before = []
deadline = time.time() + 30
while time.time() < deadline:
    tree_before = procs.process_tree(proc.pid)
    if len(tree_before) >= 2 and all(procs.process_alive(p) for p in tree_before):
        break
    time.sleep(0.5)
assert len(tree_before) >= 2, ('stub 未拉起子进程，无法验证进程树', tree_before)
print('TREE_BEFORE=' + json.dumps(tree_before))

# 3) 取消必须真正杀掉整棵树，并复查确实消失
res = runner.terminate(job_id)
print('TERMINATE=' + json.dumps({k: v for k, v in res.items() if k != 'taskkill'}))
assert res.get('terminated') is True, res
survivors = [p for p in tree_before if procs.process_alive(p)]
print('TREE_AFTER_ALIVE=' + json.dumps(survivors))
assert not survivors, ('进程树仍有存活进程', survivors)

# 4) 未跟踪到进程 ≠ 终止成功
res2 = runner.terminate('job-not-registered')
assert res2.get('terminated') is False, res2
assert res2.get('reason') == 'no_registered_process', res2

# 5) 终止失败时 cancel_job 必须拒绝，作业保持真实状态
job2 = store.create('sync', [{'key': 'pre_cleanup', 'detail': 'x'}], {})
store.update(job2['job_id'], state='running')
ctx = Ctx(method='POST', path='/api/runtime/jobs/x/cancel',
          body={'requestId': 'unit-cancel-1'})
try:
    svc.cancel_job(ctx, job2['job_id'])
    raise AssertionError('终止失败时 cancel_job 竟然成功了')
except ApiError as exc:
    assert exc.code == 6005, exc
    assert store.get(job2['job_id'])['state'] == 'running', store.get(job2['job_id'])
print('CANCEL_GUARD_OK')
print('UNIT_CANCEL_OK')
`;

/* 原生框选：结果目录被回收后仍能安全写出；取消必须真实结束进程。 */
const UNIT_SELECTION = `
import sys, tempfile, subprocess, shutil, time
from pathlib import Path
root = Path(sys.argv[1])
sys.path.insert(0, str(root / 'server'))
from control.screenshot import ScreenshotAdapter
from control import procs
from control.core import read_json

base = Path(tempfile.mkdtemp(prefix='trip-selection-'))
try:
    adapter = ScreenshotAdapter(base / 'runtime')
    probe = base / 'write_probe.ps1'
    probe.write_text(r'''
param([string]$ScriptPath, [string]$ResultPath)
$ErrorActionPreference = 'Stop'
try {
    $tokens = $null
    $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($ScriptPath, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { exit 3 }
    $fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Write-Result' }, $true)
    if (-not $fn) { exit 4 }
    . ([ScriptBlock]::Create($fn.Extent.Text))
    Write-Result @{ status = 'cancelled' }
    $doc = Get-Content -Raw -Encoding UTF8 -LiteralPath $ResultPath | ConvertFrom-Json
    if ($doc.status -ne 'cancelled') { exit 5 }
    exit 0
} catch {
    Write-Output ('ERROR:' + $_.Exception.Message)
    exit 2
}
''', encoding='utf-8-sig')
    if procs.interactive_desktop_available():
        started = adapter.start_selection('region', 'sel-cancel-test')
        proc = started['proc']
        pid = started['pid']
        try:
            stable_since = time.time()
            while time.time() - stable_since < 0.8:
                assert proc.poll() is None and procs.process_alive(pid), '原生框选脚本启动后未能稳定存活'
                time.sleep(0.1)
        finally:
            adapter.cancel_selection(proc)
        assert proc.poll() is not None, '取消后进程仍未退出'
        assert not procs.process_alive(pid), '取消后 PID 仍存活'
        print('UNIT_SELECTION_CANCEL_OK')
    else:
        print('UNIT_SELECTION_CANCEL_SKIP')

    result_path = adapter.run_dir / 'sel-write-test.result.json'
    script_copy = base / 'native_select.ps1'
    shutil.copyfile(adapter._select_ps1, script_copy)
    shutil.rmtree(adapter.run_dir)
    written = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(probe),
                              '-ScriptPath', str(script_copy), '-ResultPath', str(result_path)],
                             capture_output=True, text=True, timeout=20)
    write_ok = written.returncode == 0 and read_json(result_path, {}).get('status') == 'cancelled'
    print('SELECTION_WRITE=' + (written.stdout + written.stderr).strip())
    assert write_ok, '结果父目录缺失时 Write-Result 写入失败'
    print('UNIT_SELECTION_WRITE_OK')
finally:
    shutil.rmtree(base, ignore_errors=True)
`;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail || '' });
  console.log((ok ? '  ✔ ' : '  ✘ ') + name + (detail ? '  —— ' + detail : ''));
}
function section(title) { console.log('\n=== ' + title + ' ==='); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function pythonCmd() {
  const cands = [process.env.PYTHON, 'python', 'py'];
  for (const c of cands) { if (c) { return c; } }
  return 'python';
}

function request(base, method, urlPath, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1', port: Number(base.split(':').pop()), path: urlPath, method,
      headers: Object.assign({
        'Accept': 'application/json',
        'Content-Type': 'application/json; charset=utf-8'
      }, data ? { 'Content-Length': data.length } : {}, headers || {})
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (data) { req.write(data); }
    req.end();
  });
}

async function waitServer(base) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await request(base, 'GET', '/health');
      if (r.status === 200 && r.json && r.json.ok) { return r.json; }
    } catch (e) { /* 还没起来 */ }
    await sleep(250);
  }
  throw new Error('服务在 15 秒内没有起来：' + base);
}

/* ---------------- 部署包哈希快照 ---------------- */
function snapshotDeploy() {
  const out = [];
  [
    path.join(DEPLOY, '工作电脑部署包'),
    path.resolve(DEPLOY, '..', '02-香橙派')
  ].forEach((root) => {
    const walk = (p) => {
      const entries = fs.readdirSync(p, { withFileTypes: true });
      entries.forEach((e) => {
        const full = path.join(p, e.name);
        if (e.isDirectory()) { walk(full); return; }
        const buf = fs.readFileSync(full);
        out.push({
          rel: path.relative(DEPLOY, full).replace(/\\/g, '/'),
          sha: crypto.createHash('sha256').update(buf).digest('hex'),
          size: buf.length,
          mtime: fs.statSync(full).mtimeMs
        });
      });
    };
    if (fs.existsSync(root)) { walk(root); }
  });
  out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
  return out;
}

/* ---------------- 合成夹具（仅用于契约形状验证，不是现场验收样本） ---------------- */
function writeFixture(dataRoot) {
  const folder = path.join(dataRoot, 'K2105+628_杭州侧_南京方向');
  fs.mkdirSync(folder, { recursive: true });
  const frames = [];
  for (let i = 0; i < 12; i++) {
    frames.push({ captured_at_epoch: 1793960000 + i * 5, vehicle_count: 12, box_occupancy: 0.12,
                  class_counts: { car: 12 }, detections: [] });
  }
  const observation = {
    schema_version: 'traffic-observation-group-v1',
    case_id: 'group_abc123def4567890',
    generated_at: '2026-12-07 20:14:40',
    capture_minute_epoch: 1793959980,
    capture_span_s: 55,
    camera: { camera_id: 'G25-K2105+628-NJ', stake: 'K2105+628', carriageway: '杭州侧',
              travel_direction: '南京方向', corridor_id: 'hangzhou_side_nanjing_bound' },
    camera_folder: 'K2105+628_杭州侧_南京方向',
    flow_prediction: { status: 'unknown', reason: '缺少固定球机的计数线与行车图像方向标定' },
    spatial_observations: [{
      role: 'incident', camera_folder: 'K2105+628_杭州侧_南京方向',
      camera: { camera_id: 'G25-K2105+628-NJ', stake: 'K2105+628' },
      frame_metrics: frames,
      source_images: [{ file_name: 'K2105+628_杭州侧_南京方向_20261207_201400_001.jpg', sequence: 1 }],
      aggregate: { mean_vehicle_count: 12, stationary_ratio: 0.5 }
    }]
  };
  const analysis = {
    schema_version: 'congestion-analysis-v1',
    generated_at: '2026-12-07 20:14:50',
    scene_assessment: { has_incident: true, incident_type: 'congestion', congestion_level: 'medium',
                        severity: 'medium', evidence: '合成夹具', affected_lanes: [],
                        blocked_lane_count: 0, blocking_degree: 'none', incident_stake: 'K2105+628' }
  };
  const finalDoc = {
    schema_version: 'tot-final-v1',
    generated_at: '2026-12-07 20:15:00',
    status: 'selected',
    selected_candidate_id: 'candidate_1',
    selected_decision: {
      schema_version: 'stake-control-v1',
      control_plan: { plan_id: 'tot_candidate_1', control_interval_s: 180, actions: [
        { from_stake: 'K2105+300', to_stake: 'K2105+500', speed_mps: 30.6 }
      ], reasoning: '合成夹具' }
    },
    ranking: [{ candidate_id: 'candidate_1', verdict: 'pass', simulation_score: 0.6, combined_score: 0.62 }]
  };
  const write = (name, doc) => fs.writeFileSync(path.join(folder, name), JSON.stringify(doc, null, 2), 'utf8');
  write('group_abc123def4567890_交通状态.json', observation);
  write('group_abc123def4567890_拥堵分析.json', analysis);
  write('group_abc123def4567890_ToT最终.json', finalDoc);
  return {
    eventId: Buffer.from('K2105+628_杭州侧_南京方向/group_abc123def4567890_ToT最终.json', 'utf8')
      .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  };
}

/* ---------------- 主流程 ---------------- */
(async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trip-cp-'));
  const runtimeDir = path.join(tmp, 'runtime');
  const dataRoot = path.join(tmp, 'data');
  const outRoot = path.join(tmp, 'out');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(outRoot, { recursive: true });
  const fixture = writeFixture(dataRoot);

  const before = snapshotDeploy();

  const args = [
    path.join(ROOT, 'server', 'api_server.py'),
    '--control-plane', '--port', String(PORT),
    '--runtime-dir', runtimeDir,
    '--data-root', dataRoot,
    '--approved-root', outRoot
  ];
  const srv = spawn(pythonCmd(), args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let srvLog = '';
  srv.stdout.on('data', (d) => { srvLog += d.toString(); });
  srv.stderr.on('data', (d) => { srvLog += d.toString(); });

  const srvStatic = spawn(pythonCmd(), [
    path.join(ROOT, 'server', 'api_server.py'), '--port', String(PORT_STATIC)
  ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let staticLog = '';
  srvStatic.stdout.on('data', (d) => { staticLog += d.toString(); });
  srvStatic.stderr.on('data', (d) => { staticLog += d.toString(); });

  let nativeSelectionId = '';
  try {
    section('1. 服务启动与静态能力');
    const health = await waitServer(BASE);
    check('控制面 /health 返回 ok', health.ok === true, JSON.stringify(health).slice(0, 200));
    check('控制面声明已挂载', health.controlPlane === true && health.mode === 'control-plane');
    check('新增接口数量 = 35', health.endpoints && health.endpoints.new === 35,
      JSON.stringify(health.endpoints));
    check('原 42 条接口仍声明未实现', health.apiReady === false);
    const idx = await request(BASE, 'GET', '/index.html');
    check('静态页面仍可访问', idx.status === 200 && /charset=utf-8/.test(idx.headers['content-type'] || ''));
    const opt = await request(BASE, 'OPTIONS', '/api/capture/tasks');
    check('CORS 放行 PUT / DELETE',
      /PUT/.test(opt.headers['access-control-allow-methods'] || '') &&
      /DELETE/.test(opt.headers['access-control-allow-methods'] || ''),
      opt.headers['access-control-allow-methods']);

    section('2. 未启用控制面时行为不变（verify-live.js 不回归）');
    const healthStatic = await waitServer(BASE_STATIC);
    check('默认模式 /health apiReady=false', healthStatic.apiReady === false && healthStatic.mode === 'static-only');
    const legacy = await request(BASE_STATIC, 'GET', '/api/system/status');
    check('默认模式 /api/* 仍返回 9003', legacy.status === 503 && legacy.json && legacy.json.code === 9003,
      legacy.status + ' ' + legacy.text.slice(0, 100));
    const legacyCp = await request(BASE, 'GET', '/api/system/status');
    check('控制面模式下原 42 条接口仍返回 9003',
      legacyCp.status === 503 && legacyCp.json && legacyCp.json.code === 9003,
      legacyCp.status + ' ' + legacyCp.text.slice(0, 100));

    section('3. 35 条新增接口契约形状');
    const shape = (r) => r.json && typeof r.json === 'object' &&
      Object.prototype.hasOwnProperty.call(r.json, 'code') &&
      Object.prototype.hasOwnProperty.call(r.json, 'data') &&
      Object.prototype.hasOwnProperty.call(r.json, 'traceId') &&
      Object.prototype.hasOwnProperty.call(r.json, 'timestamp');

    /* 只读接口：必须成功 */
    const reads = [
      ['C6 通道目录', 'GET', '/api/camera-channels?page=1&pageSize=50', undefined],
      ['K1 任务列表', 'GET', '/api/capture/tasks?page=1&pageSize=20', undefined],
      ['K11 截图配置', 'GET', '/api/capture/config', undefined],
      ['R7 分析器状态', 'GET', '/api/runtime/analyzer/status', undefined],
      ['L1 流水线总览', 'GET', '/api/pipeline/overview', undefined],
      ['L2 能力卡', 'GET', '/api/pipeline/capabilities', undefined],
      ['L4 识别列表', 'GET', '/api/recognition/results?page=1&pageSize=20', undefined],
      ['L8 建议列表', 'GET', '/api/recommendations?page=1&pageSize=20', undefined]
    ];
    for (const [label, method, url, body] of reads) {
      const r = await request(BASE, method, url, body);
      check(label + ' 返回统一响应包', shape(r), r.text.slice(0, 160));
      check(label + ' 成功', r.json && r.json.code === 0, r.text.slice(0, 200));
    }

    const c6 = (await request(BASE, 'GET', '/api/camera-channels?page=1&pageSize=50')).json.data;
    check('C6 返回 14 路通道', c6.total === 14, String(c6.total));
    check('C6 使用 snake_case 字段', c6.items.length > 0 && 'camera_side' in c6.items[0] &&
      'travel_direction' in c6.items[0]);
    const l2 = (await request(BASE, 'GET', '/api/pipeline/capabilities')).json.data;
    check('L2 只有拥堵可用', l2.types.filter((t) => t.available).length === 1);
    check('L2 未接入类型带原因且无假数量',
      l2.types.filter((t) => !t.available).every((t) => t.reasons.length > 0 && t.counts === null));
    const l1 = (await request(BASE, 'GET', '/api/pipeline/overview')).json.data;
    check('L1 六阶段', l1.stages.length === 6);
    check('L1 阶段含 run_state / health / progress / block_code',
      l1.stages.every((s) => 'run_state' in s && 'health' in s && 'progress' in s && 'block_code' in s));
    check('L1 连续阶段不伪造百分比',
      l1.stages.filter((s) => s.progress.mode === 'continuous').every((s) => s.progress.percent === null));

    /* 详情接口：用夹具 eventId */
    const l5 = await request(BASE, 'GET', '/api/recognition/results/' + fixture.eventId);
    check('L5 识别详情', shape(l5) && l5.json.code === 0, l5.text.slice(0, 200));
    check('L5 图片不可用时给原因',
      l5.json.code === 0 && l5.json.data.images.every((i) => i.available || !!i.reason));
    check('L5 时间窗质量', l5.json.code === 0 && 'valid' in l5.json.data.time_window);
    const l6 = await request(BASE, 'GET', '/api/llm-analyses/' + fixture.eventId);
    check('L6 分析详情', shape(l6) && l6.json.code === 0, l6.text.slice(0, 160));
    const l7 = await request(BASE, 'GET', '/api/simulation-tot/results/' + fixture.eventId);
    check('L7 仿真详情', shape(l7) && l7.json.code === 0, l7.text.slice(0, 160));
    const l9 = await request(BASE, 'GET', '/api/recommendations/' + fixture.eventId);
    check('L9 建议详情', shape(l9) && l9.json.code === 0, l9.text.slice(0, 160));

    /* 错误码：必须是不伪造的明确业务码 */
    const notFound = await request(BASE, 'GET', '/api/capture/tasks/cap-not-exist');
    check('K3 任务不存在 → 6001', notFound.json && notFound.json.code === 6001, notFound.text.slice(0, 120));
    const jobMissing = await request(BASE, 'GET', '/api/runtime/sync/runs/job-not-exist');
    check('R2 作业不存在 → 6011', jobMissing.json && jobMissing.json.code === 6011);
    const logMissing = await request(BASE, 'GET', '/api/runtime/jobs/job-not-exist/logs');
    check('R8 日志不存在 → 6011', logMissing.json && logMissing.json.code === 6011);
    const selMissing = await request(BASE, 'GET', '/api/capture/native-selections/sel-not-exist');
    check('K15 选择会话不存在 → 6011', selMissing.json && selMissing.json.code === 6011);
    const setMode = await request(BASE, 'PUT', '/api/pipeline/mode',
      { mode: 'long_stop', expectedVersion: 1, requestId: 'cp-mode-1' });
    check('L3 非拥堵 → 6006', setMode.json && setMode.json.code === 6006, setMode.text.slice(0, 120));
    const ovBad = await request(BASE, 'GET', '/api/pipeline/overview?anomalyType=low_speed');
    check('L1 未接入类型 → 6006', ovBad.json && ovBad.json.code === 6006);

    /* 写操作：必须带 request_id */
    const noRid = await request(BASE, 'POST', '/api/capture/bindings/validate', { channelFolder: 'x' });
    check('写操作缺 request_id → 1001', noRid.json && noRid.json.code === 1001, noRid.text.slice(0, 120));

    /* 绑定校验与路径安全 */
    const goodBind = await request(BASE, 'POST', '/api/capture/bindings/validate', {
      channelFolder: 'K2109+380_南京侧_杭州方向',
      region: { x: 10, y: 10, width: 640, height: 360 },
      outputRoot: outRoot, intervalMs: 5000, requestId: 'cp-bind-1'
    });
    check('K13 合法绑定 valid=true', goodBind.json && goodBind.json.code === 0 && goodBind.json.data.valid === true,
      goodBind.text.slice(0, 200));
    const dupBind = await request(BASE, 'POST', '/api/capture/tasks', {
      name: '重复绑定', channelFolder: 'K2109+380_南京侧_杭州方向',
      region: { x: 10, y: 10, width: 640, height: 360 }, outputRoot: outRoot,
      intervalMs: 5000, requestId: 'cp-create-1'
    });
    check('K2 建绑成功', dupBind.json && dupBind.json.code === 0, dupBind.text.slice(0, 200));
    const taskId = dupBind.json && dupBind.json.code === 0 ? dupBind.json.data.task.task_id : null;
    check('K2 output_subdir 等于通道目录',
      taskId && dupBind.json.data.task.output_subdir === 'K2109+380_南京侧_杭州方向');
    const again = await request(BASE, 'POST', '/api/capture/tasks', {
      name: '重复绑定2', channelFolder: 'K2109+380_南京侧_杭州方向',
      region: { x: 10, y: 10, width: 640, height: 360 }, outputRoot: outRoot,
      intervalMs: 5000, requestId: 'cp-create-2'
    });
    check('重复通道绑定 → 6003', again.json && again.json.code === 6003, again.text.slice(0, 160));
    const wrongDir = await request(BASE, 'POST', '/api/capture/tasks', {
      name: '错误子目录', channelFolder: 'K2107+250_南京侧_杭州方向',
      outputSubdir: '别的目录', region: { x: 10, y: 10, width: 640, height: 360 },
      outputRoot: outRoot, intervalMs: 5000, requestId: 'cp-create-3'
    });
    check('错误子目录 → 6003', wrongDir.json && wrongDir.json.code === 6003, wrongDir.text.slice(0, 160));
    const badRoot = await request(BASE, 'POST', '/api/capture/tasks', {
      name: '越白名单', channelFolder: 'K2107+250_南京侧_杭州方向',
      region: { x: 10, y: 10, width: 640, height: 360 },
      outputRoot: 'C:\\Windows', intervalMs: 5000, requestId: 'cp-create-4'
    });
    check('路径越白名单 → 6004', badRoot.json && badRoot.json.code === 6004, badRoot.text.slice(0, 160));
    const traversal = await request(BASE, 'POST', '/api/capture/tasks', {
      name: '路径逃逸', channelFolder: 'K2107+250_南京侧_杭州方向',
      region: { x: 10, y: 10, width: 640, height: 360 },
      outputRoot: outRoot + '\\..\\..', intervalMs: 5000, requestId: 'cp-create-5'
    });
    check('路径逃逸 → 6004', traversal.json && traversal.json.code === 6004, traversal.text.slice(0, 160));
    const badInterval = await request(BASE, 'POST', '/api/capture/tasks', {
      name: '非支持间隔', channelFolder: 'K2107+250_南京侧_杭州方向',
      region: { x: 10, y: 10, width: 640, height: 360 },
      outputRoot: outRoot, intervalMs: 1000, requestId: 'cp-create-6'
    });
    check('非 5000ms 间隔 → 6006', badInterval.json && badInterval.json.code === 6006, badInterval.text.slice(0, 160));
    const negRegion = await request(BASE, 'POST', '/api/capture/bindings/validate', {
      channelFolder: 'K2107+620_杭州侧_南京方向',
      region: { x: -1800, y: -150, width: 800, height: 450 },
      outputRoot: outRoot, intervalMs: 5000, requestId: 'cp-bind-2'
    });
    const cfg = (await request(BASE, 'GET', '/api/capture/config')).json.data;
    const vs = cfg.virtual_screen_bounds || { x: 0, y: 0, width: 0, height: 0 };
    if (vs.x < 0 || vs.y < 0) {
      check('多屏负坐标区域可保存（本机存在负坐标显示器）',
        negRegion.json && negRegion.json.code === 0 && negRegion.json.data.valid === true,
        negRegion.text.slice(0, 200));
    } else {
      /* 本机只有单屏且无负坐标：必须明确拒绝并说明原因，而不是假装保存成功 */
      check('越界负坐标区域被明确拒绝并说明原因',
        negRegion.json && negRegion.json.code === 0 && negRegion.json.data.valid === false &&
        /虚拟屏幕/.test(JSON.stringify(negRegion.json.data.errors)),
        '本机虚拟屏幕 ' + JSON.stringify(vs) + '；' + negRegion.text.slice(0, 160));
    }
    check('K11 返回虚拟屏幕与显示器', !!cfg.virtual_screen_bounds && Array.isArray(cfg.virtual_screens),
      JSON.stringify(vs));

    /* 版本并发与幂等 */
    const verConflict = await request(BASE, 'POST', '/api/capture/tasks/' + taskId + '/stop',
      { version: 99, requestId: 'cp-stop-1' });
    check('版本冲突 → 6012', verConflict.json && verConflict.json.code === 6012, verConflict.text.slice(0, 160));
    const idem1 = await request(BASE, 'POST', '/api/capture/tasks', {
      name: '重复绑定', channelFolder: 'K2109+380_南京侧_杭州方向',
      region: { x: 10, y: 10, width: 640, height: 360 }, outputRoot: outRoot,
      intervalMs: 5000, requestId: 'cp-create-1'
    });
    check('request_id 幂等返回首次结果',
      idem1.json && idem1.json.code === 0 && idem1.json.data.task.task_id === taskId, idem1.text.slice(0, 160));

    /* S5：没有有效试拍记录时，服务端必须拒绝启动（前端禁用不是安全边界） */
    const noTrial = await request(BASE, 'POST', '/api/capture/tasks/' + taskId + '/start',
      { version: 1, requestId: 'cp-start-notrial' });
    check('S5 无试拍记录启动 → 6002',
      noTrial.json && noTrial.json.code === 6002 && /试拍/.test(noTrial.json.detail || ''),
      noTrial.text.slice(0, 200));

    /* 状态机：未启动时不能暂停/停止 */
    const pauseNotRunning = await request(BASE, 'POST', '/api/capture/tasks/' + taskId + '/pause',
      { version: 1, requestId: 'cp-pause-1' });
    check('未运行时暂停 → 6002', pauseNotRunning.json && pauseNotRunning.json.code === 6002,
      pauseNotRunning.text.slice(0, 160));

    /* 同步：未确认预清理必须被服务端拒绝（不会触发真实同步） */
    const syncNoConfirm = await request(BASE, 'POST', '/api/runtime/sync/runs', { requestId: 'cp-sync-1' });
    check('R1 未确认同步前清理 → 1001', syncNoConfirm.json && syncNoConfirm.json.code === 1001,
      syncNoConfirm.text.slice(0, 160));

    /* 清理：只跑 dry-run（只读扫描，不删除任何文件） */
    const dry = await request(BASE, 'POST', '/api/runtime/cleanup/runs', { requestId: 'cp-clean-1', dryRun: true });
    check('R3 预检只读不删文件',
      dry.json && dry.json.code === 0 && dry.json.data.dry_run === true && dry.json.data.job.counters.deleted === 0,
      dry.text.slice(0, 200));
    check('R3 返回策略哈希与风险提示',
      dry.json && dry.json.code === 0 && !!dry.json.data.policy_hash && dry.json.data.notes.length > 0);
    const wrongHash = await request(BASE, 'POST', '/api/runtime/cleanup/runs', {
      requestId: 'cp-clean-2', dryRun: false, confirmPolicyHash: 'pol-deadbeef', confirmed: true
    });
    check('R3 策略哈希不一致 → 6012', wrongHash.json && wrongHash.json.code === 6012, wrongHash.text.slice(0, 160));
    const unconfirmed = await request(BASE, 'POST', '/api/runtime/cleanup/runs', {
      requestId: 'cp-clean-3', dryRun: false, confirmPolicyHash: dry.json.data.policy_hash, confirmed: false
    });
    check('R3 未勾选确认 → 6002', unconfirmed.json && unconfirmed.json.code === 6002, unconfirmed.text.slice(0, 160));
    const cleanStatus = await request(BASE, 'GET', '/api/runtime/cleanup/runs/' + dry.json.data.job.job_id);
    check('R4 清理状态', cleanStatus.json && cleanStatus.json.code === 0, cleanStatus.text.slice(0, 160));

    /* 分析器：未接管必须 6010 或明确未接入 */
    const anaStart = await request(BASE, 'POST', '/api/runtime/analyzer/start', { requestId: 'cp-ana-1' });
    check('R5 分析器启动被拒绝（6010 / 6006）',
      anaStart.json && (anaStart.json.code === 6010 || anaStart.json.code === 6006), anaStart.text.slice(0, 160));
    const anaStop = await request(BASE, 'POST', '/api/runtime/analyzer/stop', { requestId: 'cp-ana-2' });
    check('R6 分析器停止被拒绝（6010 / 6006）',
      anaStop.json && (anaStop.json.code === 6010 || anaStop.json.code === 6006), anaStop.text.slice(0, 160));

    /* 原生框选：若交互桌面可用，自检启动后必须立即取消，不能遗留到临时目录清理之后。 */
    const sel = await request(BASE, 'POST', '/api/capture/native-selections',
      { kind: 'region', requestId: 'cp-sel-1' });
    check('K14 无交互桌面 → 6009（或成功）',
      sel.json && (sel.json.code === 6009 || sel.json.code === 0), sel.text.slice(0, 160));
    if (sel.json && sel.json.code === 0) {
      nativeSelectionId = sel.json.data.selection_id;
      const cancelled = await request(BASE, 'DELETE', '/api/capture/native-selections/' + nativeSelectionId +
        '?requestId=cp-sel-cancel-1');
      check('K16 自检框选立即取消', cancelled.json && cancelled.json.code === 0 &&
        cancelled.json.data.status === 'cancelled', cancelled.text.slice(0, 160));
      if (cancelled.json && cancelled.json.code === 0 && cancelled.json.data.status === 'cancelled') {
        nativeSelectionId = '';
      }
    }

    /* 日志脱敏 */
    const taskLogs = await request(BASE, 'GET', '/api/capture/tasks/' + taskId + '/logs');
    check('K10 任务日志', taskLogs.json && taskLogs.json.code === 0, taskLogs.text.slice(0, 160));

    /* 可选：真实截图 */
    if (WITH_SCREEN) {
      section('4. 真实截图（--screen）');
      const once = await request(BASE, 'POST', '/api/capture/tasks/' + taskId + '/capture-once',
        { requestId: 'cp-once-1' });
      check('K9 试拍受理（异步作业，立即返回）',
        once.json && once.json.code === 0 && once.json.data.ack_pending === true, once.text.slice(0, 200));

      /* 轮询任务详情直到作业结束：动作不得在持锁时同步阻塞 HTTP（S4） */
      let detail = null;
      for (let i = 0; i < 60; i++) {
        const d = await request(BASE, 'GET', '/api/capture/tasks/' + taskId);
        if (d.json && d.json.code === 0 && d.json.data.job &&
            (d.json.data.job.state === 'succeeded' || d.json.data.job.state === 'failed')) {
          detail = d.json.data;
          break;
        }
        await sleep(1000);
      }
      check('试拍作业在限时内结束', !!detail, detail ? '' : '60 秒内未结束');
      if (detail && detail.job && detail.job.state === 'succeeded') {
        const fileName = detail.latest_capture.file_name;
        /* 规格 2.1 / 4.2：<区域名（=任务显示名）>_<yyyyMMdd>_<HHmmss>_<fff>.jpg */
        check('产物命名与下游兼容（区域名_时间戳.jpg）',
          /^.+_\d{8}_\d{6}_\d{3}\.jpg$/.test(fileName), fileName);
        const dir = path.join(outRoot, 'K2109+380_南京侧_杭州方向');
        check('产物落在 <根>\\<通道目录>', fs.existsSync(path.join(dir, fileName)), dir);

        /* S3：只读图片接口（客户端只传 ID，服务端白名单校验） */
        const imgId = detail.latest_capture.image_id;
        const img = await request(BASE, 'GET', '/api/capture/images/' + imgId);
        check('S3 只读图片接口返回图片字节',
          img.status === 200 && /^image\//.test(img.headers['content-type'] || '') && img.text.length > 0,
          img.status + ' ' + (img.headers['content-type'] || ''));
        const badImg = await request(BASE, 'GET', '/api/capture/images/img-not-exist');
        check('S3 未知图片 ID → 6011', badImg.json && badImg.json.code === 6011, badImg.text.slice(0, 120));

        check('试拍后服务端记录有效试拍', detail.trial && detail.trial.ok === true,
          JSON.stringify(detail.trial));
        const startAfter = await request(BASE, 'POST', '/api/capture/tasks/' + taskId + '/start',
          { version: detail.task.version, requestId: 'cp-start-ok' });
        check('S5 有试拍记录后允许启动', startAfter.json && startAfter.json.code === 0,
          startAfter.text.slice(0, 200));
      } else if (detail) {
        check('试拍失败时不得启动连续任务', detail.job && detail.job.state === 'failed',
          JSON.stringify(detail.job && detail.job.last_error));
      }
    } else {
      console.log('\n（跳过真实截图：加 --screen 可实测一次单路试拍）');
    }

    /* B5：强制结束受管 runner → 一个轮询周期内必须落失败态（不得永久「运行中」） */
    if (WITH_KILL) {
      section('4c. 杀 runner 后对账（B5）');
      const k = await request(BASE, 'POST', '/api/capture/tasks', {
        name: '被杀任务', channelFolder: 'K2107+250_南京侧_杭州方向',
        region: { x: 30, y: 30, width: 640, height: 360 },
        outputRoot: outRoot, intervalMs: 5000, requestId: 'cp-kill-create'
      });
      const killTaskId = k.json && k.json.code === 0 ? k.json.data.task.task_id : null;
      check('B5 建绑被杀任务', !!killTaskId, k.text.slice(0, 160));
      if (killTaskId) {
        await request(BASE, 'POST', '/api/capture/tasks/' + killTaskId + '/capture-once',
          { requestId: 'cp-kill-once' });
        let d1 = null;
        for (let i = 0; i < 60; i++) {
          const d = await request(BASE, 'GET', '/api/capture/tasks/' + killTaskId);
          if (d.json && d.json.code === 0 && d.json.data.job && d.json.data.job.state === 'succeeded') {
            d1 = d.json.data; break;
          }
          await sleep(1000);
        }
        check('B5 试拍完成', !!d1, d1 ? '' : '60 秒内未完成');
        if (d1) {
          const st = await request(BASE, 'POST', '/api/capture/tasks/' + killTaskId + '/start',
            { version: d1.task.version, requestId: 'cp-kill-start' });
          check('B5 启动受理', st.json && st.json.code === 0, st.text.slice(0, 160));
          let running = null;
          for (let i = 0; i < 30; i++) {
            const d = await request(BASE, 'GET', '/api/capture/tasks/' + killTaskId);
            if (d.json && d.json.code === 0 && d.json.data.task.state === 'running') { running = d.json.data; break; }
            await sleep(1000);
          }
          check('B5 任务进入运行中', !!running, running ? '' : '30 秒内未进入 running');
          if (running) {
            const pid = running.job && running.job.counters ? running.job.counters.pid : null;
            check('B5 取得受管 runner PID', !!pid, JSON.stringify(running.job && running.job.counters));
            if (pid) {
              spawnSync('powershell', ['-NoProfile', '-Command', 'Stop-Process -Id ' + pid + ' -Force'],
                { encoding: 'utf8' });
              let after = null;
              let lastText = '';
              for (let i = 0; i < 20; i++) {
                const d = await request(BASE, 'GET', '/api/capture/tasks/' + killTaskId);
                lastText = d.text;
                if (d.json && d.json.code === 0 && d.json.data.task.state === 'failed') { after = d.json.data; break; }
                await sleep(1000);
              }
              check('B5 杀进程后一个轮询周期内落失败态（不得永久运行中）', !!after,
                after ? '' : '20 秒内仍为 ' + lastText.slice(0, 200));
              if (after) {
                check('B5 失败态保留失败原因', !!(after.task.last_error && after.task.last_error.code === 6005),
                  JSON.stringify(after.task.last_error));
                check('B5 失败态保留最后成功时间', !!after.task.progress.last_capture_at,
                  JSON.stringify(after.task.progress));
              }
            }
          }
        }
      }
    }

    section('4b. 来源校验（S1）与同步退出码（B3）');

    /* S1：非法 Origin / Host 必须被拒；file:// 的 null 与本机来源必须放行 */
    const evil = await request(BASE, 'GET', '/api/capture/tasks', undefined, { Origin: 'http://evil.example.com' });
    check('S1 非法 Origin 被拒（403）', evil.status === 403, evil.status + ' ' + evil.text.slice(0, 120));
    const evilHost = await request(BASE, 'GET', '/api/capture/tasks', undefined, { Host: 'evil.example.com' });
    check('S1 非法 Host 被拒（403）', evilHost.status === 403, evilHost.status + ' ' + evilHost.text.slice(0, 120));
    const evilOpt = await request(BASE, 'OPTIONS', '/api/capture/tasks', undefined,
      { Origin: 'http://evil.example.com' });
    check('S1 预检不能绕过校验', evilOpt.status === 403, String(evilOpt.status));
    const nullOrigin = await request(BASE, 'GET', '/api/capture/tasks', undefined, { Origin: 'null' });
    check('S1 file:// 的 Origin null 放行', nullOrigin.status === 200 && nullOrigin.json.code === 0,
      nullOrigin.status + ' ' + nullOrigin.text.slice(0, 100));
    const sameOrigin = await request(BASE, 'GET', '/api/capture/tasks', undefined,
      { Origin: 'http://127.0.0.1:' + PORT });
    check('S1 本机来源放行', sameOrigin.status === 200 && sameOrigin.json.code === 0, String(sameOrigin.status));
    const corsHeader = sameOrigin.headers['access-control-allow-origin'] || '';
    check('S1 不再回显 CORS *', corsHeader !== '*' && corsHeader.indexOf('127.0.0.1') >= 0, corsHeader);

    /*
     * B3：不触发真实同步脚本，直接对控制面的「同步结果判定」做单元断言。
     * 非零退出不得记为成功，也不得刷新最近同步成功时间。
     */
    const pyUnit = spawnSync(pythonCmd(), ['-c', UNIT_SYNC, ROOT], { cwd: ROOT, encoding: 'utf8' });
    check('B3 非零退出不记为成功且不刷新最近成功 + B2 health 阈值单位正确',
      pyUnit.status === 0, (pyUnit.stdout || '') + (pyUnit.stderr || '').slice(0, 400));

    const pyCancel = spawnSync(pythonCmd(), ['-c', UNIT_CANCEL, ROOT], { cwd: ROOT, encoding: 'utf8' });
    const cancelOut = (pyCancel.stdout || '') + (pyCancel.stderr || '');
    check('S2 stub 长时作业取消后进程树确认全部消失',
      pyCancel.status === 0 && /UNIT_CANCEL_OK/.test(cancelOut),
      cancelOut.slice(-400));
    const treeBefore = /TREE_BEFORE=(\[.*\])/.exec(cancelOut);
    const termLine = /TERMINATE=(\{.*\})/.exec(cancelOut);
    check('S2 取消前进程树含子进程（>=2）', treeBefore && JSON.parse(treeBefore[1]).length >= 2,
      treeBefore ? treeBefore[1] : '未取到');
    check('S2 terminate 返回 terminated=true 且确有退出码证据',
      termLine && JSON.parse(termLine[1]).terminated === true,
      termLine ? termLine[1] : '未取到');
    check('S2 取消后进程树无存活进程', /TREE_AFTER_ALIVE=\[\]/.test(cancelOut),
      (cancelOut.match(/TREE_AFTER_ALIVE=.*/) || [''])[0]);
    check('S2 未跟踪到进程时不得返回 terminated=true', /CANCEL_GUARD_OK/.test(cancelOut),
      cancelOut.slice(-200));

    const pySelection = spawnSync(pythonCmd(), ['-c', UNIT_SELECTION, ROOT], { cwd: ROOT, encoding: 'utf8' });
    const selectionOut = (pySelection.stdout || '') + (pySelection.stderr || '');
    check('原生框选结果父目录缺失时仍能安全写出',
      pySelection.status === 0 && /UNIT_SELECTION_WRITE_OK/.test(selectionOut), selectionOut.slice(-500));
    check('原生框选取消后真实进程已回收',
      /UNIT_SELECTION_CANCEL_OK|UNIT_SELECTION_CANCEL_SKIP/.test(selectionOut), selectionOut.slice(-300));

    section('5. 部署包只读');
    const after = snapshotDeploy();
    check('部署包文件数量未变', before.length === after.length, before.length + ' → ' + after.length);
    const changed = [];
    const byRel = {};
    before.forEach((f) => { byRel[f.rel] = f; });
    after.forEach((f) => {
      const b = byRel[f.rel];
      if (!b) { changed.push(f.rel + '（新增）'); return; }
      if (b.sha !== f.sha) { changed.push(f.rel + '（内容变化）'); }
      if (b.mtime !== f.mtime) { changed.push(f.rel + '（时间戳变化）'); }
    });
    check('部署包内容与时间戳均未变化', changed.length === 0, changed.slice(0, 5).join(', '));
    check('控制面运行期文件写在 runtime 目录',
      fs.existsSync(path.join(runtimeDir, 'state')), runtimeDir);

    section('6. 启动脚本与依赖');
    const batPath = path.join(ROOT, '启动-控制面.bat');
    const bat = fs.readFileSync(batPath);
    const lf = bat.filter((b) => b === 0x0a).length;
    const crlf = bat.filter((b, i) => b === 0x0a && bat[i - 1] === 0x0d).length;
    check('新增 bat 为 CRLF', lf > 0 && lf === crlf, 'LF=' + lf + ' CRLF=' + crlf);
    let gbkOk = false;
    let gbkText = '';
    try {
      gbkText = new TextDecoder('gbk').decode(bat);
      gbkOk = /控制面/.test(gbkText);
    } catch (e) { gbkOk = false; }
    check('新增 bat 为 GBK 且中文可解码', gbkOk, gbkText.slice(0, 60));

    const pyFiles = [];
    const walkPy = (dir) => {
      fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walkPy(full); return; }
        if (e.name.endsWith('.py')) { pyFiles.push(full); }
      });
    };
    walkPy(path.join(ROOT, 'server'));
    const STDLIB_OK = new Set(['__future__', 'argparse', 'base64', 'ctypes', 'dataclasses', 'datetime',
      'hashlib', 'http', 'json', 'mimetypes', 'os', 'pathlib', 're', 'subprocess', 'sys', 'threading',
      'time', 'typing', 'uuid', 'webbrowser', 'urllib', 'control']);
    const badImports = [];
    pyFiles.forEach((f) => {
      const text = fs.readFileSync(f, 'utf8');
      const re = /^\s*(?:from|import)\s+([A-Za-z_][\w.]*)/gm;
      let m;
      while ((m = re.exec(text)) !== null) {
        const top = m[1].split('.')[0];
        if (!STDLIB_OK.has(top)) { badImports.push(path.relative(ROOT, f) + ' → ' + m[1]); }
      }
      if (/pip\s+install/.test(text) ||
          /^\s*(?:import|from)\s+(requests|flask|fastapi|psutil|numpy|pandas|aiohttp)\b/m.test(text)) {
        badImports.push(path.relative(ROOT, f) + ' → 出现第三方依赖');
      }
    });
    check('服务端只用 Python 标准库', badImports.length === 0, badImports.join(', '));
  } catch (e) {
    check('自检过程未中断', false, String(e && e.message ? e.message : e) + '\n' + srvLog.slice(-600));
  } finally {
    let preserveTmp = false;
    if (nativeSelectionId) {
      let cancelled = null;
      try {
        cancelled = await request(BASE, 'DELETE', '/api/capture/native-selections/' + nativeSelectionId +
          '?requestId=cp-sel-cancel-final');
      } catch (e) { /* 服务可能已退出 */ }
      const confirmed = cancelled && cancelled.json && cancelled.json.code === 0 &&
        cancelled.json.data && cancelled.json.data.status === 'cancelled';
      if (!confirmed) {
        const ps = `
$target = Join-Path $env:TRIP_CP_TMP ('runtime\\run\\' + $env:TRIP_SELECTION_ID + '.result.json')
$items = @(Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'powershell.exe' -and $_.CommandLine -and $_.CommandLine.Contains('-File') -and
  $_.CommandLine.Contains('native_select.ps1') -and $_.CommandLine.Contains($target)
})
foreach ($item in $items) { Stop-Process -Id $item.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 300
$survivors = @($items | Where-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue })
if ($survivors.Count) { Write-Output 'SELECTION_FALLBACK_FAILED'; exit 1 }
Write-Output 'SELECTION_FALLBACK_RECLAIMED'
`;
        const reclaimed = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
          encoding: 'utf8',
          env: Object.assign({}, process.env, { TRIP_CP_TMP: tmp, TRIP_SELECTION_ID: nativeSelectionId })
        });
        const output = (reclaimed.stdout || '') + (reclaimed.stderr || '');
        preserveTmp = reclaimed.status !== 0 || !/SELECTION_FALLBACK_RECLAIMED/.test(output);
        check('K16 失败时按本次会话定向回收原生框选', !preserveTmp, output.trim());
      }
      nativeSelectionId = '';
    }
    srv.kill();
    srvStatic.kill();
    await sleep(300);
    if (preserveTmp) { console.warn('原生框选未确认回收，保留临时目录：' + tmp); }
    else { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } }
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n通过 ' + (results.length - failed.length) + ' 项，失败 ' + failed.length + ' 项');
  process.exit(failed.length ? 1 : 0);
})();
