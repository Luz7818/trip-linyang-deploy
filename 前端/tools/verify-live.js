/*
 * 真实数据源通路验证（可选）：起一个 Python 静态服务，再让页面以 ?source=live 访问它。
 *
 *   node tools/verify-live.js            # 默认端口 8799
 *   node tools/verify-live.js 8790
 *
 * 验证目标只有三个：
 *   1. server/api_server.py 能把 web/ 正常发布出来；
 *   2. dataSource='live' 时走 httpAdapter，/api/* 未实现 → 页面呈现 9003「数据源未就绪」；
 *   3. 带中文操作人的 POST 不会因为 HTTP 头编码问题变成 NETWORK_ERROR。
 *
 * 不依赖第三方库；Chrome 用完即关，Python 服务用完即停。
 */
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const H = require('./verify-web.js');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.argv[2] || 8799);
const BASE = `http://127.0.0.1:${PORT}`;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '',
                                    body: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
}

function pythonCmd() {
  const cands = [process.env.PYTHON, 'python', 'py'];
  for (const c of cands) { if (c) { return c; } }
  return 'python';
}

async function waitServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await get(`${BASE}/health`);
      if (r.status === 200) { return JSON.parse(r.body); }
    } catch (e) { /* 还没起来 */ }
    await sleep(200);
  }
  throw new Error('静态服务在 10 秒内没有起来：' + BASE);
}

(async () => {
  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok: !!ok, detail: detail || '' });
    console.log((ok ? '  ✔ ' : '  ✘ ') + name + (detail ? '  —— ' + detail : ''));
  };

  const srv = spawn(pythonCmd(), [path.join(ROOT, 'server', 'api_server.py'), '--port', String(PORT)],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let srvLog = '';
  srv.stdout.on('data', (d) => { srvLog += d.toString(); });
  srv.stderr.on('data', (d) => { srvLog += d.toString(); });

  let browser = null;
  try {
    console.log('\n== 静态服务 ==');
    const health = await waitServer();
    check('/health 返回 ok', health.ok === true, JSON.stringify(health));
    check('/health 声明接口未就绪', health.apiReady === false);

    const idx = await get(`${BASE}/index.html`);
    check('index.html 200 且带 charset', idx.status === 200 && /charset=utf-8/.test(idx.type),
      idx.status + ' ' + idx.type);
    const cfg = await get(`${BASE}/js/config.js`);
    check('js/config.js 200', cfg.status === 200);
    const api = await get(`${BASE}/api/system/status`);
    let env = null;
    try { env = JSON.parse(api.body); } catch (e) { /* 下面会判失败 */ }
    check('/api/* 返回 9003 统一响应包', api.status === 503 && env && env.code === 9003,
      api.status + ' ' + String(api.body).slice(0, 120));

    console.log('\n== live 通路（浏览器） ==');
    browser = await H.launch();
    const p = await H.Page.create(browser.cdp);
    /*
     * 页面必须显式带上 baseUrl，否则它会按 config.js 里写死的 8788 发请求，
     * 与本次随机起的端口对不上，测出来的就成了「服务没启动」而不是 9003。
     */
    await p.goto(`${BASE}/index.html?source=live&baseUrl=${encodeURIComponent(BASE)}`);
    try { await p.send('Page.bringToFront'); } catch (e) { /* 忽略 */ }

    await p.waitFor('document.querySelector(".global-banner")', 30000);
    const banner = await p.text('.global-banner');
    check('live 模式呈现 9003「数据源未就绪」', /数据源未就绪/.test(banner), banner.slice(0, 140));
    check('顶栏数据源徽标为「真实后端」', /真实后端/.test(await p.text('#topbar-source')),
      await p.text('#topbar-source'));

    /* 中文操作人 + POST：曾经因为 HTTP 头非 ISO-8859-1 直接变成 NETWORK_ERROR */
    const post = await p.eval(
      'return TRIP.api.operations.ack("EVT-001", {operator:"张警官", remark:"验证"}).then(function(r){' +
      'return {ok:r.ok, code:r.code, message:r.message};});');
    check('带中文操作人的 POST 不退化为 NETWORK_ERROR', post.code !== 'NETWORK_ERROR',
      JSON.stringify(post));
    check('带中文操作人的 POST 拿到 9003', post.code === 9003, JSON.stringify(post));

    /* 页面已带 <link rel="icon" href="data:,">，不应再出现 favicon.ico 404（验收 P3-12） */
    const errs = p.errors.filter((e) => !/Service Unavailable/.test(e));
    check('无 JS 报错（忽略预期内的 503）', errs.length === 0, errs.join(' | '));
  } catch (e) {
    check('验证过程未中断', false, String(e && e.message ? e.message : e) + '\n' + srvLog.slice(-400));
  } finally {
    if (browser) { await browser.close(); }
    srv.kill();
    await sleep(200);
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n通过 ' + (results.length - failed.length) + ' 项，失败 ' + failed.length + ' 项');
  process.exit(failed.length ? 1 : 0);
})();
