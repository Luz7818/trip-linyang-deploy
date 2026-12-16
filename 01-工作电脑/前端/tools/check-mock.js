#!/usr/bin/env node
/*
 * 设计文档 D.4「mock 数据自检清单」14 项 —— 实现阶段必须跑通。
 *
 *   node tools/check-mock.js
 *
 * 读取 web/mock/*.js（与浏览器同一套加载方式），逐项校验并打印证据。
 * 退出码 0 = 全部通过。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEPLOY = path.resolve(ROOT, '..');
const DEPLOY_ROOT = path.resolve(DEPLOY, '..');
const PI_DEPLOY = path.join(DEPLOY_ROOT, '02-香橙派');
const MOCK = path.join(ROOT, 'web', 'mock');

/* ------------------------------------------------------------------ 加载 */

global.window = {};
const MODULES = ['meta', 'system', 'cameras', 'corridors', 'traffic', 'tot', 'operations', 'agent', 'plans',
  'capture', 'runtime', 'pipeline'];
MODULES.forEach(function (n) { eval(fs.readFileSync(path.join(MOCK, n + '.js'), 'utf8')); });
eval(fs.readFileSync(path.join(MOCK, 'events', 'index.js'), 'utf8'));
window.TRIP_MOCK.eventOrder.forEach(function (id) {
  eval(fs.readFileSync(path.join(MOCK, 'events', id + '.js'), 'utf8'));
});
const M = window.TRIP_MOCK;

/* 接口层派生（namespace / format / derive）：用于校验「梯度推导本身」而不只是原始数据 */
eval(fs.readFileSync(path.join(ROOT, 'web', 'js', 'core', 'namespace.js'), 'utf8'));
eval(fs.readFileSync(path.join(ROOT, 'web', 'js', 'core', 'format.js'), 'utf8'));
eval(fs.readFileSync(path.join(ROOT, 'web', 'js', 'api', 'derive.js'), 'utf8'));
const D = window.TRIP.derive;

/* 真实配置（只读） */
function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); }
const CHANNELS = readJson(path.join(DEPLOY, '工作电脑部署包', 'camera_channels.json'));
const CLEANUP_CONFIG = readJson(path.join(DEPLOY, '工作电脑部署包', 'cleanup_config.json'));
const TOT_SETTINGS = readJson(path.join(DEPLOY, '工作电脑部署包', 'tot_settings.json'));
const STAKE_CONFIG = readJson(path.join(PI_DEPLOY, '桩号决策链路', 'stake_config.json'));
const STAKE_TABLE = readJson(path.join(PI_DEPLOY, '桩号决策链路', 'stake_table.json'));
const RUNTIME = readJson(path.join(PI_DEPLOY, '桩号决策链路', 'tot_runtime_config.json'));

/* ------------------------------------------------------------------ 工具 */

const results = [];
let current = null;

function begin(no, title) {
  current = { no: no, title: title, fails: [], notes: [] };
  results.push(current);
}
function fail(msg) { current.fails.push(msg); }
function note(msg) { current.notes.push(msg); }
function check(cond, msg) { if (!cond) { fail(msg); } return cond; }

function stakeToMetre(s) {
  const m = /^K(\d+)\+(\d{3})$/.exec(String(s || ''));
  return m ? Number(m[1]) * 1000 + Number(m[2]) : null;
}
function stakeToMetreLoose(s) {
  const m = /^K(\d+)\+(\d+(?:\.\d+)?)$/.exec(String(s || ''));
  return m ? Number(m[1]) * 1000 + Number(m[2]) : null;
}
function near(a, b, eps) { return Math.abs(a - b) <= (eps === undefined ? 1e-4 : eps); }

/* 收集事件里所有出现的决策文档（候选 / 修订 / 最终 / 最终决策） */
function allDecisions(ev) {
  const out = [];
  const files = ev.files || {};
  const fin = files.final && !files.final.__corrupted ? files.final : null;
  const selectedIsRevision = !!fin && /_rev\d+$/.test(String(fin.selected_candidate_id || ''));
  if (files.candidates && !files.candidates.__corrupted) {
    (files.candidates.candidates || []).forEach(function (c) {
      out.push({ where: 'candidates/' + c.candidate_id, doc: c.decision, strategy: c.strategy,
                 isRevision: false, level: files.candidates.scene_assessment.congestion_level });
    });
  }
  if (files.revisions && !files.revisions.__corrupted) {
    (files.revisions.revisions || []).forEach(function (r) {
      out.push({ where: 'revisions/' + r.candidate_id, doc: r.decision, strategy: r.strategy,
                 isRevision: true, level: null });
    });
  }
  if (fin && fin.selected_decision) {
    out.push({ where: 'final/selected', doc: fin.selected_decision, strategy: null,
               isRevision: selectedIsRevision, level: null });
  }
  if (files.finalDecision) {
    out.push({ where: 'finalDecision', doc: files.finalDecision, strategy: null,
               isRevision: selectedIsRevision, level: null });
  }
  return out;
}

/* 所有校验结果行（含初始 + 修订）。有 _ToT最终.json 时以它为准，避免与 _ToT验证.json 重复计数 */
function allValidationRows(ev) {
  const files = ev.files || {};
  const rows = [];
  const fin = files.final && !files.final.__corrupted ? files.final : null;
  if (fin) {
    (fin.initial_validation_results || []).forEach(function (r) { rows.push({ src: 'final.initial', row: r }); });
    (fin.revised_validation_results || []).forEach(function (r) { rows.push({ src: 'final.revised', row: r }); });
    return rows;
  }
  if (files.validation && !files.validation.__corrupted) {
    (files.validation.results || []).forEach(function (r) { rows.push({ src: 'validation', row: r }); });
  }
  return rows;
}

function deepCollectSchemaVersions(node, out, seen) {
  if (!node || typeof node !== 'object') { return; }
  if (seen.indexOf(node) >= 0) { return; }
  seen.push(node);
  if (typeof node.schema_version === 'string') { out.push(node.schema_version); }
  if (typeof node.flow_schema_version === 'string') { out.push(node.flow_schema_version); }
  Object.keys(node).forEach(function (k) { deepCollectSchemaVersions(node[k], out, seen); });
}

/* ================================================================== 1 */
begin(1, '所有 schema_version 均在 TRIP.SCHEMA_WHITELIST 内');
const WHITELIST = {
  'traffic-observation-v1': 1, 'traffic-observation-group-v1': 1, 'flow-v2': 1,
  'congestion-analysis-v1': 1, 'event-link-v1': 1, 'tot-candidates-v1': 1,
  'tot-validation-v1': 1, 'tot-revisions-v1': 1, 'stake-control-v1': 1,
  'tot-final-v1': 1, 'camera-channel-v1': 1, 'stake-map-v2': 1
};
const EXPECTED = {
  observation: 'traffic-observation-group-v1', analysis: 'congestion-analysis-v1',
  link: 'event-link-v1', candidates: 'tot-candidates-v1', validation: 'tot-validation-v1',
  revisions: 'tot-revisions-v1', final: 'tot-final-v1', finalDecision: 'stake-control-v1'
};
/* D.3 边界场景 EVT-008 故意注入的 schema 不匹配（验收点：标「数据版本不兼容」） */
const INTENTIONAL_MISMATCH = { 'EVT-008': { final: 'tot-final-v2' } };

