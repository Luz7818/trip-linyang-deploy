(function () {
  'use strict';
  var base = '/api/event-modules';
  var grid = document.getElementById('video-module-grid');
  var history = document.getElementById('video-run-history');
  var result = document.getElementById('video-run-result');
  var message = document.getElementById('video-module-message');
  var labels = { running: '运行中', done: '已完成', failed: '失败' };
  var choices = [];
  var current = '';
  var currentRender = '';
  var starting = false;
  var poll = null;

  function node(tag, text, className) {
    var el = document.createElement(tag);
    if (text !== undefined) { el.textContent = text; }
    if (className) { el.className = className; }
    return el;
  }

  function call(path, body) {
    var opts = { cache: 'no-store' };
    if (body) {
      opts.method = 'POST';
      opts.headers = { 'Content-Type': 'application/json' };
      body.requestId = 'video-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      opts.body = JSON.stringify(body);
    }
    return fetch(base + path, opts).then(function (response) { return response.json(); }).then(function (response) {
      if (response.code !== 0) {
        throw new Error(response.detail || response.message || '请求失败');
      }
      return response.data;
    });
  }

  function showModules(modules) {
    modules.forEach(function (item) {
      var tile = node('article', undefined, 'event-module-tile');
      var title = node('h2', item.label);
      var engine = node('div', item.engine, 'event-module-engine');
      var controls = node('div', undefined, 'event-module-actions');
      var picker = node('select');
      picker.setAttribute('aria-label', item.label + '视频源');
      item.sources.forEach(function (source) {
        var option = node('option', source.label);
        option.value = source.id;
        picker.appendChild(option);
      });
      var button = node('button', '开始识别', 'btn btn--primary');
      button.type = 'button';
      button.disabled = !item.ready;
      button.dataset.eventModule = item.id;
      choices.push({ button: button, ready: item.ready });
      button.addEventListener('click', function () {
        if (starting) { return; }
        starting = true;
        setBusy(true);
        message.textContent = '正在启动' + item.label + '…';
        call('/runs', { module: item.id, source: picker.value }).then(function (run) {
          current = run.id;
          showRun(run);
          message.textContent = '';
          return refresh();
        }).catch(function (err) {
          message.textContent = err.message;
          return refresh(false);
        }).then(function () { starting = false; });
      });
      controls.appendChild(picker);
      controls.appendChild(button);
      tile.appendChild(title);
      tile.appendChild(engine);
      tile.appendChild(controls);
      if (!item.ready) { tile.appendChild(node('p', '先运行 ' + item.setup, 'event-module-engine')); }
      grid.appendChild(tile);
    });
  }

  function setBusy(busy) {
    choices.forEach(function (choice) { choice.button.disabled = busy || !choice.ready; });
  }

  function evidence(job, id, text) {
    var link = node('a', text);
    link.href = base + '/runs/' + encodeURIComponent(job) + '/media/' + encodeURIComponent(id);
    link.target = '_blank';
    link.rel = 'noopener';
    return link;
  }

  function showRun(run) {
    var nextRender = JSON.stringify(run);
    if (currentRender === nextRender) { return; }
    currentRender = nextRender;
    result.textContent = '';
    result.appendChild(node('h2', run.label + ' · ' + labels[run.status]));
    result.appendChild(node('p', run.source_label + ' · ' + run.started_at));
    result.appendChild(node('p', run.message));
    if (run.status === 'failed') {
      result.appendChild(node('p', '日志目录标识 ' + run.id));
    }
    var events = run.events || [];
    var live = run.module === 'vehicle_press' && (run.source === 'demo' || run.source.indexOf('dxcam:') === 0);
    if (run.status !== 'done' && !live) { return; }
    if (live && run.status === 'failed' && !events.length) { return; }
    if (live && run.status === 'running' && !events.length) {
      result.appendChild(node('p', '等待实时压线告警…'));
      return;
    }
    result.appendChild(node('p', events.length ? '共发现 ' + events.length + ' 项疑似事件' : '本轮没有发现疑似事件'));
    if (run.module === 'reverse_vehicle' && run.metrics.forward) {
      result.appendChild(node('p', '正向对照处理 ' + run.metrics.forward + ' 帧。'));
    }
    var list = node('ul', undefined, 'event-result-list');
    events.forEach(function (event) {
      var at = event.seconds === null || event.seconds === undefined ?
        '处理帧 ' + event.frame : event.seconds.toFixed(2) + ' 秒';
      var row = node('li');
      row.appendChild(node('strong', run.label));
      row.appendChild(node('span', at + (event.zone ? ' · ' + event.zone : '')));
      if (event.image) { row.appendChild(evidence(run.id, event.id + '-image', '查看截图')); }
      if (event.video) { row.appendChild(evidence(run.id, event.id + '-video', '查看片段')); }
      list.appendChild(row);
    });
    result.appendChild(list);
    var video = run.video ? 'video' : (events.length && events[0].video ? events[0].id + '-video' : '');
    if (video) {
      var player = node('video', undefined, 'event-proof');
      player.controls = true;
      player.preload = 'metadata';
      player.src = evidence(run.id, video, '').href;
      result.appendChild(player);
    }
  }

  function refresh(clearMessage) {
    return call('/runs').then(function (data) {
      var runs = data.runs;
      var isRunning = runs.some(function (run) { return run.status === 'running'; });
      setBusy(isRunning);
      if (clearMessage !== false) { message.textContent = ''; }
      if (!current && runs.length) { current = runs[0].id; }
      history.textContent = '';
      runs.forEach(function (run) {
        var button = node('button', run.label + ' · ' + labels[run.status], 'btn btn--sm btn--ghost');
        button.type = 'button';
        button.setAttribute('aria-pressed', run.id === current ? 'true' : 'false');
        history.appendChild(button);
        button.addEventListener('click', function () {
          current = run.id;
          Array.prototype.forEach.call(history.querySelectorAll('button'), function (item) {
            item.setAttribute('aria-pressed', item === button ? 'true' : 'false');
          });
          showRun(run);
        });
        if (run.id === current) { showRun(run); }
      });
      if (!runs.length) { result.textContent = '选择一个模块开始识别。'; }
      if (isRunning && poll === null) { poll = window.setInterval(refresh, 2500); }
      if (!isRunning && poll !== null) { window.clearInterval(poll); poll = null; }
    }).catch(function (err) {
      message.textContent = err.message;
      setBusy(false);
    });
  }

  if (window.TRIP && window.TRIP.page) { window.TRIP.page.boot({ nav: 'event-modules' }); }
  if (location.protocol === 'file:') {
    message.textContent = '请用「启动-控制面」打开前端，再进入视频事件检测。';
    return;
  }
  call('').then(function (data) {
    showModules(data.modules);
    return refresh();
  }).catch(function () {
    message.textContent = '视频检测接口未连接。请用「启动-控制面」启动前端。';
  });
}());
