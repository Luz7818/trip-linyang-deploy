/*
 * 接口契约 · 人工处置与下发模块（设计文档 C.2.8，O1~O5）
 *
 * ⚠️ 全部为写操作。当前链路没有写回现场设备的通道（R5），
 *    接口语义是「登记 + 审计」：
 *      · 按钮文案必须是「登记下发」
 *      · O3 必须携带 acknowledgeMock:true（操作人已知悉未接入现场设备）
 *      · no_safe_plan 事件禁止下发（服务端返回 4003）
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  var ACTION_ENUM = 'ack|dispatch|revoke|takeover';
  var MEASURE_ENUM = 'field_dispatch|vms|rescue|lane_closure|police_on_site';

  TRIP.apiModules.operations = {
    name: 'operations',
    label: '人工处置与下发',
    methods: {
      /* O1 GET /api/operations */
      list: {
        id: 'O1', http: 'GET', path: '/api/operations',
        query: {
          eventId: 'string:0,64',
          action: 'enum:' + ACTION_ENUM,
          operator: 'string:0,32',
          from: 'datetime',
          to: 'datetime',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* O2 POST /api/events/{eventId}/ack */
      ack: {
        id: 'O2', http: 'POST', path: '/api/events/{eventId}/ack',
        pathParams: ['eventId'],
        body: { operator: 'required-string:1,32', remark: 'string:0,500' }
      },
      /* O3 POST /api/events/{eventId}/dispatch */
      dispatch: {
        id: 'O3', http: 'POST', path: '/api/events/{eventId}/dispatch',
        pathParams: ['eventId'],
        body: {
          operator: 'required-string:1,32',
          planId: 'required-string:1,64',
          remark: 'string:0,500',
          confirmedActions: 'required-array:1,10',
          acknowledgeMock: 'required-bool-true'
        }
      },
      /* O4 POST /api/events/{eventId}/revoke */
      revoke: {
        id: 'O4', http: 'POST', path: '/api/events/{eventId}/revoke',
        pathParams: ['eventId'],
        body: { operator: 'required-string:1,32', reason: 'required-string:1,500' }
      },
      /* O5 POST /api/events/{eventId}/takeover */
      takeover: {
        id: 'O5', http: 'POST', path: '/api/events/{eventId}/takeover',
        pathParams: ['eventId'],
        body: {
          operator: 'required-string:1,32',
          opinion: 'required-string:1,1000',
          measures: 'multi-enum:' + MEASURE_ENUM,
          priority: 'enum:normal|urgent'
        }
      }
    }
  };

  /* 供界面复用：建议措施枚举的中文名 */
  TRIP.apiModules.operations.MEASURE_TEXT = {
    field_dispatch: '现场疏导',
    vms: '情报板发布',
    rescue: '救援',
    lane_closure: '封闭车道',
    police_on_site: '警力到场'
  };
  TRIP.apiModules.operations.ACTION_TEXT = {
    ack: '受理确认',
    dispatch: '登记下发',
    revoke: '撤销下发',
    takeover: '转人工处置'
  };
})(window.TRIP = window.TRIP || {});