const allVersions = [];
/* 非事件模块必须全部命中白名单 */
const moduleVersions = [];
deepCollectSchemaVersions({
  meta: M.meta, system: M.system, cameras: M.cameras, corridors: M.corridors,
  traffic: M.traffic, tot: M.tot, operations: M.operations, agent: M.agent, plans: M.plans
}, moduleVersions, []);
moduleVersions.forEach(function (v) {
  allVersions.push(v);
  if (!WHITELIST[v]) { fail('非事件模块出现白名单外的 schema_version：' + v); }
});
/* 事件模块：逐事件逐角色扫描 */
M.eventOrder.forEach(function (id) {
  const ev = M.events[id];
  Object.keys(ev.files).forEach(function (role) {
    const payload = ev.files[role];
    if (!payload || payload.__corrupted) { return; }
    const found = [];
    deepCollectSchemaVersions(payload, found, []);
    found.forEach(function (v) {
      allVersions.push(v);
      if (WHITELIST[v]) { return; }
      const intentional = INTENTIONAL_MISMATCH[id] && INTENTIONAL_MISMATCH[id][role] === v;
      if (intentional) {
        note(id + '.' + role + ' 故意使用 ' + v + '（D.3 EVT-008 边界场景，验收点：标「数据版本不兼容」）');
      } else {
        fail(id + '.' + role + ' 出现白名单外的 schema_version：' + v);
      }
    });
  });
});
note('共扫描到 ' + allVersions.length + ' 处 schema_version，去重后 ' +
  Object.keys(allVersions.reduce(function (a, v) { a[v] = 1; return a; }, {})).join(' / '));
/* 角色期望版本 */
M.eventOrder.forEach(function (id) {
  const ev = M.events[id];
  Object.keys(EXPECTED).forEach(function (role) {
    const p = ev.files[role];
    if (!p || p.__corrupted) { return; }
    if (p.schema_version !== EXPECTED[role]) {
      if (INTENTIONAL_MISMATCH[id] && INTENTIONAL_MISMATCH[id][role] === p.schema_version) { return; }
      fail(id + '.' + role + ' 期望 ' + EXPECTED[role] + '，实际 ' + p.schema_version);
    }
  });
});

/* ================================================================== 2 */
begin(2, 'verdict ∈ {pass, revise, reject}；status ∈ {selected, no_safe_plan}');
const VERDICTS = { pass: 1, revise: 1, reject: 1 };
const FINAL_STATUS = { selected: 1, no_safe_plan: 1 };
let verdictCount = 0;
M.eventOrder.forEach(function (id) {
  allValidationRows(M.events[id]).forEach(function (x) {
    verdictCount++;
    check(VERDICTS[x.row.verdict] === 1, id + ' ' + x.row.candidate_id + ' 非法 verdict：' + x.row.verdict);
  });
  const fin = M.events[id].files.final;
  if (fin && !fin.__corrupted) {
    check(FINAL_STATUS[fin.status] === 1, id + ' 非法 final.status：' + fin.status);
  }
  const link = M.events[id].files.link;
  if (link) { check(link.status === 'suppressed_duplicate', id + ' 非法 link.status：' + link.status); }
});
note('校验 ' + verdictCount + ' 条 verdict');

/* ================================================================== 3 */
begin(3, 'congestion_level ∈ {light, medium, heavy}；severity ∈ {none, medium, high}');
const LEVELS = { light: 1, medium: 1, heavy: 1 };
const SEVERITY = { none: 1, medium: 1, high: 1 };
const TYPES = { congestion: 1, none: 1 };
let sceneCount = 0;
M.eventOrder.forEach(function (id) {
  const ev = M.events[id];
  ['observation', 'analysis', 'candidates', 'validation', 'final'].forEach(function (role) {
    const p = ev.files[role];
    if (!p || p.__corrupted) { return; }
    const scenes = [];
    if (p.scene_assessment) { scenes.push(p.scene_assessment); }
    (p.candidates || []).forEach(function (c) { if (c.decision && c.decision.scene_assessment) { scenes.push(c.decision.scene_assessment); } });
    scenes.forEach(function (s) {
      sceneCount++;
      check(LEVELS[s.congestion_level] === 1, id + '.' + role + ' 非法 congestion_level：' + s.congestion_level);
      check(SEVERITY[s.severity] === 1, id + '.' + role + ' 非法 severity：' + s.severity);
      check(TYPES[s.incident_type] === 1, id + '.' + role + ' 非法 incident_type：' + s.incident_type);
      check(Array.isArray(s.affected_lanes) && s.affected_lanes.length === 0, id + '.' + role + ' affected_lanes 必须恒为 []');
      check(s.blocked_lane_count === 0, id + '.' + role + ' blocked_lane_count 必须恒为 0');
      check(s.blocking_degree === 'none', id + '.' + role + ' blocking_degree 必须恒为 none');
      const expectSeverity = s.congestion_level === 'heavy' ? 'high' : (s.congestion_level === 'medium' ? 'medium' : 'none');
      check(s.severity === expectSeverity, id + '.' + role + ' severity 应为 ' + expectSeverity + '，实际 ' + s.severity);
      const expectHas = s.congestion_level !== 'light';
      check(s.has_incident === expectHas, id + '.' + role + ' has_incident 与等级不符');
      check(s.incident_stake === (expectHas ? ev.files.observation.camera.stake : null),
        id + '.' + role + ' incident_stake 应为 ' + (expectHas ? ev.files.observation.camera.stake : 'null'));
    });
  });
});
note('校验 ' + sceneCount + ' 处 scene_assessment');

