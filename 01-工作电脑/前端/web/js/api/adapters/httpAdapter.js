/*
 * 真实后端适配器（设计文档 C.4 · 增强封装版）。
 *
 * ★ 与 mockAdapter 实现完全相同的方法签名：唯一入参是 api/index.js 构造的 ctx，
 *   唯一出参是「永不 reject 的 Promise<统一结果对象>」。
 *   页面代码不感知当前用的是哪个 adapter。
 *
 * ★ 接入真实后端能力：
 *   1. 支持 config.endpoints.apiPrefix（反向代理前缀）与 customHeaders（认证/网关头）；
 *   2. 支持 config.endpoints.requestCase（'camel' | 'snake'）自动序列化请求体；
 *   3. 支持 config.endpoints.responseMapping（'auto' | 'passthrough'）经 api/mappers.js
 *      统一完成 snake_case ↔ camelCase 字段映射与别名归一化；
 *   4. 保留 C6 / K / R / L 控制面接口的 camelizeKeys 兼容兜底。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiAdapters = TRIP.apiAdapters || {};

  var SNAKE_CASE_IDS = /^(C6|[KRL]\d+)$/;

  function joinPrefix(prefix, path) {
    if (!prefix) { return path; }
    var p = String(prefix).replace(/\/+$/, '');
    var u = String(path || '');
    if (u && u.charAt(0) !== '/') { u = '/' + u; }
    return p + u;
  }

  function mergeHeaders(base, extra) {
    var out = {};
    var k;
    if (base && typeof base === 'object') {
      for (k in base) {
        if (Object.prototype.hasOwnProperty.call(base, k)) { out[k] = base[k]; }
      }
    }
    if (extra && typeof extra === 'object') {
      for (k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) { out[k] = extra[k]; }
      }
    }
    return out;
  }

  TRIP.apiAdapters.http = {
    name: 'http',

    call: function (ctx) {
      var opts = ctx.opts || {};
      var cfg = TRIP.config() || {};
      var ep = cfg.endpoints || {};
      var mappers = TRIP.apiMappers || null;

      var body = ctx.body;
      if (body && mappers && typeof mappers.serializeRequest === 'function') {
        body = mappers.serializeRequest(ctx.id, body, { requestCase: ep.requestCase || 'camel' });
      }

      var spec = {
        method: ctx.http,
        url: joinPrefix(ep.apiPrefix || '', ctx.url),
        query: ctx.query,
        body: body,
        headers: mergeHeaders(ep.customHeaders, opts.headers),
        responseType: ctx.responseType,
        token: opts.token || null,
        timeoutMs: opts.timeoutMs,
        operator: opts.operator || cfg.operator || '',
        requestId: (ctx.body && ctx.body.requestId) || (ctx.query && ctx.query.requestId) || null
      };

      if (ctx.responseType === 'blob' || ctx.responseType === 'text') {
        spec.retry = false;
      }

      var promise = TRIP.http.request(spec);
      return promise.then(function (res) {
        if (!res || !res.ok || !res.data) { return res; }
        var mapMode = ep.responseMapping || 'auto';
        if (mapMode !== 'passthrough' && mappers && typeof mappers.normalizeResponse === 'function') {
          res.data = mappers.normalizeResponse(ctx.id, res.data, { mode: mapMode });
          return res;
        }
        if (SNAKE_CASE_IDS.test(ctx.id || '') && TRIP.derive && TRIP.derive.camelizeKeys) {
          res.data = TRIP.derive.camelizeKeys(res.data);
        }
        return res;
      });
    }
  };
})(window.TRIP = window.TRIP || {});
