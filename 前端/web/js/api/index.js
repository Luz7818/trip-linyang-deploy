/*
 * 接口层统一出口（设计文档 C.4）。
 *
 *   页面代码 → TRIP.api.events.list(params) → 本文件（参数校验 + 分发）→ adapter → TRIP.http
 *
 * ★ 两个 adapter 实现同一组方法签名。切换数据源只需改 js/config.js 的 dataSource 一行，
 *   页面代码、组件代码、样式都不动。
 *
 * ★ 所有方法「永不 reject」：成功返回 {ok:true, code:0, data, ...}，
 *   失败返回 {ok:false, code, message, presentation, level, traceId, ...}。
 *   页面只判断 res.ok，不写 try/catch，也不会产生 unhandled rejection。
 *
 * 方法签名约定：
 *   无路径参数：api.<module>.<method>(params, opts)
 *   有路径参数：api.<module>.<method>(pathValue1, ..., params, opts)
 *     例：api.events.detail('EVT-001', { includeRaw: true })
 *         api.operations.dispatch('EVT-001', { operator, planId, confirmedActions, acknowledgeMock })
 *
 * opts：{ token, operator, timeoutMs }（可选）
 */
(function (TRIP) {
  'use strict';

  var E = TRIP.errors;
  var F = TRIP.format;

  /* ================= 参数校验 ================= */
  var STAKE_RE = /^K(\d+)\+(\d{3})$/;
  var DATETIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/;

  function splitType(type) {
    var idx = type.indexOf(':');
    if (idx < 0) { return { kind: type, arg: '' }; }
    return { kind: type.slice(0, idx), arg: type.slice(idx + 1) };
  }

  function rangeOf(arg) {
    if (!arg) { return null; }
    var parts = arg.split(',');
    return {
      min: parts[0] === '' ? null : Number(parts[0]),
      max: parts.length < 2 || parts[1] === '' ? null : Number(parts[1])
    };
  }

  function enumList(arg) { return arg ? arg.split('|') : []; }

  /*
   * 校验单个值。
   * 返回 { ok:true, value } 或 { ok:false, code, message, detail }
   * code：1001 参数非法 / 1002 分页越界 / 1003 桩号格式非法
   */
  function validateValue(name, type, raw) {
    var t = splitType(type);
    var kind = t.kind;
    var required = false;
    if (kind.indexOf('required-') === 0) { required = true; kind = kind.slice(9); }

    var isEmpty = raw === undefined || raw === null || raw === '';
    if (isEmpty) {
      if (required) {
        return { ok: false, code: 1001, message: '请求参数非法', detail: '缺少必填参数「' + name + '」。' };
      }
      return { ok: true, value: undefined };
    }

    var r = rangeOf(t.arg);
    var list, i;

    switch (kind) {
      case 'string':
        if (typeof raw !== 'string' && typeof raw !== 'number') {
          return { ok: false, code: 1001, message: '请求参数非法', detail: '参数「' + name + '」应为字符串。' };
        }
        var s = String(raw);
        if (r) {
          if (r.min !== null && s.length < r.min) {
            return { ok: false, code: 1001, message: '请求参数非法',
                     detail: '参数「' + name + '」长度不足 ' + r.min + ' 字。' };
          }
          if (r.max !== null && s.length > r.max) {
            return { ok: false, code: 1001, message: '请求参数非法',
                     detail: '参数「' + name + '」超过 ' + r.max + ' 字。' };
          }
        }
        return { ok: true, value: s };

      case 'int':
        var n = Number(raw);
        if (!isFinite(n) || Math.floor(n) !== n) {
          return { ok: false, code: 1001, message: '请求参数非法', detail: '参数「' + name + '」应为整数。' };
        }
        if (r) {
          if (r.min !== null && n < r.min) {
            return { ok: false, code: name === 'page' || name === 'pageSize' ? 1002 : 1001,
                     message: name === 'page' || name === 'pageSize' ? '分页参数越界' : '请求参数非法',
                     detail: '参数「' + name + '」不得小于 ' + r.min + '。', clamp: r.min };
          }
          if (r.max !== null && n > r.max) {
            return { ok: false, code: name === 'page' || name === 'pageSize' ? 1002 : 1001,
                     message: name === 'page' || name === 'pageSize' ? '分页参数越界' : '请求参数非法',
                     detail: '参数「' + name + '」不得大于 ' + r.max + '。', clamp: r.max };
          }
        }
        return { ok: true, value: n };

      case 'bool':
        if (typeof raw === 'boolean') { return { ok: true, value: raw }; }
        if (raw === 'true' || raw === '1' || raw === 1) { return { ok: true, value: true }; }
        if (raw === 'false' || raw === '0' || raw === 0) { return { ok: true, value: false }; }
        return { ok: false, code: 1001, message: '请求参数非法', detail: '参数「' + name + '」应为布尔值。' };

      case 'required-bool-true':
        if (raw !== true && raw !== 'true' && raw !== 1 && raw !== '1') {
          return { ok: false, code: 1001, message: '请求参数非法',
                   detail: '参数「' + name + '」必须为 true。' };
        }
        return { ok: true, value: true };

      case 'stake':
        if (!STAKE_RE.test(String(raw))) {
          return { ok: false, code: 1003, message: '桩号格式非法',
                   detail: '参数「' + name + '」应为 K####+### 形式，实际为「' + raw + '」。' };
        }
        return { ok: true, value: String(raw) };

      case 'datetime':
        if (!DATETIME_RE.test(String(raw))) {
          return { ok: false, code: 1001, message: '请求参数非法',
                   detail: '参数「' + name + '」应为 YYYY-MM-DD HH:mm:ss 形式。' };
        }
        return { ok: true, value: String(raw) };

      case 'enum':
        list = enumList(t.arg);
        if (list.indexOf(String(raw)) < 0) {
          return { ok: false, code: 1001, message: '请求参数非法',
                   detail: '参数「' + name + '」取值非法：「' + raw + '」。可选：' + list.join(' / ') };
        }
        return { ok: true, value: String(raw) };

      case 'multi-enum':
        list = enumList(t.arg);
        var items = Array.isArray(raw) ? raw : String(raw).split(',');
        var out = [];
        for (i = 0; i < items.length; i++) {
          var one = String(items[i]).replace(/^\s+|\s+$/g, '');
          if (!one) { continue; }
          if (list.indexOf(one) < 0) {
            return { ok: false, code: 1001, message: '请求参数非法',
                     detail: '参数「' + name + '」取值非法：「' + one + '」。可选：' + list.join(' / ') };
          }
          if (out.indexOf(one) < 0) { out.push(one); }
        }
        if (!out.length) { return { ok: true, value: undefined }; }
        return { ok: true, value: out };

      case 'multi-string':
        var sItems = Array.isArray(raw) ? raw : String(raw).split(',');
        var sOut = [];
        for (i = 0; i < sItems.length; i++) {
          var sv = String(sItems[i]).replace(/^\s+|\s+$/g, '');
          if (sv && sOut.indexOf(sv) < 0) { sOut.push(sv); }
        }
        if (!sOut.length) { return { ok: true, value: undefined }; }
        return { ok: true, value: sOut };

      case 'array':
        if (!Array.isArray(raw)) {
          return { ok: false, code: 1001, message: '请求参数非法', detail: '参数「' + name + '」应为数组。' };
        }
        if (r) {
          if (r.min !== null && raw.length < r.min) {
            return { ok: false, code: 1001, message: '请求参数非法',
                     detail: '参数「' + name + '」至少需要 ' + r.min + ' 项。' };
          }
          if (r.max !== null && raw.length > r.max) {
            return { ok: false, code: 1001, message: '请求参数非法',
                     detail: '参数「' + name + '」最多 ' + r.max + ' 项。' };
          }
        }
        return { ok: true, value: raw };

      /* 嵌套对象（如截图区域 region）：只校验类型，字段级合法性由接口层业务校验负责 */
      case 'object':
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
          return { ok: false, code: 1001, message: '请求参数非法', detail: '参数「' + name + '」应为对象。' };
        }
        return { ok: true, value: raw };

      default:
        return { ok: true, value: raw };
    }
  }

  /*
   * 校验一组参数。
   * 分页越界（1002）按设计文档 C.1.3 的 autoFix 语义静默夹紧，不打断用户操作。
   */
  function validateGroup(spec, params, where) {
    var out = {};
    var clamped = [];
    var name;
    for (name in spec) {
      if (!Object.prototype.hasOwnProperty.call(spec, name)) { continue; }
      var res = validateValue(name, spec[name], params ? params[name] : undefined);
      if (res.ok) {
        if (res.value !== undefined) { out[name] = res.value; }
        continue;
      }
      if (res.code === 1002 && res.clamp !== undefined) {
        out[name] = res.clamp;
        clamped.push(name + '=' + res.clamp);
        continue;
      }
      return { ok: false, error: E.make({
        code: res.code, message: res.message, detail: (where ? where + '：' : '') + res.detail,
        presentation: res.code === 1002 ? 'silent' : 'inline'
      }) };
    }
    return { ok: true, value: out, clamped: clamped };
  }

  /* ================= 方法构造 ================= */
  function resolvePath(def, pathValues) {
    var p = def.path;
    for (var i = 0; i < (def.pathParams || []).length; i++) {
      var key = def.pathParams[i];
      p = p.split('{' + key + '}').join(encodeURIComponent(String(pathValues[key])));
    }
    return p;
  }

  function buildMethod(moduleName, methodName, def, adapter) {
    var arity = (def.pathParams || []).length;
    var fullName = moduleName + '.' + methodName;

    return function () {
      var args = Array.prototype.slice.call(arguments);
      var pathValues = {};
      var i;

      /* 路径参数 */
      for (i = 0; i < arity; i++) {
        var key = def.pathParams[i];
        var val = args[i];
        if (val === undefined || val === null || val === '') {
          return Promise.resolve(E.make({
            code: 1001, message: '请求参数非法', detail: '缺少路径参数「' + key + '」。', presentation: 'inline'
          }));
        }
        pathValues[key] = String(val);
      }

      var params = args[arity] || {};
      var opts = args[arity + 1] || {};

      /*
       * 校验：查询参数与请求体各自按契约声明校验。
       * 原 42 条契约只声明其中之一（GET → query，POST → body），
       * 新增的 K/R/L 契约可能同时带 query 与 body（PUT / DELETE），因此不再按动词二选一。
       */
      var fullLabel = fullName;
      var qGroup = validateGroup(def.query || {}, params, fullLabel + ' 查询参数');
      if (!qGroup.ok) { return Promise.resolve(qGroup.error); }
      var bGroup = validateGroup(def.body || {}, params, fullLabel + ' 请求体');
      if (!bGroup.ok) { return Promise.resolve(bGroup.error); }

      var ctx = {
        module: moduleName,
        method: methodName,
        fullName: fullLabel,
        id: def.id,
        def: def,
        http: def.http,
        url: resolvePath(def, pathValues),
        pathValues: pathValues,
        query: qGroup.value,
        body: def.body ? bGroup.value : null,
        clamped: qGroup.clamped.concat(bGroup.clamped),
        responseType: def.responseType || 'json',
        opts: opts
      };

      return adapter.call(ctx);
    };
  }

  /* ================= API 工厂 ================= */

  /*
   * 扩展模块（K/R/L 契约）：本阶段不修改任何页面 HTML，
   * 因此由本文件在页面加载完成后按需注入 js/api/modules/<name>.js。
   * 页面若已用 <script> 显式引入同名模块，则不会重复注入。
   * 可用 config.js 的 features.autoLoadApiModules=false 关闭。
   */
  var EXTENSION_MODULES = ['capture', 'runtime', 'pipeline'];

  function resolveModuleAdapter(api, mName) {
    var cfg = TRIP.config() || {};
    var overrides = (cfg.endpoints && cfg.endpoints.moduleOverrides) || {};
    var modSource = overrides[mName];
    if (modSource) {
      var mappedName = modSource === 'live' ? 'http' : modSource;
      var adapters = TRIP.apiAdapters || {};
      if (adapters[mappedName]) { return adapters[mappedName]; }
    }
    return api.adapter;
  }

  function attachModule(api, mName) {
    var mods = TRIP.apiModules || {};
    var mod = mods[mName];
    if (!mod || !mod.methods) { return false; }
    var target = api.modules[mName] = { _name: mName, _label: mod.label };
    var modAdapter = resolveModuleAdapter(api, mName);
    target._adapter = modAdapter ? modAdapter.name : api.adapterName;
    Object.keys(mod.methods).forEach(function (methodName) {
      target[methodName] = buildMethod(mName, methodName, mod.methods[methodName], modAdapter);
    });
    api[mName] = target;
    return true;
  }

  function createApi(adapter) {
    var api = {
      adapter: adapter,
      adapterName: adapter.name,
      modules: {},
      /* 供系统页 / README 展示的接口目录 */
      catalogue: function () {
        var list = [];
        var mods = TRIP.apiModules || {};
        Object.keys(mods).forEach(function (mName) {
          var mod = mods[mName];
          Object.keys(mod.methods).forEach(function (methodName) {
            var def = mod.methods[methodName];
            list.push({
              id: def.id, module: mName, moduleLabel: mod.label, method: methodName,
              http: def.http, path: def.path,
              responseType: def.responseType || 'json',
              params: Object.keys(def.query || {}).concat(Object.keys(def.body || {}))
            });
          });
        });
        return list;
      },
      /* 按接口编号取定义（排障用） */
      byId: function (id) {
        var list = api.catalogue();
        for (var i = 0; i < list.length; i++) { if (list[i].id === id) { return list[i]; } }
        return null;
      },
      /*
       * 契约模块在 api/index.js 之后才加载完成时调用：
       * 把新模块的方法补挂到已存在的 TRIP.api 上（不重建整棵 api 对象，页面已持有的引用不受影响）。
       */
      registerModule: function (mName) {
        var ok = attachModule(api, mName);
        if (ok && TRIP.bus) { TRIP.bus.emit('api:modules', { module: mName, total: api.catalogue().length }); }
        return ok;
      }
    };

    var mods = TRIP.apiModules || {};
    Object.keys(mods).forEach(function (mName) { attachModule(api, mName); });

    /* 附加：操作枚举文案（界面直接用，避免各页硬编码） */
    api.operations.MEASURE_TEXT = mods.operations ? mods.operations.MEASURE_TEXT : {};
    api.operations.ACTION_TEXT = mods.operations ? mods.operations.ACTION_TEXT : {};

    return api;
  }

  /* 按需注入扩展契约模块（浏览器环境才执行；Node 自检脚本直接按顺序 eval，不需要注入） */
  function autoLoadExtensions(api) {
    var cfg = TRIP.config() || {};
    if (cfg.features && cfg.features.autoLoadApiModules === false) { return; }
    if (typeof TRIP.ensureExtensionModules !== 'function') { return; }

    /* 已加载完成的模块立即补挂；仍在加载的等 onload */
    EXTENSION_MODULES.forEach(function (name) {
      if (TRIP.apiModules && TRIP.apiModules[name]) { api.registerModule(name); }
    });
    TRIP.onExtensionModule(function (name) {
      if (EXTENSION_MODULES.indexOf(name) >= 0) { api.registerModule(name); }
    });
    TRIP.ensureExtensionModules(EXTENSION_MODULES);
  }

  /* ================= 选择 adapter ================= */
  function pickAdapter() {
    var cfg = TRIP.config() || {};
    var name = cfg.dataSource === 'live' ? 'http' : 'mock';
    var adapters = TRIP.apiAdapters || {};
    if (!adapters[name]) {
      /* 理论上不会发生；保底用 mock，避免整页白屏 */
      if (window.console && console.error) {
        console.error('[TRIP.api] 未找到 adapter「' + name + '」，回退到 mock。');
      }
      name = 'mock';
    }
    return adapters[name] || adapters.mock;
  }

  TRIP.api = createApi(pickAdapter());
  TRIP.createApi = createApi;
  autoLoadExtensions(TRIP.api);

  /* 运行期切换数据源（系统页「切换数据源」演示用；刷新后仍以 config.js 为准） */
  function switchSource(source) {
    var name = source === 'live' ? 'http' : 'mock';
    var adapters = TRIP.apiAdapters || {};
    if (!adapters[name]) { return false; }
    var next = createApi(adapters[name]);
    Object.keys(next).forEach(function (k) { TRIP.api[k] = next[k]; });
    TRIP.api.switchSource = switchSource;
    TRIP.bus.emit('api:source', { source: name });
    return true;
  }
  function registerAdapter(name, adapterImpl) {
    if (!name || !adapterImpl || typeof adapterImpl.call !== 'function') { return false; }
    TRIP.apiAdapters = TRIP.apiAdapters || {};
    TRIP.apiAdapters[name] = adapterImpl;
    return true;
  }

  function setModuleSource(moduleName, source) {
    var cfg = TRIP.config() || {};
    cfg.endpoints = cfg.endpoints || {};
    cfg.endpoints.moduleOverrides = cfg.endpoints.moduleOverrides || {};
    if (!source) {
      delete cfg.endpoints.moduleOverrides[moduleName];
    } else {
      cfg.endpoints.moduleOverrides[moduleName] = source;
    }
    var ok = attachModule(TRIP.api, moduleName);
    if (ok && TRIP.bus) {
      TRIP.bus.emit('api:moduleSource', { module: moduleName, source: source || TRIP.api.adapterName });
    }
    return ok;
  }

  function getSchemas() {
    return (TRIP.apiMappers && TRIP.apiMappers.SCHEMAS) ? TRIP.apiMappers.SCHEMAS : {};
  }

  TRIP.api.switchSource = switchSource;
  TRIP.api.registerAdapter = registerAdapter;
  TRIP.api.setModuleSource = setModuleSource;
  TRIP.api.getSchemas = getSchemas;
  TRIP.api.mappers = TRIP.apiMappers || null;

  void F;
})(window.TRIP = window.TRIP || {});