/* ================================================================== 4 */
begin(4, 'actions 通过 A.2.6 硬校验（升序、不重叠、不越事件桩号、速度 27.8/30.6、梯度方向正确）');
const STRATEGY = { conservative_smooth: 1, balanced: 1, upstream_metering: 1, llm_revision: 1 };
const FIRST_CYCLE_SPEEDS = [27.8, 30.6];
let actionCount = 0;
M.eventOrder.forEach(function (id) {
  const ev = M.events[id];
  const camera = ev.files.observation.camera;
  const eventMetre = stakeToMetre(camera.stake);
  const nanjing = camera.travel_direction === '南京方向';
  const decisions = allDecisions(ev);

  decisions.forEach(function (d) {
    const doc = d.doc;
    const where = id + ' ' + d.where;
    check(doc.schema_version === 'stake-control-v1', where + ' decision.schema_version 非法');
    check(doc.control_plan && doc.control_plan.control_interval_s === 180, where + ' control_interval_s 必须为 180');
    const planId = doc.control_plan.plan_id;
    if (d.where.indexOf('candidates/') === 0) {
      check(planId === 'tot_' + d.where.split('/')[1], where + ' plan_id 应为 tot_' + d.where.split('/')[1] + '，实际 ' + planId);
    } else if (d.where.indexOf('revisions/') === 0) {
      check(planId === d.where.split('/')[1], where + ' plan_id 应为 ' + d.where.split('/')[1] + '，实际 ' + planId);
    }
    if (d.strategy) { check(STRATEGY[d.strategy] === 1, where + ' 非法 strategy：' + d.strategy); }

    const actions = doc.control_plan.actions || [];
    check(actions.length > 0, where + ' actions 不得为空');
    let prevTo = -Infinity;
    actions.forEach(function (a, i) {
      actionCount++;
      const f = stakeToMetre(a.from_stake), t = stakeToMetre(a.to_stake);
      check(f !== null && t !== null, where + '[' + i + '] 桩号格式非法');
      check(f < t, where + '[' + i + '] from_stake 必须 < to_stake');
      check(f >= prevTo, where + '[' + i + '] 区间必须数值升序且不重叠（from=' + a.from_stake + ' < 上一区间 to）');
      prevTo = t;
      check(FIRST_CYCLE_SPEEDS.indexOf(a.speed_mps) >= 0, where + '[' + i + '] 首周期 speed_mps 只能是 27.8/30.6，实际 ' + a.speed_mps);
      if (nanjing) {
        check(t <= eventMetre, where + '[' + i + '] 南京方向 to_stake 不得越过事件桩号 ' + camera.stake);
      } else {
        check(f >= eventMetre, where + '[' + i + '] 杭州方向 from_stake 不得越过事件桩号 ' + camera.stake);
      }
      if (i > 0) {
        const prev = actions[i - 1].speed_mps;
        if (nanjing) {
          check(a.speed_mps <= prev, where + '[' + i + '] 南京方向限速梯度必须非递增（' + prev + ' → ' + a.speed_mps + '）');
        } else {
          check(a.speed_mps >= prev, where + '[' + i + '] 杭州方向限速梯度必须非递减（' + prev + ' → ' + a.speed_mps + '）');
        }
      }
    });

    /*
     * ★ 与 derive.js 同一口径的判定：按「沿行车方向的入口桩号」排序后，限速必须非递增。
     *   设计文档 :436（traci_vsl_runner.py 实际规则）两个方向一致 —— 越靠近瓶颈限速越低。
     *   上面的「桩号升序」判据只是它的等价写法，这里按行车顺序再独立判一次，
     *   防止「自检通过但 UI 误报」再次发生（验收 P2-4）。
     */
    const travel = actions.slice().sort(function (x, y) {
      const ex = nanjing ? stakeToMetre(x.from_stake) : stakeToMetre(x.to_stake);
      const ey = nanjing ? stakeToMetre(y.from_stake) : stakeToMetre(y.to_stake);
      return nanjing ? (ex - ey) : (ey - ex);
    });
    for (let t = 1; t < travel.length; t++) {
      check(travel[t].speed_mps <= travel[t - 1].speed_mps + 1e-9,
        where + ' 沿行车方向限速必须非递增：' + travel[t - 1].from_stake + '→' + travel[t - 1].to_stake +
        '（' + travel[t - 1].speed_mps + ' m/s）之后出现更高的 ' + travel[t].speed_mps + ' m/s');
    }
  });

  /* medium/heavy 必须恰好 3 个候选，且区间签名互不相同 */
  const cand = ev.files.candidates;
  if (cand && !cand.__corrupted) {
    const level = cand.scene_assessment.congestion_level;
    if (level === 'medium' || level === 'heavy') {
      check((cand.candidates || []).length === 3, id + ' ' + level + ' 必须恰好 3 个候选');
      const sigs = (cand.candidates || []).map(function (c) {
        return (c.decision.control_plan.actions || []).map(function (a) {
          return a.from_stake + '>' + a.to_stake + '@' + a.speed_mps;
        }).join('|');
      });
      check(new Set(sigs).size === sigs.length, id + ' 三个候选的区间签名必须互不相同');
      (cand.candidates || []).forEach(function (c) {
        check(/^candidate_[123]$/.test(c.candidate_id), id + ' candidate_id 非法：' + c.candidate_id);
      });
    }
  }
  /* reasoning 文案 */
  decisions.forEach(function (d) {
    const expect = d.isRevision ? '根据SUMO反馈由大模型修订，待复验' : '由大模型生成限速动作，待SUMO验证';
    check(d.doc.control_plan.reasoning === expect, id + ' ' + d.where + ' reasoning 文案不符：' + d.doc.control_plan.reasoning);
  });
});
note('校验 ' + actionCount + ' 条 action');

/* ================================================================== 5 */
begin(5, 'combined_score 与 A.2.15 公式一致；非 pass 行为 0.0');
const W = { semantic: RUNTIME.semantic_weight, simulation: RUNTIME.simulation_weight, stability: RUNTIME.stability_weight };
const totalW = W.semantic + W.simulation + W.stability;
let combinedCount = 0;
M.eventOrder.forEach(function (id) {
  allValidationRows(M.events[id]).forEach(function (x) {
    combinedCount++;
    const r = x.row;
    const where = id + ' ' + r.candidate_id;
    const combined = (W.semantic * r.semantic_score + W.simulation * r.simulation_score + W.stability * 1.0) / Math.max(1e-9, totalW);
    if (r.verdict === 'pass') {
      check(near(r.combined_score, combined, 1e-4), where + ' combined_score 应为 ' + combined.toFixed(4) + '，实际 ' + r.combined_score);
    } else {
      check(r.combined_score === 0.0, where + ' 非 pass 行 combined_score 必须为 0.0，实际 ' + r.combined_score);
    }
  });
});
/* semantic_score 与四维评分一致 */
M.eventOrder.forEach(function (id) {
  const ev = M.events[id];
  const cand = ev.files.candidates;
  const revs = ev.files.revisions;
  const map = {};
  if (cand && !cand.__corrupted) {
    (cand.candidates || []).forEach(function (c) { map[c.candidate_id] = c.semantic_evaluation; });
  }
  if (revs && !revs.__corrupted) {
    (revs.revisions || []).forEach(function (r) { map[r.candidate_id] = r.semantic_evaluation; });
  }
  allValidationRows(ev).forEach(function (x) {
    const se = map[x.row.candidate_id];
    if (!se) { return; }
    const expect = 0.35 * se.goal_alignment / 4 + 0.25 * se.state_consistency / 4 +
      0.20 * se.causal_logic / 4 + 0.20 * se.field_completeness / 4;
    check(near(x.row.semantic_score, expect, 1e-4),
      id + ' ' + x.row.candidate_id + ' semantic_score 应为 ' + expect.toFixed(4) + '，实际 ' + x.row.semantic_score);
  });
});
note('校验 ' + combinedCount + ' 行 combined_score / semantic_score');

/* ================================================================== 6 */
begin(6, 'simulation_score == performance_score（单场景）');
let scenarioCount = 0;
M.eventOrder.forEach(function (id) {
  allValidationRows(M.events[id]).forEach(function (x) {
    const r = x.row;
    const list = r.scenario_results || [];
    scenarioCount += list.length;
    check(list.length === 1, id + ' ' + r.candidate_id + ' 当前链路应只有 1 个场景，实际 ' + list.length);
    if (list.length === 1) {
      check(near(r.simulation_score, list[0].performance_score, 1e-4),
        id + ' ' + r.candidate_id + ' simulation_score(' + r.simulation_score + ') ≠ performance_score(' + list[0].performance_score + ')');
      check(list[0].profile.profile_id === 'observed_short_window', id + ' profile_id 应为 observed_short_window');
      check(list[0].profile.weight === 1.0, id + ' profile.weight 应为 1.0');
      /* robust_score = 0.7*weighted + 0.3*worst，单场景时等于自身 */
      check(near(r.simulation_score, 0.7 * list[0].performance_score + 0.3 * list[0].performance_score, 1e-4),
        id + ' ' + r.candidate_id + ' robust_score 公式不符');
    }
  });
});
note('校验 ' + scenarioCount + ' 个 scenario_result');

/* ================================================================== 7 */
begin(7, 'ranking 长度 = len(initial) + len(revised)，排序符合 (pass, simulation_score) 降序');
M.eventOrder.forEach(function (id) {
  const fin = M.events[id].files.final;
  if (!fin || fin.__corrupted) { return; }
  const initial = fin.initial_validation_results || [];
  const revised = fin.revised_validation_results || [];
  const ranking = fin.ranking || [];
  check(ranking.length === initial.length + revised.length,
    id + ' ranking 长度 ' + ranking.length + ' ≠ ' + initial.length + '+' + revised.length);
  for (let i = 1; i < ranking.length; i++) {
    const a = ranking[i - 1], b = ranking[i];
    const pa = a.verdict === 'pass' ? 1 : 0, pb = b.verdict === 'pass' ? 1 : 0;
    const ok = pa > pb || (pa === pb && a.simulation_score >= b.simulation_score);
    check(ok, id + ' ranking 排序不符：' + a.candidate_id + '(' + a.verdict + ',' + a.simulation_score + ') 在 ' +
      b.candidate_id + '(' + b.verdict + ',' + b.simulation_score + ') 之前');
  }
  /* selected = pass 中 combined_score 最大者 */
  const passes = ranking.filter(function (r) { return r.verdict === 'pass'; });
  if (passes.length) {
    const best = passes.reduce(function (m, r) { return r.combined_score > m.combined_score ? r : m; }, passes[0]);
    check(fin.selected_candidate_id === best.candidate_id,
      id + ' selected_candidate_id 应为 ' + best.candidate_id + '，实际 ' + fin.selected_candidate_id);
    check(fin.status === 'selected', id + ' 有 pass 时 status 应为 selected');
    check(!!fin.selected_decision && !!fin.selected_scores, id + ' selected 时 selected_decision / selected_scores 不得为空');
  } else {
    check(fin.selected_candidate_id === null, id + ' 无 pass 时 selected_candidate_id 应为 null');
    check(fin.selected_decision === null, id + ' 无 pass 时 selected_decision 应为 null');
    check(fin.selected_scores === null, id + ' 无 pass 时 selected_scores 应为 null');
    check(fin.status === 'no_safe_plan', id + ' 无 pass 时 status 应为 no_safe_plan');
  }
  note(id + ' ranking=' + ranking.map(function (r) { return r.candidate_id + ':' + r.verdict; }).join(' > '));
});

