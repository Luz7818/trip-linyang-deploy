/*
 * schema_version 白名单校验（设计文档 C.1.6）。
 * 未命中 → SCHEMA_MISMATCH：标「数据版本不兼容」徽标、禁用所有操作按钮、详情降级为只读 JSON 查看器。
 */
(function (TRIP) {
  'use strict';

  var WHITELIST = {
    'traffic-observation-v1': 1,
    'traffic-observation-group-v1': 1,
    'flow-v2': 1,
    'congestion-analysis-v1': 1,
    'event-link-v1': 1,
    'tot-candidates-v1': 1,
    'tot-validation-v1': 1,
    'tot-revisions-v1': 1,
    'stake-control-v1': 1,
    'tot-final-v1': 1,
    'camera-channel-v1': 1,
    'stake-map-v2': 1
  };

  /* 各文件角色期望的 schema_version（用于「读到的是不是该读的那个文件」） */
  var EXPECTED = {
    observation: 'traffic-observation-group-v1',
    analysis: 'congestion-analysis-v1',
    link: 'event-link-v1',
    candidates: 'tot-candidates-v1',
    validation: 'tot-validation-v1',
    revisions: 'tot-revisions-v1',
    final: 'tot-final-v1',
    finalDecision: 'stake-control-v1',
    flow: 'flow-v2'
  };

  function isWhitelisted(version) {
    return !!version && Object.prototype.hasOwnProperty.call(WHITELIST, version);
  }

  /*
   * 校验一个对象的 schema_version。
   * 返回 { ok, version, code, message, detail }
   */
  function check(obj, expectedVersion) {
    var version = obj && typeof obj === 'object' ? obj.schema_version : null;
    if (!version) {
      return { ok: false, version: null, code: 'SCHEMA_MISMATCH',
               message: '数据版本不兼容', detail: '缺少 schema_version 字段。' };
    }
    if (!isWhitelisted(version)) {
      return { ok: false, version: version, code: 'SCHEMA_MISMATCH',
               message: '数据版本不兼容',
               detail: 'schema_version「' + version + '」不在前端白名单内。' };
    }
    if (expectedVersion && version !== expectedVersion) {
      return { ok: false, version: version, code: 'SCHEMA_MISMATCH',
               message: '数据版本不兼容',
               detail: '期望 ' + expectedVersion + '，实际读到 ' + version + '。' };
    }
    return { ok: true, version: version, code: 0, message: 'OK', detail: '' };
  }

  /*
   * 校验一个事件的全部阶段文件。
   * 返回 { ok, mismatches:[{role,name,version,expected,detail}], corrupted:[{role,name,detail}] }
   */
  function checkEventFiles(files, fileNames) {
    var mismatches = [];
    var corrupted = [];
    var names = fileNames || {};
    var role;
    for (role in EXPECTED) {
      if (!Object.prototype.hasOwnProperty.call(EXPECTED, role)) { continue; }
      var payload = files ? files[role] : null;
      if (payload === null || payload === undefined) { continue; }
      if (payload.__corrupted) {
        corrupted.push({ role: role, name: names[role] || role,
                         detail: payload.__corruptedReason || 'JSON 解析失败' });
        continue;
      }
      var res = check(payload, EXPECTED[role]);
      if (!res.ok) {
        mismatches.push({ role: role, name: names[role] || role, version: res.version,
                          expected: EXPECTED[role], detail: res.detail });
      }
    }
    return { ok: mismatches.length === 0 && corrupted.length === 0, mismatches: mismatches, corrupted: corrupted };
  }

  TRIP.schema = TRIP.register('schema', {
    WHITELIST: WHITELIST,
    EXPECTED: EXPECTED,
    isWhitelisted: isWhitelisted,
    check: check,
    checkEventFiles: checkEventFiles
  });
})(window.TRIP = window.TRIP || {});
