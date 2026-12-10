/*
 * 接口契约 · 交通态势模块（设计文档 C.2.4，T1~T4）
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  TRIP.apiModules.traffic = {
    name: 'traffic',
    label: '交通态势',
    methods: {
      /* T1 GET /api/traffic/overview */
      overview: {
        id: 'T1', http: 'GET', path: '/api/traffic/overview',
        query: { corridorId: 'enum:hangzhou_side_nanjing_bound|nanjing_side_hangzhou_bound' }
      },
      /* T2 GET /api/traffic/observations */
      observations: {
        id: 'T2', http: 'GET', path: '/api/traffic/observations',
        query: {
          cameraId: 'string:0,64',
          corridorId: 'enum:hangzhou_side_nanjing_bound|nanjing_side_hangzhou_bound',
          from: 'datetime',
          to: 'datetime',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* T3 GET /api/traffic/observations/{caseId} —— traffic-observation-group-v1 原文 */
      observationDetail: {
        id: 'T3', http: 'GET', path: '/api/traffic/observations/{caseId}',
        pathParams: ['caseId'],
        query: {}
      },
      /* T4 GET /api/traffic/flow */
      flow: {
        id: 'T4', http: 'GET', path: '/api/traffic/flow',
        query: {
          cameraId: 'string:0,64',
          status: 'enum:estimated|unknown',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      }
    }
  };
})(window.TRIP = window.TRIP || {});
