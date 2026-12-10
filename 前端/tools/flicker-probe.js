/*
 * 一次性排查脚本：帧级记录「点击侧栏 → 跳转 → 新页首帧 → 入场动画」全过程。
 * 零依赖：Node 24 内置 WebSocket + 本机 Chrome CDP。
 * 用法：node tools/flicker-probe.js
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (p) => 'file:///' + path.join(ROOT, 'web', p).replace(/\\/g, '/');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) { reject(new Error(msg.error.message)); } else { resolve(msg.result); }
        return;
      }
      for (const fn of this.listeners) { fn(msg); }
    });
  }
  send(method, params, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params: params || {} };
    if (sessionId) { payload.sessionId = sessionId; }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
  on(fn) { this.listeners.push(fn); }
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'trip-probe-'));
  const proc = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--window-size=1440,960', '--allow-file-access-from-files', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome 启动超时')), 30000);
    proc.stderr.on('data', (d) => {
      buf += d.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', (c) => reject(new Error('Chrome 退出 ' + c)));
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('ws 失败'))); });
  const cdp = new Cdp(ws);

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p) => cdp.send(m, p, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');

  /* 每个文档注入帧采样器：rAF 每帧记录关键状态 */
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      (function () {
        window.__trace = [];
        function tick(now) {
          var m = document.getElementById('main');
          var head = document.querySelector('.page__head');
          var nav = document.getElementById('app-nav');
          var leaving = document.body ? document.body.classList.contains('is-page-leaving') : null;
          window.__trace.push({
            t: Math.round(now),
            head: head ? Number(getComputedStyle(head).opacity) : null,
            fx: m ? m.classList.contains('fx-in') : null,
            boot: document.documentElement.classList.contains('is-booting'),
            navKids: nav ? nav.children.length : null,
            leaving: leaving,
            rs: document.readyState
          });
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      })();`
  });

  /* CPU 降速模拟部署机（视频网电脑）；参数 1 为不降速 */
  const throttle = Number(process.argv[2] || 1);
  if (throttle > 1) { await send('Emulation.setCPUThrottlingRate', { rate: throttle }); }
  console.log('CPU 降速倍率:', throttle);

  /* 第三个参数传 reduce 时模拟 prefers-reduced-motion: reduce（内容不得被预隐藏） */
  const motion = process.argv[3] || '';
  if (motion === 'reduce') {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    console.log('动效偏好: reduce');
  }

  const evalOn = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: '(function(){ ' + expr + ' })()', returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) { throw new Error(JSON.stringify(r.exceptionDetails)); }
    return r.result.value;
  };

  /* 先打开总览，等完全就绪 */
  await send('Page.navigate', { url: url('index.html') });
  await sleep(1500);

  const pre = await evalOn(`
    var items = document.querySelectorAll('#app-nav .nav-item');
    return {
      navItems: items.length,
      fxDone: document.getElementById('main').getAttribute('data-fx-done'),
      headOpacity: Number(getComputedStyle(document.querySelector('.page__head')).opacity)
    };`);

  /* 点击侧栏「截图」，走真实的 bindPageTransitions 流程 */
  await evalOn(`document.querySelector('[data-nav-key="capture"]').click(); return true;`);
  await sleep(2200);

  const trace = await evalOn(`
    var paints = performance.getEntriesByType('paint').map(function (p) { return { name: p.name, t: Math.round(p.startTime) }; });
    return { trace: window.__trace, paints: paints, href: location.pathname.split('/').pop() };`);

  console.log('旧页点击前状态:', JSON.stringify(pre));
  console.log('跳转后页面:', trace.href, '| paint:', JSON.stringify(trace.paints));
  console.log('---- 新文档逐帧时间线（t=ms, head=页头透明度, fx=fx-in已挂, nav=侧栏节点数, leaving=离场中）----');
  const rows = trace.trace;
  /* 压缩连续相同状态，只打印状态变化帧 */
  let last = '';
  let shown = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const sig = [r.fx, r.boot, r.navKids, r.leaving, r.rs, r.head === null ? 'nil' : (r.head === 1 ? '1' : r.head.toFixed(2))].join('|');
    if (sig !== last) {
      console.log('t=' + String(r.t).padStart(5), 'head=' + String(r.head).padEnd(6), 'fx=' + String(r.fx).padEnd(5), 'boot=' + String(r.boot).padEnd(5), 'nav=' + String(r.navKids).padEnd(4), 'leaving=' + String(r.leaving).padEnd(5), r.rs);
      last = sig; shown++;
    }
    if (shown > 80) { console.log('...（截断）'); break; }
  }
  console.log('总帧数:', rows.length);

  try { await cdp.send('Browser.close'); } catch (e) { /* 忽略 */ }
  proc.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
}

main().catch((e) => { console.error('探针失败:', e.message); process.exit(1); });