/* ================================================================== 8 */
begin(8, 'spatial_observations 的 role 顺序为 upstream/incident/downstream，且 incident.camera == 顶层 camera');
M.eventOrder.forEach(function (id) {
  const obs = M.events[id].files.observation;
  if (!obs) { return; }
  const roles = (obs.spatial_observations || []).map(function (s) { return s.role; });
  check(roles.join(',') === 'upstream,incident,downstream', id + ' role 顺序为 ' + roles.join(','));
  const inc = (obs.spatial_observations || []).filter(function (s) { return s.role === 'incident'; })[0];
  if (inc) {
    check(inc.camera.camera_id === obs.camera.camera_id, id + ' incident.camera 与顶层 camera 不一致');
    check(inc.camera.stake === obs.camera.stake, id + ' incident.camera.stake 与顶层不一致');
    check(inc.camera_folder === obs.camera_folder, id + ' incident.camera_folder 与顶层不一致');
    /* 事件球机必须是 stationary_ratio 最大者（group_observations.py 规则） */
    const ratios = (obs.spatial_observations || []).map(function (s) { return s.aggregate.stationary_ratio; });
    check(inc.aggregate.stationary_ratio === Math.max.apply(null, ratios),
      id + ' 事件球机 stationary_ratio 必须是三者最大');
  }
  check(obs.capture_minute_epoch === Math.floor(Date.parse(obs.generated_at.replace(' ', 'T')) / 60000),
    id + ' capture_minute_epoch 与 generated_at 不一致');
});

/* ================================================================== 9 */
begin(9, 'frame_metrics 长度 12；captured_at_epoch 间隔 3~7 秒、跨度 50~65 秒');
let frameTotal = 0;
M.eventOrder.forEach(function (id) {
  const obs = M.events[id].files.observation;
  if (!obs) { return; }
  (obs.spatial_observations || []).forEach(function (so) {
    const frames = so.frame_metrics || [];
    check(frames.length === 12, id + ' ' + so.role + ' frame_metrics 长度 ' + frames.length + ' ≠ 12');
    frameTotal += frames.length;
    for (let i = 1; i < frames.length; i++) {
      const gap = frames[i].captured_at_epoch - frames[i - 1].captured_at_epoch;
      check(gap >= 3 && gap <= 7, id + ' ' + so.role + ' 第 ' + i + ' 帧间隔 ' + gap.toFixed(2) + 's 不在 3~7s');
    }
    const span = frames[frames.length - 1].captured_at_epoch - frames[0].captured_at_epoch;
    check(span >= 50 && span <= 65, id + ' ' + so.role + ' 跨度 ' + span.toFixed(2) + 's 不在 50~65s');
    check(near(so.capture_span_s, span, 0.002), id + ' ' + so.role + ' capture_span_s 与帧时间戳不符');
    frames.forEach(function (f, i) {
      check(Array.isArray(f.detections), id + ' ' + so.role + '[' + i + '] detections 必须是数组');
      check(typeof f.vehicle_count === 'number' && f.vehicle_count >= 0, id + ' ' + so.role + '[' + i + '] vehicle_count 非法');
      check(f.box_occupancy >= 0 && f.box_occupancy <= 1, id + ' ' + so.role + '[' + i + '] box_occupancy 越界');
      const sum = Object.keys(f.class_counts).reduce(function (a, k) { return a + f.class_counts[k]; }, 0);
      check(sum === f.vehicle_count, id + ' ' + so.role + '[' + i + '] class_counts 之和 ≠ vehicle_count');
      check(/^EVT-\d{3}[A-C]?_(upstream|incident|downstream)-\d{2}\.png$/.test(f.file_name),
        id + ' ' + so.role + '[' + i + '] file_name 格式非法：' + f.file_name);
    });
    check(so.source_images.length === 3, id + ' ' + so.role + ' source_images 应为 3 张');
    check(so.source_images.map(function (s) { return s.sequence; }).join(',') === '1,2,3',
      id + ' ' + so.role + ' source_images.sequence 应为 1,2,3');
    check(so.source_images.every(function (s) { return s.camera_folder === so.camera_folder; }),
      id + ' ' + so.role + ' source_images.camera_folder 不一致');
  });
});
note('共校验 ' + frameTotal + ' 帧');

/* ================================================================== 10 */
begin(10, 'flow_veh_per_hour_per_direction ∈ [60, 3600]（estimated 时）');
let flowCount = 0;
function checkFlow(where, flow) {
  if (!flow) { return; }
  flowCount++;
  check(flow.status === 'estimated' || flow.status === 'unknown', where + ' 非法 flow.status：' + flow.status);
  if (flow.status === 'estimated') {
    const v = flow.flow_veh_per_hour_per_direction;
    check(v >= 60 && v <= 3600, where + ' 流量 ' + v + ' 不在 [60, 3600]');
    check(flow.method === 'calibrated_line_crossings_v1', where + ' method 应为 calibrated_line_crossings_v1');
    check(near(v, flow.crossings * 3600 / flow.observation_span_s, 0.06),
      where + ' 流量与 crossings/span 不符：' + flow.crossings + ' / ' + flow.observation_span_s);
    check(flow.forecast_horizon_s === 180 && flow.forecast_method === 'recent_flow_persistence', where + ' 预测字段不符');
  } else {
    check(typeof flow.reason === 'string' && flow.reason.length > 0, where + ' unknown 必须带 reason');
  }
}
M.eventOrder.forEach(function (id) {
  const obs = M.events[id].files.observation;
  if (!obs) { return; }
  checkFlow(id + '.flow_prediction', obs.flow_prediction);
  Object.keys(obs.flow_measurements || {}).forEach(function (role) {
    checkFlow(id + '.flow_measurements.' + role, obs.flow_measurements[role]);
  });
  (obs.spatial_observations || []).forEach(function (so) {
    checkFlow(id + '.' + so.role + '.flow_estimate', so.flow_estimate);
  });
  /* profiles 仅在 estimated 且 60~3600 时注入 */
  ['analysis', 'candidates', 'validation', 'final'].forEach(function (role) {
    const p = M.events[id].files[role];
    if (!p || p.__corrupted) { return; }
    const ctx = p.traffic_context || p.traffic_observation;
    if (!ctx) { return; }
    const flow = ctx.flow_prediction;
    const shouldHave = flow && flow.status === 'estimated' &&
      flow.flow_veh_per_hour_per_direction >= 60 && flow.flow_veh_per_hour_per_direction <= 3600;
    check(!!ctx.profiles === shouldHave, id + '.' + role + ' profiles 注入条件不符');
    if (ctx.profiles) {
      check(ctx.profiles.length === 1, id + '.' + role + ' profiles 应只有 1 项');
      check(ctx.profiles[0].source === 'calibrated_line_crossings_v1', id + '.' + role + ' profiles[0].source 不符');
      check(ctx.profiles[0].flow_veh_per_hour_per_direction === flow.flow_veh_per_hour_per_direction,
        id + '.' + role + ' profiles[0] 流量与 flow_prediction 不一致');
    }
    check(ctx.source === 'yolo_three_frame_observation', id + '.' + role + ' traffic_context.source 不符');
    check(!!ctx.spatial_observations && ctx.spatial_observations.length === 3, id + '.' + role + ' traffic_context.spatial_observations 应为 3 项');
  });
});
note('共校验 ' + flowCount + ' 处 flow');

