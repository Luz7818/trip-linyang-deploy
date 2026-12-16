/* Open the workstation's existing capture tool from the local control plane. */
(function (TRIP) {
  'use strict';

  TRIP.dom.ready(function () {
    var button = document.getElementById('capture-launch');
    var status = document.getElementById('capture-launch-status');
    TRIP.page.boot({ nav: 'capture' });

    if (!window.TRIP_OFFLINE_LIVE || TRIP.config().dataSource !== 'live') {
      status.textContent = '请在工作电脑上用「启动-前端控制面.bat」打开此页面。';
      return;
    }

    button.disabled = false;
    button.addEventListener('click', function () {
      button.disabled = true;
      status.textContent = '正在打开工作电脑的截图工具…';
      var startedAt = Date.now();
      var requestId = 'capture-launch-' + startedAt + '-' + Math.random().toString(36).slice(2);
      var controller = new AbortController();
      var timeout = setTimeout(function () { controller.abort(); }, 8000);
      fetch('/api/runtime/screenshot/launch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ requestId: requestId })
      }).then(function (response) {
        return response.json();
      }).then(function (payload) {
        status.textContent = payload.code === 0
          ? (payload.data.restored ? '已切回现有截图工具。' : '已启动截图 BAT。请查看截图工具窗口或右下角托盘。')
          : payload.detail || payload.message || '截图工具启动失败。';
      }).catch(function (error) {
        status.textContent = error.name === 'AbortError'
          ? '等待控制面响应超时。请先查看 Windows 托盘，再决定是否重试。'
          : '无法联系本机控制面，请检查前端服务窗口。';
      }).finally(function () {
        clearTimeout(timeout);
        // Keep a double-click from opening two desktop windows.
        setTimeout(function () { button.disabled = false; }, Math.max(0, 900 - (Date.now() - startedAt)));
      });
    });
  });
})(window.TRIP);
