/*
 * 溧阳交警 TRIP 落地项目 · 前端运行配置
 * ---------------------------------------------------------------------------
 * ★ 这是运维与联调唯一需要修改的文件。纯常量，无依赖，无构建，双击即可编辑。
 *
 * 切换真实数据源：把下面的 dataSource 从 "mock" 改成 "live"，页面代码零改动。
 * 支持按模块灰度切换（endpoints.moduleOverrides），例如先接 capture 真实控制面、
 * 其余模块继续使用模拟数据。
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
    dataSource: global.TRIP_OFFLINE_LIVE ? 'live' : 'mock',

    /* 真实后端地址（仅 dataSource='live' 时使用）。与现有本地决策看板 8787 不冲突。 */
    baseUrl: /^https?:$/.test(global.location.protocol) ? global.location.origin : 'http://127.0.0.1:8788',

    /* 接口层请求与映射配置（接入真实后端部署时按需调整） */
    endpoints: {
      /* 反向代理路径前缀，例如 '/trip-api'；直连时留空 */
      apiPrefix: '',
      /* 请求体字段命名风格：'camel'（默认）或 'snake'（后端要求下划线时启用） */
      requestCase: 'camel',
      /* 响应字段归一化策略：'auto'（自动兼容 snake_case 与 camelCase）| 'passthrough' */
      responseMapping: 'auto',
      /* 自定义附加请求头（如接入统一认证网关时补充 Authorization / X-Tenant-Id） */
      customHeaders: {},
      /* 模块级数据源灰度覆盖，例如 { capture: 'live', runtime: 'live' } */
      moduleOverrides: {}
    },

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
      capture: 5000, runtime: 10000, pipeline: 15000
    },

    /* 功能开关 */
    features: {
      agentChat: true,       // 智能体研判页
      planExport: true,      // 方案导出 CSV / JSON
      faultInjection: true,  // 系统状态页的故障注入演示
      soundAlert: false,     // 新事件提示音（默认关闭）
      autoLoadApiModules: true
    },

    /* 动效配置（尊重系统 prefers-reduced-motion 设置） */
    motion: {
      enabled: true,
      pageTransitionMs: 220,
      staggerMs: 32,
      countUpMs: 420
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