/* ================================================================== 11 */
begin(11, 'relative_components 各值 ∈ [0,1]，0.5 表示与基准持平');
const COMP_KEYS = ['time_loss', 'queue_growth', 'throughput', 'occupancy', 'halting'];
let compCount = 0;
M.eventOrder.forEach(function (id) {
  allValidationRows(M.events[id]).forEach(function (x) {
    const r = x.row;
    const list = r.scenario_results || [];
    list.forEach(function (sr) {
      const comps = sr.relative_components || {};
      const hard = sr.metrics.collisions > 0 || sr.metrics.teleports > 0 || sr.metrics.emergency_stops > 10;
      if (hard) {
        check(Object.keys(comps).length === 0, id + ' ' + r.candidate_id + ' 硬拒绝时 relative_components 应为空');
        check(sr.performance_score === 0.0, id + ' ' + r.candidate_id + ' 硬拒绝时 performance_score 应为 0.0');
        return;
      }
      COMP_KEYS.forEach(function (k) {
        compCount++;
        const v = comps[k];
        check(typeof v === 'number' && v >= 0 && v <= 1, id + ' ' + r.candidate_id + ' ' + k + ' 越界：' + v);
      });
      /* 0.5 表示持平：复算 _relative_component */
      const b = sr.baseline_metrics, m = sr.metrics;
      const pairs = [
        ['time_loss', m.time_loss_area_per_step, b.time_loss_area_per_step, RUNTIME.validation.time_loss_scale_per_step, true],
        ['queue_growth', m.queue_growth_vehicles, b.queue_growth_vehicles, RUNTIME.validation.queue_growth_scale_vehicles, true],
        ['throughput', m.throughput_vehicles, b.throughput_vehicles, RUNTIME.validation.throughput_scale_vehicles, false],
        ['occupancy', m.mean_occupancy_percent, b.mean_occupancy_percent, RUNTIME.validation.occupancy_scale_percent, true],
        ['halting', m.mean_halting_vehicles, b.mean_halting_vehicles, RUNTIME.validation.halting_scale_vehicles, true]
      ];
      pairs.forEach(function (p) {
        const improvement = p[4] ? (p[2] - p[1]) : (p[1] - p[2]);
        const reference = Math.max(Math.abs(p[2]), 0.05 * Math.abs(p[3]), 1e-6);
        const expect = Math.min(1.0, Math.max(0.0, 0.5 + 0.5 * improvement / reference));
        check(near(comps[p[0]], expect, 1e-4),
          id + ' ' + r.candidate_id + ' ' + p[0] + ' 应为 ' + expect.toFixed(4) + '，实际 ' + comps[p[0]]);
      });
      /* score = 0.30*tl + 0.25*qg + 0.25*tp + 0.10*oc + 0.10*ha */
      const expectScore = 0.30 * comps.time_loss + 0.25 * comps.queue_growth + 0.25 * comps.throughput +
        0.10 * comps.occupancy + 0.10 * comps.halting;
      check(near(sr.performance_score, expectScore, 1e-4),
        id + ' ' + r.candidate_id + ' performance_score 应为 ' + expectScore.toFixed(4) + '，实际 ' + sr.performance_score);
    });
  });
});
note('共校验 ' + compCount + ' 个 relative_component');

/* ================================================================== 12 */
begin(12, '14 路球机与 camera_channels.json / stake_config.json 完全一致');
check(M.cameras.length === 14, '球机数量应为 14，实际 ' + M.cameras.length);
const byChannel = {};
CHANNELS.channels.forEach(function (c) { byChannel[c.folder] = c; });
const byId = {};
STAKE_CONFIG.cameras.forEach(function (c) { byId[c.camera_id] = c; });
M.cameras.forEach(function (c) {
  const ch = byChannel[c.channel];
  const sc = byId[c.cameraId];
  check(!!ch, c.cameraId + ' 在 camera_channels.json 中不存在（channel=' + c.channel + '）');
  check(!!sc, c.cameraId + ' 在 stake_config.json 中不存在');
  if (ch) {
    check(ch.stake === c.stake, c.cameraId + ' stake 与 camera_channels.json 不一致');
    check(ch.travel_direction === c.travelDirection, c.cameraId + ' travel_direction 不一致');
    check(ch.folder === c.channel, c.cameraId + ' folder 不一致');
  }
  if (sc) {
    check(sc.stake === c.stake, c.cameraId + ' stake 与 stake_config.json 不一致');
    check(sc.corridor_id === c.corridorId, c.cameraId + ' corridor_id 不一致');
    check(sc.carriageway === c.carriageway, c.cameraId + ' carriageway 不一致');
    check(sc.travel_direction === c.travelDirection, c.cameraId + ' travel_direction 与 stake_config 不一致');
  }
});
/* 走廊 */
check(Object.keys(STAKE_CONFIG.corridors).length === 2, '走廊数量应为 2');
M.corridors.items.forEach(function (co) {
  const cfg = STAKE_CONFIG.corridors[co.corridorId];
  check(!!cfg, '走廊 ' + co.corridorId + ' 不存在');
  if (cfg) {
    check(cfg.carriageway === co.carriageway, co.corridorId + ' carriageway 不一致');
    check(cfg.travel_direction === co.travelDirection, co.corridorId + ' travel_direction 不一致');
    check(cfg.net_metres_per_stake_metre === co.netMetresPerStakeMetre, co.corridorId + ' net_metres_per_stake_metre 不一致');
    check(JSON.stringify(cfg.corridor_edges) === JSON.stringify(co.corridorEdges), co.corridorId + ' corridor_edges 不一致');
  }
  const table = STAKE_TABLE.corridors[co.corridorId];
  check(!!table, 'stake_table 缺少走廊 ' + co.corridorId);
  if (table) {
    check(JSON.stringify(table['桩号范围']) === JSON.stringify(co.stakeRange), co.corridorId + ' 桩号范围不一致');
    check(table['走廊总长m'] === co.totalLengthM, co.corridorId + ' 走廊总长不一致');
  }
  /* 走廊内球机按行车方向排序 */
  const cams = co.cameraIds.map(function (cid) { return M.cameras.filter(function (x) { return x.cameraId === cid; })[0]; });
  const asc = co.travelDirection !== '杭州方向';
  for (let i = 1; i < cams.length; i++) {
    const ok = asc ? cams[i].stakeMetre > cams[i - 1].stakeMetre : cams[i].stakeMetre < cams[i - 1].stakeMetre;
    check(ok, co.corridorId + ' 球机未按行车方向排序：' + cams[i - 1].stake + ' → ' + cams[i].stake);
  }
});
note('14 路球机、2 条走廊与真实配置逐字段一致');

