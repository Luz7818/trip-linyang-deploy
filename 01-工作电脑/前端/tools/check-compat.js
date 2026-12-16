#!/usr/bin/env node
/*
 * 兼容性静态自检（规格 9.1 十一条硬约束 / 9.3）。
 *
 *   node tools/check-compat.js
 *
 * 零依赖：只做静态扫描，不启动浏览器、不访问网络。
 *   1. Chromium 80 基线：禁用 ?. ?? ||= ES Module async/await Array.flat Object.fromEntries
 *   2. CSS：禁用 inset / flex gap / aspect-ratio / :focus-visible / <dialog>
 *   3. 零外链：除 127.0.0.1:8788 外不得出现 http(s)://
 *   4. 界面文案不得出现两套设备的名称、IP、会话或远端路径
 *   5. 新增 .bat 必须是 CRLF + GBK
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail || '' });
  console.log((ok ? '  ✔ ' : '  ✘ ') + name + (detail ? '  —— ' + detail : ''));
}

function walk(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { walk(full, out); return; }
    out.push(full);
  });
  return out;
}

const files = walk(WEB, []);
const jsFiles = files.filter((f) => f.endsWith('.js'));
const cssFiles = files.filter((f) => f.endsWith('.css'));
const htmlFiles = files.filter((f) => f.endsWith('.html'));

/* 注释里的「禁用语法清单」本身不是违规，扫描前先剥掉注释 */
function stripComments(text, isCss) {
  let out = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (!isCss) { out = out.replace(/^\s*\/\/.*$/gm, ' ').replace(/([^:])\/\/.*$/gm, '$1 '); }
  return out;
}

