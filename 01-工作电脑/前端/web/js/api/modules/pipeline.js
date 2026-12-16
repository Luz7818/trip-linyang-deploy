/*
 * 接口契约 · 流水线与结果模块（重构规格 6.5，L1~L9）
 *
 * L 系列只是跨阶段聚合外观：内部必须复用同一扫描与派生逻辑（api/derive.js），
 * 不另存一套状态；E/V/P 仍是各阶段的权威详情接口。
 *
 * 业务规则要点（规格 5.1 / 5.2 / 6.5）：
 *   · 当前链路只有「拥堵」可用：tot_settings.json 的 pipeline_mode 无读取者，
 *     识别侧硬编码 congestion。L2 必须如实返回 long_stop / low_speed 为未接入，
 *     L3 对非拥堵一律返回 6006，界面不得出现可点击的假开关。
 *   · 等待态必须可见：无 group、无分析、无候选、待修订、无最终分别可见；
 *     流量 unknown / 失败日志必须能形成阻断原因。
 *   · 图片按 manifest 关系解析，找不到即 available=false + reason，不得伪造图片。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  var ANOMALY_ENUM = 'congestion|long_stop|low_speed';

  TRIP.apiModules.pipeline = {
    name: 'pipeline',
    label: '流水线与结果',
    methods: {
      /* L1 GET /api/pipeline/overview */
      overview: {
        id: 'L1', http: 'GET', path: '/api/pipeline/overview',
        query: { anomalyType: 'enum:' + ANOMALY_ENUM }
      },
      /* L2 GET /api/pipeline/capabilities */
      capabilities: {
        id: 'L2', http: 'GET', path: '/api/pipeline/capabilities',
        query: {}
      },
      /* L3 PUT /api/pipeline/mode —— 当前非拥堵一律 6006 */
      setMode: {
        id: 'L3', http: 'PUT', path: '/api/pipeline/mode',
        body: {
          mode: 'required-enum:' + ANOMALY_ENUM,
          expectedVersion: 'required-int:0,',
          requestId: 'required-string:1,64'
        }
      },
      /* L4 GET /api/recognition/results */
      recognitionList: {
        id: 'L4', http: 'GET', path: '/api/recognition/results',
        query: {
          anomalyType: 'enum:' + ANOMALY_ENUM,
          cameraFolder: 'string:0,64',
          flowStatus: 'enum:estimated|unknown',
          from: 'datetime',
          to: 'datetime',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* L5 GET /api/recognition/results/{observationId} */
      recognitionDetail: {
        id: 'L5', http: 'GET', path: '/api/recognition/results/{observationId}',
        pathParams: ['observationId'],
        query: {}
      },
      /* L6 GET /api/llm-analyses/{eventId} */
      analysisDetail: {
        id: 'L6', http: 'GET', path: '/api/llm-analyses/{eventId}',
        pathParams: ['eventId'],
        query: {}
      },
      /* L7 GET /api/simulation-tot/results/{eventId} */
      simulationDetail: {
        id: 'L7', http: 'GET', path: '/api/simulation-tot/results/{eventId}',
        pathParams: ['eventId'],
        query: {}
      },
      /* L8 GET /api/recommendations */
      recommendationList: {
        id: 'L8', http: 'GET', path: '/api/recommendations',
        query: {
          status: 'multi-enum:awaiting_confirm|dispatched|revoked|no_safe_plan|manual',
          cameraFolder: 'string:0,64',
          anomalyType: 'enum:' + ANOMALY_ENUM,
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* L9 GET /api/recommendations/{eventId} */
      recommendationDetail: {
        id: 'L9', http: 'GET', path: '/api/recommendations/{eventId}',
        pathParams: ['eventId'],
        query: {}
      }
    }
  };

  /* 预留标识（规格 5.3）：仅为本规格建议值，界面显示中文名不代表后端枚举已存在 */
  TRIP.apiModules.pipeline.ANOMALY_TEXT = {
    congestion: '拥堵',
    long_stop: '长时间停车',
    low_speed: '低速'
  };
})(window.TRIP = window.TRIP || {});
