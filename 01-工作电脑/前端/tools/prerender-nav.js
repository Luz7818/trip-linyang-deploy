/*
 * 一次性生成脚本：把运行时渲染的导航（renderNav 产出的同构 innerHTML）
 * 静态回填到 7 个页面的 <nav id="app-nav"> 里，让换页首帧就有菜单，
 * 消除「侧栏空白 → 菜单突然出现」的闪烁。运行时 boot 仍会用同构内容重绘，
 * 视觉无变化。导航结构改动后需重新执行本脚本。
 *
 * 用法：node tools/prerender-nav.js
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const PAGES = ['index', 'capture', 'events', 'cameras', 'agent', 'plans', 'system'];

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) { reject(new Error(msg.error.message)); } else { resolve(msg.result); }
      }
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
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'trip-prerender-'));
  const proc = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--window-size=1440,1080', '--allow-file-access-from-files', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome 启动超时')), 30000);
    proc.stderr.on('data', (d) => {
      buf += d.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('ws 失败'))); });
  const cdp = new Cdp(ws);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p) => cdp.send(m, p, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');

  const evalOn = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: '(function(){ ' + expr + ' })()', returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) { throw new Error(JSON.stringify(r.exceptionDetails)); }
    return r.result.value;
  };

  for (const page of PAGES) {
    const file = path.join(WEB, page + '.html');
    const url = 'file:///' + file.replace(/\\/g, '/');
    await send('Page.navigate', { url });
    let inner = null;
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      try {
        const n = await evalOn('return document.querySelectorAll("#app-nav .nav-item").length;');
        if (n === 11) {
          inner = await evalOn('return document.getElementById("app-nav").innerHTML;');
          break;
        }
      } catch (e) { /* 页面尚未就绪 */ }
    }
    if (!inner) { throw new Error(page + '.html 导航未渲染完成'); }

    /*
     * 抽取发生在运行时已轮询出数据、且视口默认收起态的页面上，
     * 必须还原成「运行时初始态」，否则首帧会带假数字与错位的触发器文案：
     *   - 事件徽标：清空数字并回到 hidden（真实计数由 boot 后的轮询填充）
     *   - 触发器：回到 sidebarToggleHtml 的初始文案（syncSidebarUi 会在 boot 后修正）
     */
    inner = inner
      .replace(/<span class="nav-item__count" data-nav-count="events">\d+<\/span>/,
        '<span class="nav-item__count" data-nav-count="events" hidden></span>')
      .replace(/aria-label="事件中心，\d+\s*项待处置"/, 'aria-label="事件中心"')
      .replace(/aria-expanded="(?:true|false)"/, 'aria-expanded="true"')
      .replace(/aria-label="(?:展开|收起)导航"/, 'aria-label="收起导航"')
      .replace(/title="(?:展开|收起)导航"/, 'title="收起导航"')
      .replace(/<span class="app-sidebar__toggle-text">(?:展开|收起)导航<\/span>/,
        '<span class="app-sidebar__toggle-text">收起导航</span>');

    const html = fs.readFileSync(file, 'utf8');
    const re = /(<nav class="app-sidebar" id="app-nav" aria-label="主导航">)([\s\S]*?)(<\/nav>)/;
    const m = re.exec(html);
    if (!m) { throw new Error(page + '.html 找不到 #app-nav 空占位'); }
    const block = m[1] + '\n        <!-- 静态预渲染导航（tools/prerender-nav.js 生成）：首帧即有菜单，避免换页时侧栏空白闪烁。 -->\n        ' +
      inner.trim() + '\n      ' + m[3];
    const next = html.replace(re, block);
    if (next !== html) { fs.writeFileSync(file, next, 'utf8'); }
    console.log('✔ ' + page + '.html 已回填静态导航（' + inner.length + ' 字符）');
  }

  try { await cdp.send('Browser.close'); } catch (e) { /* 忽略 */ }
  proc.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
}

main().catch((e) => { console.error('生成失败:', e.message); process.exit(1); });
