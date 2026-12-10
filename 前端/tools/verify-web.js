/*
 * 零依赖浏览器验证（Node 24 内置 WebSocket + 本机 Chrome DevTools Protocol）。
 *
 *   node tools/verify-web.js            # 跑全部检查
 *   node tools/verify-web.js events     # 只跑某一页
 *
 * 用途：确认「双击 web/index.html 就能跑」——即 file:// 协议下六个页面都能渲染、
 *       没有 JS 异常、核心业务流能走通、错误态能正确呈现。
 * 不引入任何第三方依赖；Chrome 用完即关。
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const SHOTS = path.join(ROOT, 'tools', '.shots');

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch (e) { /* 继续找 */ }
  }
  throw new Error('找不到 Chrome，请用环境变量 CHROME_PATH 指定可执行文件路径。');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ================= 极简 CDP 客户端 ================= */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) { reject(new Error(msg.error.message + ' ' + (msg.error.data || ''))); }
        else { resolve(msg.result); }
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

async function launch() {
  const chrome = findChrome();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'trip-verify-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1440,960',
    '--allow-file-access-from-files',
    'about:blank'
  ];
  const proc = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome 启动超时\n' + buf)), 30000);
    proc.stderr.on('data', (d) => {
      buf += d.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error('Chrome 提前退出 code=' + code + '\n' + buf)); });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')));
  });

  const cdp = new Cdp(ws);
  return {
    cdp,
    async close() {
      try { await cdp.send('Browser.close'); } catch (e) { /* 忽略 */ }
      try { ws.close(); } catch (e) { /* 忽略 */ }
      proc.kill();
      await sleep(200);
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
    }
  };
}

/* ================= 页面会话 ================= */
class Page {
  constructor(cdp, sessionId) {
    this.cdp = cdp;
    this.sessionId = sessionId;
    this.errors = [];
  }

  static async create(cdp) {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(cdp, sessionId);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Log.enable');
    await page.send('Network.enable');
    cdp.on((msg) => {
      if (msg.sessionId !== sessionId) { return; }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        page.errors.push('EXCEPTION ' + (d.exception && d.exception.description ? d.exception.description : d.text));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        page.errors.push('console.error ' + msg.params.args.map((a) => a.value || a.description || '').join(' '));
      } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        const e = msg.params.entry;
        page.errors.push('LOG ' + e.text + (e.url ? ' @ ' + e.url : ''));
      }
    });
    return page;
  }

  send(method, params) { return this.cdp.send(method, params, this.sessionId); }

  async goto(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor('document.readyState === "complete"');
  }

  async eval(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: '(function(){ ' + expr + ' })()',
      returnByValue: true,
      awaitPromise: true
    });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error('eval 失败：' + (d.exception && d.exception.description ? d.exception.description : d.text));
    }
    return res.result.value;
  }

  async waitFor(expr, timeoutMs) {
    const limit = timeoutMs || 15000;
    const start = Date.now();
    for (;;) {
      let ok = false;
      try { ok = await this.eval('return !!(' + expr + ');'); } catch (e) { ok = false; }
      if (ok) { return true; }
      if (Date.now() - start > limit) {
        throw new Error('等待超时（' + limit + 'ms）：' + expr);
      }
      await sleep(120);
    }
  }

  async text(sel) {
    return this.eval('var n=document.querySelector(' + JSON.stringify(sel) + ');return n?n.textContent.replace(/\\s+/g," ").trim():null;');
  }

  async count(sel) {
    return this.eval('return document.querySelectorAll(' + JSON.stringify(sel) + ').length;');
  }

  async click(sel) {
    const ok = await this.eval(
      'var n=document.querySelector(' + JSON.stringify(sel) + ');if(!n){return false;}n.click();return true;');
    if (!ok) { throw new Error('点不到元素：' + sel); }
  }

  async setViewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: width, height: height, deviceScaleFactor: 1, mobile: false
    });
  }

  async screenshot(name) {
    try { fs.mkdirSync(SHOTS, { recursive: true }); } catch (e) { /* 忽略 */ }
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(SHOTS, name + '.png');
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }
}

/* ================= 检查框架 ================= */
const results = [];
let currentGroup = '';

function group(name) { currentGroup = name; }

function check(name, ok, detail) {
  results.push({ group: currentGroup, name, ok: !!ok, detail: detail || '' });
  const mark = ok ? '  ✔' : '  ✘';
  console.log(mark + ' ' + name + (detail ? '  —— ' + detail : ''));
}

function fileUrl(page, query) {
  return 'file:///' + path.join(WEB, page).replace(/\\/g, '/') + (query || '');
}

module.exports = { launch, Page, check, group, results, fileUrl, sleep, SHOTS, WEB };

if (require.main === module) {
  require('./verify-web.scenarios.js')(module.exports).then(() => {
    const failed = results.filter((r) => !r.ok);
    console.log('\n通过 ' + (results.length - failed.length) + ' 项，失败 ' + failed.length + ' 项');
    process.exit(failed.length ? 1 : 0);
  }).catch((e) => {
    console.error('\n验证中断：', e);
    process.exit(2);
  });
}
