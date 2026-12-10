/*
 * 格式化与枚举文案。
 * 原则：任何缺失值都渲染为「—」，绝不出现 undefined / null / NaN。
 */
(function (TRIP) {
  'use strict';

  var DASH = '—';

  function isNil(v) { return v === null || v === undefined || v === ''; }

  /* ---------------- 枚举文案 ---------------- */
  var TEXT = {
    status: {
      pending: '待处置', processing: '处理中', blocked: '已阻塞',
      awaiting_confirm: '待确认', dispatched: '已下发', manual: '转人工',
      revoked: '已撤销', suppressed: '已抑制', light: '无需管控',
      error: '数据异常', no_safe_plan: '无安全方案'
    },
    finalStatus: { selected: '已选出方案', no_safe_plan: '未找到安全方案' },
    verdict: { pass: '通过', revise: '待修订', reject: '拒绝' },
    strategy: {
      conservative_smooth: '保守平滑', balanced: '均衡',
      upstream_metering: '上游节流', llm_revision: '大模型修订'
    },
    congestionLevel: { light: '轻度', medium: '中度', heavy: '重度' },
    severity: { none: '无', low: '低', medium: '中', high: '高', critical: '严重' },
    confidence: { high: '高', medium: '中', low: '低' },
    incidentType: {
      congestion: '拥堵', none: '无事件',
      rear_end: '追尾', collision: '碰撞', multi_vehicle_collision: '多车碰撞',
      rollover: '翻车', vehicle_fire: '车辆起火', stalled_vehicle: '故障停车', other_accident: '其他事故'
    },
    stageState: {
      pending: '未开始', running: '进行中', done: '已完成',
      skipped: '已跳过', blocked: '已阻塞', failed: '失败'
    },
    stageKey: {
      screenshot: '原始截图', yolo: 'YOLO 识别', analysis: '研判与候选',
      validation: 'SUMO 验证', revision: '大模型修订', final: '最终方案'
    },
    cameraState: { online: '在线', offline: '离线', degraded: '降级', unknown: '未知' },
    role: { upstream: '上游', incident: '事件点', downstream: '下游' },
    subsystemState: { running: '运行中', degraded: '降级', stopped: '已停止', unknown: '未知' },
    action: { ack: '受理确认', dispatch: '登记下发', revoke: '撤销下发', takeover: '转人工处置' },
    measures: {
      field_dispatch: '现场疏导', vms: '情报板', rescue: '救援',
      lane_closure: '封道', police_on_site: '警力到场'
    },
    priority: { normal: '一般', urgent: '紧急' },
    flowStatus: { estimated: '已估计', unknown: '未标定' },
    outcome: {
      final_selected: '已选出方案', final_no_safe_plan: '无安全方案',
      suppressed_duplicate: '重复抑制', light_no_control: '轻度无管控',
      awaiting_validation: '等待验证', blocked: '验证阻塞', no_output: '未产生记录'
    },
    requestReason: {
      revise_verdict: '分档为「待修订」，请求大模型修订',
      all_candidates_rejected_fallback: '三个候选全部被拒，回退挑选最有修订价值者再试一次'
    },
    errorType: { corrupted: '文件损坏', schema_mismatch: '版本不兼容', unreadable: '不可读' },
    blockedCode: {
      FLOW_UNCALIBRATED: '跨线流量未标定，SUMO 验证已中止',
      FLOW_OUT_OF_RANGE: '预测流量超出 60~3600 veh/h/方向',
      SNAPSHOT_NOT_REACHED: '排队重建未达标，拒绝用不匹配父快照做验证',
      PROFILE_WEIGHT_ZERO: '交通场景权重合计必须大于 0',
      UNSUPPORTED_EVENT_TYPE: '当前链路不支持事件类型',
      CAMERA_NOT_REGISTERED: '球机未登记',
      SPATIAL_ORDER_ERROR: '三球机上中下游顺序错误',
      VALIDATION_TIMEOUT: '验证超时（无结果文件且超阈值）'
    }
  };

  /* 阻塞原因 → 建议动作（接口层给出，页面只渲染） */
  var BLOCKED_ADVICE = {
    FLOW_UNCALIBRATED: '补充该球机的计数线与行车图像方向标定（flow_calibration.json）后重新触发验证。',
    FLOW_OUT_OF_RANGE: '检查计数线标定质量；短窗等效小时流量需落在 60~3600 之间。',
    SNAPSHOT_NOT_REACHED: '观测排队规模超出重建能力，请人工研判或等待下一观测周期。',
    PROFILE_WEIGHT_ZERO: '检查 tot_runtime_config.json 的 profiles 配置。',
    UNSUPPORTED_EVENT_TYPE: '当前链路仅支持拥堵事件，请人工接管。',
    CAMERA_NOT_REGISTERED: '在 config.json / stake_config.json 中登记该球机。',
    SPATIAL_ORDER_ERROR: '检查三球机桩号与行车方向配置是否正确。',
    VALIDATION_TIMEOUT: '检查 SUMO 验证进程（decision_watcher.py）是否存活。'
  };

  /*
   * 徽标语义（对应 E.4.1 配色映射表）：ok / warn / danger / neutral / info / accent
   *
   * 红色（danger）只留给「无安全方案 / 数据异常 / 阻塞」三类；拥堵等级里最重的「重度」
   * 用琥珀而不是红色，避免把「严重但仍在处理」的拥堵与三类必须人工介入的状态混为一谈。
   */
  var TONE = {
    selected: 'ok', pass: 'ok', dispatched: 'ok', online: 'ok', running: 'ok', done: 'ok', success: 'ok',
    dispatch: 'ok',
    revise: 'warn', processing: 'warn', awaiting_confirm: 'warn', degraded: 'warn', heavy: 'warn',
    reject: 'danger', no_safe_plan: 'danger', error: 'danger', offline: 'danger', failed: 'danger',
    stopped: 'danger', blocked: 'danger',
    suppressed: 'neutral', light: 'neutral', revoked: 'neutral', revoke: 'neutral', unknown: 'neutral',
    skipped: 'neutral',
    manual: 'info', ack: 'info', takeover: 'info', pending: 'info', medium: 'info',
    running_stage: 'accent'
  };

  function text(group, value) {
    if (isNil(value)) { return DASH; }
    var map = TEXT[group];
    if (!map) { return String(value); }
    var key = String(value);
    if (Object.prototype.hasOwnProperty.call(map, key)) { return map[key]; }
    var lower = key.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(map, lower)) { return map[lower]; }
    return String(value);
  }

  function tone(value) {
    if (isNil(value)) { return 'neutral'; }
    var key = String(value);
    if (Object.prototype.hasOwnProperty.call(TONE, key)) { return TONE[key]; }
    var lower = key.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(TONE, lower)) { return TONE[lower]; }
    return 'neutral';
  }

  /* ---------------- 数值 ---------------- */
  function num(value, digits) {
    if (isNil(value)) { return DASH; }
    var n = Number(value);
    if (!isFinite(n)) { return DASH; }
    var d = digits === undefined ? 2 : digits;
    var s = n.toFixed(d);
    if (d > 0) { s = s.replace(/\.?0+$/, ''); }
    return s;
  }

  /* 固定小数位（不裁剪尾零），用于得分等需要对齐的场景 */
  function fixed(value, digits) {
    if (isNil(value)) { return DASH; }
    var n = Number(value);
    if (!isFinite(n)) { return DASH; }
    return n.toFixed(digits === undefined ? 4 : digits);
  }

  /* 综合得分：verdict != pass 时恒为 0.0，界面必须显示「—」（A.2.13 / 缺陷 2） */
  function combinedScore(value, verdict) {
    if (verdict && verdict !== 'pass') { return DASH; }
    if (isNil(value)) { return DASH; }
    var n = Number(value);
    if (!isFinite(n) || n === 0) { return DASH; }
    return n.toFixed(4);
  }

  function percent(value, digits) {
    if (isNil(value)) { return DASH; }
    var n = Number(value);
    if (!isFinite(n)) { return DASH; }
    return (n * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  }

  function speedKmh(mps) {
    if (isNil(mps)) { return null; }
    var n = Number(mps);
    if (!isFinite(n)) { return null; }
    return Math.round(n * 3.6);
  }

  function speedText(mps) {
    var kmh = speedKmh(mps);
    if (kmh === null) { return DASH; }
    return num(mps, 2) + ' m/s（' + kmh + ' km/h）';
  }

  function metres(value) {
    if (isNil(value)) { return DASH; }
    var n = Number(value);
    if (!isFinite(n)) { return DASH; }
    return n.toFixed(1) + ' m';
  }

  function count(value) {
    if (isNil(value)) { return DASH; }
    var n = Number(value);
    if (!isFinite(n)) { return DASH; }
    return String(Math.round(n));
  }

  /* ---------------- 时间 ---------------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function now() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
           pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  /* "YYYY-MM-DD HH:mm:ss" → Date（Safari/老内核对空格分隔支持不稳，统一换成 T） */
  function parseTime(value) {
    if (isNil(value)) { return null; }
    if (value instanceof Date) { return isNaN(value.getTime()) ? null : value; }
    if (typeof value === 'number') { return new Date(value * 1000); }
    var s = String(value).trim().replace(' ', 'T');
    var d = new Date(s);
    if (isNaN(d.getTime())) { return null; }
    return d;
  }

  function time(value) {
    var d = parseTime(value);
    if (!d) { return isNil(value) ? DASH : String(value); }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
           pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function clock(value) {
    var d = parseTime(value);
    if (!d) { return DASH; }
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function shortTime(value) {
    var d = parseTime(value);
    if (!d) { return DASH; }
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /* 相对「基准时间」的描述，基准默认取当前时间 */
  function ago(value, base) {
    var d = parseTime(value);
    var b = parseTime(base) || new Date();
    if (!d) { return DASH; }
    var diff = Math.round((b.getTime() - d.getTime()) / 1000);
    var abs = Math.abs(diff);
    var suffix = diff >= 0 ? '前' : '后';
    if (abs < 60) { return abs + ' 秒' + suffix; }
    if (abs < 3600) { return Math.round(abs / 60) + ' 分钟' + suffix; }
    if (abs < 86400) { return (abs / 3600).toFixed(1) + ' 小时' + suffix; }
    return (abs / 86400).toFixed(1) + ' 天' + suffix;
  }

  /* 两个时间点之间的耗时（秒 → 可读） */
  function duration(from, to) {
    var a = parseTime(from), b = parseTime(to);
    if (!a || !b) { return DASH; }
    var sec = Math.round((b.getTime() - a.getTime()) / 1000);
    if (sec < 0) { return DASH; }
    if (sec < 60) { return sec + ' 秒'; }
    var m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) { return m + ' 分' + (s ? ' ' + s + ' 秒' : ''); }
    var h = Math.floor(m / 60), mm = m % 60;
    return h + ' 小时' + (mm ? ' ' + mm + ' 分' : '');
  }

  function durationSec(from, to) {
    var a = parseTime(from), b = parseTime(to);
    if (!a || !b) { return null; }
    return Math.round((b.getTime() - a.getTime()) / 1000);
  }

  /* ---------------- 桩号 ---------------- */
  var STAKE_STRICT = /^K(\d+)\+(\d{3})$/;
  var STAKE_LOOSE = /^[Kk]\s*(\d+)\s*\+\s*(\d+(?:\.\d+)?)$/;

  /* 桩号 → 米（K2105+628 → 2105628）。解析失败返回 null */
  function stakeToMetre(stake) {
    if (isNil(stake)) { return null; }
    var m = STAKE_LOOSE.exec(String(stake).trim());
    if (!m) { return null; }
    return Number(m[1]) * 1000 + Number(m[2]);
  }

  function isValidStake(stake) { return STAKE_STRICT.test(String(stake || '')); }

  function metreToStake(metre) {
    if (isNil(metre)) { return DASH; }
    var n = Number(metre);
    if (!isFinite(n)) { return DASH; }
    var km = Math.floor(n / 1000);
    var rest = n - km * 1000;
    var s = rest.toFixed(rest % 1 === 0 ? 0 : 1);
    if (rest % 1 === 0) { s = String(Math.round(rest)); }
    while (s.length < 3 && s.indexOf('.') < 0) { s = '0' + s; }
    return 'K' + km + '+' + s;
  }

  /* 桩号比较：南京方向升序为正，杭州方向降序为正（由调用方决定方向） */
  function compareStake(a, b) {
    var ma = stakeToMetre(a), mb = stakeToMetre(b);
    if (ma === null || mb === null) { return 0; }
    return ma === mb ? 0 : (ma < mb ? -1 : 1);
  }

  /* ---------------- 其它 ---------------- */
  function padId(value, width) {
    var s = String(value === null || value === undefined ? '' : value);
    while (s.length < (width || 3)) { s = '0' + s; }
    return s;
  }

  function joinList(list, sep) {
    if (!list || !list.length) { return DASH; }
    return list.join(sep || '；');
  }

  /* 截断长文本（保留首尾，便于识别 eventId / 文件名） */
  function ellipsis(value, head, tail) {
    var s = String(value === null || value === undefined ? '' : value);
    var h = head === undefined ? 10 : head;
    var t = tail === undefined ? 6 : tail;
    if (s.length <= h + t + 1) { return s; }
    return s.slice(0, h) + '…' + s.slice(s.length - t);
  }

  function bytes(n) {
    var v = Number(n);
    if (!isFinite(v)) { return DASH; }
    if (v < 1024) { return v + ' B'; }
    if (v < 1024 * 1024) { return (v / 1024).toFixed(1) + ' KB'; }
    return (v / 1024 / 1024).toFixed(2) + ' MB';
  }

  TRIP.format = TRIP.register('format', {
    DASH: DASH,
    TEXT: TEXT,
    TONE: TONE,
    BLOCKED_ADVICE: BLOCKED_ADVICE,
    isNil: isNil,
    text: text,
    tone: tone,
    num: num,
    fixed: fixed,
    combinedScore: combinedScore,
    percent: percent,
    speedKmh: speedKmh,
    speedText: speedText,
    metres: metres,
    count: count,
    now: now,
    parseTime: parseTime,
    time: time,
    clock: clock,
    shortTime: shortTime,
    ago: ago,
    duration: duration,
    durationSec: durationSec,
    stakeToMetre: stakeToMetre,
    metreToStake: metreToStake,
    isValidStake: isValidStake,
    compareStake: compareStake,
    padId: padId,
    joinList: joinList,
    ellipsis: ellipsis,
    bytes: bytes
  });
})(window.TRIP = window.TRIP || {});
