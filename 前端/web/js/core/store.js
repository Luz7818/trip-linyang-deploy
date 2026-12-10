/*
 * 页面状态 + 轮询管理 + 请求取消。
 *
 * 轮询策略（设计文档 C.1.5）：
 *   - document.hidden 时暂停
 *   - 连续失败 3 次后停止轮询并提示「已停止自动刷新」，提供手动刷新按钮
 *   - 切换页面 / 关闭抽屉时 abort() 未完成请求
 */
(function (TRIP) {
  'use strict';

  function Store(initial) {
    this.state = initial || {};
    this.listeners = [];
    this.tokens = [];
    this.timers = [];
    this.pollers = [];
  }

  Store.prototype.get = function (key) {
    return key === undefined ? this.state : this.state[key];
  };

  Store.prototype.set = function (patch, reason) {
    var changed = false;
    for (var k in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, k) && this.state[k] !== patch[k]) {
        this.state[k] = patch[k];
        changed = true;
      }
    }
    if (changed) { this.emit(reason || 'set'); }
    return changed;
  };

  Store.prototype.on = function (fn) {
    this.listeners.push(fn);
    return this;
  };

  Store.prototype.emit = function (reason) {
    for (var i = 0; i < this.listeners.length; i++) {
      try { this.listeners[i](this.state, reason); } catch (e) {
        if (window.console && console.error) { console.error('[TRIP.store]', e); }
      }
    }
  };

  /* 每次调用返回一个新的取消令牌，并登记到本页，页面卸载/切换时统一 abort */
  Store.prototype.token = function (label) {
    var t = TRIP.http.token();
    t.label = label || '';
    this.tokens.push(t);
    return t;
  };

  Store.prototype.abortAll = function (reason) {
    for (var i = 0; i < this.tokens.length; i++) {
      try { this.tokens[i].abort(reason || 'page-change'); } catch (e) { /* 忽略 */ }
    }
    this.tokens = [];
  };

  Store.prototype.timer = function (fn, ms) {
    var id = setInterval(fn, ms);
    this.timers.push(id);
    return id;
  };

  Store.prototype.clearTimers = function () {
    for (var i = 0; i < this.timers.length; i++) { clearInterval(this.timers[i]); }
    this.timers = [];
  };

  Store.prototype.destroy = function () {
    this.clearTimers();
    this.abortAll('destroy');
    this.pollers = [];
    this.listeners = [];
  };

  /* ---------------- 轮询器 ---------------- */
  /*
   * poller = TRIP.store.poller(store, {
   *   name: 'events',
   *   intervalMs: 10000,
   *   task: function(){ return promise; },     // 返回 Promise<Envelope>
   *   onResult: function(res){ ... },
   *   onStop: function(info){ ... }            // 连续失败停止时回调
   * })
   * poller.start() / poller.stop() / poller.poke()（立即执行一次）
   */
  function Poller(store, opts) {
    this.store = store;
    this.opts = opts;
    this.name = opts.name || 'poll';
    this.intervalMs = opts.intervalMs || 10000;
    this.failures = 0;
    this.maxFailures = opts.maxFailures || 3;
    this.running = false;
    this.stopped = false;
    this.busy = false;
    this.timerId = null;
    this.lastSuccessAt = null;
    this.lastError = null;
    this._onVisibility = this._onVisibility.bind(this);
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  Poller.prototype._onVisibility = function () {
    if (document.hidden) { this._clearTimer(); }
    else if (this.running && !this.stopped) { this._arm(); this.poke(); }
  };

  Poller.prototype._clearTimer = function () {
    if (this.timerId) { clearInterval(this.timerId); this.timerId = null; }
  };

  Poller.prototype._arm = function () {
    var self = this;
    this._clearTimer();
    if (document.hidden || this.stopped) { return; }
    this.timerId = setInterval(function () { self.poke(); }, this.intervalMs);
  };

  Poller.prototype.start = function (immediate) {
    this.running = true;
    this.stopped = false;
    this.failures = 0;
    if (immediate !== false) { this.poke(); }
    this._arm();
    return this;
  };

  Poller.prototype.stop = function () {
    this.running = false;
    this._clearTimer();
    return this;
  };

  Poller.prototype.destroy = function () {
    this.stop();
    document.removeEventListener('visibilitychange', this._onVisibility);
  };

  Poller.prototype.poke = function () {
    var self = this;
    if (this.busy || this.stopped) { return Promise.resolve(null); }
    if (document.hidden) { return Promise.resolve(null); }
    this.busy = true;
    var token = this.store.token('poll:' + this.name);
    var p;
    try { p = this.opts.task(token); }
    catch (e) { p = Promise.resolve(TRIP.errors.make({ code: 'NETWORK_ERROR', message: String(e && e.message || e) })); }

    return Promise.resolve(p).then(function (res) {
      self.busy = false;
      if (token.aborted) { return res; }
      if (res && res.ok) {
        self.failures = 0;
        self.lastError = null;
        self.lastSuccessAt = TRIP.format.now();
        if (self.opts.onResult) { self.opts.onResult(res); }
      } else {
        self.failures += 1;
        self.lastError = res;
        if (self.opts.onResult) { self.opts.onResult(res); }
        if (self.failures >= self.maxFailures && !self.stopped) {
          self.stopped = true;
          self._clearTimer();
          if (self.opts.onStop) { self.opts.onStop({ name: self.name, failures: self.failures, lastError: res }); }
        }
      }
      return res;
    }, function (err) {
      /*
       * ★ task() 返回的 Promise 若 reject（页面回调抛错、适配器异常），
       *   必须复位 busy，否则轮询会永久卡死。这里归一成错误结果再走同一套失败计数。
       */
      self.busy = false;
      var res = TRIP.errors.make({
        code: (err && err.code) || 'NETWORK_ERROR',
        message: String((err && err.message) || err || '轮询任务异常')
      });
      self.failures += 1;
      self.lastError = res;
      if (self.opts.onResult) { self.opts.onResult(res); }
      if (self.failures >= self.maxFailures && !self.stopped) {
        self.stopped = true;
        self._clearTimer();
        if (self.opts.onStop) { self.opts.onStop({ name: self.name, failures: self.failures, lastError: res }); }
      }
      return res;
    });
  };

  function poller(store, opts) {
    var p = new Poller(store, opts);
    store.pollers.push(p);
    return p;
  }

  TRIP.store = TRIP.register('store', {
    create: function (initial) { return new Store(initial); },
    poller: poller,
    Poller: Poller
  });
})(window.TRIP = window.TRIP || {});