/* ================================================================== 13 */
begin(13, '每条 actions 的桩号落在对应走廊的桩号范围内');
const RANGE = {};
Object.keys(STAKE_TABLE.corridors).forEach(function (k) {
  const r = STAKE_TABLE.corridors[k]['桩号范围'];
  RANGE[k] = { from: stakeToMetreLoose(r[0]), to: stakeToMetreLoose(r[1]) };
});
let rangeCount = 0;
M.eventOrder.forEach(function (id) {
  const ev = M.events[id];
  const meta = M.eventMeta[id];
  const range = RANGE[meta.corridorId];
  check(!!range, id + ' 找不到走廊 ' + meta.corridorId);
  if (!range) { return; }
  allDecisions(ev).forEach(function (d) {
    (d.doc.control_plan.actions || []).forEach(function (a, i) {
      rangeCount++;
      const f = stakeToMetre(a.from_stake), t = stakeToMetre(a.to_stake);
      check(f >= range.from && f <= range.to, id + ' ' + d.where + '[' + i + '] from_stake ' + a.from_stake + ' 越出走廊范围');
      check(t >= range.from && t <= range.to, id + ' ' + d.where + '[' + i + '] to_stake ' + a.to_stake + ' 越出走廊范围');
    });
  });
  /* 事件桩号本身也要在范围内 */
  const em = stakeToMetre(meta.stake);
  check(em >= range.from && em <= range.to, id + ' 事件桩号 ' + meta.stake + ' 越出走廊范围');
});
note('共校验 ' + rangeCount + ' 条 action 的桩号范围');

/* ================================================================== 14 */
begin(14, 'EVT-002 无 _最终决策.json；EVT-003/004 无 _ToT候选.json');
check(!M.events['EVT-002'].files.finalDecision, 'EVT-002 不应有 _最终决策.json');
check(M.events['EVT-002'].files.final.status === 'no_safe_plan', 'EVT-002 final.status 应为 no_safe_plan');
check(!M.events['EVT-003'].files.candidates, 'EVT-003 不应有 _ToT候选.json');
check(!M.events['EVT-003'].files.validation, 'EVT-003 不应有 _ToT验证.json');
check(!M.events['EVT-003'].files.final, 'EVT-003 不应有 _ToT最终.json');
check(!!M.events['EVT-003'].files.link, 'EVT-003 应有 _事件关联.json');
check(M.events['EVT-003'].files.link.reason === '同一球机同一拥堵等级在30分钟安静期内，不重复覆盖前一决策',
  'EVT-003 link.reason 文案不符');
check(!M.events['EVT-004'].files.candidates, 'EVT-004 不应有 _ToT候选.json');
check(!M.events['EVT-004'].files.validation, 'EVT-004 不应有 _ToT验证.json');
check(!M.events['EVT-004'].files.final, 'EVT-004 不应有 _ToT最终.json');
check(!!M.events['EVT-004'].files.analysis, 'EVT-004 应有 _拥堵分析.json');
check(M.events['EVT-004'].files.analysis.scene_assessment.congestion_level === 'light', 'EVT-004 应为 light');
note('EVT-002/003/004 文件族符合 D.3 与 D.4#14');

/* ================================================================== 15 */
begin(15, '两条走廊的限速梯度（derive.js 实际派生）方向正确、轴刻度不重复、无假空档');
const corridorCovered = {};
M.eventOrder.forEach(function (id) {
  const ev = M.events[id];
  const fin = ev.files.final;
  if (!fin || fin.__corrupted || !fin.selected_decision) { return; }
  const cam = ev.files.observation.camera;
  const g = D.deriveGradient(id, D.mapDecision(fin.selected_decision), D.mapCamera(cam));
  const where = id + '（' + cam.travel_direction + ' · ' + cam.corridor_id + '）';
  corridorCovered[cam.corridor_id] = (corridorCovered[cam.corridor_id] || 0) + 1;
  const segs = g.segments;

  /* 1. 沿行车方向限速不得递增（两个方向同一规则） */
  const dirWarn = (g.warnings || []).filter(function (w) { return /限速应非递增/.test(w); });
  check(dirWarn.length === 0, where + ' 出现方向告警：' + dirWarn.join(' / '));

  /* 2. 轴刻度 = 段数 + 1，互不重复，且等于各段的入口 / 末段出口 */
  check(g.axisTicks.length === segs.length + 1,
    where + ' axisTicks 长度应为段数+1，实际 ' + g.axisTicks.length + ' / ' + segs.length);
  check(new Set(g.axisTicks).size === g.axisTicks.length,
    where + ' axisTicks 出现重复：' + g.axisTicks.join(' | '));
  for (let i = 0; i < segs.length; i++) {
    check(g.axisTicks[i] === segs[i].entryStake,
      where + ' axisTicks[' + i + '] 应为该段沿行车方向的入口 ' + segs[i].entryStake + '，实际 ' + g.axisTicks[i]);
  }
  check(g.axisTicks[segs.length] === segs[segs.length - 1].exitStake,
    where + ' 末刻度应为最后一段的出口 ' + segs[segs.length - 1].exitStake);

  /* 3. 空档不得与任何已限速区间重叠 —— 假空档的直接判据（验收 P2-4 的 620 m 误报） */
  (g.gaps || []).forEach(function (text) {
    const m = /^(K\d+\+\d{3}) → (K\d+\+\d{3})/.exec(text);
    if (!m) { fail(where + ' 空档文案格式异常：' + text); return; }
    const a = stakeToMetre(m[1]), b = stakeToMetre(m[2]);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    segs.forEach(function (s) {
      const slo = Math.min(s.fromMetre, s.toMetre), shi = Math.max(s.fromMetre, s.toMetre);
      const overlap = Math.min(hi, shi) - Math.max(lo, slo);
      check(overlap <= 0,
        where + ' 假空档「' + text + '」与限速区间 ' + s.fromStake + '→' + s.toStake + ' 重叠 ' + overlap.toFixed(0) + ' m');
    });
  });

  note(where + ' 段数 ' + segs.length + ' · 刻度 ' + g.axisTicks.join(' | ') +
    ' · 空档 ' + (g.gaps.length ? g.gaps.join('；') : '无'));
});
check(Object.keys(corridorCovered).length === 2,
  '两条走廊都必须有带最终方案的事件用于梯度自检，实际覆盖：' + Object.keys(corridorCovered).join(' / '));
note('覆盖走廊：' + Object.keys(corridorCovered).map(function (k) { return k + '×' + corridorCovered[k]; }).join('，'));

/* ================================================================== 16 */
begin(16, '截图任务 ↔ 通道引用、目录精确一致、五态与 progress 自洽');
const CAP = M.capture;
const CHANNEL_FOLDERS = {};
CHANNELS.channels.forEach(function (c) { CHANNEL_FOLDERS[c.folder] = c; });
const TASK_STATES = { not_started: 1, running: 1, paused: 1, failed: 1, completed: 1 };
const VBOUNDS = D.virtualScreenBounds(CAP.config.virtualScreens);
check(!!VBOUNDS, '虚拟屏幕并集必须可计算');
check(VBOUNDS && VBOUNDS.x < 0, '多屏场景必须包含负坐标（虚拟屏幕 x<0）');
const seenFolders = {};
CAP.tasks.forEach(function (t) {
  check(!!CHANNEL_FOLDERS[t.channelFolder], t.taskId + ' 通道未登记：' + t.channelFolder);
  check(t.outputSubdir === t.channelFolder,
    t.taskId + ' outputSubdir 必须精确等于 channelFolder（实际 ' + t.outputSubdir + '）');
  check(CAP.config.approvedRoots.indexOf(t.outputRoot) >= 0,
    t.taskId + ' outputRoot 不在批准根目录内：' + t.outputRoot);
  check(t.intervalMs === D.FIXED_INTERVAL_MS, t.taskId + ' intervalMs 必须为 5000');
  check(!!TASK_STATES[t.state], t.taskId + ' 非法状态：' + t.state);
  check(!seenFolders[t.channelFolder],
    t.taskId + ' 与其他任务重复绑定通道 ' + t.channelFolder);
  seenFolders[t.channelFolder] = t.taskId;

  const norm = D.normalizeRegion(t.region, CAP.config.virtualScreens);
  check(norm.ok, t.taskId + ' 区域非法：' + JSON.stringify(norm.errors));
  check(t.region.width >= 5 && t.region.height >= 5, t.taskId + ' 区域宽高不得小于 5px');

  /* 下游兼容的产物命名：<通道目录>_<yyyyMMdd_HHmmss_fff>.jpg */
  if (t.latestCapture) {
    const re = new RegExp('^' + t.channelFolder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '_\\d{8}_\\d{6}_\\d{3}\\.jpg$');
    check(re.test(t.latestCapture.fileName), t.taskId + ' 产物命名与下游不兼容：' + t.latestCapture.fileName);
    check(t.latestCapture.simulated === true, t.taskId + ' mock 图片必须标注 simulated');
  }

  /* progress 自洽：连续任务 percent 恒为 null；running 才谈新鲜度 */
  const p = D.deriveCaptureProgress(t, M.meta.refNow);
  check(p.percent === null, t.taskId + ' 连续任务不得给百分比');
  check(p.mode === 'continuous', t.taskId + ' progress.mode 应为 continuous');
  if (t.state === 'running') {
    check(p.health === 'normal' || p.health === 'stale' || p.health === 'unknown',
      t.taskId + ' 运行中任务的 health 非法：' + p.health);
  }
  if (t.state === 'failed') {
    check(!!t.lastError && t.lastError.code === 6005, t.taskId + ' 失败态必须保留 6005 失败原因');
    check(!!t.lastCaptureAt, t.taskId + ' 失败态必须保留最后成功时间');
  }
});
note('任务 ' + CAP.tasks.length + ' 个，覆盖状态：' +
  CAP.tasks.map(function (t) { return t.taskId + '=' + t.state; }).join('，'));

