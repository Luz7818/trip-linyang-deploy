/*
 * 接口契约 · 系统状态模块（设计文档 C.2.1）
 *
 * 这里只声明「有哪些方法、什么路径、参数怎么校验」。
 * 真正的取数在 adapters/mockAdapter.js 与 adapters/httpAdapter.js，
 * 两个 adapter 实现同一组方法签名，页面代码不感知数据源。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  TRIP.apiModules.system = {
    name: 'system',
    label: '系统状态',
    methods: {
      /* S1 GET /api/health */
      health: {
        id: 'S1', http: 'GET', path: '/api/health',
        query: {}
      },
      /* S2 GET /api/system/status */
      status: {
        id: 'S2', http: 'GET', path: '/api/system/status',
        query: { from: 'datetime', to: 'datetime' }
      },
      /* S3 GET /api/system/errors */
      errors: {
        id: 'S3', http: 'GET', path: '/api/system/errors',
        query: {
          type: 'enum:corrupted|schema_mismatch|unreadable',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      }
    }
  };
})(window.TRIP = window.TRIP || {});
