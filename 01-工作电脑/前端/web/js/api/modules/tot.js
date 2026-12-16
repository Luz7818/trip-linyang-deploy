/*
 * 接口契约 · ToT 候选与验证模块（设计文档 C.2.5，V1~V6）
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  TRIP.apiModules.tot = {
    name: 'tot',
    label: '候选与验证',
    methods: {
      /* V1 GET /api/tot/candidates */
      candidates: {
        id: 'V1', http: 'GET', path: '/api/tot/candidates',
        query: {
          eventId: 'string:0,64',
          verdict: 'enum:pass|revise|reject',
          round: 'enum:initial|revised',
          strategy: 'enum:conservative_smooth|balanced|upstream_metering|llm_revision',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* V2 GET /api/tot/candidates/{candidateId} */
      candidateDetail: {
        id: 'V2', http: 'GET', path: '/api/tot/candidates/{candidateId}',
        pathParams: ['candidateId'],
        query: { eventId: 'string:0,64' }
      },
      /* V3 GET /api/tot/validations */
      validations: {
        id: 'V3', http: 'GET', path: '/api/tot/validations',
        query: {
          eventId: 'string:0,64',
          hasRevisionRequest: 'bool',
          from: 'datetime',
          to: 'datetime',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* V4 GET /api/tot/validations/{eventId} —— 与 E3 复用同一 handler */
      validationDetail: {
        id: 'V4', http: 'GET', path: '/api/tot/validations/{eventId}',
        pathParams: ['eventId'],
        query: { round: 'enum:initial|revised' },
        sameAs: 'events.validation'
      },
      /* V5 GET /api/tot/revisions/{eventId} */
      revisions: {
        id: 'V5', http: 'GET', path: '/api/tot/revisions/{eventId}',
        pathParams: ['eventId'],
        query: {}
      },
      /* V6 GET /api/tot/config */
      config: {
        id: 'V6', http: 'GET', path: '/api/tot/config',
        query: {}
      }
    }
  };
})(window.TRIP = window.TRIP || {});
