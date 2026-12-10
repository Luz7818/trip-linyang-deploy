/*
 * 接口契约 · 管控方案模块（设计文档 C.2.6，P1~P4）
 *
 * ⚠️ 设计文档 P1 备注：同一 planId 在不同事件间可能重复（如 tot_candidate_1），
 *    因此对外主键统一用 eventId，详情 / 梯度接口路径也是 {eventId}。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  TRIP.apiModules.plans = {
    name: 'plans',
    label: '管控方案',
    methods: {
      /* P1 GET /api/plans */
      list: {
        id: 'P1', http: 'GET', path: '/api/plans',
        query: {
          status: 'multi-enum:awaiting_confirm|dispatched|revoked|no_safe_plan|manual',
          cameraId: 'string:0,64',
          eventId: 'string:0,64',
          from: 'datetime',
          to: 'datetime',
          q: 'string:0,64',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* P2 GET /api/plans/{eventId} */
      detail: {
        id: 'P2', http: 'GET', path: '/api/plans/{eventId}',
        pathParams: ['eventId'],
        query: {}
      },
      /* P3 GET /api/plans/{eventId}/gradient */
      gradient: {
        id: 'P3', http: 'GET', path: '/api/plans/{eventId}/gradient',
        pathParams: ['eventId'],
        query: {}
      },
      /* P4 GET /api/plans/export —— text/csv 或 JSON，不包统一包 */
      export: {
        id: 'P4', http: 'GET', path: '/api/plans/export',
        query: {
          format: 'required-enum:csv|json',
          status: 'multi-enum:awaiting_confirm|dispatched|revoked|no_safe_plan|manual',
          cameraId: 'string:0,64',
          from: 'datetime',
          to: 'datetime'
        },
        responseType: 'text'
      }
    }
  };
})(window.TRIP = window.TRIP || {});
