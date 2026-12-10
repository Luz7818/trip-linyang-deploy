/*
 * 接口契约 · 事件模块（设计文档 C.2.2，E1~E9）
 *
 * 事件是全站核心：列表（E1）+ 详情（E2，六阶段时间轴主骨架）
 * + 验证（E3）+ 图片（E4/E5）+ 各阶段原文（E6/E7/E8）+ 操作记录（E9）。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  var STATUS_ENUM = 'pending|processing|blocked|awaiting_confirm|dispatched|manual|revoked|suppressed|light|no_safe_plan|error';

  TRIP.apiModules.events = {
    name: 'events',
    label: '事件',
    methods: {
      /* E1 GET /api/events */
      list: {
        id: 'E1', http: 'GET', path: '/api/events',
        query: {
          status: 'multi-enum:' + STATUS_ENUM,
          cameraId: 'multi-string',
          corridorId: 'enum:hangzhou_side_nanjing_bound|nanjing_side_hangzhou_bound',
          travelDirection: 'enum:南京方向|杭州方向',
          congestionLevel: 'multi-enum:light|medium|heavy',
          from: 'datetime',
          to: 'datetime',
          q: 'string:0,64',
          onlyUnhandled: 'bool',
          sort: 'enum:occurredAt:desc|occurredAt:asc|updatedAt:desc|updatedAt:asc',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* E2 GET /api/events/{eventId} */
      detail: {
        id: 'E2', http: 'GET', path: '/api/events/{eventId}',
        pathParams: ['eventId'],
        query: { includeRaw: 'bool' }
      },
      /* E3 GET /api/events/{eventId}/validation */
      validation: {
        id: 'E3', http: 'GET', path: '/api/events/{eventId}/validation',
        pathParams: ['eventId'],
        query: { round: 'enum:initial|revised' }
      },
      /* E4 GET /api/events/{eventId}/images */
      images: {
        id: 'E4', http: 'GET', path: '/api/events/{eventId}/images',
        pathParams: ['eventId'],
        query: {
          role: 'enum:upstream|incident|downstream',
          kind: 'enum:annotated|original'
        }
      },
      /* E5 GET /api/events/{eventId}/images/{imageId} —— 二进制，不包 JSON */
      imageBlob: {
        id: 'E5', http: 'GET', path: '/api/events/{eventId}/images/{imageId}',
        pathParams: ['eventId', 'imageId'],
        query: {},
        responseType: 'blob'
      },
      /* E6 GET /api/events/{eventId}/observation —— traffic-observation-group-v1 原文 */
      observation: {
        id: 'E6', http: 'GET', path: '/api/events/{eventId}/observation',
        pathParams: ['eventId'],
        query: {}
      },
      /* E7 GET /api/events/{eventId}/analysis —— congestion-analysis-v1 原文 */
      analysis: {
        id: 'E7', http: 'GET', path: '/api/events/{eventId}/analysis',
        pathParams: ['eventId'],
        query: {}
      },
      /* E8 GET /api/events/{eventId}/link —— event-link-v1 原文（非抑制事件返回 2001） */
      link: {
        id: 'E8', http: 'GET', path: '/api/events/{eventId}/link',
        pathParams: ['eventId'],
        query: {}
      },
      /* E9 GET /api/events/{eventId}/operations */
      operations: {
        id: 'E9', http: 'GET', path: '/api/events/{eventId}/operations',
        pathParams: ['eventId'],
        query: { page: 'int:1,', pageSize: 'int:1,100' }
      }
    }
  };
})(window.TRIP = window.TRIP || {});
