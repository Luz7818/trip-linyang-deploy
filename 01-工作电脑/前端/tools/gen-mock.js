#!/usr/bin/env node
/*
 * 模拟数据生成器（开发期工具，运行期不需要）。
 *
 *   node tools/gen-mock.js
 *
 * 做的事：
 *   1. 读取只读的真实配置（球机 / 走廊 / 桩号表 / 运行时评分配置），绝不编造桩号；
 *   2. 按设计文档 A 部分的真实 schema 造出 11 个事件的各阶段原始文件；
 *   3. 所有分数用 tot_sumo/pi_tot/simulation.py 与 tot_candidate_runner.py 的
 *      同一套公式现算，保证设计文档 D.4 第 5 项「数值自洽」；
 *   4. 写成 web/mock/*.js（window.TRIP_MOCK = window.TRIP_MOCK || {}），
 *      file:// 双击可用，绝不用 fetch 读 .json。
 *
 * 参考时间固定为 2026-12-07 20:15:03（与设计文档示例一致），
 * 这样 10/15/30 分钟阈值推导出的状态不随真实时钟漂移。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HERE = __dirname;
const ROOT = path.resolve(HERE, '..');                 // 01-工作电脑/前端/
const DEPLOY = path.resolve(ROOT, '..');                // 01-工作电脑/
const PI_DEPLOY = path.resolve(DEPLOY, '..', '02-香橙派');
const OUT = path.join(ROOT, 'web', 'mock');

const REF_NOW = '2026-12-07 20:15:03';
const GENERATED_AT = '2026-12-07 20:15:03';

/* ------------------------------------------------------------------ 读取真实配置 */

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
}

const CHANNELS = readJson(path.join(DEPLOY, '工作电脑部署包', 'camera_channels.json'));
const PI_CONFIG = readJson(path.join(PI_DEPLOY, 'config.json'));
const STAKE_CONFIG = readJson(path.join(PI_DEPLOY, '桩号决策链路', 'stake_config.json'));
const STAKE_TABLE = readJson(path.join(PI_DEPLOY, '桩号决策链路', 'stake_table.json'));
const RUNTIME = readJson(path.join(PI_DEPLOY, '桩号决策链路', 'tot_runtime_config.json'));

const V = RUNTIME.validation;

/* ------------------------------------------------------------------ 小工具 */

function pad(n, len) { let s = String(n); while (s.length < (len || 2)) { s = '0' + s; } return s; }
function r2(v) { return Math.round(v * 100) / 100; }
function r3(v) { return Math.round(v * 1000) / 1000; }
function r4(v) { return Math.round(v * 10000) / 10000; }
function r6(v) { return Math.round(v * 1000000) / 1000000; }

function stakeToMetre(s) {
  const m = /^K(\d+)\+(\d{3})$/.exec(String(s || ''));
  return m ? Number(m[1]) * 1000 + Number(m[2]) : null;
}

function parseTime(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(String(text || ''));
  if (!m) { return null; }
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), Number(m[6])).getTime() / 1000;
}