/* ================================================================== 17 */
begin(17, '截图 mock 覆盖规格 4.5 / 5.2 点名的边界场景');
const staleTask = CAP.tasks.filter(function (t) {
  return t.state === 'running' && D.deriveCaptureHealth(t, M.meta.refNow).health === 'stale';
});
check(staleTask.length >= 1, '必须存在「运行中但产出滞后」（running + health=stale）的任务');
check(CAP.tasks.some(function (t) { return t.state === 'failed' && t.endReason === 'runner_exited'; }),
  '必须存在「截图进程被杀后落失败态」的任务');
check(CAP.tasks.some(function (t) { return t.region.x < 0 || t.region.y < 0; }),
  '必须存在多屏负坐标区域的任务');
check(CAP.tasks.some(function (t) { return t.state === 'paused'; }), '必须存在暂停态任务');
check(CAP.tasks.some(function (t) { return t.state === 'completed' && t.endReason === 'operator_stop'; }),
  '必须存在 completed + endReason=operator_stop 的任务');
const FX = CAP.fixtures || {};
['duplicateChannel', 'wrongSubdir', 'unsupportedInterval', 'forbiddenRoot', 'freeChannel', 'negativeRegion']
  .forEach(function (k) { check(!!FX[k], 'fixtures 缺少 ' + k); });
check(!!FX.duplicateChannel && !!seenFolders[FX.duplicateChannel.channelFolder],
  'duplicateChannel 场景必须指向一个已绑定通道');
check(!!FX.freeChannel && !seenFolders[FX.freeChannel.channelFolder],
  'freeChannel 场景必须指向一个未绑定通道');
check(!!FX.wrongSubdir && FX.wrongSubdir.outputSubdir !== FX.wrongSubdir.channelFolder,
  'wrongSubdir 场景必须给出与通道目录不一致的子目录');
check(!!FX.forbiddenRoot && /\.\./.test(FX.forbiddenRoot.outputRoot),
  'forbiddenRoot 场景必须包含路径逃逸');
check(!!FX.unsupportedInterval && FX.unsupportedInterval.intervalMs !== D.FIXED_INTERVAL_MS,
  'unsupportedInterval 场景必须给出非 5000ms');
/* 日志脱敏 */
const LOG_FORBIDDEN = /香橙派|视频网电脑|root@|192\.168\.|HwHiAiUser/;
Object.keys(CAP.logs).forEach(function (tid) {
  (CAP.logs[tid] || []).forEach(function (e) {
    check(typeof e.seq === 'number' && !!e.at && !!e.level && !!e.step && !!e.message,
      tid + ' 日志项结构不完整');
    check(!LOG_FORBIDDEN.test(e.message), tid + ' 日志出现设备/会话禁词：' + e.message);
  });
});
note('边界场景：滞后 ' + staleTask.length + ' 个、失败/暂停/完成/负坐标/重复绑定/错误子目录/越白名单根均已覆盖');

/* ================================================================== 18 */
begin(18, '运行控制 mock：同步步骤、跳过语义、清理策略与分析器托管');
const RT = M.runtime;
const SYNC_STEP_KEYS = RT.sync.steps.map(function (s) { return s.key; });
['pre_cleanup', 'upload_images', 'download_results', 'upload_tot'].forEach(function (k) {
  check(SYNC_STEP_KEYS.indexOf(k) >= 0, '同步步骤缺少 ' + k);
});
check(SYNC_STEP_KEYS[0] === 'pre_cleanup', '同步第一步必须是同步前清理（副作用必须先发生）');
const skippedJobs = RT.sync.jobs.filter(function (j) { return j.outcome === 'skipped_already_running'; });
check(skippedJobs.length >= 1, '必须存在 skipped_already_running 的同步作业');
skippedJobs.forEach(function (j) {
  check(D.deriveSyncOutcome(j).succeeded === false, j.jobId + ' 跳过不得计为成功同步');
  check(j.exitCode === 0, j.jobId + ' 跳过作业的退出码应为 0（脚本直接退出）');
});
check(RT.sync.jobs.some(function (j) { return D.deriveSyncOutcome(j).succeeded === true; }),
  '必须存在真实成功的同步作业');
/* 清理策略与真实 cleanup_config.json 一致 */
const realRoots = {};
CLEANUP_CONFIG.roots.forEach(function (r) { realRoots[r.path] = r; });
check(RT.cleanup.policy.roots.length === CLEANUP_CONFIG.roots.length,
  '清理根目录数量与 cleanup_config.json 不一致');
RT.cleanup.policy.roots.forEach(function (r) {
  const real = realRoots[r.path];
  check(!!real, '清理根目录不存在于真实配置：' + r.path);
  if (real) {
    check(real.keep_hours === r.keepHours && real.max_images_per_folder === r.maxImagesPerFolder &&
      real.max_images === r.maxImages, r.path + ' 清理策略参数与真实配置不一致');
  }
});
check(!!RT.cleanup.policyHash && RT.cleanup.policyHash.length >= 6, '清理必须提供策略哈希');
check((RT.cleanup.policy.notes || []).length >= 2, '清理必须回显破坏性风险提示');
check(RT.cleanup.jobs.every(function (j) { return j.dryRun === true || j.counters.deleted >= 0; }),
  '清理作业必须区分预检与执行');
check(RT.cleanup.jobs.filter(function (j) { return j.dryRun; }).every(function (j) { return j.counters.deleted === 0; }),
  '预检作业不得删除任何文件');
/* 分析器托管 */
check(RT.analyzer.managedBy === 'supervisor', '分析器默认必须标记为外部托管（未接管）');
check(!!RT.analyzer.supervisor, '分析器必须显示托管者');
/* 作业日志脱敏 */
Object.keys(RT.logs).forEach(function (jid) {
  RT.logs[jid].forEach(function (e) {
    check(!LOG_FORBIDDEN.test(e.message), jid + ' 作业日志出现设备/会话禁词：' + e.message);
  });
});
note('同步步骤 ' + SYNC_STEP_KEYS.join(' → ') + '；跳过作业 ' + skippedJobs.length + ' 个');

