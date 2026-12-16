/*
 * 运行控制 mock 数据（重构规格 6.4 / 2.4）。
 *
 * 覆盖的边界场景：
 *   · skipped_already_running 不计为成功同步（job-sync-0001）
 *   · 同步前自动清理原图（步骤 pre_cleanup，R1 必须 confirmPrecleanup）
 *   · 清理 dry-run 只读预检 + 策略哈希，执行必须带同一哈希与 confirmed
 *   · 分析器由总控守护 → 未接管前 R5/R6 返回 6010
 *   · 日志脱敏：不出现 IP、会话、远端根路径
 */
(function (M) {
  M.runtime = {
    schemaVersion: 'runtime-v1',

    sync: {
      /* 固定使用 sync_once.ps1；计划任务 VBS 路径缺候选/修订上传，不作为后端 */
      action: 'sync_once',
      /* true 时下一次「立即同步」会命中其他实例持锁 → skipped_already_running */
      lockHeld: false,
      lastSuccessAt: '2026-12-07 20:14:52',
      steps: [
        { key: 'pre_cleanup', label: '同步前清理原图' },
        { key: 'upload_images', label: '原图上传' },
        { key: 'download_results', label: '识别与决策结果拉回' },
        { key: 'upload_tot', label: '候选/修订逐文件上传并校验' }
      ],
      jobs: [
        {
          jobId: 'job-sync-0002',
          kind: 'sync',
          state: 'succeeded',
          outcome: 'succeeded',
          queuedAt: '2026-12-07 20:14:30',
          startedAt: '2026-12-07 20:14:31',
          endedAt: '2026-12-07 20:14:52',
          currentStep: 'upload_tot',
          steps: [
            { key: 'pre_cleanup', state: 'done', detail: '已按保留策略清理过期原图' },
            { key: 'upload_images', state: 'done', detail: '上传 36 张原图' },
            { key: 'download_results', state: 'done', detail: '拉回 12 个结果文件' },
            { key: 'upload_tot', state: 'done', detail: '上传 2 个候选/修订文件并逐个远端校验' }
          ],
          progress: { mode: 'steps', completed: 4, total: 4 },
          counters: { uploaded: 38, downloaded: 12, failed: 0, skipped: 0 },
          exitCode: 0,
          lastError: null,
          logCursor: 'job-sync-0002:4'
        },
        {
          /* 其他实例持锁，脚本直接退出 0 —— 不得记为成功同步 */
          jobId: 'job-sync-0001',
          kind: 'sync',
          state: 'succeeded',
          outcome: 'skipped_already_running',
          queuedAt: '2026-12-07 20:13:30',
          startedAt: '2026-12-07 20:13:30',
          endedAt: '2026-12-07 20:13:30',
          currentStep: null,
          steps: [],
          progress: { mode: 'steps', completed: 0, total: 4 },
          counters: { uploaded: 0, downloaded: 0, failed: 0, skipped: 1 },
          exitCode: 0,
          lastError: null,
          logCursor: 'job-sync-0001:1'
        }
      ]
    },

    cleanup: {
      /* 与 cleanup_config.json 同源（只读导入），策略哈希由控制面按内容计算 */
      policyHash: 'pol-8f3a1c22',
      policy: {
        roots: [
          { path: 'D:\\TRIP\\screenshot_inbox', keepHours: 0.5, maxImagesPerFolder: 500, maxImages: 2000 },
          { path: 'D:\\TRIP\\screenshot', keepHours: 0.5, maxImagesPerFolder: 500, maxImages: 2000 },
          { path: 'D:\\TRIP\\output_inbox', keepHours: 168, maxImagesPerFolder: 500, maxImages: 2000 },
          { path: 'D:\\TRIP\\output', keepHours: 168, maxImagesPerFolder: 500, maxImages: 2000 },
          { path: 'D:\\TRIP\\yolo_output', keepHours: 168, maxImagesPerFolder: 500, maxImages: 2000 },
          { path: 'D:\\TRIP\\camera_review', keepHours: 168, maxImagesPerFolder: 500, maxImages: 1000 }
        ],
        notes: [
          '原脚本没有 DryRun，也没有「已上传才清理」保护',
          '数量上限可能让未到期图片也被删除',
          '已删除文件不可恢复，取消不承诺回滚'
        ]
      },
      jobs: [
        {
          jobId: 'job-clean-0001',
          kind: 'cleanup',
          state: 'succeeded',
          dryRun: true,
          queuedAt: '2026-12-07 20:10:00',
          startedAt: '2026-12-07 20:10:00',
          endedAt: '2026-12-07 20:10:01',
          currentStep: 'scan',
          steps: [{ key: 'scan', state: 'done', detail: '只读扫描 6 个根目录，未删除任何文件' }],
          progress: { mode: 'steps', completed: 1, total: 1 },
          counters: { candidates: 148, candidateBytes: 41287680, deleted: 0, failed: 0, freedBytes: 0 },
          exitCode: 0,
          lastError: null,
          logCursor: 'job-clean-0001:2'
        }
      ]
    },

    analyzer: {
      desiredState: 'running',
      actualState: 'running',
      /* 由总控守护：未显式接管前不允许独立启停（R5/R6 → 6010） */
      managedBy: 'supervisor',
      supervisor: '总控守护循环',
      heartbeatAt: '2026-12-07 20:14:30',
      lastAnalysisAt: '2026-12-07 20:12:18',
      lastError: null,
      backlog: 2,
      declared: {
        model: 'qwen3.5:4b-q4_K_M',
        independentVlVerification: false,
        threeFrameIntervalSeconds: 1,
        eventQuietMinutes: 30,
        source: 'tot_settings.json（声明值）'
      },
      effective: {
        model: '由分析器脚本参数决定（与声明值不同源）',
        independentVlVerification: false,
        threeFrameIntervalSeconds: 5,
        eventQuietMinutes: 30,
        source: '分析器脚本参数 / 截图适配器固定值'
      }
    },

    logs: {
      'job-sync-0002': [
        { seq: 1, at: '2026-12-07 20:14:31', level: 'info', step: 'pre_cleanup', message: '同步前清理已执行（策略哈希 pol-8f3a1c22）' },
        { seq: 2, at: '2026-12-07 20:14:40', level: 'info', step: 'upload_images', message: '原图上传完成：36 张' },
        { seq: 3, at: '2026-12-07 20:14:48', level: 'info', step: 'download_results', message: '结果拉回完成：12 个文件' },
        { seq: 4, at: '2026-12-07 20:14:52', level: 'info', step: 'upload_tot', message: '候选/修订上传并逐个校验完成：2 个文件' }
      ],
      'job-sync-0001': [
        { seq: 1, at: '2026-12-07 20:13:30', level: 'warn', step: 'lock', message: '检测到另一个同步实例持锁，本次未执行任何传输（不计为成功同步）' }
      ],
      'job-clean-0001': [
        { seq: 1, at: '2026-12-07 20:10:00', level: 'info', step: 'scan', message: '只读预检开始' },
        { seq: 2, at: '2026-12-07 20:10:01', level: 'info', step: 'scan', message: '预检完成：候选 148 个文件，未删除任何文件' }
      ]
    },

    fixtures: {
      /* 把 lockHeld 置 true 后再调 R1，可演示 skipped_already_running */
      lockHeldScenario: { lockHeld: true },
      cleanupExecute: {
        dryRun: false,
        confirmPolicyHash: 'pol-8f3a1c22',
        confirmed: true
      },
      cleanupWrongHash: {
        dryRun: false,
        confirmPolicyHash: 'pol-deadbeef',
        confirmed: true,
        note: '策略哈希不一致 → 6012'
      },
      cleanupUnconfirmed: {
        dryRun: false,
        confirmPolicyHash: 'pol-8f3a1c22',
        confirmed: false,
        note: '未确认 → 6002'
      }
    }
  };
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
