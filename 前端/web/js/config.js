/*
 * 溧阳交警 TRIP 落地项目 · 前端运行配置
 * ---------------------------------------------------------------------------
 * ★ 这是运维唯一需要修改的文件。纯常量，无依赖，无构建，双击即可编辑。
 *
 * 切换真实数据源：把下面的 dataSource 从 "mock" 改成 "live"，页面代码零改动。
 * 其余项（超时 / 重试 / 轮询 / 开关）一般无需调整。
 *
 * 演示用 URL 覆盖（不改本文件也能临时验证）：
 *   index.html?source=live              临时切到真实后端
 *   index.html?fault=NETWORK_ERROR      注入「数据服务未启动」
 *   index.html?fault=TIMEOUT            注入「加载超时」
 *   index.html?fault=HTTP_500           注入「服务 500」
 *   index.html?fault=AGENT_UNAVAILABLE  注入「智能体不可用」（验证 5001 降级，仅作用于 agent.* 接口）
 *   index.html?fault=HTTP_500&faultFor=events   只对 events.* 接口注入
 *   index.html?scenario=empty           注入「空列表」
 */
(function (global) {
  'use strict';

  var CONFIG = {
    /* ★ 数据源：'mock' = 内置模拟数据（可双击 file:// 打开）；'live' = 真实后端 HTTP */
    dataSource: 'mock',

    /* 真实后端地址（仅 dataSource='live' 时使用）。与现有本地决策看板 8787 不冲突。 */
    baseUrl: 'http://127.0.0.1:8788',

    /* 超时（毫秒） */
    timeout: { get: 10000, post: 15000, image: 20000, export: 30000 },

    /* 自动重试：仅对幂等 GET；POST 一律不自动重试 */
    retry: {
      maxAttempts: 3,
      backoffMs: [1000, 3000],
      retryOn: ['NETWORK_ERROR', 'TIMEOUT', 'HTTP_5XX']
    },

    /* 轮询间隔（毫秒） */
    poll: {
      events: 10000, eventDetail: 5000, system: 30000, cameras: 30000, agent: 2000,
      /* 新增：截图任务中心 / 运行控制 / 流水线总览 */
      capture: 5000, runtime: 10000, pipeline: 15000
    },

    /* 功能开关 */
    features: {
      agentChat: true,       // 智能体研判页
      planExport: true,      // 方案导出 CSV / JSON
      faultInjection: true,  // 系统状态页的故障注入演示
      soundAlert: false,     // 新事件提示音（默认关闭）
      /* 自动注入 K/R/L 扩展契约模块（js/api/modules/{capture,runtime,pipeline}.js）。
         页面若已用 <script> 显式引入同名模块则不会重复注入；设为 false 可完全关闭。 */
      autoLoadApiModules: true
    },

    /* 界面 */
    ui: { pageSize: 20, density: 'comfortable', theme: 'light' },

    /* 故障注入（仅 mock 模式生效）。例：{ 'events.list': 'NETWORK_ERROR' } */
    mock: { faultInjection: null, scenario: null },

    /* 值班操作人（写操作记录用）。真实环境应由登录态提供，此处为占位默认值。 */
    operator: '张警官'
  };

  /* ---- URL 参数覆盖（仅用于演示与排障，不改变默认行为） ---- */
  try {
    var search = global.location && global.location.search ? global.location.search : '';
    if (search && global.URLSearchParams) {
      var params = new global.URLSearchParams(search);
      var source = params.get('source');
      if (source === 'mock' || source === 'live') { CONFIG.dataSource = source; }
      var fault = params.get('fault');
      var faultFor = params.get('faultFor');
      if (fault) {
        /* 作用域：默认整站（'*'）。AGENT_UNAVAILABLE 默认只注入到 agent.* ——
           验证 5001 降级时事件接口仍要可用，否则「只读研判摘要」无数据可读。
           也可用 ?fault=XXX&faultFor=events 手动限定到某个模块。 */
        var scope = faultFor || (fault === 'AGENT_UNAVAILABLE' ? 'agent' : '');
        if (scope) {
          CONFIG.mock.faultInjection = {};
          CONFIG.mock.faultInjection[scope + '.*'] = fault;
        } else {
          CONFIG.mock.faultInjection = { '*': fault };
        }
      }
      var scenario = params.get('scenario');
      if (scenario) { CONFIG.mock.scenario = scenario; }
      var base = params.get('baseUrl');
      if (base) { CONFIG.baseUrl = base; }
    }
  } catch (e) { /* file:// 下极少数环境取不到 search，忽略即可 */ }

  global.TRIP_CONFIG = CONFIG;
})(window);
