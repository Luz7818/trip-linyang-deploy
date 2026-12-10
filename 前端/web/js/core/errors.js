/*
 * 错误码 → 呈现策略映射。
 * 业务错误码：原 20 个（设计文档 C.1.3）+ 控制面 6000 段 12 个（重构规格 6.2）
 *           + 前端本地码 6 个（C.1.4）。
 *
 * presentation 取值：
 *   'inline'    表单内联错误（就近显示在字段下方）
 *   'toast'     顶部轻提示
 *   'banner'    全局横幅（页面顶部常驻，直到恢复）
 *   'region'    局部区域错误态（替换该区域内容，带重试按钮）
 *   'detail'    详情区整块提示（如「事件不存在或已清理」）
 *   'badge'     行内徽标 + 禁用操作按钮
 *   'silent'    不打扰（仅控制台）
 */
(function (TRIP) {
  'use strict';

  /* ---------------- 业务错误码（后端返回） ---------------- */
  var BUSINESS = {
    1001: { name: 'INVALID_PARAM',              http: 400, title: '请求参数非法',       presentation: 'inline', level: 'warn' },
    1002: { name: 'INVALID_PAGE',               http: 400, title: '分页参数越界',       presentation: 'silent', level: 'warn', autoFix: true },
    1003: { name: 'INVALID_STAKE',              http: 400, title: '桩号格式非法',       presentation: 'inline', level: 'warn' },
    2001: { name: 'EVENT_NOT_FOUND',            http: 404, title: '事件不存在或已清理', presentation: 'detail', level: 'warn' },
    2002: { name: 'EVENT_STATE_CONFLICT',       http: 409, title: '事件当前状态不允许该操作', presentation: 'toast', level: 'warn', refresh: true },
    2003: { name: 'EVENT_SCHEMA_MISMATCH',      http: 422, title: '数据版本不兼容',     presentation: 'badge', level: 'danger', disableActions: true },
    2004: { name: 'EVENT_FILE_CORRUPTED',       http: 422, title: '事件文件已损坏',     presentation: 'badge', level: 'danger', disableActions: true },
    3001: { name: 'CAMERA_NOT_FOUND',           http: 404, title: '球机未登记',         presentation: 'detail', level: 'warn' },
    3002: { name: 'CAMERA_OFFLINE',             http: 409, title: '球机离线，无法执行该操作', presentation: 'toast', level: 'warn' },
    4001: { name: 'PLAN_NOT_FOUND',             http: 404, title: '方案不存在',         presentation: 'detail', level: 'warn' },
    4002: { name: 'PLAN_ALREADY_DISPATCHED',    http: 409, title: '该方案已下发，不可重复下发', presentation: 'toast', level: 'warn', refresh: true },
    4003: { name: 'PLAN_NOT_SAFE',              http: 409, title: '方案为「无安全方案」，禁止下发', presentation: 'toast', level: 'danger', highlightManual: true },
    4004: { name: 'PLAN_NOT_DISPATCHED',        http: 409, title: '方案未下发，不可撤销', presentation: 'toast', level: 'warn' },
    5001: { name: 'AGENT_UNAVAILABLE',          http: 503, title: '智能体服务未接入',   presentation: 'region', level: 'warn', degrade: 'agent_readonly' },
    5002: { name: 'AGENT_RATE_LIMIT',           http: 429, title: '智能体请求过于频繁，请稍后再试', presentation: 'toast', level: 'warn' },
    /*
     * 9001 是「服务端内部错误」：页面主内容区必须给出区域级错误态 + 重试按钮，
     * 只弹 toast 会让骨架屏永久停在「正在加载…」（验收 P1-2）。
     */
    9001: { name: 'INTERNAL_ERROR',             http: 500, title: '服务内部错误',       presentation: 'region', level: 'danger', retry: true },
    9002: { name: 'DATA_ROOT_UNREADABLE',       http: 500, title: '数据目录不可读',     presentation: 'banner', level: 'danger' },
    9003: { name: 'DATA_SOURCE_NOT_READY',      http: 503, title: '数据源未就绪',       presentation: 'banner', level: 'warn' },
    9004: { name: 'MOCK_FAULT_INJECTED',        http: 500, title: '演示用故障注入',     presentation: 'region', level: 'warn' }
  };

  /*
   * ---------------- 控制面业务码（重构规格 6.2，6000 段） ----------------
   * 只新增，不改动上面 20 个业务码的语义。
   */
  var CONTROL = {
    6001: { name: 'CAPTURE_TASK_NOT_FOUND',          http: 404, title: '截图任务不存在',             presentation: 'detail', level: 'warn' },
    6002: { name: 'TASK_STATE_CONFLICT',              http: 409, title: '当前状态不允许该操作',       presentation: 'toast',  level: 'warn', refresh: true },
    6003: { name: 'CHANNEL_BINDING_CONFLICT',         http: 409, title: '通道绑定冲突',               presentation: 'inline', level: 'warn' },
    6004: { name: 'CONTROL_PATH_FORBIDDEN',           http: 403, title: '路径不在允许范围内',         presentation: 'inline', level: 'danger' },
    6005: { name: 'CONTROL_ACTION_FAILED',            http: 500, title: '控制动作执行失败',           presentation: 'region', level: 'danger', retry: true },
    6006: { name: 'CAPABILITY_UNAVAILABLE',           http: 409, title: '该能力尚未接入',             presentation: 'badge',  level: 'warn' },
    6007: { name: 'CONTROL_BUSY',                     http: 409, title: '同类作业正在执行',           presentation: 'toast',  level: 'warn', refresh: true },
    6008: { name: 'CONTROL_TIMEOUT',                  http: 504, title: '作业超时并已回收',           presentation: 'region', level: 'warn', retry: true },
    6009: { name: 'INTERACTIVE_DESKTOP_UNAVAILABLE',  http: 503, title: '没有可用的交互桌面',         presentation: 'inline', level: 'warn' },
    6010: { name: 'CONTROL_OWNERSHIP_CONFLICT',       http: 409, title: '进程由外部托管，无法独立控制', presentation: 'badge',  level: 'warn' },
    6011: { name: 'RUN_RECORD_NOT_FOUND',             http: 404, title: '运行记录不存在或已过期',     presentation: 'detail', level: 'warn' },
    6012: { name: 'CONFIG_VERSION_CONFLICT',          http: 409, title: '配置版本已变化，请刷新后重试', presentation: 'toast',  level: 'warn', refresh: true }
  };
  for (var ckey in CONTROL) {
    if (Object.prototype.hasOwnProperty.call(CONTROL, ckey)) { BUSINESS[ckey] = CONTROL[ckey]; }
  }

  /* ---------------- 前端本地码（不由后端返回） ---------------- */
  var LOCAL = {
    NETWORK_ERROR:  { title: '数据服务未启动',     presentation: 'banner', level: 'danger', keepLastData: true, retry: true,
                      detail: '无法连接数据服务（{baseUrl}）。请确认后端已启动后点击「重试」。' },
    TIMEOUT:        { title: '加载超时',           presentation: 'region', level: 'warn', retry: true,
                      detail: '请求超过 {timeoutMs} 毫秒未返回。' },
    BAD_RESPONSE:   { title: '响应格式不正确',     presentation: 'region', level: 'danger',
                      detail: '响应体不是合法的统一响应包（缺 code 字段）。' },
    SCHEMA_MISMATCH:{ title: '数据版本不兼容',     presentation: 'badge', level: 'danger', disableActions: true,
                      detail: 'schema_version「{found}」不在前端白名单内。' },
    EMPTY:          { title: '暂无数据',           presentation: 'empty', level: 'neutral',
                      detail: '当前筛选条件下没有数据。' },
    FIELD_MISSING:  { title: '字段缺失',           presentation: 'silent', level: 'neutral',
                      detail: '该字段在数据中缺失或为 null，界面显示「—」。' }
  };

  /* 传输层内部码（仅用于重试判定，不直接展示） */
  var TRANSPORT = {
    HTTP_5XX: { title: '服务异常', presentation: 'region', level: 'danger' },
    HTTP_4XX: { title: '请求被拒绝', presentation: 'region', level: 'warn' },
    ABORTED:  { title: '请求已取消', presentation: 'silent', level: 'neutral' }
  };

  var ALL = {};
  var key;
  for (key in BUSINESS) { if (Object.prototype.hasOwnProperty.call(BUSINESS, key)) { ALL['B' + key] = BUSINESS[key]; } }
  for (key in LOCAL) { if (Object.prototype.hasOwnProperty.call(LOCAL, key)) { ALL[key] = LOCAL[key]; } }
  for (key in TRANSPORT) { if (Object.prototype.hasOwnProperty.call(TRANSPORT, key)) { ALL[key] = TRANSPORT[key]; } }

  function isLocal(code) {
    return typeof code === 'string' && (Object.prototype.hasOwnProperty.call(LOCAL, code) ||
      Object.prototype.hasOwnProperty.call(TRANSPORT, code));
  }

  function describe(code) {
    if (code === 0 || code === '0') { return { code: 0, name: 'OK', title: '成功', presentation: 'silent', level: 'ok' }; }
    if (typeof code === 'number' || (typeof code === 'string' && /^\d+$/.test(code))) {
      var entry = BUSINESS[Number(code)];
      if (entry) {
        return { code: Number(code), name: entry.name, title: entry.title, http: entry.http,
                 presentation: entry.presentation, level: entry.level,
                 autoFix: !!entry.autoFix, refresh: !!entry.refresh, retry: !!entry.retry,
                 disableActions: !!entry.disableActions, highlightManual: !!entry.highlightManual,
                 degrade: entry.degrade || null };
      }
      return { code: Number(code), name: 'UNKNOWN_BUSINESS_CODE', title: '未登记的业务错误码',
               presentation: 'toast', level: 'danger' };
    }
    var local = LOCAL[code] || TRANSPORT[code];
    if (local) {
      return { code: code, name: code, title: local.title, presentation: local.presentation, level: local.level,
               detail: local.detail || '', keepLastData: !!local.keepLastData, retry: !!local.retry,
               disableActions: !!local.disableActions, degrade: local.degrade || null };
    }
    return { code: code, name: 'UNKNOWN', title: '未知错误', presentation: 'toast', level: 'danger' };
  }

  /* 把 {baseUrl} / {timeoutMs} / {found} 等占位符替换成实际值 */
  function fill(text, vars) {
    if (!text) { return ''; }
    var out = String(text);
    if (vars) {
      for (var k in vars) {
        if (Object.prototype.hasOwnProperty.call(vars, k)) {
          out = out.split('{' + k + '}').join(String(vars[k]));
        }
      }
    }
    return out;
  }

  /*
   * 统一错误对象：接口层所有失败都会归一成这个结构，页面只认它。
   * {
   *   ok:false, code, name, title, message, detail, traceId, timestamp,
   *   presentation, level, retryable, httpStatus, raw, vars
   * }
   */
  function nowStamp() {
    return (TRIP.format && TRIP.format.now) ? TRIP.format.now() : new Date().toISOString();
  }

  function make(opts) {
    var code = opts.code;
    var info = describe(code);
    var vars = opts.vars || null;
    var message = opts.message || info.title;
    var detail = opts.detail !== undefined ? opts.detail : (info.detail ? fill(info.detail, vars) : '');
    return {
      ok: false,
      code: code,
      name: info.name,
      title: info.title,
      message: message,
      detail: detail,
      traceId: opts.traceId || '',
      timestamp: opts.timestamp || nowStamp(),
      presentation: opts.presentation || info.presentation,
      level: opts.level || info.level,
      retryable: opts.retryable !== undefined ? !!opts.retryable : !!info.retry,
      keepLastData: !!info.keepLastData,
      disableActions: !!info.disableActions,
      highlightManual: !!info.highlightManual,
      degrade: info.degrade || null,
      refresh: !!info.refresh,
      autoFix: !!info.autoFix,
      httpStatus: opts.httpStatus || 0,
      data: null
    };
  }

  /* 成功包 */
  function ok(data, meta) {
    meta = meta || {};
    return {
      ok: true,
      code: 0,
      name: 'OK',
      message: meta.message || 'OK',
      data: data === undefined ? null : data,
      traceId: meta.traceId || '',
      timestamp: meta.timestamp || nowStamp()
    };
  }

  function isRetryableCode(code) {
    var retryOn = (TRIP.config().retry && TRIP.config().retry.retryOn) || [];
    for (var i = 0; i < retryOn.length; i++) { if (retryOn[i] === code) { return true; } }
    return false;
  }

  TRIP.errors = TRIP.register('errors', {
    BUSINESS: BUSINESS,
    LOCAL: LOCAL,
    TRANSPORT: TRANSPORT,
    describe: describe,
    isLocal: isLocal,
    make: make,
    ok: ok,
    fill: fill,
    isRetryableCode: isRetryableCode,
    /* 供页面判断「这个错误是否该禁用所有操作按钮」 */
    disablesActions: function (err) { return !!(err && err.disableActions); }
  });
})(window.TRIP = window.TRIP || {});
