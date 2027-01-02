(function () {
  'use strict';
  if (location.protocol === 'file' || !window.TRIP || !window.TRIP.ui) { return; }

  var seen = Object.create(null);
  var initialized = false;

  function update(response) {
    if (response.code !== 0) { return; }
    response.data.runs.forEach(function (run) {
      var demo = run.source === 'demo';
      if (run.module !== 'vehicle_press' || (!demo && run.source.indexOf('dxcam:') !== 0)) { return; }
      (run.events || []).forEach(function (event) {
        var key = run.id + '/' + event.id;
        if (seen[key]) { return; }
        seen[key] = true;
        if (!initialized && run.status !== 'running') { return; }
        var prefix = demo ? '录像演示 · ' : (run.channel ? run.channel + ' · ' : '');
        var detail = prefix + '车辆轨迹 ' + event.track;
        var toast = window.TRIP.ui.toast('疑似压实线', 'warn', { detail: detail, duration: 15000 });
        toast.setAttribute('role', 'alert');
      });
    });
    initialized = true;
  }

  function poll() {
    fetch('/api/event-modules/runs', { cache: 'no-store' })
      .then(function (response) { return response.json(); })
      .then(update)
      .catch(function () {})
      .then(function () { window.setTimeout(poll, 1000); });
  }

  poll();
}());
