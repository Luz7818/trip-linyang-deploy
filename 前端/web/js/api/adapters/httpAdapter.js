/*
 * 真实后端适配器（设计文档 C.4）。
 *
 * ★ 与 mockAdapter 实现完全相同的方法签名：唯一入参是 api/index.js 构造的 ctx，
 *   唯一出参是「永不 reject 的 Promise<统一结果对象>」。
 *   页面代码不感知当前用的是哪个 adapter。
 *
 * ★ 本文件不含任何业务逻辑：路径、参数校验、响应包解析都在
 *   api/modules/*.js（契约）+ api/index.js（校验分发）+ core/http.js（传输）里。
 *   切换数据源只改 js/config.js 的 dataSource 一行。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiAdapters = TRIP.apiAdapters || {};

  /*
   * 新增控制面接口（C6 / K / R / L）在 HTTP 层返回 snake_case（规格 6.1），
   * 由这里统一转成 camelCase，与 mock 通路保持同一形状，页面代码不感知数据源。
   */
  var SNAKE_CASE_IDS = /^(C6|[KRL]\d+)$/;

  TRIP.apiAdapters.http = {
    name: 'http',

    /*
     * ctx（由 api/index.js buildMethod 构造）：
     *   { module, method, fullName, id, def, http, url, pathValues,
     *     query, body, clamped, responseType, opts }
     */
    call: function (ctx) {
      var opts = ctx.opts || {};
      var cfg = TRIP.config() || {};

      var spec = {
        method: ctx.http,
        url: ctx.url,
        query: ctx.query,
        body: ctx.body,
        responseType: ctx.responseType,
        /* 取消令牌：页面在切换事件 / 卸载时调用 token.abort() */
        token: opts.token || null,
        timeoutMs: opts.timeoutMs,
        /* 写操作的操作人：优先取本次调用显式传入，其次取配置里的值班人。
           ⚠️ 传输层会把中文操作人做百分号编码后放进 X-Operator，后端需 unquote。 */
        operator: opts.operator || cfg.operator || '',
        /* 幂等键：契约里的 request_id 优先作为 X-Request-Id，缺失时由传输层生成 */
        requestId: (ctx.body && ctx.body.requestId) || (ctx.query && ctx.query.requestId) || null
      };

      /*
       * 二进制图片（E5）与文本导出（P4）不包统一响应包，
       * 失败时无法按 code 判定是否可重试，因此关闭自动重试。
       */
      if (ctx.responseType === 'blob' || ctx.responseType === 'text') {
        spec.retry = false;
      }

      /* POST 一律不自动重试（core/http.js 内部已判定，此处仅作说明性注释） */
      var promise = TRIP.http.request(spec);
      if (!SNAKE_CASE_IDS.test(ctx.id || '') || !TRIP.derive || !TRIP.derive.camelizeKeys) {
        return promise;
      }
      return promise.then(function (res) {
        if (res && res.ok && res.data) { res.data = TRIP.derive.camelizeKeys(res.data); }
        return res;
      });
    }
  };
})(window.TRIP = window.TRIP || {});
