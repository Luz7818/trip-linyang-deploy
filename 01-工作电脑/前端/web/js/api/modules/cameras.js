/*
 * 接口契约 · 球机与桩号模块（设计文档 C.2.3，C1~C5）
 *
 * 球机数据真源：camera_channels.json + stake_config.json + stake_table.json（只读）。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  TRIP.apiModules.cameras = {
    name: 'cameras',
    label: '球机与桩号',
    methods: {
      /* C1 GET /api/cameras */
      list: {
        id: 'C1', http: 'GET', path: '/api/cameras',
        query: {
          corridorId: 'enum:hangzhou_side_nanjing_bound|nanjing_side_hangzhou_bound',
          travelDirection: 'enum:南京方向|杭州方向',
          state: 'enum:online|offline|degraded|unknown',
          q: 'string:0,64'
        }
      },
      /* C2 GET /api/cameras/{cameraId} */
      detail: {
        id: 'C2', http: 'GET', path: '/api/cameras/{cameraId}',
        pathParams: ['cameraId'],
        query: {}
      },
      /* C3 GET /api/cameras/{cameraId}/observations */
      observations: {
        id: 'C3', http: 'GET', path: '/api/cameras/{cameraId}/observations',
        pathParams: ['cameraId'],
        query: {
          from: 'datetime',
          to: 'datetime',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* C4 GET /api/corridors */
      corridors: {
        id: 'C4', http: 'GET', path: '/api/corridors',
        query: {}
      },
      /* C5 GET /api/corridors/{corridorId}/stakes */
      stakes: {
        id: 'C5', http: 'GET', path: '/api/corridors/{corridorId}/stakes',
        pathParams: ['corridorId'],
        query: { fromStake: 'stake', toStake: 'stake' }
      },
      /*
       * C6 GET /api/camera-channels —— 截图绑定的只读通道依据（重构规格 6.3）
       * 真源：camera_channels.json（camera-channel-v1，14 路）。本接口只读，不改通道源表。
       */
      channelCatalog: {
        id: 'C6', http: 'GET', path: '/api/camera-channels',
        query: {
          q: 'string:0,64',
          travelDirection: 'enum:南京方向|杭州方向',
          bound: 'enum:bound|unbound|conflict',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      }
    }
  };
})(window.TRIP = window.TRIP || {});
