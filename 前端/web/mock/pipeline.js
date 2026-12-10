/*
 * 流水线与结果 mock 数据（重构规格 5.1 / 5.2 / 6.5）。
 *
 * ⚠️ 异常类型：只有「拥堵」可用。tot_settings.json 的 pipeline_mode 当前没有读取者，
 *    识别侧又硬编码 congestion，因此 long_stop / low_speed 必须是「未接入」禁用卡，
 *    不得出现可点击的假开关，也不给假数量。
 *
 * 识别/分析/仿真/建议四类结果由 mockStore + derive 从事件文件推导，
 * 本文件只提供能力声明、有效配置对照与未聚合的单球机观测。
 */
(function (M) {
  M.pipeline = {
    schemaVersion: 'pipeline-v1',
    version: 1,
    activeMode: 'congestion',

    capabilities: {
      types: [
        {
          anomalyType: 'congestion',
          label: '拥堵',
          available: true,
          enabled: true,
          reasons: [],
          schemaVersions: {
            observation: 'traffic-observation-group-v1',
            analysis: 'congestion-analysis-v1',
            candidates: 'tot-candidates-v1',
            validation: 'tot-validation-v1',
            revisions: 'tot-revisions-v1',
            final: 'tot-final-v1'
          }
        },
        {
          anomalyType: 'long_stop',
          label: '长时间停车',
          available: false,
          enabled: false,
          reasons: [
            '识别侧未输出该类型（检测输出硬编码 congestion）',
            '没有对应的观测 schema、提示词、仿真阈值与建议规则',
            '四端（识别/分析/验证/建议）全部接入并通过端到端探测后才可开放'
          ],
          schemaVersions: {}
        },
        {
          anomalyType: 'low_speed',
          label: '低速',
          available: false,
          enabled: false,
          reasons: [
            '识别侧未输出该类型（检测输出硬编码 congestion）',
            '没有对应的观测 schema、提示词、仿真阈值与建议规则',
            '四端（识别/分析/验证/建议）全部接入并通过端到端探测后才可开放'
          ],
          schemaVersions: {}
        }
      ],
      /* 声明值 vs 有效值：并列显示来源与是否生效（规格 5.2） */
      declared: {
        pipelineMode: 'congestion',
        model: 'qwen3.5:4b-q4_K_M',
        independentVlVerification: false,
        threeFrameIntervalSeconds: 1,
        eventQuietMinutes: 30,
        source: 'tot_settings.json',
        effective: false,
        note: '该文件当前没有读取者，仅为声明配置'
      },
      effective: {
        pipelineMode: 'congestion',
        model: '由分析器脚本参数决定',
        independentVlVerification: false,
        threeFrameIntervalSeconds: 5,
        eventQuietMinutes: 30,
        source: '识别侧硬编码 / 分析器脚本参数 / 截图适配器固定值',
        effective: true
      },
      differences: [
        { key: 'threeFrameIntervalSeconds', declared: 1, effective: 5, note: '声明 1 秒未接线，真实节拍固定 5 秒' },
        { key: 'independentVlVerification', declared: false, effective: false, note: '未接线' }
      ]
    },

    /*
     * 未聚合的单球机观测（没有 group 文件时仍可见，规格 3.1 识别页）。
     * 真实链路由同步回来的 *_交通状态.json 扫描得到；这里是 mock 示例。
     */
    singleObservations: [
      {
        observationId: 'obs-single-0001',
        cameraFolder: 'K2108+895_南京侧_杭州方向',
        cameraId: 'G25-K2108+895-HZ',
        stake: 'K2108+895',
        travelDirection: '杭州方向',
        generatedAt: '2026-12-07 19:58:12',
        frameCount: 0,
        flowStatus: 'unknown',
        flowReason: '连续 3 个采样周期未收到截图，判定离线',
        aggregate: null,
        annotatedImage: { available: false, reason: '该球机本轮没有标注图（未收到截图）' },
        grouped: false,
        outcomeReason: '未产生 traffic-observation-group-v1 文件'
      },
      {
        observationId: 'obs-single-0002',
        cameraFolder: 'K2109+380_南京侧_杭州方向',
        cameraId: 'G25-K2109+380-HZ',
        stake: 'K2109+380',
        travelDirection: '杭州方向',
        generatedAt: '2026-12-07 20:15:00',
        frameCount: 12,
        flowStatus: 'unknown',
        flowReason: '缺少固定球机的计数线与行车图像方向标定',
        aggregate: { meanVehicleCount: 4.2, meanBoxOccupancy: 0.031, stationaryRatio: 0.12 },
        annotatedImage: { available: false, reason: 'mock 未提供该球机的标注图资源' },
        grouped: false,
        outcomeReason: '等待同方向另外两台球机，尚无 group 文件'
      }
    ]
  };
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
