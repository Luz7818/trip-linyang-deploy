/*
 * 接口契约 · 运行控制模块（重构规格 6.4，R1~R9）
 *
 * 同步 / 清理 / 分析器三类运行期动作 + 统一作业（job）查询、日志与取消。
 *
 * 业务规则要点（规格 2.4 / 6.4 / 7.3）：
 *   · 「立即同步」固定使用 sync_once.ps1（计划任务 VBS 路径缺候选/修订上传），
 *     动作 ID 在服务端固定映射到脚本绝对路径，不接受客户端传 command/scriptPath/args。
 *   · sync_once.ps1 同步前会先跑清理，因此 R1 必须带 confirm_precleanup:true。
 *   · 检测到其他实例持锁退出 0 时记为 skipped_already_running，不计一次成功同步。
 *   · 清理必须先 dry_run 拿到策略哈希，再带同一哈希 + confirmed:true 执行；预检不删文件。
 *   · 分析器由 agent_loop 守护时，未显式接管前 R5/R6 返回 6010。
 *   · 所有 job data 至少含 job_id/kind/state/queued_at/started_at/ended_at/current_step/
 *     progress{mode,percent,completed,total}/counters/exit_code/last_error/log_cursor；
 *     percent 允许为 null（未知总数时不伪造百分比）。
 */
(function (TRIP) {
  'use strict';

  TRIP.apiModules = TRIP.apiModules || {};

  TRIP.apiModules.runtime = {
    name: 'runtime',
    label: '运行控制',
    methods: {
      /* R1 POST /api/runtime/sync/runs */
      syncNow: {
        id: 'R1', http: 'POST', path: '/api/runtime/sync/runs',
        body: {
          requestId: 'required-string:1,64',
          confirmPrecleanup: 'required-bool-true'
        }
      },
      /* R2 GET /api/runtime/sync/runs/{jobId} */
      syncStatus: {
        id: 'R2', http: 'GET', path: '/api/runtime/sync/runs/{jobId}',
        pathParams: ['jobId'],
        query: {}
      },
      /* R3 POST /api/runtime/cleanup/runs */
      cleanup: {
        id: 'R3', http: 'POST', path: '/api/runtime/cleanup/runs',
        body: {
          requestId: 'required-string:1,64',
          dryRun: 'bool',
          confirmPolicyHash: 'string:0,64',
          confirmed: 'bool'
        }
      },
      /* R4 GET /api/runtime/cleanup/runs/{jobId} */
      cleanupStatus: {
        id: 'R4', http: 'GET', path: '/api/runtime/cleanup/runs/{jobId}',
        pathParams: ['jobId'],
        query: {}
      },
      /* R5 POST /api/runtime/analyzer/start */
      analyzerStart: {
        id: 'R5', http: 'POST', path: '/api/runtime/analyzer/start',
        body: {
          requestId: 'required-string:1,64',
          confirmSupervisorChange: 'bool'
        }
      },
      /* R6 POST /api/runtime/analyzer/stop */
      analyzerStop: {
        id: 'R6', http: 'POST', path: '/api/runtime/analyzer/stop',
        body: {
          requestId: 'required-string:1,64',
          confirmSupervisorChange: 'bool'
        }
      },
      /* R7 GET /api/runtime/analyzer/status */
      analyzerStatus: {
        id: 'R7', http: 'GET', path: '/api/runtime/analyzer/status',
        query: {}
      },
      /* R8 GET /api/runtime/jobs/{jobId}/logs */
      jobLogs: {
        id: 'R8', http: 'GET', path: '/api/runtime/jobs/{jobId}/logs',
        pathParams: ['jobId'],
        query: { cursor: 'string:0,64', limit: 'int:1,200' }
      },
      /* R9 POST /api/runtime/jobs/{jobId}/cancel */
      cancelJob: {
        id: 'R9', http: 'POST', path: '/api/runtime/jobs/{jobId}/cancel',
        pathParams: ['jobId'],
        body: { requestId: 'required-string:1,64' }
      }
    }
  };

  /* 同步步骤固定顺序（界面与自检共用；服务端实际执行同一套） */
  TRIP.apiModules.runtime.SYNC_STEPS = [
    { key: 'pre_cleanup', label: '同步前清理原图' },
    { key: 'upload_images', label: '原图上传' },
    { key: 'download_results', label: '识别与决策结果拉回' },
    { key: 'upload_tot', label: '候选/修订逐文件上传并校验' }
  ];
})(window.TRIP = window.TRIP || {});
