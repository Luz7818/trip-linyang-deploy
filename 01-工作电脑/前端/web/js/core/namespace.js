/*
 * window.TRIP 命名空间与模块注册。
 * 全站使用经典 <script> + 全局命名空间（不用 ES Module，file:// 下有 CORS 问题）。
 * 语法基线：Chromium 80+。禁用 ?. ?? ||= &&= Array.flat Object.fromEntries。
 */
(function (global) {
  'use strict';

  var TRIP = global.TRIP = global.TRIP || {};

  TRIP.VERSION = 'trip-web-1.0.0';
  TRIP.BUILD = '2026-12-07';

  /* 模块注册表：便于排查「某个模块是否被加载」 */
  TRIP.modules = TRIP.modules || {};

  TRIP.register = function (name, api) {
    TRIP.modules[name] = api;
    return api;
  };

  TRIP.has = function (name) {
    return Object.prototype.hasOwnProperty.call(TRIP.modules, name);
  };

  /* 简易事件总线：页面内解耦（顶栏状态、列表刷新、详情刷新） */
  var handlers = {};
  TRIP.bus = {
    on: function (name, fn) {
      handlers[name] = handlers[name] || [];
      handlers[name].push(fn);
      return function () { TRIP.bus.off(name, fn); };
    },
    off: function (name, fn) {
      var list = handlers[name];
      if (!list) { return; }
      for (var i = list.length - 1; i >= 0; i--) {
        if (list[i] === fn) { list.splice(i, 1); }
      }
    },
    emit: function (name, payload) {
      var list = handlers[name];
      if (!list) { return; }
      for (var i = 0; i < list.length; i++) {
        try { list[i](payload); } catch (e) {
          if (global.console && console.error) { console.error('[TRIP.bus] ' + name, e); }
        }
      }
    }
  };

  /* 运行环境探测：file:// 下 fetch 读本地文件会被拦截，必须走 mock 全局对象 */
  TRIP.env = {
    protocol: (global.location && global.location.protocol) || '',
    isFile: (global.location && global.location.protocol) === 'file:',
    hasFetch: typeof global.fetch === 'function',
    hasAbortController: typeof global.AbortController === 'function',
    hasURLSearchParams: typeof global.URLSearchParams === 'function',
    hasLocalStorage: (function () {
      try { global.localStorage.setItem('__trip_probe', '1'); global.localStorage.removeItem('__trip_probe'); return true; }
      catch (e) { return false; }
    })()
  };

  TRIP.config = function () { return global.TRIP_CONFIG; };

  /*
   * 扩展契约模块（K/R/L）按需注入。
   *
   * 本阶段不修改任何页面 HTML，因此由这里尽早发起注入：脚本与页面其余资源并行加载，
   * api/index.js 建好 TRIP.api 之后再把已加载的模块补挂上去（见 api/index.js registerModule）。
   * 页面若已用 <script> 显式引入同名模块，则不会重复注入。
   * 可在 js/config.js 里把 features.autoLoadApiModules 设为 false 关闭。
   */
  var ext = TRIP.extensionModules = { pending: {}, loaded: {}, listeners: [] };

  TRIP.ensureExtensionModules = function (names) {
    var cfg = global.TRIP_CONFIG || {};
    if (cfg.features && cfg.features.autoLoadApiModules === false) { return; }
    if (typeof document === 'undefined' || !document.createElement || !document.head) { return; }
    for (var i = 0; i < names.length; i++) {
      (function (name) {
        if (TRIP.apiModules && TRIP.apiModules[name]) { return; }
        if (ext.pending[name] || ext.loaded[name]) { return; }
        /* 页面已用 <script> 显式引入同名模块时不再注入，避免重复加载 */
        if (document.querySelector('script[src="js/api/modules/' + name + '.js"]')) { return; }
        ext.pending[name] = true;
        var s = document.createElement('script');
        s.src = 'js/api/modules/' + name + '.js';
        s.async = true;
        s.onload = function () {
          ext.loaded[name] = true;
          for (var k = 0; k < ext.listeners.length; k++) {
            try { ext.listeners[k](name); } catch (e) { /* 单个监听器出错不影响其他 */ }
          }
        };
        s.onerror = function () {
          if (global.console && console.warn) {
            console.warn('[TRIP] 扩展契约模块加载失败：' + name);
          }
        };
        document.head.appendChild(s);
      })(names[i]);
    }
  };

  TRIP.onExtensionModule = function (fn) { ext.listeners.push(fn); };

  /* 尽早发起注入（config.js 已在本文件之前加载） */
  TRIP.ensureExtensionModules(['capture', 'runtime', 'pipeline']);
})(window);
