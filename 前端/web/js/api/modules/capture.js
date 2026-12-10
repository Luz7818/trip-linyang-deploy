/*
 * 接口契约 · 截图任务中心模块（重构规格 6.3，K1~K16）
 *
 * 这里只声明「有哪些方法、什么路径、参数怎么校验」。
 * 取数与状态机在 adapters/mockAdapter.js（经 api/mock/controlStore.js）与
 * adapters/httpAdapter.js（8788 控制面），两个 adapter 实现同一组方法签名。
 *
 * 业务规则要点（规格 4.2 / 4.3 / 4.5）：
 *   · outputSubdir 由服务端派生，必须等于 channelFolder，不开放任意手改；
 *     传入 outputSubdir 且与通道目录不一致 → 6003（目录绑定冲突）。
 *   · 一个通道全系统最多一个未删除任务，一个任务只能绑一个通道 → 重复绑定 6003。
 *   · intervalMs 当前只接受 5000（真实脚本固定 5 秒），其他值 → 6006。
 *   · 编辑 / 删除 / 启停一律带 version 乐观并发，冲突 → 6012。
 *   · 写操作带 request_id，同一 ID 重放返回首次结果。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  var STATE_ENUM = 'not_started|running|paused|failed|completed';
  var SELECTION_KIND = 'region|output_directory';

  TRIP.apiModules.capture = {
    name: 'capture',
    label: '截图任务中心',
    methods: {
      /* K1 GET /api/capture/tasks */
      list: {
        id: 'K1', http: 'GET', path: '/api/capture/tasks',
        query: {
          state: 'multi-enum:' + STATE_ENUM,
          channelFolder: 'string:0,64',
          page: 'int:1,',
          pageSize: 'int:1,100'
        }
      },
      /* K2 POST /api/capture/tasks */
      create: {
        id: 'K2', http: 'POST', path: '/api/capture/tasks',
        body: {
          name: 'required-string:1,64',
          channelFolder: 'required-string:1,64',
          region: 'required-object',
          outputRoot: 'string:0,260',
          /* 兼容导入：只允许与通道目录完全一致，否则 6003 */
          outputSubdir: 'string:0,64',
          intervalMs: 'int:1000,3600000',
          requestId: 'required-string:1,64'
        }
      },
      /* K3 GET /api/capture/tasks/{taskId} */
      detail: {
        id: 'K3', http: 'GET', path: '/api/capture/tasks/{taskId}',
        pathParams: ['taskId'],
        query: {}
      },
      /* K4 PUT /api/capture/tasks/{taskId} */
      update: {
        id: 'K4', http: 'PUT', path: '/api/capture/tasks/{taskId}',
        pathParams: ['taskId'],
        body: {
          name: 'string:1,64',
          channelFolder: 'string:1,64',
          region: 'object',
          outputRoot: 'string:0,260',
          outputSubdir: 'string:0,64',
          intervalMs: 'int:1000,3600000',
          version: 'required-int:0,',
          requestId: 'required-string:1,64'
        }
      },
      /* K5 DELETE /api/capture/tasks/{taskId} */
      remove: {
        id: 'K5', http: 'DELETE', path: '/api/capture/tasks/{taskId}',
        pathParams: ['taskId'],
        query: {
          version: 'required-int:0,',
          requestId: 'required-string:1,64'
        }
      },
      /* K6 POST /api/capture/tasks/{taskId}/start */
      start: {
        id: 'K6', http: 'POST', path: '/api/capture/tasks/{taskId}/start',
        pathParams: ['taskId'],
        body: { version: 'required-int:0,', requestId: 'required-string:1,64' }
      },
      /* K7 POST /api/capture/tasks/{taskId}/pause */
      pause: {
        id: 'K7', http: 'POST', path: '/api/capture/tasks/{taskId}/pause',
        pathParams: ['taskId'],
        body: { version: 'required-int:0,', requestId: 'required-string:1,64' }
      },
      /* K8 POST /api/capture/tasks/{taskId}/stop */
      stop: {
        id: 'K8', http: 'POST', path: '/api/capture/tasks/{taskId}/stop',
        pathParams: ['taskId'],
        body: { version: 'required-int:0,', requestId: 'required-string:1,64' }
      },
      /* K9 POST /api/capture/tasks/{taskId}/capture-once */
      captureOnce: {
        id: 'K9', http: 'POST', path: '/api/capture/tasks/{taskId}/capture-once',
        pathParams: ['taskId'],
        body: { requestId: 'required-string:1,64' }
      },
      /* K10 GET /api/capture/tasks/{taskId}/logs */
      logs: {
        id: 'K10', http: 'GET', path: '/api/capture/tasks/{taskId}/logs',
        pathParams: ['taskId'],
        query: { cursor: 'string:0,64', limit: 'int:1,200' }
      },
      /* K11 GET /api/capture/config */
      config: {
        id: 'K11', http: 'GET', path: '/api/capture/config',
        query: {}
      },
      /* K12 PUT /api/capture/config */
      updateConfig: {
        id: 'K12', http: 'PUT', path: '/api/capture/config',
        body: {
          outputRoot: 'string:0,260',
          defaultIntervalMs: 'int:1000,3600000',
          version: 'required-int:0,',
          requestId: 'required-string:1,64'
        }
      },
      /* K13 POST /api/capture/bindings/validate */
      validateBinding: {
        id: 'K13', http: 'POST', path: '/api/capture/bindings/validate',
        body: {
          taskId: 'string:0,64',
          channelFolder: 'required-string:1,64',
          region: 'required-object',
          outputRoot: 'string:0,260',
          outputSubdir: 'string:0,64',
          intervalMs: 'int:1000,3600000'
        }
      },
      /* K14 POST /api/capture/native-selections */
      startNativeSelection: {
        id: 'K14', http: 'POST', path: '/api/capture/native-selections',
        body: {
          kind: 'required-enum:' + SELECTION_KIND,
          taskId: 'string:0,64',
          initial: 'object',
          requestId: 'required-string:1,64'
        }
      },
      /* K15 GET /api/capture/native-selections/{selectionId} */
      nativeSelection: {
        id: 'K15', http: 'GET', path: '/api/capture/native-selections/{selectionId}',
        pathParams: ['selectionId'],
        query: {}
      },
      /* K16 DELETE /api/capture/native-selections/{selectionId} */
      cancelNativeSelection: {
        id: 'K16', http: 'DELETE', path: '/api/capture/native-selections/{selectionId}',
        pathParams: ['selectionId'],
        query: { requestId: 'required-string:1,64' }
      }
    }
  };

  /* 供界面与自检复用的枚举（不参与参数校验） */
  TRIP.apiModules.capture.STATE_ENUM = STATE_ENUM;
})(window.TRIP = window.TRIP || {});