/* ================================================================== 19 */
begin(19, '流水线 mock：异常类型能力与声明/有效配置对照');
const PL = M.pipeline;
const types = PL.capabilities.types;
check(types.length === 3, '异常类型卡应为 3 个（拥堵 + 两个预留）');
const avail = types.filter(function (t) { return t.available; });
check(avail.length === 1 && avail[0].anomalyType === 'congestion', '当前只有拥堵可用');
types.filter(function (t) { return !t.available; }).forEach(function (t) {
  check(t.enabled === false, t.anomalyType + ' 未接入类型必须为禁用态');
  check((t.reasons || []).length > 0, t.anomalyType + ' 未接入必须写明原因');
  check(!t.counts, t.anomalyType + ' 未接入类型不得给假数量');
  check(Object.keys(t.schemaVersions || {}).length === 0, t.anomalyType + ' 未接入类型不得声明 schema');
});
check(PL.activeMode === 'congestion', '当前有效模式必须是拥堵');
check(PL.capabilities.declared.pipelineMode === TOT_SETTINGS.pipeline_mode,
  '声明的 pipeline_mode 必须与 tot_settings.json 一致');
check(PL.capabilities.declared.threeFrameIntervalSeconds === TOT_SETTINGS.three_frame_interval_seconds,
  '声明的三帧间隔必须与 tot_settings.json 一致');
check(PL.capabilities.effective.threeFrameIntervalSeconds === 5,
  '有效三帧间隔必须是真实链路的 5 秒');
check(PL.capabilities.declared.effective === false, 'tot_settings.json 必须标记为未生效');
check((PL.capabilities.differences || []).some(function (d) { return d.key === 'threeFrameIntervalSeconds'; }),
  '声明值与有效值差异必须显式列出');
/* 未聚合观测仍然可见 */
check((PL.singleObservations || []).length >= 1, '必须提供未聚合的单球机观测（等待态可见）');
PL.singleObservations.forEach(function (o) {
  check(o.grouped === false && !!o.outcomeReason, o.observationId + ' 未聚合观测必须带原因');
  check(o.annotatedImage && o.annotatedImage.available === false && !!o.annotatedImage.reason,
    o.observationId + ' 图片不可用必须给原因，不得伪造图片');
});
note('可用类型：' + avail.map(function (t) { return t.label; }).join('、') + '；预留禁用：' +
  types.filter(function (t) { return !t.available; }).map(function (t) { return t.label; }).join('、'));

/* ================================================================== 20 */
begin(20, '统计通用不变量（不写死具体数字）');
const taskViews = CAP.tasks.map(function (t) { return D.deriveCaptureItem(t, null, M.meta.refNow); });
const stateCount = { not_started: 0, running: 0, paused: 0, failed: 0, completed: 0 };
taskViews.forEach(function (v) { stateCount[v.state] += 1; });
const stateSum = Object.keys(stateCount).reduce(function (a, k) { return a + stateCount[k]; }, 0);
check(stateSum === CAP.tasks.length, '各状态之和必须等于任务总数');
const coverage = D.deriveBindingCoverage(CAP.tasks, CHANNELS.channels.map(function (c) {
  return { folder: c.folder };
}));
check(coverage.total === CHANNELS.channels.length, '绑定覆盖率分母必须是通道总数');
check(coverage.bound + coverage.unbound + coverage.conflict === coverage.total,
  '绑定覆盖统计必须自洽');
check(coverage.bound === Object.keys(seenFolders).length, '已绑定通道数必须等于任务表去重后的通道数');
/* 时间窗质量：合法与非法各验一次 */
const goodFrames = [];
for (let i = 0; i < 12; i++) { goodFrames.push({ capturedAtEpoch: 1000 + i * 5 }); }
check(D.deriveTimeWindowQuality(goodFrames).valid === true, '12 帧 / 5 秒间隔 / 55 秒跨度应判定有效');
const badFrames = goodFrames.map(function (f, i) { return { capturedAtEpoch: f.capturedAtEpoch + (i === 5 ? 20 : 0) }; });
const badQuality = D.deriveTimeWindowQuality(badFrames);
check(badQuality.valid === false && badQuality.reasons.length > 0, '间隔超限必须判定时间窗无效并给原因');
check(D.deriveTimeWindowQuality(goodFrames.slice(0, 8)).valid === false, '帧数不足必须判定无效');
/* 流水线六阶段结构 */
const stages = D.derivePipelineStages({ tasks: taskViews, syncJobs: RT.sync.jobs, events: [] });
check(stages.length === 6, '流水线必须是六阶段');
stages.forEach(function (s) {
  check(!!s.key && !!s.name && !!s.runState && !!s.health && !!s.progress && !!s.counts,
    '阶段结构不完整：' + s.key);
  /* 连续阶段不得给百分比；有限作业阶段只有已知 completed/total 时才允许 */
  if (s.progress.mode === 'continuous') {
    check(s.progress.percent === null, s.key + ' 连续阶段不得伪造百分比');
  } else {
    check(s.progress.percent === null ||
      (s.progress.total !== null && s.progress.total > 0 && s.progress.completed !== null),
      s.key + ' 有限作业阶段只有在已知 completed/total 时才能给百分比');
  }
});
/* 作业进度：未知总数不给百分比 */
check(D.deriveJobProgress({ progress: { mode: 'steps', completed: 2, total: null } }).percent === null,
  '未知总数时 percent 必须为 null');
check(D.deriveJobProgress({ progress: { mode: 'steps', completed: 2, total: 4 } }).percent === 50,
  '已知 completed/total 时才给百分比');
note('状态分布：' + Object.keys(stateCount).map(function (k) { return k + '=' + stateCount[k]; }).join('，'));

/* ================================================================== 21 */
begin(21, '新增文件的设备禁词与外链扫描');
const NEW_FILES = [
  'web/mock/capture.js', 'web/mock/runtime.js', 'web/mock/pipeline.js',
  'web/js/api/modules/capture.js', 'web/js/api/modules/runtime.js', 'web/js/api/modules/pipeline.js',
  'web/js/api/mock/controlStore.js'
];
const FORBIDDEN_WORDS = /香橙派|视频网电脑|root@|192\.168\.|HwHiAiUser/;
const EXTERNAL = /https?:\/\/(?!127\.0\.0\.1:8788)/;
NEW_FILES.forEach(function (rel) {
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  check(!FORBIDDEN_WORDS.test(text), rel + ' 出现设备/会话/远端路径禁词');
  check(!EXTERNAL.test(text), rel + ' 出现外链（只允许 127.0.0.1:8788）');
  check(!/\bimport\s|\bexport\s+|=>|async\s+function|\?\?|\?\./.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
    rel + ' 出现 Chromium 80 基线禁用的语法（ES Module / 箭头函数 / async / ?. / ??）');
});
note('扫描 ' + NEW_FILES.length + ' 个新增文件：禁词 0、外链 0、禁用语法 0');

/* ------------------------------------------------------------------ 附加：mockNotes 声明 */
begin('附加', 'meta.mockNotes / frontEndOnlyFields 已声明');
check(Array.isArray(M.meta.mockNotes) && M.meta.mockNotes.length >= 4, 'meta.mockNotes 应至少 4 条');
check(Array.isArray(M.meta.frontEndOnlyFields) && M.meta.frontEndOnlyFields.length >= 3, 'meta.frontEndOnlyFields 应至少 3 条');
note('mockNotes ' + M.meta.mockNotes.length + ' 条，frontEndOnlyFields ' + M.meta.frontEndOnlyFields.length + ' 条');

/* ------------------------------------------------------------------ 输出 */

let failed = 0;
results.forEach(function (r) {
  const ok = r.fails.length === 0;
  if (!ok) { failed++; }
  console.log((ok ? '  ✔ ' : '  ✘ ') + '#' + r.no + '  ' + r.title);
  r.notes.forEach(function (n) { console.log('        · ' + n); });
  r.fails.forEach(function (f) { console.log('        ! ' + f); });
});

console.log('\n' + (failed === 0
  ? 'D.4 自检 ' + results.length + ' 项全部通过。'
  : 'D.4 自检有 ' + failed + ' 项未通过。'));

process.exitCode = failed === 0 ? 0 : 1;
