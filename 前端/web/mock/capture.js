/*
 * 截图任务中心 mock 数据（重构规格 4.2 / 4.4 / 4.5）。
 *
 * 与浏览器同一套加载方式：挂 window.TRIP_MOCK，file:// 双击可用。
 * 写操作只改 controlStore（内存 + localStorage），绝不触碰真实目录。
 *
 * 覆盖的边界场景（规格 4.5 / 5.2 点名）：
 *   · running + health=stale（进程在跑但产出滞后）→ cap-0002
 *   · 截图进程被杀后落失败态                     → cap-0003
 *   · 多屏负坐标区域可保存并试拍成功             → cap-0004
 *   · 暂停态（暂停后不得继续产生新图）           → cap-0005
 *   · 操作员正常停止 → completed + endReason     → cap-0006
 *   · 重复通道绑定 / 错误子目录 / 非支持间隔 / 越白名单根 → fixtures
 */
(function (M) {
  M.capture = {
    schemaVersion: 'capture-task-v1',
    config: {
      schemaVersion: 'capture-config-v1',
      version: 3,
      outputRoot: 'D:\\TRIP\\screenshot_inbox',
      defaultIntervalMs: 5000,
      /* 控制面批准根目录（路径白名单）；只有 coordinatedRoots 里的根是全链路可用根 */
      approvedRoots: ['D:\\TRIP\\screenshot_inbox'],
      coordinatedRoots: ['D:\\TRIP\\screenshot_inbox'],
      constraints: {
        minRegionSize: 5,
        fixedIntervalMs: 5000,
        frameCount: 12,
        frameGapSeconds: [3, 7],
        frameSpanSeconds: [50, 65],
        maxTasksPerChannel: 1
      },
      virtualScreens: [
        { displayId: 'display-1', x: 0, y: 0, width: 1920, height: 1080, dpi: 96, primary: true },
        { displayId: 'display-2', x: -1920, y: -200, width: 1920, height: 1080, dpi: 96, primary: false }
      ],
      /* 声明值 vs 有效值：tot_settings.json 的 1 秒三帧并未接线 */
      declared: {
        threeFrameIntervalSeconds: 1,
        source: 'tot_settings.json（声明值，当前无读取者）',
        effective: false
      },
      effective: {
        intervalMs: 5000,
        source: '截图适配器固定值（真实链路固定 5 秒节拍）',
        effective: true
      }
    },

    tasks: [
      {
        taskId: 'cap-0001',
        name: 'K2105+628 上游球机',
        version: 4,
        channelFolder: 'K2105+628_杭州侧_南京方向',
        region: {
          x: 120, y: 80, width: 960, height: 540,
          displayId: 'display-1', dpi: 96, selectedAt: '2026-12-07 18:20:00',
          virtualScreen: { x: -1920, y: -200, width: 3840, height: 1280 }
        },
        outputRoot: 'D:\\TRIP\\screenshot_inbox',
        outputSubdir: 'K2105+628_杭州侧_南京方向',
        intervalMs: 5000,
        state: 'running',
        desiredState: 'running',
        capturedCount: 412,
        lastCaptureAt: '2026-12-07 20:15:00',
        nextCaptureAt: '2026-12-07 20:15:05',
        latestCapture: {
          imageId: 'img-cap-0001-412',
          fileName: 'K2105+628_杭州侧_南京方向_20261207_201500_123.jpg',
          capturedAt: '2026-12-07 20:15:00',
          url: 'assets/img/cam-upstream.jpg',
          simulated: true,
          note: 'mock 演示资源，非真实屏幕读取'
        },
        lastError: null,
        lastJobId: 'job-cap-0001',
        bindingStatus: 'bound',
        createdAt: '2026-12-07 18:22:10',
        updatedAt: '2026-12-07 20:15:00'
      },
      {
        /* 运行中但产出滞后：state=running 与 health=stale 必须分开呈现 */
        taskId: 'cap-0002',
        name: 'K2105+735 中游球机',
        version: 2,
        channelFolder: 'K2105+735_杭州侧_南京方向',
        region: {
          x: 1180, y: 96, width: 640, height: 400,
          displayId: 'display-1', dpi: 96, selectedAt: '2026-12-07 18:40:00',
          virtualScreen: { x: -1920, y: -200, width: 3840, height: 1280 }
        },
        outputRoot: 'D:\\TRIP\\screenshot_inbox',
        outputSubdir: 'K2105+735_杭州侧_南京方向',
        intervalMs: 5000,
        state: 'running',
        desiredState: 'running',
        capturedCount: 96,
        lastCaptureAt: '2026-12-07 20:12:00',
        nextCaptureAt: '2026-12-07 20:12:05',
        latestCapture: {
          imageId: 'img-cap-0002-096',
          fileName: 'K2105+735_杭州侧_南京方向_20261207_201200_455.jpg',
          capturedAt: '2026-12-07 20:12:00',
          url: 'assets/img/cam-incident.jpg',
          simulated: true,
          note: 'mock 演示资源，非真实屏幕读取'
        },
        lastError: null,
        lastJobId: 'job-cap-0002',
        bindingStatus: 'bound',
        createdAt: '2026-12-07 18:41:00',
        updatedAt: '2026-12-07 20:12:00'
      },
      {
        /* 受管截图进程被杀 → 一个轮询周期内落失败态，保留失败原因与最后成功时间 */
        taskId: 'cap-0003',
        name: 'K2106+250 下游球机',
        version: 5,
        channelFolder: 'K2106+250_杭州侧_南京方向',
        region: {
          x: 240, y: 620, width: 800, height: 400,
          displayId: 'display-1', dpi: 96, selectedAt: '2026-12-07 19:02:00',
          virtualScreen: { x: -1920, y: -200, width: 3840, height: 1280 }
        },
        outputRoot: 'D:\\TRIP\\screenshot_inbox',
        outputSubdir: 'K2106+250_杭州侧_南京方向',
        intervalMs: 5000,
        state: 'failed',
        desiredState: 'running',
        endReason: 'runner_exited',
        capturedCount: 158,
        lastCaptureAt: '2026-12-07 20:09:12',
        nextCaptureAt: null,
        latestCapture: {
          imageId: 'img-cap-0003-158',
          fileName: 'K2106+250_杭州侧_南京方向_20261207_200912_007.jpg',
          capturedAt: '2026-12-07 20:09:12',
          url: 'assets/img/cam-downstream.jpg',
          simulated: true,
          note: 'mock 演示资源，非真实屏幕读取'
        },
        lastError: {
          code: 6005,
          message: '控制动作执行失败',
          detail: '受管截图进程已退出：登记的 PID 身份与实际进程不符（进程启动时间不一致），已停止回收，未恢复为运行中。',
          traceId: 'trp-mock-cap-0003',
          at: '2026-12-07 20:09:40'
        },
        lastJobId: 'job-cap-0003',
        bindingStatus: 'bound',
        createdAt: '2026-12-07 19:03:00',
        updatedAt: '2026-12-07 20:09:40'
      },
      {
        /* 多屏负坐标：区域落在第二块显示器（虚拟屏幕 x=-1920 起） */
        taskId: 'cap-0004',
        name: 'K2107+000 备用球机',
        version: 1,
        channelFolder: 'K2107+000_杭州侧_南京方向',
        region: {
          x: -1800, y: -150, width: 800, height: 450,
          displayId: 'display-2', dpi: 96, selectedAt: '2026-12-07 19:30:00',
          virtualScreen: { x: -1920, y: -200, width: 3840, height: 1280 }
        },
        outputRoot: 'D:\\TRIP\\screenshot_inbox',
        outputSubdir: 'K2107+000_杭州侧_南京方向',
        intervalMs: 5000,
        state: 'not_started',
        desiredState: null,
        capturedCount: 0,
        lastCaptureAt: null,
        nextCaptureAt: null,
        latestCapture: null,
        lastError: null,
        lastJobId: null,
        bindingStatus: 'bound',
        createdAt: '2026-12-07 19:31:00',
        updatedAt: '2026-12-07 19:31:00'
      },
      {
        /* 暂停：暂停后不得继续产生新图，其他任务继续运行 */
        taskId: 'cap-0005',
        name: 'K2108+000 对向球机',
        version: 3,
        channelFolder: 'K2108+000_南京侧_杭州方向',
        region: {
          x: 60, y: 120, width: 1024, height: 576,
          displayId: 'display-1', dpi: 96, selectedAt: '2026-12-07 17:10:00',
          virtualScreen: { x: -1920, y: -200, width: 3840, height: 1280 }
        },
        outputRoot: 'D:\\TRIP\\screenshot_inbox',
        outputSubdir: 'K2108+000_南京侧_杭州方向',
        intervalMs: 5000,
        state: 'paused',
        desiredState: 'paused',
        capturedCount: 231,
        lastCaptureAt: '2026-12-07 19:58:30',
        nextCaptureAt: null,
        latestCapture: {
          imageId: 'img-cap-0005-231',
          fileName: 'K2108+000_南京侧_杭州方向_20261207_195830_812.jpg',
          capturedAt: '2026-12-07 19:58:30',
          url: 'assets/img/cam-incident-raw.jpg',
          simulated: true,
          note: 'mock 演示资源，非真实屏幕读取'
        },
        lastError: null,
        lastJobId: 'job-cap-0005',
        bindingStatus: 'bound',
        createdAt: '2026-12-07 17:12:00',
        updatedAt: '2026-12-07 19:58:35'
      },
      {
        /* 操作员正常停止 → completed，用 endReason 区分；不代表后续识别/建议也完成 */
        taskId: 'cap-0006',
        name: 'K2108+410 对向球机',
        version: 2,
        channelFolder: 'K2108+410_南京侧_杭州方向',
        region: {
          x: 400, y: 200, width: 720, height: 405,
          displayId: 'display-1', dpi: 96, selectedAt: '2026-12-07 16:00:00',
          virtualScreen: { x: -1920, y: -200, width: 3840, height: 1280 }
        },
        outputRoot: 'D:\\TRIP\\screenshot_inbox',
        outputSubdir: 'K2108+410_南京侧_杭州方向',
        intervalMs: 5000,
        state: 'completed',
        desiredState: null,
        endReason: 'operator_stop',
        capturedCount: 1204,
        lastCaptureAt: '2026-12-07 19:30:00',
        nextCaptureAt: null,
        latestCapture: {
          imageId: 'img-cap-0006-1204',
          fileName: 'K2108+410_南京侧_杭州方向_20261207_193000_318.jpg',
          capturedAt: '2026-12-07 19:30:00',
          url: 'assets/img/cam-downstream-raw.jpg',
          simulated: true,
          note: 'mock 演示资源，非真实屏幕读取'
        },
        lastError: null,
        lastJobId: 'job-cap-0006',
        bindingStatus: 'bound',
        createdAt: '2026-12-07 16:02:00',
        updatedAt: '2026-12-07 19:30:05'
      }
    ],

    /* 脱敏结构化日志（不暴露 IP、会话、远端路径；不开放任意文件读取） */
    logs: {
      'cap-0001': [
        { seq: 1, at: '2026-12-07 20:14:55', level: 'info', step: 'capture', message: '截图成功（第 411 张）' },
        { seq: 2, at: '2026-12-07 20:15:00', level: 'info', step: 'capture', message: '截图成功（第 412 张）' }
      ],
      'cap-0002': [
        { seq: 1, at: '2026-12-07 20:11:55', level: 'info', step: 'capture', message: '截图成功（第 95 张）' },
        { seq: 2, at: '2026-12-07 20:12:00', level: 'info', step: 'capture', message: '截图成功（第 96 张）' },
        { seq: 3, at: '2026-12-07 20:13:00', level: 'warn', step: 'heartbeat', message: '连续 12 个间隔没有新图，标记产出滞后' }
      ],
      'cap-0003': [
        { seq: 1, at: '2026-12-07 20:09:12', level: 'info', step: 'capture', message: '截图成功（第 158 张）' },
        { seq: 2, at: '2026-12-07 20:09:40', level: 'error', step: 'reconcile', message: '受管进程身份校验失败，任务落失败态（未恢复运行）' }
      ],
      'cap-0004': [],
      'cap-0005': [
        { seq: 1, at: '2026-12-07 19:58:30', level: 'info', step: 'capture', message: '截图成功（第 231 张）' },
        { seq: 2, at: '2026-12-07 19:58:35', level: 'info', step: 'pause', message: '已暂停，停止产生新图' }
      ],
      'cap-0006': [
        { seq: 1, at: '2026-12-07 19:30:00', level: 'info', step: 'capture', message: '截图成功（第 1204 张）' },
        { seq: 2, at: '2026-12-07 19:30:05', level: 'info', step: 'stop', message: '操作员正常停止，任务完成' }
      ]
    },

    /* 边界场景固定输入（自检与演示共用；不进入任何真实目录） */
    fixtures: {
      duplicateChannel: {
        channelFolder: 'K2105+628_杭州侧_南京方向',
        note: '该通道已绑定 cap-0001，再建任务必须被 6003 拒绝'
      },
      wrongSubdir: {
        channelFolder: 'K2106+580_南京侧_杭州方向',
        outputSubdir: 'K2106+580_南京侧_杭州方向_错误子目录',
        note: 'outputSubdir 必须精确等于 channelFolder，否则 6003'
      },
      unsupportedInterval: {
        channelFolder: 'K2107+250_南京侧_杭州方向',
        intervalMs: 1000,
        note: '当前链路固定 5000ms，其他值 6006'
      },
      forbiddenRoot: {
        channelFolder: 'K2107+620_杭州侧_南京方向',
        outputRoot: 'D:\\TRIP\\..\\Windows',
        note: '路径越白名单 → 6004'
      },
      freeChannel: {
        channelFolder: 'K2109+380_南京侧_杭州方向',
        region: { x: 300, y: 300, width: 640, height: 360 },
        note: '未绑定通道，可用于建绑 → 试拍 → 启动 → 暂停 → 停止全流程'
      },
      negativeRegion: {
        x: -1800, y: -150, width: 800, height: 450,
        note: '多屏负坐标区域'
      }
    }
  };
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