function fmtEpoch(epoch) {
  const d = new Date(epoch * 1000);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

/* 确定性伪随机（mulberry32） */
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedOf(text) {
  return crypto.createHash('sha256').update(String(text)).digest().readUInt32BE(0);
}

/* ------------------------------------------------------------------ 球机登记表 */

const CAMERAS = STAKE_CONFIG.cameras.map(function (sc) {
  const extra = PI_CONFIG.cameras[sc.channel] || {};
  const corridor = STAKE_CONFIG.corridors[sc.corridor_id] || {};
  return {
    cameraId: sc.camera_id,
    stake: sc.stake,
    stakeMetre: stakeToMetre(sc.stake),
    road: extra.road || STAKE_CONFIG.road,
    carriageway: sc.carriageway,
    travelDirection: sc.travel_direction,
    corridorId: sc.corridor_id,
    channel: sc.channel,
    folder: sc.channel,
    netMetresPerStakeMetre: corridor.net_metres_per_stake_metre
  };
});

const CAMERA_BY_STAKE = {};
CAMERAS.forEach(function (c) { CAMERA_BY_STAKE[c.stake] = c; });

function cam(stake) {
  const c = CAMERA_BY_STAKE[stake];
  if (!c) { throw new Error('未登记的桩号：' + stake); }
  return c;
}

function cameraPayload(c) {
  return {
    camera_id: c.cameraId,
    stake: c.stake,
    road: c.road,
    carriageway: c.carriageway,
    travel_direction: c.travelDirection,
    corridor_id: c.corridorId
  };
}

/* 走廊内按行车方向排序 */
function corridorCameras(corridorId) {
  const list = CAMERAS.filter(function (c) { return c.corridorId === corridorId; });
  const asc = list[0].travelDirection !== '杭州方向';
  list.sort(function (a, b) { return asc ? (a.stakeMetre - b.stakeMetre) : (b.stakeMetre - a.stakeMetre); });
  return list;
}

/* 球机状态：G25-K2108+895-HZ 离线（EVT-006 场景） */
const OFFLINE_CAMERA_ID = 'G25-K2108+895-HZ';

/* ------------------------------------------------------------------ 评分公式（与源码一致） */

function relativeComponent(candidate, baseline, scale, lowerIsBetter) {
  const improvement = lowerIsBetter ? (baseline - candidate) : (candidate - baseline);
  const stabilityFloor = 0.05 * Math.abs(scale);
  const reference = Math.max(Math.abs(baseline), stabilityFloor, 1e-6);
  return Math.min(1.0, Math.max(0.0, 0.5 + 0.5 * improvement / reference));
}

function judgeMetrics(m, baseline) {
  const hard = [];
  if (m.collisions > V.max_collisions) { hard.push('碰撞数 ' + m.collisions + ' 超过阈值 ' + V.max_collisions); }
  if (m.teleports > V.max_teleports) { hard.push('车辆传送数 ' + m.teleports + ' 超过阈值 ' + V.max_teleports); }
  if (m.emergency_stops > V.max_emergency_stops) {
    hard.push('紧急停车数 ' + m.emergency_stops + ' 超过阈值 ' + V.max_emergency_stops);
  }
  if (hard.length) { return { verdict: 'reject', score: 0.0, reasons: hard, components: {} }; }

  const components = {
    time_loss: relativeComponent(m.time_loss_area_per_step, baseline.time_loss_area_per_step, V.time_loss_scale_per_step, true),
    queue_growth: relativeComponent(m.queue_growth_vehicles, baseline.queue_growth_vehicles, V.queue_growth_scale_vehicles, true),
    throughput: relativeComponent(m.throughput_vehicles, baseline.throughput_vehicles, V.throughput_scale_vehicles, false),
    occupancy: relativeComponent(m.mean_occupancy_percent, baseline.mean_occupancy_percent, V.occupancy_scale_percent, true),
    halting: relativeComponent(m.mean_halting_vehicles, baseline.mean_halting_vehicles, V.halting_scale_vehicles, true)
  };
  const score = 0.30 * components.time_loss + 0.25 * components.queue_growth +
    0.25 * components.throughput + 0.10 * components.occupancy + 0.10 * components.halting;

  const reasons = [];
  let speedFloor = V.min_mean_speed_ratio;
  if (baseline.mean_speed_ratio < speedFloor) {
    speedFloor = baseline.mean_speed_ratio * (1.0 - V.max_relative_speed_drop_fraction);
  }
  if (m.mean_speed_ratio < speedFloor) {
    reasons.push('平均速度/限速比 ' + m.mean_speed_ratio.toFixed(2) + ' 低于动态下限 ' + speedFloor.toFixed(2));
  }

  let occCeil = V.max_mean_occupancy_percent;
  if (baseline.mean_occupancy_percent > occCeil) {
    occCeil = baseline.mean_occupancy_percent * (1.0 + V.max_relative_occupancy_increase_fraction);
  }
  if (m.mean_occupancy_percent > occCeil) {
    reasons.push('平均占有率 ' + m.mean_occupancy_percent.toFixed(1) + '% 超过动态上限 ' + occCeil.toFixed(1) + '%');
  }

  let haltCeil = V.max_mean_halting_vehicles;
  if (baseline.mean_halting_vehicles > haltCeil) {
    haltCeil = baseline.mean_halting_vehicles * (1.0 + V.max_relative_halting_increase_fraction);
  }
  if (m.mean_halting_vehicles > haltCeil) {
    reasons.push('平均停车车辆 ' + m.mean_halting_vehicles.toFixed(1) + ' 超过动态上限 ' + haltCeil.toFixed(1));
  }

  let queueCeil = V.max_queue_growth_vehicles;
  if (baseline.queue_growth_vehicles > queueCeil) {
    queueCeil = baseline.queue_growth_vehicles + V.max_relative_queue_increase_vehicles;
  }
  if (m.queue_growth_vehicles > queueCeil) {
    reasons.push('排队增长 ' + m.queue_growth_vehicles.toFixed(1) + ' 辆超过动态上限 ' + queueCeil.toFixed(1) + ' 辆');
  }

  let lossCeil = V.max_time_loss_area_per_step;
  if (baseline.time_loss_area_per_step > lossCeil) {
    lossCeil = baseline.time_loss_area_per_step * (1.0 + V.max_relative_time_loss_increase_fraction);
  }
  if (m.time_loss_area_per_step > lossCeil) {
    reasons.push('单位步时间损失面积 ' + m.time_loss_area_per_step.toFixed(1) + ' 超过动态上限 ' + lossCeil.toFixed(1));
  }

  if (baseline.throughput_vehicles > 0) {
    const floor = baseline.throughput_vehicles * V.min_relative_throughput_ratio;
    if (m.throughput_vehicles < floor) {
      reasons.push('下游通过车辆 ' + m.throughput_vehicles + ' 低于基准 ' + baseline.throughput_vehicles +
        ' 的 ' + Math.round(V.min_relative_throughput_ratio * 100) + '%');
    }
  }
  if (m.throughput_vehicles < V.min_throughput_vehicles) {
    reasons.push('下游通过车辆 ' + m.throughput_vehicles + ' 少于 ' + V.min_throughput_vehicles);
  }

  if (score >= V.pass_score && !reasons.length) {
    return { verdict: 'pass', score: score, reasons: ['高速公路短时SUMO验证通过'], components: components };
  }
  if (score >= V.revise_score) {
    if (!reasons.length) {
      reasons.push('综合仿真分 ' + score.toFixed(3) + ' 未达到通过阈值 ' + V.pass_score.toFixed(3));
    }
    return { verdict: 'revise', score: score, reasons: reasons, components: components };
  }
  reasons.push('综合仿真分 ' + score.toFixed(3) + ' 低于可修订阈值 ' + V.revise_score.toFixed(3));
  return { verdict: 'reject', score: score, reasons: reasons, components: components };
}

function semanticScore(ev) {
  const g = Math.min(4, Math.max(0, ev.goal_alignment));
  const s = Math.min(4, Math.max(0, ev.state_consistency));
  const c = Math.min(4, Math.max(0, ev.causal_logic));
  const f = Math.min(4, Math.max(0, ev.field_completeness));
  return 0.35 * g / 4 + 0.25 * s / 4 + 0.20 * c / 4 + 0.20 * f / 4;
}

function aggregateCandidate(candidateId, decision, semanticEvaluation, scenarioResults) {
  const weighted = scenarioResults.reduce(function (acc, item) {
    return acc + item.profile.weight * item.performance_score;
  }, 0);
  const worst = Math.min.apply(null, scenarioResults.map(function (item) { return item.performance_score; }));
  const robust = 0.7 * weighted + 0.3 * worst;
  const hardReject = scenarioResults.some(function (item) {
    return item.metrics.collisions > 0 || item.metrics.teleports > 0;
  });
  let verdict;
  if (hardReject || scenarioResults.every(function (i) { return i.verdict === 'reject'; })) {
    verdict = 'reject';
  } else if (scenarioResults.every(function (i) { return i.verdict === 'pass'; })) {
    verdict = 'pass';
  } else if (robust >= V.revise_score) {
    verdict = 'revise';
  } else {
    verdict = 'reject';
  }
  const semantic = semanticScore(semanticEvaluation);
  const totalWeight = RUNTIME.semantic_weight + RUNTIME.simulation_weight + RUNTIME.stability_weight;
  const combined = (RUNTIME.semantic_weight * semantic + RUNTIME.simulation_weight * robust +
    RUNTIME.stability_weight * 1.0) / Math.max(1e-9, totalWeight);
  const feedback = [];
  scenarioResults.forEach(function (item) {
    item.reasons.forEach(function (reason) { feedback.push('[' + item.profile.profile_id + '] ' + reason); });
  });
  return {
    candidate_id: candidateId,
    verdict: verdict,
    semantic_score: r4(semantic),
    simulation_score: r4(robust),
    combined_score: verdict === 'pass' ? r4(combined) : 0.0,
    feedback: feedback,
    scenario_results: scenarioResults,
    decision: decision
  };
}

/* ------------------------------------------------------------------ 帧与观测构造 */

const CLASS_IDS = { car: 2, truck: 7, bus: 5, motorcycle: 3 };

function heuristicLevel(meanCount, meanOcc, stationary) {
  if (meanCount >= PI_CONFIG.heavy_count && meanOcc >= PI_CONFIG.heavy_occupancy &&
      stationary >= PI_CONFIG.heavy_stationary_ratio) { return 'heavy'; }
  if (meanCount >= PI_CONFIG.medium_count &&
      (meanOcc >= PI_CONFIG.medium_occupancy || stationary >= PI_CONFIG.medium_stationary_ratio)) {
    return 'medium';
  }
  return 'light';
}

/*
 * 12 帧：相邻间隔 4.2~6.6 s（满足 estimate_crossing_flow 的 3~7 s 与 50~65 s 跨度要求）。
 * detections 只在最后一帧保留完整检测框（对应标注图的那一帧），其余帧为空数组，
 * 以控制 mock 文件体积；真实链路每帧都带 detections。见 meta.mockNotes。
 */
function makeFrames(opts) {
  const rand = rng(seedOf(opts.seed));
  const gaps = [];
  for (let i = 0; i < 11; i++) { gaps.push(4.2 + rand() * 2.4); }
  const stamps = [opts.startEpoch];
  gaps.forEach(function (g) { stamps.push(r2(stamps[stamps.length - 1] + g)); });
  const span = r3(stamps[stamps.length - 1] - stamps[0]);

  const frames = [];
  for (let i = 0; i < 12; i++) {
    const jitter = (rand() - 0.5) * 2;
    const count = Math.max(1, Math.round(opts.meanCount + jitter * Math.max(1, opts.meanCount * 0.12)));
    const occ = Math.max(0.005, Math.min(0.95, opts.meanOcc + jitter * opts.meanOcc * 0.10));
    const truck = Math.max(0, Math.round(count * (opts.truckRatio || 0.12)));
    const bus = Math.max(0, Math.round(count * (opts.busRatio || 0.04)));
    const moto = Math.max(0, Math.round(count * (opts.motoRatio || 0.03)));
    const car = Math.max(0, count - truck - bus - moto);
    const classCounts = { car: car, truck: truck, bus: bus, motorcycle: moto };
    const detections = [];
    if (i === 11) {
      let k = 0;
      Object.keys(classCounts).forEach(function (name) {
        for (let n = 0; n < classCounts[name]; n++) {
          const w = 0.05 + rand() * 0.06;
          const h = 0.05 + rand() * 0.06;
          const cx = 0.08 + rand() * 0.84;
          const cy = 0.22 + rand() * 0.66;
          const x1 = r1(cx * 1920 - w * 1920 / 2), y1 = r1(cy * 1080 - h * 1080 / 2);
          const x2 = r1(cx * 1920 + w * 1920 / 2), y2 = r1(cy * 1080 + h * 1080 / 2);
          detections.push({
            class_id: CLASS_IDS[name],
            class_name: name,
            confidence: r4(0.55 + rand() * 0.42),
            bbox_xyxy: [x1, y1, x2, y2],
            center_normalized: [r6((x1 + x2) / 2 / 1920), r6((y1 + y2) / 2 / 1080)]
          });
          k++;
        }
      });
    }
    frames.push({
      vehicle_count: count,
      class_counts: classCounts,
      box_occupancy: r6(occ),
      mean_detection_confidence: r4(0.78 + rand() * 0.14),
      detections: detections,
      file_name: opts.filePrefix + '-' + pad(i + 1) + '.png',
      captured_at_epoch: stamps[i]
    });
  }
  return { frames: frames, span: span, first: stamps[0], last: stamps[stamps.length - 1] };
}

function r1(v) { return Math.round(v * 10) / 10; }

function makeAggregate(frames, stationary) {
  const counts = frames.map(function (f) { return f.vehicle_count; });
  const occs = frames.map(function (f) { return f.box_occupancy; });
  const confs = frames.map(function (f) { return f.mean_detection_confidence; });
  const meanCount = counts.reduce(function (a, b) { return a + b; }, 0) / counts.length;
  const meanOcc = occs.reduce(function (a, b) { return a + b; }, 0) / occs.length;
  const meanConf = confs.reduce(function (a, b) { return a + b; }, 0) / confs.length;
  return {
    mean_vehicle_count: r3(meanCount),
    max_vehicle_count: Math.max.apply(null, counts),
    mean_box_occupancy: r6(meanOcc),
    median_center_displacement: r6(0.004 + (1 - stationary) * 0.03),
    matched_vehicle_pairs: Math.max(0, Math.round(meanCount * 0.82)),
    stationary_ratio: r6(stationary),
    mean_detection_confidence: r4(meanConf),
    heuristic_level: heuristicLevel(meanCount, meanOcc, stationary),
    method_note: '拥堵等级是车辆数量、框占有率和三帧位移的启发式初判；三张静态图不能测出真实到达流量。'
  };
}

function flowEstimated(o) {
  return {
    status: 'estimated',
    method: 'calibrated_line_crossings_v1',
    crossings: o.crossings,
    observation_span_s: o.span,
    flow_veh_per_hour_per_direction: r1(o.crossings * 3600 / o.span),
    forecast_horizon_s: 180,
    forecast_method: 'recent_flow_persistence',
    match_fraction: o.match,
    axis: o.axis || 'y',
    motion_sign: o.sign === undefined ? 1 : o.sign,
    count_line_normalized: o.line === undefined ? 0.5 : o.line,
    min_crossing_displacement: o.minDisp === undefined ? 0.01 : o.minDisp
  };
}

function flowUnknown(reason, extra) {
  const out = { status: 'unknown', reason: reason };
  if (extra) { Object.keys(extra).forEach(function (k) { out[k] = extra[k]; }); }
  return out;
}

const FLOW_REASON_UNCALIBRATED = '缺少固定球机的计数线与行车图像方向标定';
const FLOW_REASON_TOO_FEW = '一分钟内有效跨线车辆少于10辆，外推每小时流量不稳定';
const FLOW_REASON_MATCH = '相邻帧车辆匹配率不足，5秒采样可能漏过快车';

/* ------------------------------------------------------------------ 事件定义 */

function buildObservation(spec, camTriple) {
  const roles = ['upstream', 'incident', 'downstream'];
  const windows = {};
  roles.forEach(function (role, idx) {
    const c = camTriple[idx];
    const roleSpec = spec.roles[role];
    /*
     * 帧窗口必须整体落在 generated_at 之前：否则 ② YOLO 阶段会渲染出
     * 「结束 20:03:12 早于开始 20:03:18」（观测文件时间早于最晚一帧，验收 P3-10）。
     * 12 帧跨度上限 65 秒，再留出下游球机的 1.7 秒错位，故从 obs-68 起算。
     */
    const startEpoch = parseTime(spec.t.obs) - 68 - idx * 1.7;
    const made = makeFrames({
      seed: spec.id + ':' + role,
      meanCount: roleSpec.meanCount,
      meanOcc: roleSpec.meanOcc,
      startEpoch: startEpoch,
      filePrefix: spec.id + '_' + role,
      truckRatio: roleSpec.truckRatio,
      busRatio: roleSpec.busRatio,
      motoRatio: roleSpec.motoRatio
    });
    const aggregate = makeAggregate(made.frames, roleSpec.stationary);
    const sourceImages = [1, 2, 3].map(function (seq) {
      return {
        file_name: made.frames[made.frames.length - 3 + seq - 1].file_name,
        camera_folder: c.folder,
        sequence: seq
      };
    });
    const caseIds = [0, 1, 2, 3].map(function (n) {
      return c.cameraId + '_' + spec.id + '_' + role + '_' + pad(n + 1);
    });
    windows[role] = {
      camera: cameraPayload(c),
      camera_folder: c.folder,
      case_ids: caseIds,
      source_images: sourceImages,
      frame_metrics: made.frames,
      first_frame_vehicle_count: made.frames[0].vehicle_count,
      aggregate: aggregate,
      capture_span_s: made.span,
      flow_estimate: roleSpec.flow
    };
  });

  const ordered = roles.map(function (r) { return windows[r]; });
  const incident = windows.incident;
  const captureMinute = Math.floor(parseTime(spec.t.obs) / 60);

  return {
    schema_version: 'traffic-observation-group-v1',
    case_id: spec.caseId,
    flow_schema_version: 'flow-v2',
    capture_minute_epoch: captureMinute,
    generated_at: spec.t.obs,
    carriageway: camTriple[1].carriageway,
    travel_direction: camTriple[1].travelDirection,
    camera: incident.camera,
    camera_folder: incident.camera_folder,
    output_directory: 'D:\\TRIP\\yolo_output\\' + incident.camera_folder,
    source_images: incident.source_images,
    frame_metrics: incident.frame_metrics,
    aggregate: incident.aggregate,
    capture_span_s: incident.capture_span_s,
    flow_prediction: windows.upstream.flow_estimate,
    flow_measurements: {
      upstream: windows.upstream.flow_estimate,
      incident: windows.incident.flow_estimate,
      downstream: windows.downstream.flow_estimate
    },
    spatial_observations: roles.map(function (role) {
      return Object.assign({ role: role }, windows[role]);
    })
  };
}

function sceneAssessment(spec, camera) {
  const level = spec.level;
  return {
    has_incident: level !== 'light',
    incident_type: level === 'light' ? 'none' : 'congestion',
    congestion_level: level,
    confidence: spec.confidence,
    incident_stake: level === 'light' ? null : camera.stake,
    affected_lanes: [],
    blocked_lane_count: 0,
    blocking_degree: 'none',
    severity: level === 'heavy' ? 'high' : (level === 'medium' ? 'medium' : 'none'),
    evidence: spec.evidence,
    additional_risks: spec.additionalRisks,
    human_recommendations: spec.humanRecommendations
  };
}

function trafficContext(observation) {
  const ctx = {
    source: 'yolo_three_frame_observation',
    observation: observation.aggregate,
    first_frame_vehicle_count: observation.frame_metrics[0].vehicle_count,
    spatial_observations: observation.spatial_observations,
    capture_span_s: observation.capture_span_s,
    flow_prediction: observation.flow_prediction,
    flow_measurements: observation.flow_measurements
  };
  const flow = observation.flow_prediction;
  if (flow.status === 'estimated' &&
      flow.flow_veh_per_hour_per_direction >= 60 &&
      flow.flow_veh_per_hour_per_direction <= 3600) {
    ctx.profiles = [{
      profile_id: 'observed_short_window',
      weight: 1.0,
      flow_veh_per_hour_per_direction: flow.flow_veh_per_hour_per_direction,
      source: 'calibrated_line_crossings_v1'
    }];
  }
  return ctx;
}

function decisionPayload(planId, camera, scene, actions, reasoning) {
  return {
    schema_version: 'stake-control-v1',
    camera: cameraPayload(camera),
    scene_assessment: scene,
    control_plan: {
      plan_id: planId,
      control_interval_s: 180,
      actions: actions,
      reasoning: reasoning
    }
  };
}

function semanticEvaluation(tuple, evidence) {
  return {
    goal_alignment: tuple[0],
    state_consistency: tuple[1],
    causal_logic: tuple[2],
    field_completeness: tuple[3],
    evidence: evidence || {}
  };
}

function expandMetrics(o) {
  const steps = 180;
  const perStep = r2(o.tl);
  return {
    steps: steps,
    time_loss_area_s: r1(perStep * steps),
    time_loss_area_per_step: perStep,
    mean_speed_mps: r2(o.sr * 33.33),
    mean_speed_ratio: r3(o.sr),
    mean_occupancy_percent: r2(o.oc),
    mean_halting_vehicles: r2(o.ha),
    max_halting_vehicles: Math.round(o.maxH),
    queue_growth_vehicles: r2(o.qg),
    throughput_vehicles: Math.round(o.tp),
    arrived: Math.round(o.arr),
    departed: Math.round(o.dep),
    collisions: o.col || 0,
    teleports: o.tel || 0,
    emergency_stops: o.es || 0
  };
}

function parentSnapshot(spec, observation, mode) {
  const spatial = observation.spatial_observations.map(function (so) {
    return {
      role: so.role,
      stake: so.camera.stake,
      first_frame_vehicle_count: so.first_frame_vehicle_count,
      stationary_ratio: so.aggregate.stationary_ratio
    };
  });
  const agg = observation.aggregate;
  const targetHalting = Math.max(1, Math.min(120, Math.round(agg.mean_vehicle_count * agg.stationary_ratio)));
  return {
    mode: mode || 'yolo_observation_queue',
    camera_stake: observation.camera.stake,
    mean_vehicle_count: agg.mean_vehicle_count,
    first_frame_vehicle_count: observation.frame_metrics[0].vehicle_count,
    spatial_observations: spatial,
    stationary_ratio: agg.stationary_ratio,
    median_center_displacement: agg.median_center_displacement,
    target_visible_vehicles: Math.max(1, Math.min(120, Math.round(agg.mean_vehicle_count))),
    target_halting_vehicles: targetHalting,
    actual_halting_vehicles: targetHalting,
    queue_speed_mps: agg.stationary_ratio >= 0.65 ? 0.1 : (agg.stationary_ratio >= 0.45 ? 1.5 : 4.0),
    reconstruction_steps: 180 + Math.round(agg.stationary_ratio * 240),
    reconstruction_reached_target: true,
    bottleneck_lanes: [spec.bottleneckLane || '187874635_0', spec.bottleneckLane2 || '187874635_1'],
    bottleneck_zones: [[spec.bottleneckEdge || '187874635', 420.5, 0.1]],
    held_bottleneck_leads: { '187874635_0': 'veh_' + spec.id.toLowerCase().replace('-', '') + '_lead' },
    branch_bottleneck_steps: 96
  };
}

function buildValidationResults(spec, candidatesById, decisionsById, semanticsById, observation) {
  const profile = {
    profile_id: 'observed_short_window',
    weight: 1.0,
    flow_veh_per_hour_per_direction: observation.flow_prediction.flow_veh_per_hour_per_direction,
    source: 'calibrated_line_crossings_v1'
  };
  const baseline = expandMetrics(spec.baseline);
  const snap = parentSnapshot(spec, observation, spec.snapshotMode);

  function runOne(cid, metricSpec) {
    const metrics = expandMetrics(metricSpec);
    const judged = judgeMetrics(metrics, baseline);
    return {
      candidate_id: cid,
      profile: profile,
      verdict: judged.verdict,
      performance_score: r4(judged.score),
      reasons: judged.reasons,
      metrics: metrics,
      baseline_metrics: baseline,
      relative_components: Object.keys(judged.components).reduce(function (acc, k) {
        acc[k] = r4(judged.components[k]);
        return acc;
      }, {}),
      parent_snapshot: snap
    };
  }

  const scenarioById = {};
  spec.candidateOrder.forEach(function (cid) {
    scenarioById[cid] = [runOne(cid, spec.metrics[cid])];
  });

  const aggregates = {};
  spec.candidateOrder.forEach(function (cid) {
    aggregates[cid] = aggregateCandidate(cid, decisionsById[cid], semanticsById[cid], scenarioById[cid]);
  });
  return { baseline: baseline, aggregates: aggregates, profile: profile };
}

/* ------------------------------------------------------------------ 事件清单 */

const EVENT_SPECS = [
  /* ---------------- EVT-001：正常选优（含修订回路） ---------------- */
  {
    id: 'EVT-001',
    scenario: '正常选优（含修订回路）',
    corridor: 'hangzhou_side_nanjing_bound',
    incident: 'K2105+628',
    level: 'heavy',
    confidence: 'high',
    t: { obs: '2026-12-07 20:03:12', analysis: '2026-12-07 20:03:48', candidates: '2026-12-07 20:04:26',
         validation: '2026-12-07 20:09:31', revisions: '2026-12-07 20:10:52', final: '2026-12-07 20:12:08' },
    roles: {
      upstream:   { meanCount: 22.4, meanOcc: 0.198, stationary: 0.71, flow: flowEstimated({ crossings: 26, span: 55.2, match: 0.842 }) },
      incident:   { meanCount: 20.5, meanOcc: 0.214, stationary: 0.82, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 14.8, meanOcc: 0.132, stationary: 0.52, flow: flowEstimated({ crossings: 21, span: 56.8, match: 0.786 }) }
    },
    evidence: '中间球机 K2105+628 三帧内 20 辆车基本静止，框占有率 21.4%，排队尾已越过上游 K2104+150 断面；下游 K2105+735 车辆开始缓慢起步。',
    additionalRisks: '雨雾天气路面湿滑，排队末端位于弯道内侧，追尾风险高于晴天。',
    humanRecommendations: '建议同步通知情报板发布「前方拥堵 缓行」提示，并安排一组警力在 K2104+150 上游匝道口疏导。',
    baseline: { tl: 420.0, sr: 0.258, oc: 48.0, ha: 38.0, maxH: 44, qg: 6.8, tp: 142, arr: 118, dep: 156, es: 4 },
    candidates: [
      { id: 'candidate_1', strategy: 'conservative_smooth', semantic: [4, 3, 3, 4],
        actions: [
          { from_stake: 'K2104+400', to_stake: 'K2105+100', speed_mps: 30.6, reason: '上游缓降，给驾驶员留出反应距离' },
          { from_stake: 'K2105+100', to_stake: 'K2105+628', speed_mps: 27.8, reason: '瓶颈前降速，减少急刹' }
        ] },
      { id: 'candidate_2', strategy: 'balanced', semantic: [3, 4, 3, 3],
        actions: [
          { from_stake: 'K2104+000', to_stake: 'K2104+800', speed_mps: 30.6, reason: '上游长区间缓降' },
          { from_stake: 'K2104+800', to_stake: 'K2105+628', speed_mps: 27.8, reason: '瓶颈区降速' }
        ] },
      { id: 'candidate_3', strategy: 'upstream_metering', semantic: [3, 3, 3, 4],
        actions: [
          { from_stake: 'K2103+500', to_stake: 'K2104+500', speed_mps: 30.6, reason: '更上游提前控流' },
          { from_stake: 'K2104+500', to_stake: 'K2105+200', speed_mps: 30.6, reason: '维持缓降' },
          { from_stake: 'K2105+200', to_stake: 'K2105+628', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] }
    ],
    metrics: {
      candidate_1: { tl: 495.0, sr: 0.241, oc: 52.5, ha: 41.5, maxH: 48, qg: 14.2, tp: 112, arr: 91, dep: 156, es: 8 },
      candidate_2: { tl: 445.0, sr: 0.252, oc: 50.5, ha: 34.9, maxH: 42, qg: 12.4, tp: 130, arr: 108, dep: 156, es: 6 },
      candidate_3: { tl: 369.6, sr: 0.275, oc: 46.1, ha: 35.7, maxH: 40, qg: 5.2, tp: 156, arr: 132, dep: 156, es: 3 }
    },
    revision: {
      of: 'candidate_2',
      semantic: [3, 4, 3, 3],
      actions: [
        { from_stake: 'K2104+300', to_stake: 'K2104+900', speed_mps: 30.6, reason: '按 SUMO 反馈把过渡区再拉长' },
        { from_stake: 'K2104+900', to_stake: 'K2105+400', speed_mps: 30.6, reason: '维持缓降，避免速度断崖' },
        { from_stake: 'K2105+400', to_stake: 'K2105+628', speed_mps: 27.8, reason: '瓶颈前降速' }
      ],
      metrics: { tl: 352.0, sr: 0.292, oc: 44.6, ha: 33.4, maxH: 38, qg: 4.4, tp: 162, arr: 139, dep: 156, es: 2 }
    },
    expect: { verdicts: { candidate_1: 'reject', candidate_2: 'revise', candidate_3: 'pass', candidate_2_rev1: 'pass' },
              selected: 'candidate_2_rev1' },
    files: { observation: 1, analysis: 1, candidates: 1, validation: 1, revisions: 1, final: 1, finalDecision: 1 },
    ops: []
  },

  /* ---------------- EVT-002：无安全方案 → 人工接管 ---------------- */
  {
    id: 'EVT-002',
    scenario: '无安全方案（三个候选全 reject → 回退修订一次 → 仍无 pass）',
    corridor: 'hangzhou_side_nanjing_bound',
    incident: 'K2107+000',
    level: 'medium',
    confidence: 'medium',
    t: { obs: '2026-12-07 19:42:05', analysis: '2026-12-07 19:42:41', candidates: '2026-12-07 19:43:19',
         validation: '2026-12-07 19:47:52', revisions: '2026-12-07 19:49:10', final: '2026-12-07 19:51:33' },
    roles: {
      upstream:   { meanCount: 12.6, meanOcc: 0.118, stationary: 0.55, flow: flowEstimated({ crossings: 18, span: 57.6, match: 0.812 }) },
      incident:   { meanCount: 13.4, meanOcc: 0.126, stationary: 0.63, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 9.8,  meanOcc: 0.088, stationary: 0.41, flow: flowEstimated({ crossings: 15, span: 56.1, match: 0.774 }) }
    },
    evidence: 'K2107+000 三帧内 13 辆车走走停停，静止比例 63%，下游 K2107+620 仍有 9 辆车缓行，拥堵呈蔓延趋势。',
    additionalRisks: '该处位于长下坡末端，限速下调过快可能诱发二次事故。',
    humanRecommendations: '建议先由现场警力确认瓶颈成因（是否为故障车占道），再决定是否封闭车道。',
    baseline: { tl: 268.0, sr: 0.412, oc: 31.5, ha: 21.0, maxH: 26, qg: 4.2, tp: 168, arr: 141, dep: 172, es: 2 },
    candidates: [
      { id: 'candidate_1', strategy: 'conservative_smooth', semantic: [4, 3, 3, 3],
        actions: [
          { from_stake: 'K2105+900', to_stake: 'K2106+500', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2106+500', to_stake: 'K2107+000', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] },
      { id: 'candidate_2', strategy: 'balanced', semantic: [3, 4, 3, 3],
        actions: [
          { from_stake: 'K2105+700', to_stake: 'K2106+300', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2106+300', to_stake: 'K2107+000', speed_mps: 27.8, reason: '瓶颈区降速' }
        ] },
      { id: 'candidate_3', strategy: 'upstream_metering', semantic: [3, 3, 4, 3],
        actions: [
          { from_stake: 'K2105+200', to_stake: 'K2106+000', speed_mps: 30.6, reason: '更上游控流' },
          { from_stake: 'K2106+000', to_stake: 'K2106+700', speed_mps: 30.6, reason: '维持缓降' },
          { from_stake: 'K2106+700', to_stake: 'K2107+000', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] }
    ],
    metrics: {
      candidate_1: { tl: 312.0, sr: 0.365, oc: 36.8, ha: 25.4, maxH: 31, qg: 8.6, tp: 141, arr: 118, dep: 172, es: 5 },
      candidate_2: { tl: 289.5, sr: 0.381, oc: 34.2, ha: 23.1, maxH: 28, qg: 6.8, tp: 152, arr: 128, dep: 172, es: 12 },
      candidate_3: { tl: 305.0, sr: 0.372, oc: 36.2, ha: 25.0, maxH: 30, qg: 8.0, tp: 140, arr: 122, dep: 172, es: 6 }
    },
    revision: {
      of: 'candidate_3',
      semantic: [3, 3, 4, 4],
      actions: [
        { from_stake: 'K2105+400', to_stake: 'K2106+200', speed_mps: 30.6, reason: '按反馈把缓降区前移' },
        { from_stake: 'K2106+200', to_stake: 'K2106+800', speed_mps: 30.6, reason: '维持缓降' },
        { from_stake: 'K2106+800', to_stake: 'K2107+000', speed_mps: 27.8, reason: '瓶颈前降速' }
      ],
      metrics: { tl: 281.0, sr: 0.388, oc: 33.1, ha: 22.4, maxH: 27, qg: 5.6, tp: 158, arr: 133, dep: 172, es: 4 }
    },
    expect: { verdicts: { candidate_1: 'reject', candidate_2: 'reject', candidate_3: 'reject', candidate_3_rev1: 'revise' },
              selected: null, finalStatus: 'no_safe_plan' },
    files: { observation: 1, analysis: 1, candidates: 1, validation: 1, revisions: 1, final: 1 },
    ops: []
  },

  /* ---------------- EVT-003：事件关联（重复抑制） ---------------- */
  {
    id: 'EVT-003',
    scenario: '事件关联抑制（同一球机同一等级 30 分钟安静期内）',
    corridor: 'hangzhou_side_nanjing_bound',
    incident: 'K2105+735',
    level: 'medium',
    confidence: 'medium',
    t: { obs: '2026-12-07 20:14:40', analysis: '2026-12-07 20:14:46', link: '2026-12-07 20:14:52' },
    roles: {
      upstream:   { meanCount: 16.2, meanOcc: 0.142, stationary: 0.58, flow: flowEstimated({ crossings: 19, span: 57.9, match: 0.795 }) },
      incident:   { meanCount: 15.1, meanOcc: 0.151, stationary: 0.66, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 11.4, meanOcc: 0.098, stationary: 0.44, flow: flowUnknown(FLOW_REASON_TOO_FEW, { crossings: 8, match_fraction: 0.742 }) }
    },
    evidence: 'K2105+735 三帧内 15 辆车缓行，静止比例 66%，与 9 分钟前同一球机的中度拥堵一致。',
    additionalRisks: '',
    humanRecommendations: '',
    files: { observation: 1, analysis: 1, link: 1 },
    ops: []
  },

  /* ---------------- EVT-004：轻度拥堵，无需管控 ---------------- */
  {
    id: 'EVT-004',
    scenario: '轻度拥堵（无管控动作）',
    corridor: 'nanjing_side_hangzhou_bound',
    incident: 'K2106+580',
    level: 'light',
    confidence: 'high',
    t: { obs: '2026-12-07 19:58:30', analysis: '2026-12-07 19:59:12' },
    roles: {
      upstream:   { meanCount: 6.8, meanOcc: 0.048, stationary: 0.26, flow: flowEstimated({ crossings: 24, span: 58.1, match: 0.861 }) },
      incident:   { meanCount: 6.2, meanOcc: 0.045, stationary: 0.31, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 5.4, meanOcc: 0.039, stationary: 0.18, flow: flowEstimated({ crossings: 25, span: 57.4, match: 0.874 }) }
    },
    evidence: 'K2106+580 三帧内仅 6 辆车、占有率 4.5%，车辆保持正常跟车距离，未见排队。',
    additionalRisks: '',
    humanRecommendations: '无需管控，保持观察。',
    /* 设计文档 D.3 / D.4#14：轻度拥堵只写 _拥堵分析.json，不生成 _ToT候选.json */
    files: { observation: 1, analysis: 1 },
    ops: []
  },

  /* ---------------- EVT-005A：并发事件 · 已下发 ---------------- */
  {
    id: 'EVT-005A',
    scenario: '并发事件（已登记下发）',
    corridor: 'hangzhou_side_nanjing_bound',
    incident: 'K2105+735',
    level: 'medium',
    confidence: 'medium',
    t: { obs: '2026-12-07 20:05:10', analysis: '2026-12-07 20:05:44', candidates: '2026-12-07 20:06:20',
         validation: '2026-12-07 20:10:05', final: '2026-12-07 20:10:48' },
    roles: {
      upstream:   { meanCount: 14.6, meanOcc: 0.128, stationary: 0.52, flow: flowEstimated({ crossings: 22, span: 56.7, match: 0.826 }) },
      incident:   { meanCount: 15.1, meanOcc: 0.151, stationary: 0.66, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 12.2, meanOcc: 0.104, stationary: 0.43, flow: flowEstimated({ crossings: 17, span: 57.2, match: 0.771 }) }
    },
    evidence: 'K2105+735 三帧内 15 辆车缓行，静止比例 66%，上游 K2105+628 已开始排队。',
    additionalRisks: '与 K2105+628 事件相邻，两处限速区间需避免叠加。',
    humanRecommendations: '建议情报板同步提示两处拥堵。',
    baseline: { tl: 240.0, sr: 0.455, oc: 27.4, ha: 17.6, maxH: 22, qg: 3.1, tp: 176, arr: 149, dep: 181, es: 1 },
    candidates: [
      { id: 'candidate_1', strategy: 'conservative_smooth', semantic: [4, 4, 3, 4],
        actions: [
          { from_stake: 'K2104+700', to_stake: 'K2105+300', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2105+300', to_stake: 'K2105+735', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] },
      { id: 'candidate_2', strategy: 'balanced', semantic: [3, 4, 3, 3],
        actions: [
          { from_stake: 'K2104+300', to_stake: 'K2105+000', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2105+000', to_stake: 'K2105+735', speed_mps: 27.8, reason: '瓶颈区降速' }
        ] },
      { id: 'candidate_3', strategy: 'upstream_metering', semantic: [3, 3, 3, 3],
        actions: [
          { from_stake: 'K2103+800', to_stake: 'K2104+600', speed_mps: 30.6, reason: '更上游控流' },
          { from_stake: 'K2104+600', to_stake: 'K2105+400', speed_mps: 30.6, reason: '维持缓降' },
          { from_stake: 'K2105+400', to_stake: 'K2105+735', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] }
    ],
    metrics: {
      candidate_1: { tl: 205.0, sr: 0.512, oc: 24.8, ha: 15.2, maxH: 19, qg: 2.0, tp: 191, arr: 163, dep: 181, es: 1 },
      candidate_2: { tl: 212.0, sr: 0.495, oc: 25.6, ha: 16.1, maxH: 20, qg: 2.4, tp: 186, arr: 158, dep: 181, es: 1 },
      candidate_3: { tl: 276.0, sr: 0.428, oc: 31.8, ha: 20.6, maxH: 25, qg: 6.2, tp: 146, arr: 122, dep: 181, es: 4 }
    },
    expect: { verdicts: { candidate_1: 'pass', candidate_2: 'pass', candidate_3: 'reject' }, selected: 'candidate_1' },
    files: { observation: 1, analysis: 1, candidates: 1, validation: 1, final: 1, finalDecision: 1 },
    ops: [
      { operationId: 'op-0001', action: 'dispatch', operator: '张警官', operatedAt: '2026-12-07 20:12:30',
        remark: '已电话通知指挥中心值班员，情报板文案待发布', result: 'success', resultMessage: null,
        payload: { planId: 'tot_candidate_1', actionCount: 2, acknowledgeMock: true } }
    ]
  },

  /* ---------------- EVT-005B：并发事件 · 转人工 ---------------- */
  {
    id: 'EVT-005B',
    scenario: '并发事件（转人工处置）',
    corridor: 'hangzhou_side_nanjing_bound',
    incident: 'K2106+250',
    level: 'medium',
    confidence: 'low',
    t: { obs: '2026-12-07 20:07:02', analysis: '2026-12-07 20:07:38', candidates: '2026-12-07 20:08:15',
         validation: '2026-12-07 20:12:40', final: '2026-12-07 20:13:25' },
    roles: {
      upstream:   { meanCount: 13.2, meanOcc: 0.121, stationary: 0.49, flow: flowEstimated({ crossings: 20, span: 57.0, match: 0.808 }) },
      incident:   { meanCount: 12.4, meanOcc: 0.119, stationary: 0.57, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 10.1, meanOcc: 0.092, stationary: 0.38, flow: flowEstimated({ crossings: 18, span: 56.6, match: 0.783 }) }
    },
    evidence: 'K2106+250 三帧内 12 辆车缓行，静止比例 57%；画面右侧疑似有故障车占用应急车道边缘。',
    additionalRisks: '疑似故障车位置与仿真瓶颈位置不一致，仿真结论可信度下降。',
    humanRecommendations: '建议先派警力到现场确认故障车情况。',
    baseline: { tl: 226.0, sr: 0.468, oc: 26.2, ha: 16.4, maxH: 21, qg: 2.8, tp: 181, arr: 152, dep: 186, es: 1 },
    candidates: [
      { id: 'candidate_1', strategy: 'conservative_smooth', semantic: [4, 3, 4, 4],
        actions: [
          { from_stake: 'K2105+200', to_stake: 'K2105+800', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2105+800', to_stake: 'K2106+250', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] },
      { id: 'candidate_2', strategy: 'balanced', semantic: [3, 3, 3, 3],
        actions: [
          { from_stake: 'K2104+900', to_stake: 'K2105+600', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2105+600', to_stake: 'K2106+250', speed_mps: 27.8, reason: '瓶颈区降速' }
        ] },
      { id: 'candidate_3', strategy: 'upstream_metering', semantic: [3, 3, 3, 4],
        actions: [
          { from_stake: 'K2104+200', to_stake: 'K2105+000', speed_mps: 30.6, reason: '更上游控流' },
          { from_stake: 'K2105+000', to_stake: 'K2105+900', speed_mps: 30.6, reason: '维持缓降' },
          { from_stake: 'K2105+900', to_stake: 'K2106+250', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] }
    ],
    metrics: {
      candidate_1: { tl: 196.0, sr: 0.524, oc: 23.4, ha: 14.1, maxH: 18, qg: 1.8, tp: 196, arr: 168, dep: 186, es: 1 },
      candidate_2: { tl: 268.0, sr: 0.421, oc: 30.4, ha: 19.9, maxH: 24, qg: 5.9, tp: 150, arr: 126, dep: 186, es: 5 },
      candidate_3: { tl: 274.0, sr: 0.415, oc: 31.2, ha: 20.4, maxH: 25, qg: 6.4, tp: 145, arr: 121, dep: 186, es: 6 }
    },
    expect: { verdicts: { candidate_1: 'pass', candidate_2: 'reject', candidate_3: 'reject' }, selected: 'candidate_1' },
    files: { observation: 1, analysis: 1, candidates: 1, validation: 1, final: 1, finalDecision: 1 },
    ops: [
      { operationId: 'op-0002', action: 'takeover', operator: '李警官', operatedAt: '2026-12-07 20:14:05',
        remark: '现场反馈瓶颈位置与仿真不一致，转人工研判', result: 'success', resultMessage: null,
        payload: { opinion: '现场确认为故障车占用应急车道边缘，仿真瓶颈位置不匹配，先由警力现场处置，暂不登记下发。',
                   measures: ['field_dispatch', 'police_on_site'], priority: 'urgent' } }
    ]
  },

  /* ---------------- EVT-005C：并发事件 · 处理中（已请求修订） ---------------- */
  {
    id: 'EVT-005C',
    scenario: '并发事件（处理中，等待大模型修订）',
    corridor: 'nanjing_side_hangzhou_bound',
    incident: 'K2108+000',
    level: 'heavy',
    confidence: 'high',
    t: { obs: '2026-12-07 20:12:40', analysis: '2026-12-07 20:13:18', candidates: '2026-12-07 20:14:02',
         validation: '2026-12-07 20:14:40' },
    roles: {
      upstream:   { meanCount: 19.8, meanOcc: 0.186, stationary: 0.69, flow: flowEstimated({ crossings: 23, span: 56.9, match: 0.834 }) },
      incident:   { meanCount: 21.2, meanOcc: 0.223, stationary: 0.84, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 15.6, meanOcc: 0.141, stationary: 0.54, flow: flowEstimated({ crossings: 19, span: 57.7, match: 0.792 }) }
    },
    evidence: 'K2108+000 三帧内 21 辆车基本静止，占有率 22.3%，排队已延伸至上游 K2108+410。',
    additionalRisks: '下游 K2107+250 同时存在中度拥堵，两处可能叠加。',
    humanRecommendations: '建议同时关注 K2107+250 断面。',
    baseline: { tl: 392.0, sr: 0.271, oc: 45.6, ha: 35.2, maxH: 41, qg: 6.1, tp: 148, arr: 124, dep: 162, es: 3 },
    candidates: [
      { id: 'candidate_1', strategy: 'conservative_smooth', semantic: [4, 3, 3, 4],
        actions: [
          { from_stake: 'K2108+000', to_stake: 'K2108+700', speed_mps: 27.8, reason: '紧邻瓶颈降速（杭州方向桩号递减为行车方向）' },
          { from_stake: 'K2108+700', to_stake: 'K2109+400', speed_mps: 30.6, reason: '更上游缓降' }
        ] },
      { id: 'candidate_2', strategy: 'balanced', semantic: [3, 4, 3, 3],
        actions: [
          { from_stake: 'K2108+000', to_stake: 'K2108+900', speed_mps: 27.8, reason: '紧邻瓶颈降速' },
          { from_stake: 'K2108+900', to_stake: 'K2110+200', speed_mps: 30.6, reason: '更上游缓降' }
        ] },
      { id: 'candidate_3', strategy: 'upstream_metering', semantic: [3, 3, 3, 4],
        actions: [
          { from_stake: 'K2108+000', to_stake: 'K2108+600', speed_mps: 27.8, reason: '紧邻瓶颈降速' },
          { from_stake: 'K2108+600', to_stake: 'K2109+300', speed_mps: 30.6, reason: '维持缓降' },
          { from_stake: 'K2109+300', to_stake: 'K2110+400', speed_mps: 30.6, reason: '更上游缓降' }
        ] }
    ],
    metrics: {
      candidate_1: { tl: 356.0, sr: 0.289, oc: 43.2, ha: 32.6, maxH: 38, qg: 4.6, tp: 161, arr: 137, dep: 162, es: 2 },
      candidate_2: { tl: 421.0, sr: 0.262, oc: 47.9, ha: 37.1, maxH: 43, qg: 9.4, tp: 136, arr: 112, dep: 162, es: 5 },
      candidate_3: { tl: 448.0, sr: 0.249, oc: 49.4, ha: 38.6, maxH: 45, qg: 11.2, tp: 121, arr: 99, dep: 162, es: 7 }
    },
    expect: { verdicts: { candidate_1: 'pass', candidate_2: 'revise', candidate_3: 'reject' },
              revisionRequest: 'candidate_2' },
    files: { observation: 1, analysis: 1, candidates: 1, validation: 1 },
    ops: []
  },

  /* ---------------- EVT-007：卡住等待验证（阻塞） ---------------- */
  {
    id: 'EVT-007',
    scenario: '阻塞：跨线流量未标定，SUMO 验证已中止',
    corridor: 'nanjing_side_hangzhou_bound',
    incident: 'K2107+250',
    level: 'heavy',
    confidence: 'medium',
    t: { obs: '2026-12-07 19:35:12', analysis: '2026-12-07 19:35:50', candidates: '2026-12-07 19:36:20' },
    roles: {
      upstream:   { meanCount: 18.6, meanOcc: 0.176, stationary: 0.68, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      incident:   { meanCount: 19.4, meanOcc: 0.201, stationary: 0.79, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 13.8, meanOcc: 0.124, stationary: 0.47, flow: flowUnknown(FLOW_REASON_MATCH, { match_fraction: 0.583 }) }
    },
    evidence: 'K2107+250 三帧内 19 辆车基本静止，占有率 20.1%，排队尾部已越过上游断面。',
    additionalRisks: '上游一分钟内有效跨线车辆不足 10 辆，无法外推小时流量。',
    humanRecommendations: '建议先补做该球机计数线标定，再重新触发验证。',
    files: { observation: 1, analysis: 1, candidates: 1 },
    candidates: [
      { id: 'candidate_1', strategy: 'conservative_smooth', semantic: [4, 3, 3, 4],
        actions: [
          { from_stake: 'K2107+250', to_stake: 'K2107+900', speed_mps: 27.8, reason: '紧邻瓶颈降速' },
          { from_stake: 'K2107+900', to_stake: 'K2108+600', speed_mps: 30.6, reason: '更上游缓降' }
        ] },
      { id: 'candidate_2', strategy: 'balanced', semantic: [3, 4, 3, 3],
        actions: [
          { from_stake: 'K2107+250', to_stake: 'K2108+200', speed_mps: 27.8, reason: '紧邻瓶颈降速' },
          { from_stake: 'K2108+200', to_stake: 'K2109+100', speed_mps: 30.6, reason: '更上游缓降' }
        ] },
      { id: 'candidate_3', strategy: 'upstream_metering', semantic: [3, 3, 3, 4],
        actions: [
          { from_stake: 'K2107+250', to_stake: 'K2107+800', speed_mps: 27.8, reason: '紧邻瓶颈降速' },
          { from_stake: 'K2107+800', to_stake: 'K2108+500', speed_mps: 30.6, reason: '维持缓降' },
          { from_stake: 'K2108+500', to_stake: 'K2109+400', speed_mps: 30.6, reason: '更上游缓降' }
        ] }
    ],
    ops: []
  },

  /* ---------------- EVT-008：schema 不匹配 ---------------- */
  {
    id: 'EVT-008',
    scenario: '数据异常：最终结果 schema_version 不在白名单',
    corridor: 'nanjing_side_hangzhou_bound',
    incident: 'K2106+580',
    level: 'medium',
    confidence: 'medium',
    t: { obs: '2026-12-07 19:30:05', analysis: '2026-12-07 19:30:44', candidates: '2026-12-07 19:31:20',
         validation: '2026-12-07 19:35:40', final: '2026-12-07 19:36:12' },
    roles: {
      upstream:   { meanCount: 13.8, meanOcc: 0.124, stationary: 0.51, flow: flowEstimated({ crossings: 21, span: 57.3, match: 0.821 }) },
      incident:   { meanCount: 14.6, meanOcc: 0.138, stationary: 0.62, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 10.6, meanOcc: 0.094, stationary: 0.39, flow: flowEstimated({ crossings: 18, span: 56.5, match: 0.779 }) }
    },
    evidence: 'K2106+580 三帧内 15 辆车缓行，静止比例 62%。',
    additionalRisks: '',
    humanRecommendations: '',
    baseline: { tl: 232.0, sr: 0.461, oc: 26.8, ha: 16.9, maxH: 21, qg: 2.9, tp: 179, arr: 150, dep: 184, es: 1 },
    candidates: [
      { id: 'candidate_1', strategy: 'conservative_smooth', semantic: [4, 4, 3, 4],
        actions: [
          { from_stake: 'K2106+580', to_stake: 'K2107+200', speed_mps: 27.8, reason: '紧邻瓶颈降速' },
          { from_stake: 'K2107+200', to_stake: 'K2107+900', speed_mps: 30.6, reason: '更上游缓降' }
        ] },
      { id: 'candidate_2', strategy: 'balanced', semantic: [3, 4, 3, 3],
        actions: [
          { from_stake: 'K2106+580', to_stake: 'K2107+500', speed_mps: 27.8, reason: '紧邻瓶颈降速' },
          { from_stake: 'K2107+500', to_stake: 'K2108+400', speed_mps: 30.6, reason: '更上游缓降' }
        ] },
      { id: 'candidate_3', strategy: 'upstream_metering', semantic: [3, 3, 3, 3],
        actions: [
          { from_stake: 'K2106+580', to_stake: 'K2107+100', speed_mps: 27.8, reason: '紧邻瓶颈降速' },
          { from_stake: 'K2107+100', to_stake: 'K2107+800', speed_mps: 30.6, reason: '维持缓降' },
          { from_stake: 'K2107+800', to_stake: 'K2108+700', speed_mps: 30.6, reason: '更上游缓降' }
        ] }
    ],
    metrics: {
      candidate_1: { tl: 201.0, sr: 0.518, oc: 24.1, ha: 14.6, maxH: 18, qg: 1.9, tp: 194, arr: 166, dep: 184, es: 1 },
      candidate_2: { tl: 209.0, sr: 0.502, oc: 25.0, ha: 15.4, maxH: 19, qg: 2.3, tp: 189, arr: 161, dep: 184, es: 1 },
      candidate_3: { tl: 271.0, sr: 0.424, oc: 31.2, ha: 20.3, maxH: 25, qg: 6.1, tp: 147, arr: 123, dep: 184, es: 4 }
    },
    expect: { verdicts: { candidate_1: 'pass', candidate_2: 'pass', candidate_3: 'reject' }, selected: 'candidate_1' },
    files: { observation: 1, analysis: 1, candidates: 1, validation: 1, final: 1, finalDecision: 1 },
    schemaMismatch: { role: 'final', version: 'tot-final-v2' },
    ops: []
  },

  /* ---------------- EVT-009：候选文件损坏 ---------------- */
  {
    id: 'EVT-009',
    scenario: '数据异常：候选文件 JSON 解析失败',
    corridor: 'hangzhou_side_nanjing_bound',
    incident: 'K2107+000',
    level: 'heavy',
    confidence: 'medium',
    t: { obs: '2026-12-07 19:20:10', analysis: '2026-12-07 19:20:48', candidates: '2026-12-07 19:21:20' },
    roles: {
      upstream:   { meanCount: 18.2, meanOcc: 0.171, stationary: 0.67, flow: flowEstimated({ crossings: 20, span: 57.5, match: 0.815 }) },
      incident:   { meanCount: 19.6, meanOcc: 0.204, stationary: 0.78, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 13.2, meanOcc: 0.118, stationary: 0.46, flow: flowEstimated({ crossings: 17, span: 56.9, match: 0.769 }) }
    },
    evidence: 'K2107+000 三帧内 20 辆车基本静止，占有率 20.4%。',
    additionalRisks: '',
    humanRecommendations: '',
    files: { observation: 1, analysis: 1, candidates: 1 },
    corrupted: { role: 'candidates', reason: 'JSON 解析失败：Unexpected end of JSON input（文件在写入过程中被读取）' },
    ops: []
  },

  /* ---------------- EVT-010：已下发后撤销 ---------------- */
  {
    id: 'EVT-010',
    scenario: '已下发后撤销',
    corridor: 'hangzhou_side_nanjing_bound',
    incident: 'K2106+250',
    level: 'medium',
    confidence: 'high',
    t: { obs: '2026-12-07 18:52:20', analysis: '2026-12-07 18:52:58', candidates: '2026-12-07 18:53:36',
         validation: '2026-12-07 18:57:50', final: '2026-12-07 18:58:35' },
    roles: {
      upstream:   { meanCount: 12.8, meanOcc: 0.116, stationary: 0.48, flow: flowEstimated({ crossings: 22, span: 56.8, match: 0.829 }) },
      incident:   { meanCount: 13.6, meanOcc: 0.128, stationary: 0.61, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 9.4,  meanOcc: 0.084, stationary: 0.37, flow: flowEstimated({ crossings: 19, span: 57.1, match: 0.788 }) }
    },
    evidence: 'K2106+250 三帧内 14 辆车缓行，静止比例 61%。',
    additionalRisks: '',
    humanRecommendations: '',
    baseline: { tl: 218.0, sr: 0.474, oc: 25.6, ha: 15.8, maxH: 20, qg: 2.6, tp: 184, arr: 155, dep: 189, es: 1 },
    candidates: [
      { id: 'candidate_1', strategy: 'conservative_smooth', semantic: [4, 4, 3, 4],
        actions: [
          { from_stake: 'K2105+300', to_stake: 'K2105+900', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2105+900', to_stake: 'K2106+250', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] },
      { id: 'candidate_2', strategy: 'balanced', semantic: [3, 4, 3, 3],
        actions: [
          { from_stake: 'K2105+000', to_stake: 'K2105+700', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2105+700', to_stake: 'K2106+250', speed_mps: 27.8, reason: '瓶颈区降速' }
        ] },
      { id: 'candidate_3', strategy: 'upstream_metering', semantic: [3, 3, 3, 3],
        actions: [
          { from_stake: 'K2104+400', to_stake: 'K2105+200', speed_mps: 30.6, reason: '更上游控流' },
          { from_stake: 'K2105+200', to_stake: 'K2105+900', speed_mps: 30.6, reason: '维持缓降' },
          { from_stake: 'K2105+900', to_stake: 'K2106+250', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] }
    ],
    metrics: {
      candidate_1: { tl: 188.0, sr: 0.531, oc: 22.9, ha: 13.6, maxH: 17, qg: 1.7, tp: 199, arr: 171, dep: 189, es: 1 },
      candidate_2: { tl: 197.0, sr: 0.514, oc: 23.8, ha: 14.5, maxH: 18, qg: 2.1, tp: 194, arr: 166, dep: 189, es: 1 },
      candidate_3: { tl: 258.0, sr: 0.432, oc: 30.1, ha: 19.6, maxH: 24, qg: 5.8, tp: 152, arr: 127, dep: 189, es: 4 }
    },
    expect: { verdicts: { candidate_1: 'pass', candidate_2: 'pass', candidate_3: 'reject' }, selected: 'candidate_1' },
    files: { observation: 1, analysis: 1, candidates: 1, validation: 1, final: 1, finalDecision: 1 },
    ops: [
      { operationId: 'op-0003', action: 'dispatch', operator: '张警官', operatedAt: '2026-12-07 19:20:10',
        remark: '已登记下发', result: 'success', resultMessage: null,
        payload: { planId: 'tot_candidate_1', actionCount: 2, acknowledgeMock: true } },
      { operationId: 'op-0004', action: 'revoke', operator: '王警官', operatedAt: '2026-12-07 19:45:22',
        remark: '现场已恢复通行，撤销限速登记', result: 'success', resultMessage: null,
        payload: { reason: '现场已恢复通行，撤销限速登记' } }
    ]
  },

  /* ---------------- EVT-011：待处置（刚生成候选） ---------------- */
  {
    id: 'EVT-011',
    scenario: '待处置（候选刚生成，SUMO 验证在途）',
    corridor: 'hangzhou_side_nanjing_bound',
    incident: 'K2105+628',
    level: 'medium',
    confidence: 'medium',
    t: { obs: '2026-12-07 20:14:10', analysis: '2026-12-07 20:14:38', candidates: '2026-12-07 20:14:52' },
    roles: {
      upstream:   { meanCount: 15.4, meanOcc: 0.136, stationary: 0.54, flow: flowEstimated({ crossings: 24, span: 56.2, match: 0.838 }) },
      incident:   { meanCount: 14.2, meanOcc: 0.129, stationary: 0.59, flow: flowUnknown(FLOW_REASON_UNCALIBRATED) },
      downstream: { meanCount: 11.8, meanOcc: 0.101, stationary: 0.42, flow: flowEstimated({ crossings: 20, span: 57.0, match: 0.796 }) }
    },
    evidence: 'K2105+628 三帧内 14 辆车缓行，静止比例 59%，较 11 分钟前的重度拥堵有所缓解。',
    additionalRisks: '',
    humanRecommendations: '',
    candidates: [
      { id: 'candidate_1', strategy: 'conservative_smooth', semantic: [4, 3, 3, 4],
        actions: [
          { from_stake: 'K2104+500', to_stake: 'K2105+150', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2105+150', to_stake: 'K2105+628', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] },
      { id: 'candidate_2', strategy: 'balanced', semantic: [3, 4, 3, 3],
        actions: [
          { from_stake: 'K2104+100', to_stake: 'K2104+900', speed_mps: 30.6, reason: '上游缓降' },
          { from_stake: 'K2104+900', to_stake: 'K2105+628', speed_mps: 27.8, reason: '瓶颈区降速' }
        ] },
      { id: 'candidate_3', strategy: 'upstream_metering', semantic: [3, 3, 3, 4],
        actions: [
          { from_stake: 'K2103+700', to_stake: 'K2104+600', speed_mps: 30.6, reason: '更上游控流' },
          { from_stake: 'K2104+600', to_stake: 'K2105+300', speed_mps: 30.6, reason: '维持缓降' },
          { from_stake: 'K2105+300', to_stake: 'K2105+628', speed_mps: 27.8, reason: '瓶颈前降速' }
        ] }
    ],
    files: { observation: 1, analysis: 1, candidates: 1 },
    ops: []
  }
];

/* ------------------------------------------------------------------ 事件装配 */

const IMAGE_ASSETS = {
  upstream: { annotated: 'assets/img/cam-upstream.jpg', raw: 'assets/img/cam-upstream-raw.jpg', width: 876, height: 498 },
  incident: { annotated: 'assets/img/cam-incident.jpg', raw: 'assets/img/cam-incident-raw.jpg', width: 1920, height: 864 },
  downstream: { annotated: 'assets/img/cam-downstream.jpg', raw: 'assets/img/cam-downstream-raw.jpg', width: 950, height: 490 }
};

function caseIdFor(spec, camTriple) {
  const identity = JSON.stringify({
    cameras: camTriple.map(function (c) { return c.cameraId; }),
    capture_minute: Math.floor(parseTime(spec.t.obs) / 60),
    flow_version: 'flow-v2',
    calibrations: {}
  });
  return 'group_' + crypto.createHash('sha256').update(identity, 'utf8').digest('hex').slice(0, 16);
}

function fileNamesFor(caseId) {
  return {
    observation: caseId + '_交通状态.json',
    analysis: caseId + '_拥堵分析.json',
    link: caseId + '_事件关联.json',
    candidates: caseId + '_ToT候选.json',
    validation: caseId + '_ToT验证.json',
    revisions: caseId + '_ToT修订.json',
    final: caseId + '_ToT最终.json',
    finalDecision: caseId + '_最终决策.json'
  };
}

function buildEvent(spec) {
  const corridorCams = corridorCameras(spec.corridor);
  const incidentIdx = corridorCams.findIndex(function (c) { return c.stake === spec.incident; });
  if (incidentIdx <= 0 || incidentIdx >= corridorCams.length - 1) {
    throw new Error(spec.id + '：事件球机 ' + spec.incident + ' 不在走廊中间位置，无法组成三球机');
  }
  const camTriple = [corridorCams[incidentIdx - 1], corridorCams[incidentIdx], corridorCams[incidentIdx + 1]];
  const caseId = caseIdFor(spec, camTriple);
  spec.caseId = caseId;   /* buildObservation 用它写 traffic-observation-group-v1.case_id */
  const fileNames = fileNamesFor(caseId);
  const camera = camTriple[1];
  const scene = sceneAssessment(spec, camera);
  const observation = buildObservation(spec, camTriple);
  const ctx = trafficContext(observation);

  const files = {};
  const mtimes = {};
  const want = spec.files || {};
  const t = spec.t;

  if (want.observation) { files.observation = observation; mtimes.observation = t.obs; }
  if (want.analysis) {
    files.analysis = {
      schema_version: 'congestion-analysis-v1',
      case_id: caseId,
      generated_at: t.analysis,
      camera: cameraPayload(camera),
      scene_assessment: scene,
      traffic_context: ctx,
      source_observation: fileNames.observation
    };
    mtimes.analysis = t.analysis;
  }
  if (want.link) {
    files.link = {
      schema_version: 'event-link-v1',
      case_id: caseId,
      generated_at: t.link,
      status: 'suppressed_duplicate',
      reason: '同一球机同一拥堵等级在30分钟安静期内，不重复覆盖前一决策',
      camera: cameraPayload(camera),
      congestion_level: spec.level
    };
    mtimes.link = t.link;
  }

  /* 候选 / 验证 / 修订 / 最终 */
  let decisionsById = {};
  let semanticsById = {};
  let validationBundle = null;
  let candidateDoc = null;

  if (want.candidates) {
    const list = (spec.candidates || []).map(function (c) {
      const decision = decisionPayload('tot_' + c.id, camera, scene, c.actions, '由大模型生成限速动作，待SUMO验证');
      const se = semanticEvaluation(c.semantic);
      decisionsById[c.id] = decision;
      semanticsById[c.id] = se;
      return { candidate_id: c.id, strategy: c.strategy, decision: decision, semantic_evaluation: se };
    });
    candidateDoc = {
      schema_version: 'tot-candidates-v1',
      case_id: caseId,
      generated_at: t.candidates,
      camera: cameraPayload(camera),
      scene_assessment: scene,
      traffic_context: ctx,
      candidates: list
    };
    if (spec.corrupted && spec.corrupted.role === 'candidates') {
      files.candidates = { __corrupted: true, __corruptedReason: spec.corrupted.reason };
    } else {
      files.candidates = candidateDoc;
    }
    mtimes.candidates = t.candidates;
  }

  if (want.validation) {
    const order = (spec.candidates || []).map(function (c) { return c.id; });
    spec.candidateOrder = order;
    validationBundle = buildValidationResults(spec, null, decisionsById, semanticsById, observation);
    const revisionRequests = [];
    if (spec.revision) {
      const of = spec.revision.of;
      const agg = validationBundle.aggregates[of];
      revisionRequests.push({
        candidate_id: of,
        original_decision: decisionsById[of],
        simulation_score: agg.simulation_score,
        feedback: agg.feedback,
        scenario_results: agg.scenario_results,
        request_reason: agg.verdict === 'revise' ? 'revise_verdict' : 'all_candidates_rejected_fallback'
      });
    } else if (spec.expect && spec.expect.revisionRequest) {
      const of = spec.expect.revisionRequest;
      const agg = validationBundle.aggregates[of];
      revisionRequests.push({
        candidate_id: of,
        original_decision: decisionsById[of],
        simulation_score: agg.simulation_score,
        feedback: agg.feedback,
        scenario_results: agg.scenario_results,
        request_reason: agg.verdict === 'revise' ? 'revise_verdict' : 'all_candidates_rejected_fallback'
      });
    }
    files.validation = {
      schema_version: 'tot-validation-v1',
      case_id: caseId,
      source_candidates: fileNames.candidates,
      generated_at: t.validation,
      visual_camera_reading: null,
      camera: cameraPayload(camera),
      scene_assessment: scene,
      traffic_context: ctx,
      results: order.map(function (id) { return validationBundle.aggregates[id]; }),
      revision_requests: revisionRequests
    };
    mtimes.validation = t.validation;
  }

  let revisedResults = [];
  if (want.revisions && spec.revision) {
    const rev = spec.revision;
    const revId = rev.of + '_rev1';
    const decision = decisionPayload(revId, camera, scene, rev.actions, '根据SUMO反馈由大模型修订，待复验');
    const se = semanticEvaluation(rev.semantic);
    decisionsById[revId] = decision;
    semanticsById[revId] = se;
    files.revisions = {
      schema_version: 'tot-revisions-v1',
      case_id: caseId,
      generated_at: t.revisions,
      camera: cameraPayload(camera),
      revisions: [{
        revision_of: rev.of,
        revision_id: revId,
        candidate_id: revId,
        strategy: 'llm_revision',
        semantic_evaluation: se,
        decision: decision
      }]
    };
    mtimes.revisions = t.revisions;

    /* 修订轮复验（只写进 _ToT最终.json） */
    const order2 = [revId];
    const spec2 = Object.assign({}, spec, { candidateOrder: order2, metrics: { [revId]: rev.metrics } });
    const bundle2 = buildValidationResults(spec2, null, decisionsById, semanticsById, observation);
    revisedResults = [bundle2.aggregates[revId]];
  }

  if (want.final) {
    const initial = want.validation
      ? (spec.candidates || []).map(function (c) { return validationBundle.aggregates[c.id]; })
      : [];
    const all = initial.concat(revisedResults);
    const accepted = all.filter(function (i) { return i.verdict === 'pass'; });
    accepted.sort(function (a, b) { return b.combined_score - a.combined_score; });
    const selected = accepted.length ? accepted[0] : null;
    const ranking = all.slice().sort(function (a, b) {
      const pa = a.verdict === 'pass' ? 1 : 0, pb = b.verdict === 'pass' ? 1 : 0;
      if (pa !== pb) { return pb - pa; }
      return b.simulation_score - a.simulation_score;
    }).map(function (item) {
      return {
        candidate_id: item.candidate_id,
        verdict: item.verdict,
        semantic_score: item.semantic_score,
        simulation_score: item.simulation_score,
        combined_score: item.combined_score,
        feedback: item.feedback
      };
    });
    files.final = {
      schema_version: spec.schemaMismatch && spec.schemaMismatch.role === 'final' ? spec.schemaMismatch.version : 'tot-final-v1',
      case_id: caseId,
      event_id: caseId,
      generated_at: t.final,
      traffic_observation: ctx,
      visual_camera_reading: null,
      camera: cameraPayload(camera),
      scene_assessment: scene,
      traffic_context: ctx,
      status: selected ? 'selected' : 'no_safe_plan',
      selected_candidate_id: selected ? selected.candidate_id : null,
      selected_decision: selected ? selected.decision : null,
      selected_scores: selected ? {
        semantic_score: selected.semantic_score,
        simulation_score: selected.simulation_score,
        combined_score: selected.combined_score
      } : null,
      ranking: ranking,
      initial_validation_results: initial,
      revised_validation_results: revisedResults
    };
    mtimes.final = t.final;
    if (want.finalDecision && selected) {
      files.finalDecision = selected.decision;
      mtimes.finalDecision = t.final;
    }
  }

  /* 图片映射 */
  const imageMap = {};
  ['upstream', 'incident', 'downstream'].forEach(function (role) {
    const so = observation.spatial_observations.filter(function (x) { return x.role === role; })[0];
    const asset = IMAGE_ASSETS[role];
    const last = so.source_images[so.source_images.length - 1];
    const stem = last.file_name.replace(/\.[^.]+$/, '');
    imageMap['annotated|' + so.camera_folder + '|' + stem + '_YOLO车辆标注.jpg'] = {
      asset: asset.annotated, width: asset.width, height: asset.height
    };
    so.source_images.forEach(function (si) {
      const isLast = si.sequence === last.sequence;
      imageMap['original|' + so.camera_folder + '|' + si.file_name] = isLast
        ? { asset: asset.raw, width: asset.width, height: asset.height }
        : { asset: null, reason: '模拟数据仅提供每个 role 的最新一张原图（sequence=' + last.sequence + '）' };
    });
  });

  const ops = (spec.ops || []).map(function (op) {
    return Object.assign({ eventId: spec.id }, op);
  });

  return {
    raw: {
      eventId: spec.id,
      caseId: caseId,
      cameraFolder: camera.folder,
      files: files,
      mtimes: mtimes,
      fileNames: fileNames,
      imageMap: imageMap,
      ops: ops
    },
    meta: {
      eventId: spec.id,
      caseId: caseId,
      scenario: spec.scenario,
      note: spec.note || '',
      cameraId: camera.cameraId,
      stake: camera.stake,
      corridorId: camera.corridorId,
      travelDirection: camera.travelDirection,
      level: spec.level
    }
  };
}

/* ------------------------------------------------------------------ 其它模块 */

function buildCameras(events) {
  const lastObsByCamera = {};
  const eventCountByCamera = {};
  const unhandledByCamera = {};
  events.forEach(function (ev) {
    const obs = ev.raw.files.observation;
    if (!obs) { return; }
    obs.spatial_observations.forEach(function (so) {
      const id = so.camera.camera_id;
      if (!lastObsByCamera[id] || so.aggregate.stationary_ratio > 0) {
        if (!lastObsByCamera[id] || obs.generated_at > lastObsByCamera[id].generatedAt) {
          lastObsByCamera[id] = {
            generatedAt: obs.generated_at,
            aggregate: so.aggregate,
            flow: so.flow_estimate
          };
        }
      }
      eventCountByCamera[id] = (eventCountByCamera[id] || 0) + 1;
    });
  });

  return CAMERAS.map(function (c) {
    const last = lastObsByCamera[c.cameraId];
    const offline = c.cameraId === OFFLINE_CAMERA_ID;
    return {
      cameraId: c.cameraId,
      stake: c.stake,
      stakeMetre: c.stakeMetre,
      road: c.road,
      carriageway: c.carriageway,
      travelDirection: c.travelDirection,
      corridorId: c.corridorId,
      channel: c.channel,
      edge: null,
      edgeOffsetM: null,
      poiXY: null,
      state: offline ? 'offline' : 'online',
      stateReason: offline ? '连续 3 个采样周期未收到截图，判定离线' : null,
      lastObservedAt: offline ? '2026-12-07 19:58:12' : (last ? last.generatedAt : '2026-12-07 20:15:00'),
      lastObservation: last ? {
        heuristicLevel: last.aggregate.heuristic_level,
        meanVehicleCount: last.aggregate.mean_vehicle_count,
        meanBoxOccupancy: last.aggregate.mean_box_occupancy,
        stationaryRatio: last.aggregate.stationary_ratio,
        flowStatus: last.flow.status,
        flowReason: last.flow.status === 'unknown' ? last.flow.reason : null,
        flowVehPerHourPerDirection: last.flow.status === 'estimated' ? last.flow.flow_veh_per_hour_per_direction : null
      } : null,
      calibrated: false,
      recentEventCount: eventCountByCamera[c.cameraId] || 0,
      unhandledEventCount: unhandledByCamera[c.cameraId] || 0
    };
  });
}

function buildCorridors() {
  return Object.keys(STAKE_CONFIG.corridors).map(function (corridorId) {
    const cfg = STAKE_CONFIG.corridors[corridorId];
    const table = STAKE_TABLE.corridors[corridorId] || {};
    const cams = corridorCameras(corridorId);
    return {
      corridorId: corridorId,
      carriageway: cfg.carriageway,
      travelDirection: cfg.travel_direction,
      stakeRange: table['桩号范围'] || null,
      totalLengthM: table['走廊总长m'] === undefined ? null : table['走廊总长m'],
      netMetresPerStakeMetre: cfg.net_metres_per_stake_metre,
      controlPoints: (cfg.control_points || []).map(function (cp) {
        const tableCp = (table['控制点'] || []).filter(function (x) { return x.stake === cp.stake; })[0] || {};
        return {
          stake: cp.stake,
          edge: cp.expected_edge,
          edgeOffsetM: tableCp['edge内偏移m'] === undefined ? null : tableCp['edge内偏移m'],
          snapDistanceM: tableCp['离车道中心m'] === undefined ? null : tableCp['离车道中心m'],
          networkXY: cp.network_xy
        };
      }),
      cameraIds: cams.map(function (c) { return c.cameraId; }),
      edges: (table['edge对照表'] || []).map(function (e) {
        return {
          edge: e.edge === undefined ? e['edge'] : e.edge,
          lengthM: e['长度m'] === undefined ? null : e['长度m'],
          entryStake: e['起点桩号'] === undefined ? null : e['起点桩号'],
          exitStake: e['终点桩号'] === undefined ? null : e['终点桩号'],
          laneIds: e['车道'] || []
        };
      }),
      corridorEdges: cfg.corridor_edges || []
    };
  });
}

function buildOperations(events) {
  const ops = [];
  events.forEach(function (ev) { ev.raw.ops.forEach(function (op) { ops.push(op); }); });
  ops.sort(function (a, b) { return a.operatedAt < b.operatedAt ? 1 : -1; });
  return ops;
}

function buildSystem(events, cameras, errorFiles) {
  const counts = { total: events.length, pending: 0, processing: 0, blocked: 0, awaitingConfirm: 0,
    dispatched: 0, manual: 0, revoked: 0, suppressed: 0, light: 0, noSafePlan: 0, error: 0 };
  return {
    mode: 'mock',
    dataRoot: 'D:\\TRIP\\yolo_output',
    serverTime: REF_NOW,
    subsystems: [
      { key: 'screenshot', name: '截图器', state: 'running', lastActiveAt: '2026-12-07 20:15:00', detail: '三球机每 5 秒各 1 张', unavailable: true },
      { key: 'sync', name: 'WinSCP 同步', state: 'running', lastActiveAt: '2026-12-07 20:14:52', detail: '每 1 分钟', unavailable: true },
      { key: 'yolo', name: 'YOLO 观测', state: 'degraded', lastActiveAt: '2026-12-07 20:14:40', detail: '识别服务 · 1 台球机离线', unavailable: true },
      { key: 'analyzer', name: 'ToT 分析器', state: 'running', lastActiveAt: '2026-12-07 20:14:30', detail: 'qwen3.5:4b-q4_K_M', unavailable: true },
      { key: 'sumo', name: 'SUMO 验证', state: 'degraded', lastActiveAt: '2026-12-07 20:14:40', detail: '1 个事件验证失败、1 个事件流量未标定', unavailable: true },
      { key: 'dashboard', name: '本地决策看板', state: 'running', lastActiveAt: REF_NOW, detail: '本机只读看板服务', unavailable: false }
    ],
    cameras: {
      total: cameras.length,
      online: cameras.filter(function (c) { return c.state === 'online'; }).length,
      offline: cameras.filter(function (c) { return c.state === 'offline'; }).length,
      offlineIds: cameras.filter(function (c) { return c.state === 'offline'; }).map(function (c) { return c.cameraId; })
    },
    events: counts,
    sync: { lastSuccessAt: '2026-12-07 20:14:52', lastDurationSec: 3, consecutiveFailures: 0 },
    errorFileCount: errorFiles.length
  };
}

function buildTraffic(events, cameras) {
  const observations = events.map(function (ev) {
    const obs = ev.raw.files.observation;
    const fin = ev.raw.files.final;
    const link = ev.raw.files.link;
    const analysis = ev.raw.files.analysis;
    let outcome = 'awaiting_validation';
    if (link) { outcome = 'suppressed_duplicate'; }
    else if (fin && fin.status === 'selected') { outcome = 'final_selected'; }
    else if (fin && fin.status === 'no_safe_plan') { outcome = 'final_no_safe_plan'; }
    else if (analysis && analysis.scene_assessment && analysis.scene_assessment.congestion_level === 'light') { outcome = 'light_no_control'; }
    else if (!fin && ev.raw.files.validation) { outcome = 'awaiting_validation'; }
    else if (!fin) { outcome = 'blocked'; }
    return {
      caseId: obs.case_id,
      generatedAt: obs.generated_at,
      captureMinuteEpoch: obs.capture_minute_epoch,
      camera: { cameraId: obs.camera.camera_id, stake: obs.camera.stake },
      carriageway: obs.carriageway,
      travelDirection: obs.travel_direction,
      captureSpanS: obs.capture_span_s,
      aggregate: {
        heuristicLevel: obs.aggregate.heuristic_level,
        meanVehicleCount: obs.aggregate.mean_vehicle_count,
        stationaryRatio: obs.aggregate.stationary_ratio
      },
      flowStatus: obs.flow_prediction.status,
      flowVehPerHourPerDirection: obs.flow_prediction.status === 'estimated'
        ? obs.flow_prediction.flow_veh_per_hour_per_direction : null,
      linkedEventId: ev.meta.eventId,
      outcome: outcome
    };
  });

  /* EVT-006：球机离线，三球机不成组，未产生合并事件（只有 2 个 role） */
  const offlineCam = CAMERAS.filter(function (c) { return c.cameraId === OFFLINE_CAMERA_ID; })[0];
  const hzCams = corridorCameras('nanjing_side_hangzhou_bound');
  const idx = hzCams.findIndex(function (c) { return c.cameraId === OFFLINE_CAMERA_ID; });
  const partialRoles = [hzCams[idx - 1], hzCams[idx]].map(function (c, i) {
    return {
      role: i === 0 ? 'upstream' : 'incident',
      camera: { cameraId: c.cameraId, stake: c.stake, carriageway: c.carriageway, travelDirection: c.travelDirection },
      cameraFolder: c.folder,
      firstFrameVehicleCount: i === 0 ? 12 : 0,
      captureSpanS: i === 0 ? 57.4 : 0,
      aggregate: i === 0
        ? { meanVehicleCount: 12.4, meanBoxOccupancy: 0.112, stationaryRatio: 0.48, heuristicLevel: 'medium' }
        : null,
      flowStatus: i === 0 ? 'estimated' : 'unknown',
      frameCount: i === 0 ? 12 : 0
    };
  });
  observations.push({
    caseId: 'group_offline_' + OFFLINE_CAMERA_ID.replace(/[^A-Za-z0-9]/g, '').toLowerCase(),
    generatedAt: '2026-12-07 20:13:05',
    captureMinuteEpoch: Math.floor(parseTime('2026-12-07 20:13:05') / 60),
    camera: { cameraId: offlineCam.cameraId, stake: offlineCam.stake },
    carriageway: offlineCam.carriageway,
    travelDirection: offlineCam.travelDirection,
    captureSpanS: 0,
    aggregate: null,
    flowStatus: 'unknown',
    flowVehPerHourPerDirection: null,
    linkedEventId: null,
    outcome: 'no_output',
    outcomeReason: '事件球机 ' + offlineCam.cameraId + ' 离线，三球机不成组，未生成合并事件（缺少 downstream）',
    spatial: partialRoles
  });

  const flows = [];
  cameras.forEach(function (c) {
    if (c.state !== 'online') { return; }
    const last = c.lastObservation;
    if (!last) { return; }
    flows.push({
      cameraId: c.cameraId,
      stake: c.stake,
      capturedAt: c.lastObservedAt,
      status: last.flowStatus,
      flowVehPerHourPerDirection: last.flowVehPerHourPerDirection,
      crossings: null,
      observationSpanS: null,
      matchFraction: null,
      reason: last.flowReason
    });
  });

  /*
   * 「流量未标定」告警：14 台球机全部 calibrated=false（真实链路无标定文件），
   * 但只有部分球机当前拿不到流量估计。文案必须把两个数字的关系说清楚，
   * 否则与下方明细并列展示时会被读成矛盾（复测 R-2）。
   */
  const flowUnknownIds = cameras.filter(function (c) {
    return c.lastObservation && c.lastObservation.flowStatus === 'unknown';
  }).map(function (c) { return c.cameraId; });

  const overview = {
    asOf: REF_NOW,
    corridors: ['hangzhou_side_nanjing_bound', 'nanjing_side_hangzhou_bound'].map(function (corridorId) {
      const cams = cameras.filter(function (c) { return c.corridorId === corridorId; });
      const levels = cams.map(function (c) { return c.lastObservation ? c.lastObservation.heuristicLevel : 'light'; });
      const order = { light: 0, medium: 1, heavy: 2 };
      let level = 'light';
      levels.forEach(function (l) { if (order[l] > order[level]) { level = l; } });
      return {
        corridorId: corridorId,
        carriageway: cams[0].carriageway,
        travelDirection: cams[0].travelDirection,
        level: level,
        onlineCameras: cams.filter(function (c) { return c.state === 'online'; }).length,
        totalCameras: cams.length,
        cameras: cams.map(function (c) {
          return {
            cameraId: c.cameraId,
            stake: c.stake,
            heuristicLevel: c.lastObservation ? c.lastObservation.heuristicLevel : null,
            meanVehicleCount: c.lastObservation ? c.lastObservation.meanVehicleCount : null,
            stationaryRatio: c.lastObservation ? c.lastObservation.stationaryRatio : null,
            flowVehPerHourPerDirection: c.lastObservation ? c.lastObservation.flowVehPerHourPerDirection : null,
            flowStatus: c.lastObservation ? c.lastObservation.flowStatus : 'unknown',
            updatedAt: c.lastObservedAt
          };
        })
      };
    }),
    alerts: [
      { type: 'camera_offline', cameraIds: [OFFLINE_CAMERA_ID],
        message: offlineCam.cameraId + ' 离线，涉及的 3 组三球机无法成组' },
      { type: 'flow_uncalibrated', cameraIds: flowUnknownIds,
        message: '全部 ' + cameras.length + ' 台球机均未做计数线标定；其中 ' + flowUnknownIds.length +
          ' 台当前无流量估计，SUMO 验证将直接中止（下方明细即这 ' + flowUnknownIds.length + ' 台）' }
    ]
  };

  return { overview: overview, observations: observations, flows: flows };
}

function buildTotConfig() {
  return {
    sumo: {
      binary: RUNTIME.sumo_binary,
      warmupSteps: RUNTIME.warmup_steps,
      incidentWarmupSteps: RUNTIME.incident_warmup_steps,
      observationReconstructionMaxSteps: RUNTIME.observation_reconstruction_max_steps,
      evaluationSteps: RUNTIME.evaluation_steps,
      stepLengthS: RUNTIME.step_length_s,
      seed: RUNTIME.seed
    },
    weights: { semantic: RUNTIME.semantic_weight, simulation: RUNTIME.simulation_weight, stability: RUNTIME.stability_weight },
    maxRevisionRequests: RUNTIME.max_revision_requests,
    profiles: RUNTIME.profiles,
    validation: {
      maxCollisions: V.max_collisions,
      maxTeleports: V.max_teleports,
      maxEmergencyStops: V.max_emergency_stops,
      minMeanSpeedRatio: V.min_mean_speed_ratio,
      maxMeanOccupancyPercent: V.max_mean_occupancy_percent,
      maxMeanHaltingVehicles: V.max_mean_halting_vehicles,
      maxQueueGrowthVehicles: V.max_queue_growth_vehicles,
      maxTimeLossAreaPerStep: V.max_time_loss_area_per_step,
      minThroughputVehicles: V.min_throughput_vehicles,
      passScore: V.pass_score,
      reviseScore: V.revise_score,
      occupancyScalePercent: V.occupancy_scale_percent,
      haltingScaleVehicles: V.halting_scale_vehicles,
      queueGrowthScaleVehicles: V.queue_growth_scale_vehicles,
      timeLossScalePerStep: V.time_loss_scale_per_step,
      throughputScaleVehicles: V.throughput_scale_vehicles,
      maxRelativeSpeedDropFraction: V.max_relative_speed_drop_fraction,
      maxRelativeOccupancyIncreaseFraction: V.max_relative_occupancy_increase_fraction,
      maxRelativeHaltingIncreaseFraction: V.max_relative_halting_increase_fraction,
      maxRelativeQueueIncreaseVehicles: V.max_relative_queue_increase_vehicles,
      maxRelativeTimeLossIncreaseFraction: V.max_relative_time_loss_increase_fraction,
      minRelativeThroughputRatio: V.min_relative_throughput_ratio
    },
    allowedSpeedsMps: [13.9, 16.7, 19.4, 22.2, 25.0, 27.8, 30.6, 33.33],
    firstCycleAllowedSpeedsMps: [27.8, 30.6],
    maxDeltaMps: 5.6,
    controlIntervalS: 180,
    eventQuietMinutes: 30
  };
}

function buildAgent(events) {
  const ev = events.filter(function (e) { return e.meta.eventId === 'EVT-001'; })[0];
  const fin = ev.raw.files.final;
  const decision = fin.selected_decision;
  const actions = decision.control_plan.actions;
  const speeds = actions.map(function (a) { return a.speed_mps; });
  return {
    sessions: [
      {
        sessionId: 'sess-0001',
        eventId: 'EVT-001',
        title: 'EVT-001 · K2105+628 重度拥堵管控研判',
        createdAt: '2026-12-07 20:04:40',
        state: 'active',
        messages: [
          { messageId: 'msg-0001', seq: 1, role: 'user', createdAt: '2026-12-07 20:04:40',
            content: '请分析 K2105+628 的拥堵并给出限速建议。', attachments: [{ type: 'image', imageId: 'img-incident-annotated-3' }] },
          { messageId: 'msg-0002', seq: 2, role: 'assistant', createdAt: '2026-12-07 20:04:46',
            card: {
              title: '事件已受理',
              intro: '已收到您提交的路网安全事件信息，系统正在调用 TRIP 路网安全智能体开展分析。',
              conclusion: '',
              metrics: [],
              gradient: null,
              steps: [
                { stepNo: 1, title: '根据异常图片给出管控建议', state: 'done', defaultOpen: false,
                  summary: '已生成 3 个候选限速方案', detail: '候选 1 保守平滑、候选 2 均衡梯度、候选 3 上游节流，限速档位均取 30.6 / 27.8 m/s。' },
                { stepNo: 2, title: 'SUMO 仿真模拟管控，并给出反馈', state: 'running', defaultOpen: false,
                  summary: '首轮验证进行中', detail: '正在基于同一父快照对 3 个候选做 180 秒 SUMO 验证。' },
                { stepNo: 3, title: '根据反馈，给出最终管控建议', state: 'pending', defaultOpen: true,
                  summary: '等待验证结果', detail: '' }
              ]
            } },
          { messageId: 'msg-0003', seq: 3, role: 'assistant', createdAt: '2026-12-07 20:09:40',
            card: {
              title: 'SUMO 验证完成',
              intro: '首轮验证结果：PASS 1 / REVISE 1 / REJECT 1。',
              conclusion: '',
              metrics: [],
              gradient: null,
              steps: [
                { stepNo: 1, title: '根据异常图片给出管控建议', state: 'done', defaultOpen: false,
                  summary: '已生成 3 个候选限速方案', detail: '候选 1 保守平滑、候选 2 均衡梯度、候选 3 上游节流。' },
                { stepNo: 2, title: 'SUMO 仿真模拟管控，并给出反馈', state: 'done', defaultOpen: false,
                  summary: 'PASS 1 / REVISE 1 / REJECT 1', detail: '候选 2 排队增长 12.4 辆超过动态上限 9.8 辆，已请求大模型修订一次。' },
                { stepNo: 3, title: '根据反馈，给出最终管控建议', state: 'running', defaultOpen: true,
                  summary: '大模型正在修订 candidate_2', detail: '' }
              ]
            } },
          { messageId: 'msg-0004', seq: 4, role: 'assistant', createdAt: '2026-12-07 20:12:20',
            card: {
              title: '最终管控建议',
              intro: '已根据 SUMO 反馈完成一次修订并复验。',
              conclusion: '基于 ' + actions.length + ' 段桩号区间的仿真结果，原控制策略在 K2105+628 附近减速梯度过大。' +
                '改进策略把过渡区拉长，并在瓶颈区把限速下调至 ' + Math.min.apply(null, speeds).toFixed(1) +
                ' m/s，形成从 ' + Math.max.apply(null, speeds).toFixed(1) + ' m/s 平滑降至 ' +
                Math.min.apply(null, speeds).toFixed(1) + ' m/s 的渐变梯度，以避免急刹车导致的追尾事故。',
              metrics: [
                { label: '初始限速', value: Math.max.apply(null, speeds).toFixed(1) + ' m/s' },
                { label: '瓶颈区限速', value: Math.min.apply(null, speeds).toFixed(1) + ' m/s' },
                { label: '约等于车速', value: Math.round(Math.min.apply(null, speeds) * 3.6) + ' km/h' },
                { label: '关键瓶颈位置', value: 'K2105+628' },
                { label: '桩号区间数', value: actions.length + ' 段' }
              ],
              gradient: { from: Math.max.apply(null, speeds).toFixed(1), to: Math.min.apply(null, speeds).toFixed(1), unit: 'm/s' },
              steps: [
                { stepNo: 1, title: '根据异常图片给出管控建议', state: 'done', defaultOpen: false,
                  summary: '已生成 3 个候选限速方案', detail: '候选 1 保守平滑、候选 2 均衡梯度、候选 3 上游节流。' },
                { stepNo: 2, title: 'SUMO 仿真模拟管控，并给出反馈', state: 'done', defaultOpen: false,
                  summary: 'PASS 1 / REVISE 1 / REJECT 1', detail: '候选 2 排队增长 12.4 辆超过动态上限 9.8 辆，已请求修订。' },
                { stepNo: 3, title: '根据反馈，给出最终管控建议', state: 'done', defaultOpen: true,
                  summary: '已选出 candidate_2_rev1（综合得分 ' + fin.selected_scores.combined_score.toFixed(4) + '）',
                  detail: '修订方案把过渡区从 800 m 拉长到 1100 m，瓶颈区限速 27.8 m/s（约 100 km/h）。' }
              ]
            } }
        ]
      }
    ],
    note: '智能体后端尚不存在，本模块为契约预留；mock 模式用脚本化回放实现。'
  };
}

/* ------------------------------------------------------------------ 输出 */

function writeJs(name, body) {
  const p = path.join(OUT, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
  return p;
}

function wrapAssign(assignments) {
  return '/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */\n' +
    '(function (M) {\n' + assignments + '\n})(window.TRIP_MOCK = window.TRIP_MOCK || {});\n';
}

function j(v) { return JSON.stringify(v, null, 1); }

function main() {
  const events = EVENT_SPECS.map(buildEvent);
  const cameras = buildCameras(events);
  const corridors = buildCorridors();
  const operations = buildOperations(events);
  const traffic = buildTraffic(events, cameras);
  const errorFiles = [];
  events.forEach(function (ev) {
    if (ev.raw.files.final && ev.raw.files.final.schema_version === 'tot-final-v2') {
      errorFiles.push({
        file: ev.meta.cameraFolder + '/' + ev.raw.fileNames.final,
        type: 'schema_mismatch',
        detail: 'schema_version 不是 tot-final-v1',
        detectedAt: '2026-12-07 19:40:12',
        eventId: ev.meta.eventId
      });
    }
    if (ev.raw.files.candidates && ev.raw.files.candidates.__corrupted) {
      errorFiles.push({
        file: ev.meta.cameraFolder + '/' + ev.raw.fileNames.candidates,
        type: 'corrupted',
        detail: ev.raw.files.candidates.__corruptedReason,
        detectedAt: '2026-12-07 19:21:44',
        eventId: ev.meta.eventId
      });
    }
  });
  const system = buildSystem(events, cameras, errorFiles);

  /* 事件按发生时间倒序 */
  const ordered = events.slice().sort(function (a, b) {
    const ta = a.raw.mtimes.observation || '';
    const tb = b.raw.mtimes.observation || '';
    return ta < tb ? 1 : -1;
  });

  const written = [];

  written.push(writeJs('meta.js', wrapAssign(
    '  M.meta = ' + j({
      generatedAt: GENERATED_AT,
      refNow: REF_NOW,
      generator: 'tools/gen-mock.js',
      source: '只读真实配置：camera_channels.json / config.json / stake_config.json / stake_table.json / tot_runtime_config.json',
      mockNotes: [
        '参考时间固定为 ' + REF_NOW + '，10/15/30 分钟阈值推导结果不随真实时钟漂移。',
        'eventId 使用设计文档 D.3 的 EVT-xxx；真实链路的 case_id 为 group_<16hex>，两者同时提供。',
        '为控制文件体积，detections 仅在每个 role 的最后一帧（对应标注图的那一帧）保留完整检测框，其余帧为空数组；真实链路每帧都带 detections。',
        '原图仅提供每个 role 的最新一张（sequence=3），其余两张标记为不可用并给出原因。',
        '全部 14 台球机 calibrated=false，与真实链路一致（flow_calibration.json 无实际标定文件）。'
      ],
      frontEndOnlyFields: [
        'TRIP_MOCK.eventMeta[].eventId / scenario / note（演示用别名与场景说明）',
        'TRIP_MOCK.eventMeta[].cameraId / stake / corridorId / travelDirection / level（演示用事件定位，真实链路取自 camera 与 scene_assessment）',
        'TRIP_MOCK.traffic.observations[].outcomeReason（未产生事件时的原因文案）',
        'TRIP_MOCK.operations[].eventId（真实链路按 eventId 查询操作记录）',
        'TRIP_MOCK.cameras[].state / stateReason / calibrated / lastObservation / lastObservedAt / recentEventCount / unhandledEventCount（演示用运行态，真实链路由后端上报）',
        'TRIP_MOCK.cameras[].groupRole / groupPeers（展示用三球机穷举分组，真实链路由接口层现算）',
        'TRIP_MOCK.system.subsystems / sync / cameras / dataRoot（演示用健康快照，真实链路由后端上报）'
      ]
    }) + ';'
  )));

  written.push(writeJs('system.js', wrapAssign('  M.system = ' + j(system) + ';')));
  written.push(writeJs('cameras.js', wrapAssign('  M.cameras = ' + j(cameras) + ';')));
  written.push(writeJs('corridors.js', wrapAssign(
    '  M.corridors = ' + j({
      schemaVersion: STAKE_CONFIG.schema_version,
      road: STAKE_CONFIG.road,
      coordinateCalibration: STAKE_CONFIG.coordinate_calibration,
      items: corridors
    }) + ';'
  )));
  written.push(writeJs('traffic.js', wrapAssign('  M.traffic = ' + j(traffic) + ';')));
  written.push(writeJs('tot.js', wrapAssign(
    '  M.tot = ' + j({ config: buildTotConfig(), note: 'V6 运行时配置直接取自 tot_runtime_config.json' }) + ';'
  )));
  written.push(writeJs('operations.js', wrapAssign('  M.operations = ' + j(operations) + ';')));
  written.push(writeJs('agent.js', wrapAssign('  M.agent = ' + j(buildAgent(events)) + ';')));
  written.push(writeJs('plans.js', wrapAssign(
    '  M.plans = ' + j({
      note: '方案台账由接口层从事件 + 操作记录实时推导，不单独存快照，避免与操作记录不一致。',
      exportColumns: [
        { key: 'eventId', label: '事件编号' },
        { key: 'planId', label: '方案编号' },
        { key: 'status', label: '业务状态' },
        { key: 'cameraId', label: '球机' },
        { key: 'stake', label: '桩号' },
        { key: 'travelDirection', label: '行车方向' },
        { key: 'actionCount', label: '区间数' },
        { key: 'minSpeedKmh', label: '最低限速(km/h)' },
        { key: 'maxSpeedKmh', label: '最高限速(km/h)' },
        { key: 'combinedScore', label: '综合得分' },
        { key: 'createdAt', label: '生成时间' },
        { key: 'dispatchedAt', label: '下发时间' },
        { key: 'operator', label: '操作人' }
      ]
    }) + ';'
  )));

  written.push(writeJs('events/index.js', wrapAssign(
    '  M.eventOrder = ' + j(ordered.map(function (e) { return e.meta.eventId; })) + ';\n' +
    '  M.eventMeta = ' + j(ordered.reduce(function (acc, e) { acc[e.meta.eventId] = e.meta; return acc; }, {})) + ';\n' +
    '  M.events = M.events || {};'
  )));

  ordered.forEach(function (ev) {
    written.push(writeJs('events/' + ev.meta.eventId + '.js', wrapAssign(
      '  M.events = M.events || {};\n' +
      '  M.events[' + JSON.stringify(ev.meta.eventId) + '] = ' + j(ev.raw) + ';'
    )));
  });

  /* ---- 断言：候选分档必须与设计意图一致 ---- */
  const problems = [];
  events.forEach(function (ev) {
    const spec = EVENT_SPECS.filter(function (s) { return s.id === ev.meta.eventId; })[0];
    if (!spec.expect || !spec.expect.verdicts) { return; }
    const fin = ev.raw.files.final;
    if (!fin) {
      /* 处理中事件（EVT-005C）：分档从 _ToT验证.json 直接断言 */
      const results = ev.raw.files.validation ? ev.raw.files.validation.results : [];
      Object.keys(spec.expect.verdicts).forEach(function (cid) {
        const row = results.filter(function (x) { return x.candidate_id === cid; })[0];
        if (!row) { problems.push(ev.meta.eventId + ' 缺少候选 ' + cid); return; }
        if (row.verdict !== spec.expect.verdicts[cid]) {
          problems.push(ev.meta.eventId + ' ' + cid + ' 期望 ' + spec.expect.verdicts[cid] + ' 实际 ' + row.verdict +
            '（score=' + row.simulation_score + '）');
        }
      });
      const reqs = ev.raw.files.validation.revision_requests || [];
      const reqIds = reqs.map(function (x) { return x.candidate_id; });
      if (spec.expect.revisionRequest && reqIds.indexOf(spec.expect.revisionRequest) < 0) {
        problems.push(ev.meta.eventId + ' 期望修订请求 ' + spec.expect.revisionRequest + ' 实际 [' + reqIds.join(',') + ']');
      }
      return;
    }
    const all = (fin.initial_validation_results || []).concat(fin.revised_validation_results || []);
    Object.keys(spec.expect.verdicts).forEach(function (cid) {
      const row = all.filter(function (x) { return x.candidate_id === cid; })[0];
      if (!row) { problems.push(ev.meta.eventId + ' 缺少候选 ' + cid); return; }
      if (row.verdict !== spec.expect.verdicts[cid]) {
        problems.push(ev.meta.eventId + ' ' + cid + ' 期望 ' + spec.expect.verdicts[cid] + ' 实际 ' + row.verdict +
          '（score=' + row.simulation_score + '）');
      }
    });
    if (spec.expect.selected !== undefined) {
      const got = fin.selected_candidate_id;
      if (got !== spec.expect.selected) {
        problems.push(ev.meta.eventId + ' 期望选优 ' + spec.expect.selected + ' 实际 ' + got);
      }
    }
    if (spec.expect.finalStatus && fin.status !== spec.expect.finalStatus) {
      problems.push(ev.meta.eventId + ' 期望最终状态 ' + spec.expect.finalStatus + ' 实际 ' + fin.status);
    }
  });

  console.log('生成文件 ' + written.length + ' 个：');
  written.forEach(function (p) { console.log('  ' + path.relative(ROOT, p).replace(/\\/g, '/')); });

  if (problems.length) {
    console.error('\n分档断言未通过：');
    problems.forEach(function (p) { console.error('  ✗ ' + p); });
    return 1;
  }
  console.log('\n分档断言全部通过。');
  return 0;
}

process.exitCode = main();