/* ---------- 1. JS 语法基线 ---------- */
const JS_BANNED = [
  { re: /\?\.[A-Za-z_$[(]/, label: '可选链 ?.' },
  { re: /\?\?[^=]/, label: '空值合并 ??' },
  { re: /\|\|=|&&=/, label: '逻辑赋值 ||=' },
  { re: /^\s*import\s+.+from\s/m, label: 'ES Module import' },
  { re: /^\s*export\s+(default|const|function|class)/m, label: 'ES Module export' },
  { re: /\basync\s+function\b|\bawait\s+[A-Za-z_$]/, label: 'async/await' },
  { re: /\.flat\(/, label: 'Array.prototype.flat' },
  { re: /Object\.fromEntries/, label: 'Object.fromEntries' },
  { re: /=>/, label: '箭头函数' }
];
const jsHits = [];
jsFiles.forEach((f) => {
  const text = stripComments(fs.readFileSync(f, 'utf8'), false);
  JS_BANNED.forEach((b) => {
    if (b.re.test(text)) { jsHits.push(path.relative(ROOT, f) + ' → ' + b.label); }
  });
});
check('JS 未使用 Chromium 80 禁用语法', jsHits.length === 0, jsHits.slice(0, 6).join('；'));

/* ---------- 2. CSS 基线 ---------- */
const CSS_BANNED = [
  { re: /(^|[\s{;])inset\s*:/m, label: 'inset' },
  { re: /(^|[\s{;])gap\s*:/m, label: 'flex gap' },
  { re: /aspect-ratio\s*:/, label: 'aspect-ratio' },
  { re: /:focus-visible/, label: ':focus-visible' }
];
const cssHits = [];
cssFiles.forEach((f) => {
  const text = stripComments(fs.readFileSync(f, 'utf8'), true);
  CSS_BANNED.forEach((b) => {
    if (b.re.test(text)) { cssHits.push(path.relative(ROOT, f) + ' → ' + b.label); }
  });
});
check('CSS 未使用禁用特性（inset / gap / aspect-ratio / :focus-visible）', cssHits.length === 0, cssHits.join('；'));

/* ---------- 3. 零外链 ---------- */
/* 允许：本机 8788、SVG/XML 命名空间（data: URI 内，不是网络请求）、控制面本机地址模板 */
const EXTERNAL = /https?:\/\/(?!127\.0\.0\.1:8788|127\.0\.0\.1:\{port\}|localhost:\{port\}|www\.w3\.org\/|\{args\.host\})/;
const linkHits = [];
files.concat([path.join(ROOT, 'server', 'api_server.py')]).forEach((f) => {
  if (!fs.existsSync(f)) { return; }
  const text = fs.readFileSync(f, 'utf8');
  if (EXTERNAL.test(text)) { linkHits.push(path.relative(ROOT, f)); }
});
check('无外链（仅允许 127.0.0.1:8788）', linkHits.length === 0, linkHits.join('、'));

/* ---------- 4. 设备禁词 ---------- */
const FORBIDDEN = /香橙派|视频网电脑|root@|192\.168\.|HwHiAiUser/;
const wordHits = [];
files.forEach((f) => {
  const text = fs.readFileSync(f, 'utf8');
  if (FORBIDDEN.test(text)) { wordHits.push(path.relative(ROOT, f)); }
});
check('界面与数据无设备名称 / IP / 会话 / 远端路径', wordHits.length === 0, wordHits.join('、'));

/* ---------- 5. 图标内联 SVG、无 <img> 外链 ---------- */
const imgHits = [];
htmlFiles.forEach((f) => {
  const text = fs.readFileSync(f, 'utf8');
  const m = text.match(/<img[^>]+src="(https?:)?\/\/[^"]+"/g);
  if (m) { imgHits.push(path.relative(ROOT, f) + ' → ' + m[0]); }
});
check('无外链图片', imgHits.length === 0, imgHits.join('；'));

/* ---------- 6. 新增 bat 编码 ---------- */
const bats = ['启动-控制面.bat'];
bats.forEach((name) => {
  const p = path.join(ROOT, name);
  if (!fs.existsSync(p)) { check(name + ' 存在', false, '文件不存在'); return; }
  const buf = fs.readFileSync(p);
  const lf = buf.filter((b) => b === 0x0a).length;
  const crlf = buf.filter((b, i) => b === 0x0a && buf[i - 1] === 0x0d).length;
  check(name + ' 为 CRLF', lf > 0 && lf === crlf, 'LF=' + lf + ' CRLF=' + crlf);
  let ok = false;
  let text = '';
  try { text = new TextDecoder('gbk').decode(buf); ok = /控制面/.test(text); } catch (e) { ok = false; }
  check(name + ' 为 GBK 且中文可解码', ok, text.slice(0, 40));

  /*
   * B1 回归：曾经把 server\api_server.py 的反斜杠写成了控制字符（BEL 0x07），
   * CRLF/GBK 两项都发现不了。这里显式校验：
   *   1. 不得出现 CR/LF 以外的控制字符（尤其 BEL 0x07）；
   *   2. 必须包含预期的脚本路径字符串（反斜杠 0x5C）。
   */
  const ctrl = [];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] < 0x20 && buf[i] !== 0x0d && buf[i] !== 0x0a) { ctrl.push('0x' + buf[i].toString(16)); }
  }
  check(name + ' 不含控制字符（尤其 BEL 0x07）', ctrl.length === 0, ctrl.join(','));
  check(name + ' 反斜杠数量 > 0', buf.filter((b) => b === 0x5c).length > 0,
    '0x5C 数量 ' + buf.filter((b) => b === 0x5c).length);
  const expectPath = 'server' + String.fromCharCode(92) + 'api_server.py';
  check(name + ' 含预期脚本路径 ' + expectPath,
    Buffer.from(expectPath, 'ascii').every((b, i) => buf.indexOf(Buffer.from([b]), i) >= 0) &&
    buf.toString('latin1').indexOf(expectPath) >= 0,
    'latin1 片段：' + buf.toString('latin1').slice(0, 120).replace(/[^\x20-\x7e]/g, '.'));
});

/* ---------- 7. 新增页面已显式引入扩展契约模块 ---------- */
const need = ['js/api/modules/capture.js', 'js/api/modules/runtime.js', 'js/api/modules/pipeline.js',
  'js/api/mock/controlStore.js', 'mock/capture.js', 'mock/runtime.js', 'mock/pipeline.js'];
const missing = [];
htmlFiles.forEach((f) => {
  const text = fs.readFileSync(f, 'utf8');
  need.forEach((n) => { if (text.indexOf(n) < 0) { missing.push(path.basename(f) + ' 缺 ' + n); } });
});
check('全部页面显式引入扩展契约与控制面 mock（Q-A1）', missing.length === 0, missing.slice(0, 6).join('；'));

/* ---------- 8. 七个页面同步引入侧栏状态模块（首帧状态，不得 defer/async） ---------- */
const SIDEBAR_SRC = 'js/core/sidebarState.js';
const SIDEBAR_PAGES = ['index.html', 'capture.html', 'events.html', 'cameras.html',
  'plans.html', 'agent.html', 'system.html'];
const sidebarIssues = [];
if (!fs.existsSync(path.join(WEB, 'js', 'core', 'sidebarState.js'))) {
  sidebarIssues.push('缺少模块文件 ' + SIDEBAR_SRC);
}
SIDEBAR_PAGES.forEach((name) => {
  const p = path.join(WEB, name);
  if (!fs.existsSync(p)) { sidebarIssues.push(name + ' 不存在'); return; }
  const text = fs.readFileSync(p, 'utf8');
  const tags = text.match(/<script\b[^>]*\bsrc\s*=\s*["'][^"']*sidebarState\.js["'][^>]*>/gi) || [];
  if (tags.length === 0) { sidebarIssues.push(name + ' 未引入 ' + SIDEBAR_SRC); return; }
  tags.forEach((tag) => {
    if (/\s(defer|async)(\s*=|\s|>)/i.test(tag)) {
      sidebarIssues.push(name + ' 使用了 defer/async：' + tag.replace(/\s+/g, ' '));
    }
  });
});
check('七个页面均同步引入 js/core/sidebarState.js 且无 defer/async',
  sidebarIssues.length === 0, sidebarIssues.slice(0, 6).join('；'));

const failed = results.filter((r) => !r.ok);
console.log('\n通过 ' + (results.length - failed.length) + ' 项，失败 ' + failed.length + ' 项');
process.exit(failed.length ? 1 : 0);
