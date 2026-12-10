/*
 * 一次性排查脚本：screencast 逐帧录制「点击侧栏 → 跳转」，落盘 PNG 供肉眼核对。
 * 用法：node tools/screencast-probe.js [cpu倍数]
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
  const throttle = Number(process.argv[2] || 8);
  const headed = process.argv[3] === 'headed';
  const OUT = path.join(ROOT, 'tools', '.screencast', (headed ? 'headed-' : 'headless-') + Date.now());
  fs.mkdirSync(OUT, { recursive: true });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'trip-cast-'));
  const args = [
    '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check',
    '--window-size=1440,960', '--allow-file-access-from-files', 'about:blank'
  ];
  if (!headed) { args.splice(0, 0, '--headless=new', '--disable-gpu'); }
  const proc = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });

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
  if (throttle > 1) { await send('Emulation.setCPUThrottlingRate', { rate: throttle }); }

  const frames = [];
  let clickAt = null;
  cdp.on((msg) => {
    if (msg.sessionId !== sessionId) { return; }
    if (msg.method === 'Page.screencastFrame') {
      const { data, metadata, sessionId: castId } = msg.params;
      const t = Math.round(metadata.timestamp * 1000);
      const rel = clickAt === null ? null : t - clickAt;
      const file = String(frames.length).padStart(3, '0') + (rel === null ? '_pre' : '_' + rel + 'ms') + '.png';
      fs.writeFileSync(path.join(OUT, file), Buffer.from(data, 'base64'));
      frames.push({ file, t, rel });
      send('Page.screencastFrameAck', { sessionId: castId }).catch(() => {});
    }
  });

  const evalOn = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: '(function(){ ' + expr + ' })()', returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) { throw new Error(JSON.stringify(r.exceptionDetails)); }
    return r.result.value;
  };

  await send('Page.navigate', { url: url('index.html') });
  await sleep(1800);
  await send('Page.startScreencast', { format: 'png', quality: 85, everyNthFrame: 1 });
  await sleep(400);

  clickAt = Date.now();
  await evalOn(`document.querySelector('[data-nav-key="capture"]').click(); return true;`);
  await sleep(2500);
  await send('Page.stopScreencast');

  console.log('帧数:', frames.length, '→', OUT);
  for (const f of frames) { console.log(String(f.rel).padStart(6), f.file); }

  try { await cdp.send('Browser.close'); } catch (e) { /* 忽略 */ }
  proc.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
}

main().catch((e) => { console.error('录制失败:', e.message); process.exit(1); });
