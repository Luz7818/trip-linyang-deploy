/*
 * ★ 全站唯一发起网络请求的地方。
 * 统一负责：超时 / 重试 / 请求合并（in-flight 去重）/ 取消 / 统一响应包解析 / 错误归一。
 *
 * 两条通路，共享同一套「超时 + 重试 + 包解析 + 错误归一」管线：
 *   TRIP.http.request(spec)            真实网络（fetch，缺失时降级 XMLHttpRequest）
 *   TRIP.http.simulate(spec, responder) mock 通路（responder 返回伪响应，不发任何网络请求）
 *
 * ★ 约定：两个通路都「永不 reject」。成功返回 TRIP.errors.ok(...)，
 *   失败返回 TRIP.errors.make(...)（含 code / presentation / level / traceId）。
 *   页面只需判断 res.ok，不必写 try/catch，也不会产生 unhandled rejection。
 */
(function (TRIP) {
  'use strict';

  var cfg = function () { return TRIP.config(); };
  var inflight = {};
  var localSeq = 0;

  /* ---------------- 取消令牌 ---------------- */
  function token() {
    var listeners = [];
    return {
      aborted: false,
      reason: '',
      abort: function (reason) {
        if (this.aborted) { return; }
        this.aborted = true;
        this.reason = reason || 'aborted';
        for (var i = 0; i < listeners.length; i++) {
          try { listeners[i](this.reason); } catch (e) { /* 忽略 */ }
        }
        listeners = [];
      },
      onAbort: function (fn) { if (this.aborted) { fn(this.reason); } else { listeners.push(fn); } }
    };
  }

  /* ---------------- 工具 ---------------- */
  function localTraceId() {
    localSeq += 1;
    var r = Math.floor(Math.random() * 0xffffff).toString(16);
    while (r.length < 6) { r = '0' + r; }
    return 'trp-local-' + Date.now().toString(36) + '-' + localSeq + r;
  }

  function requestId() {
    var r = Math.floor(Math.random() * 0xffffffff).toString(16);
    while (r.length < 8) { r = '0' + r; }
    return 'req-' + Date.now().toString(36) + '-' + r;
  }

  function serializeQuery(query) {
    if (!query) { return ''; }
    var parts = [];
    for (var k in query) {
      if (!Object.prototype.hasOwnProperty.call(query, k)) { continue; }
      var v = query[k];
      if (v === null || v === undefined || v === '') { continue; }
      if (Array.isArray(v)) {
        if (!v.length) { continue; }
        parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v.join(',')));
      } else if (typeof v === 'boolean') {
        parts.push(encodeURIComponent(k) + '=' + (v ? 'true' : 'false'));
      } else {
        parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
      }
    }
    return parts.join('&');
  }

  function buildUrl(spec) {
    var base = spec.baseUrl || cfg().baseUrl || '';
    var path = spec.url || '';
    var qs = serializeQuery(spec.query);
    if (base && base.charAt(base.length - 1) === '/') { base = base.slice(0, -1); }
    return base + path + (qs ? '?' + qs : '');
  }

  function dedupKey(spec) {
    return (spec.method || 'GET') + ' ' + (spec.url || '') + '?' + serializeQuery(spec.query);
  }

  function defaultTimeout(spec) {
    if (spec.timeoutMs) { return spec.timeoutMs; }
    var t = cfg().timeout || {};
    if (spec.responseType === 'blob') { return t.image; }
    if (spec.responseType === 'text') { return t.export; }
    /* 写操作（POST / PUT / DELETE）一律用 post 超时 */
    return (spec.method || 'GET') === 'GET' ? t.get : t.post;
  }

  /* 是否需要发送 JSON 请求体：POST 恒发（保持既有行为），PUT/PATCH 有体才发 */
  function sendsBody(spec) {
    var m = spec.method || 'GET';
    if (m === 'POST') { return true; }
    if (m === 'PUT' || m === 'PATCH') { return spec.body !== null && spec.body !== undefined; }
    return false;
  }

  function isWrite(method) {
    return method !== 'GET' && method !== 'HEAD';
  }

  function shouldRetry(spec, err, attempt) {
    if (attempt >= ((cfg().retry && cfg().retry.maxAttempts) || 1)) { return false; }
    if (spec.retry === false) { return false; }
    if ((spec.method || 'GET') !== 'GET') { return false; }   /* POST 一律不自动重试 */
    return TRIP.errors.isRetryableCode(err.code);
  }

  function backoff(attempt) {
    var list = (cfg().retry && cfg().retry.backoffMs) || [1000, 3000];
    return list[Math.min(attempt - 1, list.length - 1)] || 1000;
  }

  function wait(ms, tok) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { resolve(); }, ms);
      if (tok) {
        tok.onAbort(function () { clearTimeout(timer); reject({ code: 'ABORTED' }); });
      }
    });
  }

  /* ---------------- 响应 → 统一结果 ---------------- */
  /*
   * raw: { status, contentType, text, blob }
   */
  function normalize(spec, raw) {
    var traceId = '';
    var body = null;

    if (raw.status === 0) {
      return TRIP.errors.make({ code: 'NETWORK_ERROR', traceId: localTraceId(),
        vars: { baseUrl: cfg().baseUrl }, httpStatus: 0 });
    }

    /* 二进制 / 文本导出：不包 JSON */
    if (spec.responseType === 'blob' || spec.responseType === 'text') {
      if (raw.status >= 200 && raw.status < 300) {
        return TRIP.errors.ok({ blob: raw.blob, text: raw.text, contentType: raw.contentType,
                                fileName: raw.fileName || '' });
      }
      /* 错误时服务端仍返回 JSON 包 */
    }

    if (raw.text === null || raw.text === undefined || raw.text === '') {
      if (raw.status >= 500) {
        return TRIP.errors.make({ code: 'HTTP_5XX', message: '服务异常（HTTP ' + raw.status + '）',
          traceId: localTraceId(), httpStatus: raw.status });
      }
      return TRIP.errors.make({ code: 'BAD_RESPONSE', message: '响应格式不正确',
        detail: '响应体为空（HTTP ' + raw.status + '）。', traceId: localTraceId(), httpStatus: raw.status });
    }

    try {
      body = JSON.parse(raw.text);
    } catch (e) {
      if (window.console && console.warn) {
        console.warn('[TRIP.http] 响应体非 JSON，前 500 字符：', String(raw.text).slice(0, 500));
      }
      return TRIP.errors.make({ code: 'BAD_RESPONSE', message: '响应格式不正确',
        detail: '响应体不是合法 JSON（HTTP ' + raw.status + '）。', traceId: localTraceId(), httpStatus: raw.status });
    }

    /* 统一响应包 */
    if (body && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, 'code')) {
      traceId = body.traceId || '';
      if (Number(body.code) === 0) {
        return TRIP.errors.ok(body.data, { message: body.message || 'OK', traceId: traceId, timestamp: body.timestamp });
      }
      var info = TRIP.errors.describe(body.code);
      return TRIP.errors.make({
        code: Number(body.code), message: body.message || info.title, traceId: traceId,
        timestamp: body.timestamp, httpStatus: raw.status, detail: body.detail || ''
      });
    }

    /* 兼容旧看板 dashboard_server.py 的 {"error": "..."} 格式 → 归一为 9001 */
    if (body && typeof body === 'object' && typeof body.error === 'string') {
      return TRIP.errors.make({ code: 9001, message: body.error, traceId: localTraceId(), httpStatus: raw.status });
    }

    if (raw.status >= 500) {
      return TRIP.errors.make({ code: 'HTTP_5XX', message: '服务异常（HTTP ' + raw.status + '）',
        traceId: localTraceId(), httpStatus: raw.status });
    }
    if (raw.status >= 400) {
      return TRIP.errors.make({ code: 'HTTP_4XX', message: '请求被拒绝（HTTP ' + raw.status + '）',
        traceId: localTraceId(), httpStatus: raw.status });
    }
    return TRIP.errors.make({ code: 'BAD_RESPONSE', message: '响应格式不正确',
      detail: '响应体缺少 code 字段（HTTP ' + raw.status + '）。', traceId: localTraceId(), httpStatus: raw.status });
  }

  /* ---------------- 传输实现 ---------------- */
  /*
   * ⚠️ HTTP 头只允许 ISO-8859-1，值班人姓名含中文会直接让 fetch / XHR 抛 TypeError。
   *    因此 X-Operator 一律做百分号编码，后端取到后需 unquote（Python: urllib.parse.unquote）。
   */
  function operatorHeader(value) {
    return value ? encodeURIComponent(String(value)) : '';
  }

  function fetchTransport(spec, url, tok) {
    return new Promise(function (resolve, reject) {
      var controller = null;
      var timer = null;
      var done = false;

      function finish(fn, arg) {
        if (done) { return; }
        done = true;
        if (timer) { clearTimeout(timer); }
        if (controller) { try { controller.abort(); } catch (e) { /* 忽略 */ } }
        fn(arg);
      }

      var headers = { 'Accept': 'application/json' };
      var bodyText = null;
      if (sendsBody(spec)) {
        headers['Content-Type'] = 'application/json; charset=utf-8';
        bodyText = JSON.stringify(spec.body || {});
      }
      if (isWrite(spec.method || 'GET')) {
        headers['X-Request-Id'] = spec.requestId || requestId();
      }
      if (spec.operator) { headers['X-Operator'] = operatorHeader(spec.operator); }
      if (spec.headers) {
        for (var h in spec.headers) {
          if (Object.prototype.hasOwnProperty.call(spec.headers, h)) { headers[h] = spec.headers[h]; }
        }
      }

      var init = { method: spec.method || 'GET', headers: headers, cache: 'no-store' };
      if (bodyText !== null) { init.body = bodyText; }
      if (TRIP.env.hasAbortController) { controller = new AbortController(); init.signal = controller.signal; }

      var timeoutMs = defaultTimeout(spec);
      var timedOut = false;
      timer = setTimeout(function () {
        timedOut = true;
        if (controller) { try { controller.abort(); } catch (e) { /* 忽略 */ } }
        finish(reject, { code: 'TIMEOUT', timeoutMs: timeoutMs });
      }, timeoutMs);

      if (tok) {
        tok.onAbort(function (reason) {
          if (controller) { try { controller.abort(); } catch (e) { /* 忽略 */ } }
          finish(reject, { code: 'ABORTED', reason: reason });
        });
      }

      window.fetch(url, init).then(function (resp) {
        if (done) { return null; }
        var contentType = resp.headers.get('Content-Type') || '';
        if (spec.responseType === 'blob') {
          return resp.blob().then(function (blob) {
            finish(resolve, { status: resp.status, contentType: contentType, blob: blob, text: null });
          });
        }
        return resp.text().then(function (text) {
          var disp = resp.headers.get('Content-Disposition') || '';
          var m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disp);
          finish(resolve, { status: resp.status, contentType: contentType, text: text,
                            fileName: m ? decodeURIComponent(m[1]) : '' });
        });
      }).catch(function (err) {
        if (done) { return; }
        if (timedOut) { return; }
        if (tok && tok.aborted) { finish(reject, { code: 'ABORTED', reason: tok.reason }); return; }
        finish(reject, { code: 'NETWORK_ERROR', raw: err });
      });
    });
  }

  function xhrTransport(spec, url, tok) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var done = false;
      function finish(fn, arg) {
        if (done) { return; }
        done = true;
        try { xhr.abort(); } catch (e) { /* 忽略 */ }
        fn(arg);
      }
      xhr.open(spec.method || 'GET', url, true);
      xhr.timeout = defaultTimeout(spec);
      xhr.setRequestHeader('Accept', 'application/json');
      if (sendsBody(spec)) {
        xhr.setRequestHeader('Content-Type', 'application/json; charset=utf-8');
      }
      if (isWrite(spec.method || 'GET')) {
        xhr.setRequestHeader('X-Request-Id', spec.requestId || requestId());
      }
      if (spec.operator) { xhr.setRequestHeader('X-Operator', operatorHeader(spec.operator)); }
      if (spec.headers) {
        for (var h in spec.headers) {
          if (Object.prototype.hasOwnProperty.call(spec.headers, h)) { xhr.setRequestHeader(h, spec.headers[h]); }
        }
      }
      xhr.onload = function () {
        if (spec.responseType === 'blob' && xhr.response) {
          finish(resolve, { status: xhr.status, contentType: xhr.getResponseHeader('Content-Type') || '',
                            blob: xhr.response, text: null });
          return;
        }
        finish(resolve, { status: xhr.status, contentType: xhr.getResponseHeader('Content-Type') || '',
                          text: xhr.responseText, fileName: '' });
      };
      xhr.onerror = function () { finish(reject, { code: 'NETWORK_ERROR' }); };
      xhr.ontimeout = function () { finish(reject, { code: 'TIMEOUT', timeoutMs: xhr.timeout }); };
      if (tok) { tok.onAbort(function (r) { finish(reject, { code: 'ABORTED', reason: r }); }); }
      xhr.send(sendsBody(spec) ? JSON.stringify(spec.body || {}) : null);
    });
  }

  /* mock 通路：responder 不发任何网络请求 */
  function mockTransport(spec, responder, tok) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timeoutMs = defaultTimeout(spec);
      var timer = setTimeout(function () {
        if (done) { return; }
        done = true;
        reject({ code: 'TIMEOUT', timeoutMs: timeoutMs });
      }, timeoutMs);

      if (tok) {
        tok.onAbort(function (r) {
          if (done) { return; }
          done = true; clearTimeout(timer);
          reject({ code: 'ABORTED', reason: r });
        });
      }

      var result;
      try {
        result = responder(spec);
      } catch (e) {
        if (done) { return; }
        done = true; clearTimeout(timer);
        reject(e && e.code ? e : { code: 'NETWORK_ERROR', raw: e });
        return;
      }

      Promise.resolve(result).then(function (raw) {
        if (done) { return; }
        done = true; clearTimeout(timer);
        resolve(raw);
      }, function (err) {
        if (done) { return; }
        done = true; clearTimeout(timer);
        reject(err && err.code ? err : { code: 'NETWORK_ERROR', raw: err });
      });
    });
  }

  /* ---------------- 主管线 ---------------- */
  function transportError(spec, err) {
    if (err.code === 'ABORTED') {
      return TRIP.errors.make({ code: 'ABORTED', message: '请求已取消', traceId: localTraceId(), presentation: 'silent' });
    }
    if (err.code === 'TIMEOUT') {
      return TRIP.errors.make({ code: 'TIMEOUT', traceId: localTraceId(),
        vars: { timeoutMs: defaultTimeout(spec) }, retryable: (spec.method || 'GET') === 'GET' });
    }
    if (err.code === 'NETWORK_ERROR') {
      return TRIP.errors.make({ code: 'NETWORK_ERROR', traceId: localTraceId(),
        vars: { baseUrl: cfg().baseUrl }, retryable: (spec.method || 'GET') === 'GET' });
    }
    /* mock 故障注入直接给出的业务码 */
    if (typeof err.code === 'number' || (typeof err.code === 'string' && !TRIP.errors.isLocal(err.code))) {
      return TRIP.errors.make({ code: err.code, message: err.message, detail: err.detail,
        traceId: err.traceId || localTraceId() });
    }
    return TRIP.errors.make({ code: err.code || 'NETWORK_ERROR', message: err.message, traceId: localTraceId() });
  }

  function runOnce(spec, transport) {
    return transport().then(function (raw) {
      return normalize(spec, raw);
    }, function (err) {
      return transportError(spec, err);
    });
  }

  function run(spec, transport) {
    var attempt = 0;
    function next() {
      attempt += 1;
      return runOnce(spec, transport).then(function (res) {
        if (res.ok) { return res; }
        if (spec.token && spec.token.aborted) { return res; }
        if (!shouldRetry(spec, res, attempt)) { return res; }
        return wait(backoff(attempt), spec.token).then(next);
      });
    }
    /*
     * ★ 「永不 reject」的最后一道保险：退避等待期间令牌被 abort 时 wait() 会 reject，
     *    这里统一归一为结果对象（ABORTED / 传输错误），页面拿到的永远是 {ok:false,...}。
     */
    return next().catch(function (err) {
      return transportError(spec, (err && err.code) ? err : { code: 'ABORTED' });
    });
  }

  /* 真实网络请求 */
  function request(spec) {
    var s = spec || {};
    var url = buildUrl(s);
    var transport = function () {
      return TRIP.env.hasFetch ? fetchTransport(s, url, s.token) : xhrTransport(s, url, s.token);
    };
    /* 请求合并：同一 GET 同一参数并发只发一次 */
    if ((s.method || 'GET') === 'GET' && s.dedup !== false) {
      var key = dedupKey(s);
      if (inflight[key]) { return inflight[key]; }
      var p = run(s, transport).then(function (res) {
        delete inflight[key];
        return res;
      }, function (err) {
        delete inflight[key];
        throw err;
      });
      inflight[key] = p;
      return p;
    }
    return run(s, transport);
  }

  /* mock 请求：responder(spec) -> {status, text, contentType, blob} */
  function simulate(spec, responder) {
    var s = spec || {};
    return run(s, function () { return mockTransport(s, responder, s.token); });
  }

  function abortAll(reason) {
    for (var k in inflight) {
      if (Object.prototype.hasOwnProperty.call(inflight, k)) { delete inflight[k]; }
    }
    return reason;
  }

  TRIP.http = TRIP.register('http', {
    request: request,
    simulate: simulate,
    token: token,
    requestId: requestId,
    localTraceId: localTraceId,
    serializeQuery: serializeQuery,
    buildUrl: buildUrl,
    abortAll: abortAll,
    inflightCount: function () { var n = 0; for (var k in inflight) { if (Object.prototype.hasOwnProperty.call(inflight, k)) { n += 1; } } return n; }
  });
})(window.TRIP = window.TRIP || {});
