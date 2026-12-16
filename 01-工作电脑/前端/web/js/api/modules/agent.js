/*
 * 接口契约 · 智能体对话模块（设计文档 C.2.7，A1~A6）
 *
 * ⚠️ 后端尚不存在，本模块为契约预留；mock 模式用脚本化回放实现。
 *    5001 AGENT_UNAVAILABLE 时前端降级为「只读研判摘要」（直接展示 E2 的 scene + candidates）。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  TRIP.apiModules.agent = {
    name: 'agent',
    label: '智能体',
    methods: {
      /* A1 GET /api/agent/sessions */
      sessions: {
        id: 'A1', http: 'GET', path: '/api/agent/sessions',
        query: { eventId: 'string:0,64' }
      },
      /* A2 POST /api/agent/sessions */
      createSession: {
        id: 'A2', http: 'POST', path: '/api/agent/sessions',
        body: { eventId: 'string:0,64', title: 'string:0,80' }
      },
      /* A3 GET /api/agent/sessions/{sessionId} */
      sessionDetail: {
        id: 'A3', http: 'GET', path: '/api/agent/sessions/{sessionId}',
        pathParams: ['sessionId'],
        query: {}
      },
      /* A4 POST /api/agent/sessions/{sessionId}/messages */
      sendMessage: {
        id: 'A4', http: 'POST', path: '/api/agent/sessions/{sessionId}/messages',
        pathParams: ['sessionId'],
        body: {
          content: 'required-string:1,2000',
          attachments: 'array:0,3',
          clientMessageId: 'required-string:1,64'
        }
      },
      /* A5 GET /api/agent/sessions/{sessionId}/messages */
      messages: {
        id: 'A5', http: 'GET', path: '/api/agent/sessions/{sessionId}/messages',
        pathParams: ['sessionId'],
        query: { afterSeq: 'int:0,' }
      },
      /* A6 POST /api/agent/sessions/{sessionId}/close */
      closeSession: {
        id: 'A6', http: 'POST', path: '/api/agent/sessions/{sessionId}/close',
        pathParams: ['sessionId'],
        body: {}
      }
    }
  };
})(window.TRIP = window.TRIP || {});
