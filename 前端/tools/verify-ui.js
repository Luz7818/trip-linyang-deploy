#!/usr/bin/env node
/*
 * 界面视觉与动效返工验证（零依赖，复用 verify-web.js 的 CDP 客户端）。
 *
 *   node tools/verify-ui.js
 *
 * 做四件事：
 *   1. 五种视口（1920×1080 / 1366×768 / 1000×800 / 768×900 / 390×844）下做几何断言：
 *      侧栏滚动前后位置不变、无页面级横向溢出、流水线卡片文字不超出卡片、
 *      提示块不与正文/按钮相交、主要交互控件可见可点。
 *   2. 动效实测：切换 tab / 点击按钮前后采样 computed style，证明过渡真的发生。
 *   3. 静默刷新不重播入场动画（轮询不闪动）。
 *   4. 截图落盘到 前端/验收截图/，文件名以 UI-严格- 开头。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const H = require('./verify-web.js');
const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(ROOT, '验收截图');

const VIEWPORTS = [
  { name: '1920x1080', w: 1920, h: 1080 },
  { name: '1366x768', w: 1366, h: 768 },
  { name: '1000x800', w: 1000, h: 800 },
  { name: '768x900', w: 768, h: 900 },
  { name: '390x844', w: 390, h: 844 }
];

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail || '' });
  console.log((ok ? '  ✔ ' : '  ✘ ') + name + (detail ? '  —— ' + detail : ''));
}
function section(t) { console.log('\n=== ' + t + ' ==='); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(page, name) {
  /* 等入场动画结束再截，避免截到过渡中间态 */
  await sleep(700);
  try { fs.mkdirSync(SHOTS, { recursive: true }); } catch (e) { /* 忽略 */ }
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOTS, name + '.png');
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  return file;
}

async function open(cdp, page, query, vp) {
  const p = await H.Page.create(cdp);
  if (vp) { await p.setViewport(vp.w, vp.h); }
  await p.goto(H.fileUrl(page, query));
  try { await p.send('Page.bringToFront'); } catch (e) { /* 忽略 */ }
  return p;
}

/* ---------- 几何断言 ---------- */
const GEO = `
  var de = document.documentElement;
  var out = {
    docW: de.clientWidth,
    scrollW: Math.max(de.scrollWidth, document.body.scrollWidth),
    overflowX: Math.max(de.scrollWidth, document.body.scrollWidth) - de.clientWidth,
    scrollY: Math.round(window.pageYOffset || de.scrollTop || 0)
  };
  var sb = document.querySelector('.app-sidebar');
  if (sb) {
    var r = sb.getBoundingClientRect();
    out.sidebarTop = Math.round(r.top);
    out.sidebarLeft = Math.round(r.left);
    out.sidebarW = Math.round(r.width);
    out.sidebarRight = Math.round(r.right);
    out.sidebarVisible = r.width > 0 && r.height > 0;
    out.sidebarMode = getComputedStyle(sb).position;
  }
  var tb = document.querySelector('.app-topbar');
  if (tb) { out.topbarH = Math.round(tb.getBoundingClientRect().height); }
  var main = document.querySelector('.app-main');
  if (main) {
    var mr = main.getBoundingClientRect();
    out.mainLeft = Math.round(mr.left);
    out.mainW = Math.round(mr.width);
  }
  return out;
`;

/* 侧栏 rail 实测：默认态宽度、主区宽度是否与侧栏同步、触发器 aria */
const RAIL_GEO = `
  var s = document.querySelector('#app-nav');
  var m = document.querySelector('#main');
  if (!s || !m) { return { exists: false }; }
  var r = s.getBoundingClientRect();
  var mr = m.getBoundingClientRect();
  var t = s.querySelector('[data-sidebar-toggle]');
  return {
    exists: true,
    collapsed: document.documentElement.classList.contains('is-sidebar-collapsed'),
    overlay: document.documentElement.classList.contains('is-sidebar-overlay'),
    sidebarW: Math.round(r.width),
    sidebarRight: Math.round(r.right),
    mainW: Math.round(mr.width),
    mainLeft: Math.round(mr.left),
    docW: document.documentElement.clientWidth,
    toggle: !!t,
    expanded: t ? t.getAttribute('aria-expanded') : null,
    label: t ? t.getAttribute('aria-label') : null
  };
`;

const CARD_GEO = `
  var cards = document.querySelectorAll('.pipeline-card');
  var bad = [];
  for (var i = 0; i < cards.length; i++) {
    var c = cards[i];
    var cr = c.getBoundingClientRect();
    var kids = c.querySelectorAll('.pipeline-card__row, .pipeline-card__block, .pipeline-card__head, .pipeline-card__meta');
    for (var j = 0; j < kids.length; j++) {
      var kr = kids[j].getBoundingClientRect();
      if (kr.width === 0 && kr.height === 0) { continue; }
      if (kr.left < cr.left - 1 || kr.right > cr.right + 1 || kr.bottom > cr.bottom + 1) {
        bad.push('超出卡片：' + (kids[j].className || '') + ' @' + Math.round(kr.left) + ',' + Math.round(kr.right));
      }
    }
    /* 阻断提示块不得与正文行相交 */
    var blocks = c.querySelectorAll('.pipeline-card__block');
    var rows = c.querySelectorAll('.pipeline-card__row, .pipeline-card__meta, .pipeline-card__head');
    for (var b = 0; b < blocks.length; b++) {
      var br = blocks[b].getBoundingClientRect();
      for (var k = 0; k < rows.length; k++) {
        var rr = rows[k].getBoundingClientRect();
        var overlapX = Math.min(br.right, rr.right) - Math.max(br.left, rr.left);
        var overlapY = Math.min(br.bottom, rr.bottom) - Math.max(br.top, rr.top);
        if (overlapX > 1 && overlapY > 1) {
          bad.push('提示块与内容相交：' + (rows[k].className || ''));
        }
      }
    }
    /* 卡片内不得出现横向溢出 */
    if (c.scrollWidth > c.clientWidth + 2) { bad.push('卡片内横向溢出 ' + c.scrollWidth + '>' + c.clientWidth); }
  }
  return { count: cards.length, bad: bad };
`;

/* 任务列表容器本身不得横向滚动；主操作按钮必须在可视内容区内且可点 */
const TASK_LIST_GEO = `
  var host = document.querySelector('#cap-tasks');
  var out = { hasHost: !!host };
  if (host) {
    out.hostScrollW = host.scrollWidth;
    out.hostClientW = host.clientWidth;
    out.hostOverflow = host.scrollWidth - host.clientWidth;
    var cards = host.querySelectorAll('.task-card');
    out.cardCount = cards.length;
    var bad = [];
    var visibleActions = 0;
    var mainRect = document.querySelector('.app-main').getBoundingClientRect();
    for (var i = 0; i < cards.length; i++) {
      /* 逐张滚动到可视区后再量：证明按钮真的可点，而不是靠横向滚动才看得到 */
      cards[i].scrollIntoView({ block: 'center' });
      var btns = cards[i].querySelectorAll('.task-card__actions .btn');
      for (var j = 0; j < btns.length; j++) {
        var r = btns[j].getBoundingClientRect();
        var ok = r.width > 0 && r.height > 0 &&
                 r.left >= mainRect.left - 1 && r.right <= mainRect.right + 1 &&
                 r.top >= 0 && r.bottom <= window.innerHeight + 1;
        if (ok) { visibleActions += 1; } else {
          bad.push(cards[i].getAttribute('data-task-row') + ' ' + (btns[j].textContent || '').trim() +
                   ' @' + Math.round(r.left) + ',' + Math.round(r.right) + ',' + Math.round(r.top));
        }
      }
    }
    window.scrollTo(0, 0);
    out.visibleActions = visibleActions;
    out.badActions = bad;
    /* 卡片内不得出现横向滚动 */
    out.cardOverflow = [];
    for (var k = 0; k < cards.length; k++) {
      if (cards[k].scrollWidth > cards[k].clientWidth + 2) {
        out.cardOverflow.push(cards[k].getAttribute('data-task-row') + ' ' + cards[k].scrollWidth + '>' + cards[k].clientWidth);
      }
    }
    /* 短标签不得被挤成逐字竖排：高度远大于字号即视为竖排 */
    out.verticalLabels = [];
    var labels = host.querySelectorAll('.task-card__k');
    for (var m = 0; m < labels.length; m++) {
      var lr = labels[m].getBoundingClientRect();
      var fs = parseFloat(getComputedStyle(labels[m]).fontSize) || 12;
      if (lr.height > fs * 2.2) {
        out.verticalLabels.push((labels[m].textContent || '') + ' h=' + Math.round(lr.height));
      }
    }
  }
  return out;
`;

const TOPBAR_SOURCE_GEO = `
  var src = document.querySelector('#topbar-source');
  var badge = src && src.querySelector('.badge');
  if (!src || !badge) { return { exists: false }; }
  var label = badge.querySelector('span');
  var icon = badge.querySelector('.icon');
  var range = document.createRange();
  range.selectNodeContents(label);
  var br = badge.getBoundingClientRect();
  var lr = label.getBoundingClientRect();
  var ir = icon.getBoundingClientRect();
  var sr = src.getBoundingClientRect();
  var meta = document.querySelector('#topbar-meta').getBoundingClientRect();
  var refresh = document.querySelector('#topbar-refresh').getBoundingClientRect();
  var health = document.querySelector('#topbar-health .badge').getBoundingClientRect();
  var title = document.querySelector('.app-topbar__title').getBoundingClientRect();
  return {
    exists: true,
    text: (label.textContent || '').trim(),
    whiteSpace: getComputedStyle(badge).whiteSpace,
    lines: range.getClientRects().length,
    chipH: Math.round(br.height * 10) / 10,
    iconCenterDelta: Math.round(Math.abs((ir.top + ir.bottom - lr.top - lr.bottom) / 2) * 10) / 10,
    sourceInView: sr.left >= 0 && sr.right <= window.innerWidth,
    refreshInView: refresh.left >= sr.right && refresh.right <= window.innerWidth,
    metaSeparated: meta.right <= sr.left + 1,
    healthVisible: health.width > 0 && health.height > 0,
    brandVisible: title.width > 40 && title.height > 0
  };
`;

const TASK_TRIAL_HINTS = `
  var cards = document.querySelectorAll('#cap-tasks .task-card');
  var out = { required: [], unexpected: [], bad: [] };
  for (var i = 0; i < cards.length; i++) {
    var id = cards[i].getAttribute('data-task-row');
    var start = cards[i].querySelector('[data-act="start"]');
    var hints = cards[i].querySelectorAll('.task-card__actions .capture-hint');
    var text = '';
    for (var j = 0; j < hints.length; j++) { text += (hints[j].textContent || '').trim(); }
    var needsTrial = !!(start && start.disabled && /试拍/.test(start.getAttribute('title') || ''));
    var occurrences = (text.match(/启动前必须先试拍/g) || []).length;
    if (needsTrial) {
      out.required.push(id);
      if (hints.length !== 1 || occurrences !== 1 || !/确认/.test(text)) {
        out.bad.push(id + '：提示块=' + hints.length + '，门槛短语=' + occurrences + '，文本=' + text);
      }
    } else if (occurrences > 0) {
      out.unexpected.push(id);
    }
  }
  return out;
`;

const CLICKABLE = `
  var sels = ['#cap-new', '#topbar-refresh', '.view-tab', '.nav-item'];
  var out = [];
  for (var i = 0; i < sels.length; i++) {
    var n = document.querySelector(sels[i]);
    if (!n) { continue; }
    var r = n.getBoundingClientRect();
    out.push({ sel: sels[i], visible: r.width > 0 && r.height > 0, inView: r.top >= 0 && r.left >= 0 && r.right <= window.innerWidth + 1 });
  }
  return out;
`;

const VISUAL_POLISH = `
  function rgb(value) {
    var parts = (value || '').match(/[\\d.]+/g) || [0, 0, 0];
    return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
  }
  function luminance(value) {
    var c = rgb(value);
    for (var i = 0; i < 3; i++) {
      c[i] = c[i] / 255;
      c[i] = c[i] <= 0.03928 ? c[i] / 12.92 : Math.pow((c[i] + 0.055) / 1.055, 2.4);
    }
    return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  }
  function background(node) {
    while (node) {
      var value = getComputedStyle(node).backgroundColor;
      if (value && value !== 'transparent' && value !== 'rgba(0, 0, 0, 0)') { return value; }
      node = node.parentElement;
    }
    return '#FFFFFF';
  }
  function contrast(node) {
    var a = luminance(getComputedStyle(node).color);
    var b = luminance(background(node));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  var primary = document.querySelector('.page__actions .btn--primary');
  var title = document.querySelector('.page__title');
  var stat = document.querySelector('.pipeline-card__stat-k');
  var hint = document.querySelector('.metric__hint');
  var accent = document.querySelector('.badge--accent');
  return {
    primaryBackground: primary ? getComputedStyle(primary).backgroundImage : 'missing',
    titleSize: title ? parseFloat(getComputedStyle(title).fontSize) : 0,
    statSize: stat ? parseFloat(getComputedStyle(stat).fontSize) : 0,
    hintContrast: hint ? Math.round(contrast(hint) * 100) / 100 : 0,
    statContrast: stat ? Math.round(contrast(stat) * 100) / 100 : 0,
    accentContrast: accent ? Math.round(contrast(accent) * 100) / 100 : 0
  };
`;

/* ---------- 动效采样 ---------- */
const SAMPLE = `
  var n = document.querySelector(SEL);
  if (!n) { return null; }
  var cs = getComputedStyle(n);
  return { opacity: cs.opacity, transform: cs.transform, animationName: cs.animationName,
           transition: cs.transitionProperty + ' ' + cs.transitionDuration };
`;

async function sample(page, sel) {
  return page.eval('var SEL = ' + JSON.stringify(sel) + ';' + SAMPLE);
}

(async function main() {
  const browser = await H.launch();
  const cdp = browser.cdp;
  try {
    for (const vp of VIEWPORTS) {
      section('视口 ' + vp.name);

      /* ---- 总览 ---- */
      const p = await open(cdp, 'index.html', '', vp);
      await p.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);

      const g0 = await p.eval(GEO);
      check(vp.name + ' 总览无页面级横向溢出', g0.overflowX <= 1, '溢出 ' + g0.overflowX + 'px（文档 ' + g0.scrollW + ' / 视口 ' + g0.docW + '）');

      if (vp.name === '1000x800' || vp.name === '768x900') {
        const railDefault = await p.eval(RAIL_GEO);
        check(vp.name + ' 默认收起为 68px rail 且触发器 aria-expanded=false',
          railDefault.exists && railDefault.collapsed && !railDefault.overlay && railDefault.toggle &&
          railDefault.expanded === 'false' && railDefault.sidebarW === 68,
          JSON.stringify(railDefault));
        check(vp.name + ' 主内容左缘与宽度和侧栏实际宽度同步',
          railDefault.exists && Math.abs(railDefault.mainLeft - railDefault.sidebarRight) <= 2 &&
          Math.abs(railDefault.mainW + railDefault.sidebarW - railDefault.docW) <= 2,
          JSON.stringify(railDefault));
      }

      const cards = await p.eval(CARD_GEO);
      check(vp.name + ' 六阶段卡片 6 张', cards.count === 6, '实际 ' + cards.count);
      check(vp.name + ' 卡片内文字不超出卡片、提示块不与内容相交', cards.bad.length === 0, cards.bad.slice(0, 3).join(' | '));
      if (vp.name === '390x844') {
        const mobileCard = await p.eval(
          'var c=document.querySelector(".pipeline-card").getBoundingClientRect();' +
          'var host=document.querySelector(".page"),p=host.getBoundingClientRect(),cs=getComputedStyle(host);' +
          'var left=p.left+parseFloat(cs.paddingLeft),right=p.right-parseFloat(cs.paddingRight);' +
          'return {cardW:Math.round(c.width),expectedW:Math.round(right-left),' +
          'leftDelta:Math.round(c.left-left),rightDelta:Math.round(right-c.right)};');
        check('390 单列卡片与页面内容区等宽且左右对齐',
          Math.abs(mobileCard.cardW - mobileCard.expectedW) <= 1 &&
          Math.abs(mobileCard.leftDelta) <= 1 && Math.abs(mobileCard.rightDelta) <= 1,
          JSON.stringify(mobileCard));
      }
      if (vp.name === '768x900') {
        await sleep(450);
        const tabletCards = await p.eval(
          'var c=document.querySelectorAll(".pipeline-card");' +
          'var a=c[0].getBoundingClientRect(),b=c[1].getBoundingClientRect();' +
          'return {firstTop:Math.round(a.top),secondTop:Math.round(b.top),firstW:Math.round(a.width),secondW:Math.round(b.width)};');
        check('768 流水线前两张卡片同排双列且等宽',
          Math.abs(tabletCards.firstTop - tabletCards.secondTop) <= 1 && Math.abs(tabletCards.firstW - tabletCards.secondW) <= 1,
          JSON.stringify(tabletCards));
      }

      if (vp.name === '1920x1080') {
        const visual = await p.eval(VISUAL_POLISH);
        check('视觉润色 主按钮使用平面品牌色', visual.primaryBackground === 'none', JSON.stringify(visual));
        check('视觉润色 页面标题与计数元信息字号层级清晰',
          visual.titleSize >= 22 && visual.statSize >= 12, JSON.stringify(visual));
        check('视觉润色 辅助文字与浅蓝徽标对比度达到 4.5:1',
          visual.hintContrast >= 4.5 && visual.statContrast >= 4.5 && visual.accentContrast >= 4.5, JSON.stringify(visual));
      }

      if (vp.name === '1000x800') {
        const top = await p.eval(TOPBAR_SOURCE_GEO);
        check('D-1 1000×800 数据源 chip 单行且图标垂直居中',
          top.exists && top.text === '模拟数据' && top.whiteSpace === 'nowrap' && top.lines === 1 &&
          top.chipH > 0 && top.chipH <= 28 && top.iconCenterDelta <= 1,
          JSON.stringify(top));
        check('D-1 1000×800 顶栏品牌、健康状态、数据源与刷新均保留且不争位',
          top.exists && top.sourceInView && top.refreshInView && top.metaSeparated && top.healthVisible && top.brandVisible,
          JSON.stringify(top));
        await shot(p, 'UI-严格-顶栏-1000x800');
      }

      /* 滚动前后侧栏位置不变 */
      await p.eval('window.scrollTo(0, 600);');
      await sleep(200);
      const g1 = await p.eval(GEO);
      if (vp.w > 640) {
        check(vp.name + ' 滚动后侧栏仍固定在顶栏下方',
          Math.abs(g1.sidebarTop - g0.sidebarTop) <= 2 && g1.sidebarMode === 'sticky',
          '滚动前 top=' + g0.sidebarTop + ' 滚动后 top=' + g1.sidebarTop + ' position=' + g1.sidebarMode);
        check(vp.name + ' 侧栏不盖住主内容',
          Math.abs(g1.mainLeft - (g1.sidebarLeft + g1.sidebarW)) <= 2,
          'sidebar.left=' + g1.sidebarLeft + ' sidebar.w=' + g1.sidebarW + ' main.left=' + g1.mainLeft);
        if (vp.name === '1000x800' || vp.name === '768x900') {
          check(vp.name + ' 实际滚动后 68px rail 仍 sticky 且位置不变',
            g1.scrollY > 0 && g1.sidebarMode === 'sticky' && g1.sidebarW === 68 &&
            Math.abs(g1.sidebarTop - g0.sidebarTop) <= 2,
            'scrollY=' + g1.scrollY + ' position=' + g1.sidebarMode + ' sidebar.w=' + g1.sidebarW +
            ' top ' + g0.sidebarTop + '→' + g1.sidebarTop);
        }
      } else {
        /* ≤640px 为 overlay：导航整块离屏，但 DOM 与尺寸仍在，且不得挤压主内容 */
        check(vp.name + ' overlay 关闭时侧栏离屏且不挤压主内容',
          g1.sidebarVisible === true && g1.overflowX <= 1 && g1.sidebarLeft < 0 &&
          g1.mainLeft === 0 && g1.mainW === g1.docW,
          '可见=' + g1.sidebarVisible + ' 溢出=' + g1.overflowX + ' sidebar.left=' + g1.sidebarLeft +
          ' main.left=' + g1.mainLeft + ' main.w=' + g1.mainW + ' 文档=' + g1.docW);
      }
      await p.eval('window.scrollTo(0, 0);');
      await sleep(150);
      await shot(p, 'UI-严格-总览-' + vp.name);

      /* 滚动后的总览 */
      await p.eval('window.scrollTo(0, 700);');
      await sleep(250);
      await shot(p, 'UI-严格-总览滚动后-' + vp.name);
      await p.eval('window.scrollTo(0, 0);');

      /* ---- 截图任务中心 ---- */
      const cp = await open(cdp, 'capture.html', '', vp);
      await cp.waitFor('document.querySelectorAll("#cap-tasks .task-card").length > 0', 20000);
      const cg = await cp.eval(GEO);
      check(vp.name + ' 截图任务中心无横向溢出', cg.overflowX <= 1, '溢出 ' + cg.overflowX + 'px');
      /* ≤640px 为 overlay：导航默认离屏，可点入口换成顶栏侧栏按钮 */
      const clickableExpr = vp.w <= 640
        ? CLICKABLE.replace("'.nav-item'", "'#topbar-sidebar-toggle'")
        : CLICKABLE;
      const clickable = await cp.eval(clickableExpr);
      const hidden = clickable.filter((c) => !c.visible || !c.inView);
      check(vp.name + ' 主要交互控件可见可点', hidden.length === 0, JSON.stringify(hidden));

      const tl = await cp.eval(TASK_LIST_GEO);
      check(vp.name + ' 任务列表容器自身不横向滚动',
        tl.hasHost && tl.hostOverflow <= 1, 'scrollW=' + tl.hostScrollW + ' clientW=' + tl.hostClientW);
      check(vp.name + ' 任务卡片内无横向溢出', tl.cardOverflow.length === 0, tl.cardOverflow.slice(0, 3).join(' | '));
      check(vp.name + ' 每个任务的主操作按钮都在可视内容区内',
        tl.badActions.length === 0 && tl.visibleActions > 0,
        '可见 ' + tl.visibleActions + ' 个；越界：' + tl.badActions.slice(0, 3).join(' | '));
      check(vp.name + ' 短标签未被挤成逐字竖排', tl.verticalLabels.length === 0, tl.verticalLabels.slice(0, 3).join(' | '));
      const trialHints = await cp.eval(TASK_TRIAL_HINTS);
      check(vp.name + ' D-2 四个未试拍任务各提示一次，其他任务不重复提示',
        trialHints.required.length === 4 && trialHints.unexpected.length === 0 && trialHints.bad.length === 0,
        JSON.stringify(trialHints));

      /* 实际点击验证：点第一个任务的「试拍」必须真的弹出确认清单 */
      if (vp.w >= 1366) {
        const before = await cp.eval('return document.querySelectorAll(".modal").length;');
        await cp.click('#cap-tasks .task-card[data-task-row="cap-0001"] [data-act="once"]');
        await cp.waitFor('document.querySelector(".modal")', 15000);
        const after = await cp.eval('return document.querySelectorAll(".modal").length;');
        check(vp.name + ' 主操作按钮实际可点击（试拍弹出确认清单）', after > before, before + ' → ' + after);
        await cp.eval('TRIP.ui.closeAllModals();');
      }
      /* 截图前清掉演示产生的 toast，避免遮挡页面头部 */
      await cp.eval("var h=document.getElementById('trip-toast-host');if(h){h.innerHTML='';}");
      await shot(cp, 'UI-严格-截图任务中心-' + vp.name);
      if (vp.w >= 1366) {
        /* 滚动到任务列表中部，验证画面里能同时看清两个任务及其操作入口 */
        await cp.eval('document.querySelectorAll(".task-card")[1].scrollIntoView({block:"center"});');
        await shot(cp, 'UI-严格-截图任务中心-两个任务-' + vp.name);
        await cp.eval('window.scrollTo(0,0);');
      }

      if (vp.name === '1920x1080') {
        /* ---- 事件中心 / 详情 ---- */
        const ep = await open(cdp, 'events.html', '?eventId=EVT-001', vp);
        await ep.waitFor('document.querySelectorAll("[data-stage-key]").length === 6', 20000);
        await shot(ep, 'UI-严格-事件详情-' + vp.name);
        const el = await open(cdp, 'events.html', '', vp);
        await el.waitFor('document.querySelectorAll("#list-region tbody tr").length > 0', 20000);
        await shot(el, 'UI-严格-事件中心-' + vp.name);

        /* ---- 系统同步视图 ---- */
        const sp = await open(cdp, 'system.html', '#sync', vp);
        await sp.waitFor('document.querySelector("#sys-view-sync:not([hidden])")', 10000);
        await sleep(400);
        await shot(sp, 'UI-严格-系统同步视图-' + vp.name);

        /* ---- 窄屏导航单独截图 ---- */
        const np = await open(cdp, 'index.html', '', { w: 390, h: 844 });
        await np.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
        await shot(np, 'UI-严格-窄屏导航-390x844');
        const ng = await np.eval(GEO);
        check('390 overlay 关闭时侧栏离屏且整页无横向溢出',
          ng.sidebarVisible && ng.overflowX <= 1 && ng.sidebarLeft < 0 && ng.mainW === ng.docW,
          '可见=' + ng.sidebarVisible + ' 溢出=' + ng.overflowX + ' sidebar.left=' + ng.sidebarLeft +
          ' main.w=' + ng.mainW + ' 文档=' + ng.docW);
        const navCount = await np.eval('return document.querySelectorAll("#app-nav .nav-item").length;');
        check('390 窄屏导航 11 项全部可达', navCount === 11, '实际 ' + navCount);
      }
      if (vp.name === '1366x768') {
        const sp2 = await open(cdp, 'system.html', '#sync', vp);
        await sp2.waitFor('document.querySelector("#sys-view-sync:not([hidden])")', 10000);
        await sleep(300);
        await shot(sp2, 'UI-严格-系统同步视图-' + vp.name);
      }
    }

    /* ================= 侧栏同页 hash 与跨页过渡 ================= */
    section('侧栏同页 hash 与跨页过渡');
    const hv = await open(cdp, 'events.html', '#recognition', { w: 1440, h: 900 });
    await hv.waitFor('document.querySelector("#page-recognition:not([hidden])")', 20000);
    /* 切换前先确认徽标已由轮询填好，否则「切换后仍为 5」会被误判成通过 */
    await hv.waitFor('document.querySelector("[data-nav-count=events]:not([hidden])").textContent === "5"', 20000);
    await hv.click('.nav-item[data-nav-key="analysis"]');
    await hv.waitFor('location.hash === "#analysis" && document.querySelector("#page-analysis:not([hidden])")', 10000);
    /* renderNav 会重绘 #app-nav：徽标与 aria 不得退回 hidden（不得等下一次轮询） */
    const hashCount = await hv.eval(
      'var c=document.querySelector("[data-nav-count=events]"),link=c?c.closest(".nav-item"):null;' +
      'return {text:c?c.textContent:null,hidden:c?c.hasAttribute("hidden"):true,' +
      'display:c?getComputedStyle(c).display:"none",width:c?Math.round(c.getBoundingClientRect().width):0,' +
      'label:link?link.getAttribute("aria-label"):null};');
    check('events.html hash 切换后事件中心数字仍为 5 且可见',
      hashCount.text === '5' && hashCount.hidden === false && hashCount.display !== 'none' &&
      hashCount.width > 0 && /事件中心/.test(hashCount.label || ''), JSON.stringify(hashCount));
    await sleep(220);
    const hashState = await hv.eval(
      'var m=document.getElementById("main"),cs=getComputedStyle(m);' +
      'return {leaving:document.body.classList.contains("is-page-leaving"),opacity:cs.opacity,' +
      'pointer:cs.pointerEvents,active:document.querySelector(".nav-item.is-active").getAttribute("data-nav-key")};');
    check('同页 hash 切换后主区保持可见可交互',
      !hashState.leaving && hashState.opacity === '1' && hashState.pointer !== 'none' && hashState.active === 'analysis',
      JSON.stringify(hashState));

    await hv.eval('document.querySelector(".nav-item[data-nav-key=validation]").focus();');
    await hv.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' });
    await hv.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
    await hv.waitFor('location.hash === "#validation" && document.querySelector("#page-validation:not([hidden])")', 10000);
    await sleep(220);
    const keyboardState = await hv.eval(
      'return {leaving:document.body.classList.contains("is-page-leaving"),opacity:getComputedStyle(document.getElementById("main")).opacity,' +
      'active:document.querySelector(".nav-item.is-active").getAttribute("data-nav-key")};');
    check('Enter 激活同页侧栏导航不会遗留退出态',
      !keyboardState.leaving && keyboardState.opacity === '1' && keyboardState.active === 'validation', JSON.stringify(keyboardState));

    const sh = await open(cdp, 'system.html', '', { w: 1440, h: 900 });
    await sh.waitFor('document.querySelector("#sys-view-overview:not([hidden])")', 20000);
    await sh.click('.nav-item[data-nav-key="sync"]');
    await sh.waitFor('location.hash === "#sync" && document.querySelector("#sys-view-sync:not([hidden])")', 10000);
    await sleep(220);
    const systemHash = await sh.eval(
      'return {leaving:document.body.classList.contains("is-page-leaving"),opacity:getComputedStyle(document.getElementById("main")).opacity,' +
      'active:document.querySelector(".nav-item.is-active").getAttribute("data-nav-key")};');
    check('系统概览与同步视图切换不隐藏主区',
      !systemHash.leaving && systemHash.opacity === '1' && systemHash.active === 'sync', JSON.stringify(systemHash));
    const nav = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await nav.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    /*
     * 规格变更（2026-12）：跨页跳转不再做离场淡出 —— 淡出会让内容先变透明、
     * 再经历文档切换的空帧，正是用户反馈的「闪一下」。现在点击即导航，
     * 采样可能落在旧文档（必须仍完整可见）或已提交的新文档（解析中，可能尚无 #main），
     * 两种状态都不允许出现退出态或主区半透明。
     */
    await nav.click('.nav-item[data-nav-key="capture"]');
    const leaving = await nav.eval(
      'var m=document.getElementById("main"),b=document.body;' +
      'return {path:location.pathname,leaving:!!(b&&b.classList.contains("is-page-leaving")),' +
      'hasMain:!!m,opacity:m?Number(getComputedStyle(m).opacity):null};');
    check('侧栏跳页不做离场淡出（无退出态、无半透明帧）',
      leaving.leaving === false && (leaving.hasMain === false || leaving.opacity === 1),
      JSON.stringify(leaving));
    await nav.waitFor('location.pathname.indexOf("/capture.html") >= 0', 10000);
    await nav.waitFor('document.querySelectorAll("#cap-tasks .task-card").length > 0', 20000);
    const arrived = await nav.eval('return {capture:location.pathname.indexOf("/capture.html")>=0,nav:document.querySelector(".nav-item.is-active").getAttribute("data-nav-key")};');
    check('侧栏跳页到达目标并正确高亮当前导航', arrived.capture && arrived.nav === 'capture', JSON.stringify(arrived));
    await nav.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const reduced = await nav.eval('return getComputedStyle(document.getElementById("main")).transitionDuration;');
    check('reduced-motion 下跨页退出过渡降为 0ms', String(reduced).split(',').every(function (v) { return parseFloat(v) === 0; }), String(reduced));
    await nav.eval(
      'sessionStorage.removeItem("trip-test-leaving");' +
      'window.addEventListener("beforeunload",function(){' +
      'sessionStorage.setItem("trip-test-leaving",document.body.classList.contains("is-page-leaving")?"1":"0");});');
    const reducedStarted = Date.now();
    await nav.click('.nav-item[data-nav-key="index"]');
    await nav.waitFor('location.pathname.indexOf("/index.html") >= 0', 10000);
    await nav.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    const reducedArrival = await nav.eval(
      'var seen=sessionStorage.getItem("trip-test-leaving");sessionStorage.removeItem("trip-test-leaving");' +
      'return {seen:seen,active:document.querySelector(".nav-item.is-active").getAttribute("data-nav-key")};');
    check('reduced-motion 实际跳页不进入退出态并直达目标',
      reducedArrival.seen === '0' && reducedArrival.active === 'index' && Date.now() - reducedStarted < 1000,
      JSON.stringify(reducedArrival) + ' elapsed=' + (Date.now() - reducedStarted) + 'ms');

    /* ================= 动效实测 ================= */
    section('动效实测（采样 computed style）');
    const mp = await open(cdp, 'system.html', '', { w: 1440, h: 900 });
    await mp.waitFor('document.querySelectorAll("#sys-metrics .metric").length > 0', 20000);

    /* 1) 入场动画：页面首次进入时区块带 animation */
    const enter = await sample(mp, '#sys-view-overview .page__section');
    check('首次进入存在入场动画', enter && enter.animationName && enter.animationName !== 'none',
      JSON.stringify(enter));

    /* 2) 视图切换：切换前 → 过渡中 → 完成后 */
    await mp.click('.view-tab[data-view="sync"]');
    await sleep(60);
    const during = await sample(mp, '#sys-view-sync');
    await sleep(450);
    const after = await sample(mp, '#sys-view-sync');
    check('视图切换存在过渡（切换中 animation 生效）',
      during && during.animationName && during.animationName !== 'none',
      '切换中 ' + JSON.stringify(during));
    check('视图切换完成后动画结束（不残留）',
      after && (!after.animationName || after.animationName === 'none' || after.opacity === '1'),
      '完成后 ' + JSON.stringify(after));

    /* 3) 按钮 hover / active 过渡存在 */
    const btn = await sample(mp, '#btn-sync');
    check('按钮声明 transform 过渡', btn && /transform/.test(btn.transition), JSON.stringify(btn));

    /* 4) 轮询不重播入场动画 */
    const before = await mp.eval('return document.getElementById("main").getAttribute("data-fx-done");');
    await mp.eval('return TRIP.api.system.status().then(function(){ return true; });');
    await sleep(600);
    const afterPoll = await mp.eval('return document.getElementById("main").getAttribute("data-fx-done");');
    const mainAnim = await sample(mp, '#main');
    check('轮询后入场动画不重播（data-fx-done 保持）',
      before === '1' && afterPoll === '1' && mainAnim && (!mainAnim.animationName || mainAnim.animationName === 'none'),
      'before=' + before + ' after=' + afterPoll + ' main=' + JSON.stringify(mainAnim));

    /* 5) 按钮按压反馈：直接对按钮派发 active 采样 */
    const press = await mp.eval(
      'var b=document.querySelector("#btn-sync");' +
      'var cs=getComputedStyle(b);' +
      'b.classList.add("is-busy");' +
      'var busy=getComputedStyle(b).transform;' +
      'b.classList.remove("is-busy");' +
      'return {transition:cs.transitionProperty, duration:cs.transitionDuration, busyTransform:busy};');
    check('按钮忙碌态不做位移动画', press.busyTransform === 'none' || press.busyTransform === 'matrix(1, 0, 0, 1, 0, 0)',
      JSON.stringify(press));

    /* ================= 六项严格交互规则 ================= */
    section('六项严格交互规则');
    const lp = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await lp.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    const layers = await lp.eval(`
      function rgb(value) {
        var p = (value || '').match(/[\\d.]+/g) || [0, 0, 0];
        return [Number(p[0]), Number(p[1]), Number(p[2])];
      }
      function lightness(hex) {
        var h = String(hex || '').replace('#', '');
        if (h.length === 3) { h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2); }
        var c = [0, 2, 4].map(function (i) { return parseInt(h.substr(i, 2), 16) / 255; });
        c = c.map(function (v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
        var y = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
        return y <= 0.008856 ? 903.3 * y : 116 * Math.pow(y, 1 / 3) - 16;
      }
      var root = getComputedStyle(document.documentElement);
      var names = ['--surface-1', '--surface-2', '--surface-3', '--surface-4'];
      var tokens = names.map(function (name) { return root.getPropertyValue(name).trim(); });
      var lum = tokens.map(lightness);
      var borders = [];
      var sels = ['.app-topbar', '.app-sidebar', '.card', '.metric', '.pipeline-card', '.corridor', '.table-wrap', '.btn'];
      for (var i = 0; i < sels.length; i++) {
        var n = document.querySelector(sels[i]);
        if (!n) { continue; }
        var cs = getComputedStyle(n);
        var sides = [['Top', cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor],
          ['Right', cs.borderRightWidth, cs.borderRightStyle, cs.borderRightColor],
          ['Bottom', cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor],
          ['Left', cs.borderLeftWidth, cs.borderLeftStyle, cs.borderLeftColor]];
        borders.push({ sel: sels[i], colors: sides.filter(function (s) {
          return parseFloat(s[1]) > 0 && s[2] !== 'none';
        }).map(function (s) { return s[3]; }) });
      }
      return {
        tokens: tokens,
        deltas: [lum[1] - lum[0], lum[2] - lum[1], lum[3] - lum[2]],
        body: getComputedStyle(document.body).backgroundColor,
        chrome: getComputedStyle(document.querySelector('.app-sidebar')).backgroundColor,
        card: getComputedStyle(document.querySelector('.pipeline-card')).backgroundColor,
        well: getComputedStyle(document.querySelector('.table thead th')).backgroundColor,
        borders: borders
      };
    `);
    check('四层背景相邻明度差均为 1–3%',
      layers.tokens.every(Boolean) && layers.deltas.every(function (d) { return d >= 1 && d <= 3; }), JSON.stringify(layers));
    check('画布、导航外壳、卡片与内嵌区使用四层背景',
      layers.body !== layers.chrome && layers.chrome !== layers.card && layers.card !== layers.well, JSON.stringify(layers));
    check('静态容器不再显示线框',
      layers.borders.every(function (b) {
        return b.colors.every(function (c) { return c === 'rgba(0, 0, 0, 0)' || c === 'transparent'; });
      }), JSON.stringify(layers.borders));
    const markers = await lp.eval(`
      var host = document.createElement('div');
      host.innerHTML = '<div class="task-progress"><i class="task-progress__fill task-progress__fill--unknown"></i></div>' +
        '<div class="relbar"><i class="relbar__mid"></i></div><i class="step-list__dot"></i><span class="spinner"></span>' +
        '<div class="sub-title">标题</div><div class="lane__node"><i class="lane__dot"></i></div>' +
        '<input class="input" aria-invalid="true"><button class="btn btn--ghost">操作</button>';
      document.body.appendChild(host);
      function color(sel, prop) { return getComputedStyle(host.querySelector(sel))[prop]; }
      var out = {
        unknown: color('.task-progress__fill--unknown', 'backgroundColor'),
        relbar: color('.relbar__mid', 'backgroundColor'),
        dot: color('.step-list__dot', 'backgroundColor'),
        spinner: color('.spinner', 'borderLeftColor'),
        subtitle: color('.sub-title', 'borderLeftColor'),
        invalid: color('.input[aria-invalid="true"]', 'boxShadow'),
        ghost: color('.btn--ghost', 'backgroundColor'),
        lane: color('.lane__dot', 'borderTopColor'),
        separator: getComputedStyle(document.querySelector('.app-topbar__sep')).color
      };
      document.body.removeChild(host);
      return out;
    `);
    const opaque = function (value) { return value && value !== 'transparent' && value !== 'rgba(0, 0, 0, 0)' && value !== 'none'; };
    check('功能标记、状态与分隔符保持可识别',
      opaque(markers.unknown) && opaque(markers.relbar) && opaque(markers.dot) && opaque(markers.spinner) &&
      opaque(markers.subtitle) && opaque(markers.invalid) && opaque(markers.lane) && opaque(markers.separator),
      JSON.stringify(markers));
    check('幽灵按钮保留可感知操作面', opaque(markers.ghost), JSON.stringify(markers));

    const ap = await open(cdp, 'agent.html', '', { w: 1440, h: 900 });
    await ap.waitFor('document.querySelectorAll("#chat-log .msg").length > 0', 20000);
    const textWrap = await ap.eval('return getComputedStyle(document.body).textWrap || getComputedStyle(document.body).getPropertyValue("text-wrap");');
    check('正文启用 text-wrap: pretty', textWrap === 'pretty', String(textWrap));

    await ap.eval('document.querySelector("#chat-input").focus();');
    await sleep(180);
    const focus = await ap.eval(
      'var n=document.querySelector("#chat-input"),cs=getComputedStyle(n);' +
      'return {outline:cs.outlineStyle+" "+cs.outlineWidth,border:cs.borderTopColor,shadow:cs.boxShadow};');
    check('输入框聚焦无描边并使用加深双环阴影',
      /^none\b/.test(focus.outline) && (focus.border === 'rgba(0, 0, 0, 0)' || focus.border === 'transparent') &&
      /0px 0px 0px 2px/.test(focus.shadow) && /0px 0px 0px 5px/.test(focus.shadow), JSON.stringify(focus));
    const focusProbe = await lp.eval(
      'var b=document.createElement("button");b.id="focus-probe";b.className="btn";b.textContent="焦点";' +
      'b.style.cssText="position:fixed;left:600px;top:300px;z-index:999";document.body.appendChild(b);b.focus();' +
      'var r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};');
    await lp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: focusProbe.x, y: focusProbe.y });
    await sleep(220);
    const focusHover = await lp.eval(
      'var b=document.getElementById("focus-probe"),s=getComputedStyle(b).boxShadow;b.remove();return s;');
    check('按钮在 hover 下仍保留焦点双环', /0px 0px 0px 2px/.test(focusHover) && /0px 0px 0px 4px/.test(focusHover), focusHover);

    const collapseBefore = await ap.eval(`
      var s = document.querySelector('#chat-log .step:not(.is-open)');
      if (!s) { return null; }
      var p = s.querySelector('.step__panel');
      return p ? { id: s.getAttribute('data-step-id'), grid: getComputedStyle(p).gridTemplateRows,
                   visibility: getComputedStyle(p).visibility, hidden: p.getAttribute('aria-hidden'),
                   expanded: s.querySelector('.step__head').getAttribute('aria-expanded') } : { panel: false };
    `);
    if (collapseBefore && collapseBefore.panel !== false) {
      await ap.click('#chat-log .step:not(.is-open) .step__head');
      await sleep(320);
    }
    const collapseAfter = await ap.eval(`
      var id = ${JSON.stringify(collapseBefore && collapseBefore.id)};
      var s = id ? document.querySelector('#chat-log .step[data-step-id="' + id + '"]') : null;
      var p = s && s.querySelector('.step__panel');
      var css = '';
      var sheets = document.styleSheets;
      for (var i = 0; i < sheets.length; i++) {
        var rules = sheets[i].cssRules || [];
        for (var j = 0; j < rules.length; j++) {
          var t = rules[j].cssText || '';
          if (/\\.step__panel/.test(t) && /grid-template-rows/.test(t)) { css += t; }
        }
      }
      return { before: ${JSON.stringify(collapseBefore)}, after: p ? { grid: getComputedStyle(p).gridTemplateRows,
        visibility: getComputedStyle(p).visibility, hidden: p.getAttribute('aria-hidden'),
        expanded: s.querySelector('.step__head').getAttribute('aria-expanded') } : null, css: css };
    `);
    check('折叠面板使用 Grid 0fr→1fr 并保留无障碍状态',
      collapseAfter.before && collapseAfter.before.grid === '0px' && collapseAfter.before.visibility === 'hidden' &&
      collapseAfter.before.hidden === 'true' && collapseAfter.before.expanded === 'false' &&
      collapseAfter.after && parseFloat(collapseAfter.after.grid) > 0 && collapseAfter.after.visibility === 'visible' &&
      collapseAfter.after.hidden === 'false' && collapseAfter.after.expanded === 'true' &&
      /grid-template-rows:\s*0fr/.test(collapseAfter.css) && /grid-template-rows:\s*1fr/.test(collapseAfter.css),
      JSON.stringify(collapseAfter));

    await ap.eval('var t=document.querySelector("#chat-input");t.value="请给出最终限速建议";t.dispatchEvent(new Event("input",{bubbles:true}));return true;');
    await ap.click('#chat-send');
    let streamed = false;
    for (let i = 0; i < 160 && !streamed; i++) {
      streamed = await ap.eval('return document.querySelectorAll("#chat-log .stream-char").length > 0;');
      if (!streamed) { await sleep(100); }
    }
    await shot(ap, 'UI-严格-智能体流式回复-1440x900');
    const stream = await ap.eval(`
      var chars = document.querySelectorAll('#chat-log .stream-char');
      var keyframes = '';
      var sheets = document.styleSheets;
      for (var i = 0; i < sheets.length; i++) {
        var rules = sheets[i].cssRules || [];
        for (var j = 0; j < rules.length; j++) {
          if (rules[j].type === CSSRule.KEYFRAMES_RULE && rules[j].name === 'stream-char-in') { keyframes = rules[j].cssText; }
        }
      }
      var insideControls = 0;
      for (var k = 0; k < chars.length; k++) {
        if (chars[k].closest('button, .badge, .metric__value, .step__panel:not(.is-open)')) { insideControls += 1; }
      }
      var userBubbles = document.querySelectorAll('#chat-log .msg--user .msg__bubble');
      var userBubble = userBubbles[userBubbles.length - 1];
      return { count: chars.length, insideControls: insideControls,
        bubbleWidth: userBubble ? Math.round(userBubble.getBoundingClientRect().width) : 0,
        firstDelay: chars[0] ? getComputedStyle(chars[0]).animationDelay : null,
        secondDelay: chars[1] ? getComputedStyle(chars[1]).animationDelay : null,
        duration: chars[0] ? getComputedStyle(chars[0]).animationDuration : null,
        keyframes: keyframes };
    `);
    check('新增智能体回复逐字 blur(6px) 渐显 120ms 且字间错开 30ms',
      streamed && stream.count > 1 && stream.firstDelay === '0s' && stream.secondDelay === '0.03s' &&
      stream.duration === '0.12s' && /blur\(6px\)/.test(stream.keyframes) && /opacity:\s*0/.test(stream.keyframes) &&
      /filter:\s*none/.test(stream.keyframes),
      JSON.stringify(stream));
    check('流式显现不拆分按钮、徽标、指标与关闭面板文字', stream.insideControls === 0, JSON.stringify(stream));
    check('用户消息气泡不再被自身宽度上限压缩', stream.bubbleWidth >= 120, JSON.stringify(stream));

    const rp = await open(cdp, 'agent.html', '', { w: 1440, h: 900 });
    await rp.waitFor('document.querySelectorAll("#chat-log .msg").length > 0', 20000);
    await rp.eval(
      'var original=TRIP.api.agent.messages;TRIP.api.agent.messages=function(query){' +
      'return new Promise(function(resolve){setTimeout(function(){original(query).then(resolve);},400);});};return true;');
    for (let i = 0; i < 2; i++) {
      await rp.eval('var t=document.querySelector("#chat-input");t.value="并发轮询' + i + '";t.dispatchEvent(new Event("input",{bubbles:true}));return true;');
      await rp.click('#chat-send');
      await rp.waitFor('document.querySelector("#chat-send").disabled === false', 5000);
    }
    await sleep(1800);
    const race = await rp.eval(
      'var nodes=document.querySelectorAll("#chat-log [data-message-id]"),ids=[];' +
      'for(var i=0;i<nodes.length;i++){ids.push(nodes[i].getAttribute("data-message-id"))}' +
      'return {total:ids.length,unique:Object.keys(ids.reduce(function(m,id){m[id]=1;return m;},{})).length};');
    check('并发轮询不重复追加消息且不跨会话污染', race.total === race.unique, JSON.stringify(race));

    const dp = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await dp.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    await dp.eval('TRIP.ui.drawer({title:"弹簧测试",bodyHtml:"<p>拖拽关闭</p>",width:720});return true;');
    await sleep(30);
    const opening = await dp.eval(
      'var h=document.getElementById("trip-drawer");return {transform:getComputedStyle(h).transform,' +
      'visibility:getComputedStyle(h).visibility,backdrop:!!document.getElementById("trip-drawer-backdrop")};');
    check('抽屉首次打开有过渡且带模态遮罩',
      opening.visibility === 'visible' && opening.transform !== 'none' && opening.backdrop, JSON.stringify(opening));
    await sleep(420);
    const springConfig = await dp.eval('return TRIP.ui.springConfig || null;');
    check('拖拽弹簧参数为 1200/80 且零回弹',
      springConfig && springConfig.stiffness === 1200 && springConfig.damping === 80 && springConfig.bounce === 0,
      JSON.stringify(springConfig));
    const jitterHead = await dp.eval('var r=document.querySelector("#trip-drawer .drawer__head").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};');
    await dp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: jitterHead.x, y: jitterHead.y, button: 'left', buttons: 1, clickCount: 1 });
    await dp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: jitterHead.x + 8, y: jitterHead.y, button: 'left', buttons: 1 });
    await dp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: jitterHead.x + 8, y: jitterHead.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(450);
    const jitter = await dp.eval(
      'var h=document.getElementById("trip-drawer"),t=getComputedStyle(h).transform,x=t==="none"?0:new DOMMatrix(t).m41;' +
      'return {open:TRIP.ui.isDrawerOpen(),x:x};');
    check('抽屉末帧抖动不会误判为快速滑动关闭', jitter.open && Math.abs(jitter.x) < 0.5, JSON.stringify(jitter));
    if (!jitter.open) {
      await dp.eval('TRIP.ui.drawer({title:"弹簧测试",bodyHtml:"<p>拖拽关闭</p>",width:720});return true;');
      await sleep(450);
    }
    const head = await dp.eval('var r=document.querySelector("#trip-drawer .drawer__head").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};');
    await dp.eval(
      'window.__dragSamples=[];window.__dragTimer=setInterval(function(){' +
      'var h=document.getElementById("trip-drawer"),t=getComputedStyle(h).transform,x=0;' +
      'if(t&&t!=="none"){x=new DOMMatrix(t).m41;}window.__dragSamples.push(x);},8);return true;');
    await dp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: head.x, y: head.y, button: 'left', buttons: 1, clickCount: 1 });
    await dp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: head.x + 60, y: head.y, button: 'left', buttons: 1 });
    await shot(dp, 'UI-严格-抽屉拖拽-1440x900');
    await sleep(150);
    await dp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: head.x + 60, y: head.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(520);
    const settle = await dp.eval('clearInterval(window.__dragTimer);return window.__dragSamples;');
    const minSettle = Math.min.apply(null, settle);
    const maxSettle = Math.max.apply(null, settle);
    check('抽屉小幅拖拽释放后弹簧回位且无过冲',
      maxSettle >= 20 && minSettle >= -0.5 && maxSettle <= 60.5 && Math.abs(settle[settle.length - 1]) <= 0.5,
      JSON.stringify({ min: minSettle, max: maxSettle, end: settle[settle.length - 1], samples: settle.length }));

    const head2 = await dp.eval('var r=document.querySelector("#trip-drawer .drawer__head").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};');
    await dp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: head2.x, y: head2.y, button: 'left', buttons: 1, clickCount: 1 });
    await dp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: head2.x + 320, y: head2.y, button: 'left', buttons: 1 });
    await dp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: head2.x + 320, y: head2.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(700);
    const dismissed = await dp.eval('return {open:TRIP.ui.isDrawerOpen(),role:document.getElementById("trip-drawer").getAttribute("role")};');
    check('抽屉越过阈值后弹簧完成关闭', dismissed.open === false && !dismissed.role, JSON.stringify(dismissed));

    await dp.eval('TRIP.ui.drawer({title:"关闭过渡",bodyHtml:"<p>关闭</p>",width:720});return true;');
    await sleep(450);
    await dp.eval('document.querySelector("#trip-drawer .drawer__close").click();return true;');
    await sleep(50);
    const closing = await dp.eval('var h=document.getElementById("trip-drawer");return {visibility:getComputedStyle(h).visibility,transform:getComputedStyle(h).transform};');
    check('抽屉按钮关闭保留退出过渡', closing.visibility === 'visible' && closing.transform !== 'none', JSON.stringify(closing));
    await sleep(260);
    await dp.eval('TRIP.ui.drawer({title:"遮罩关闭",bodyHtml:"<p>遮罩</p>",width:720});return true;');
    await sleep(450);
    await dp.eval('document.getElementById("trip-drawer-backdrop").click();return true;');
    await sleep(260);
    const backdropClose = await dp.eval('return TRIP.ui.isDrawerOpen();');
    check('点击抽屉遮罩可关闭抽屉', backdropClose === false, String(backdropClose));

    /* ================= 侧栏状态与持久化 ================= */
    section('侧栏状态与持久化');

    /*
     * 断言前必须先清掉持久化偏好：后续任务一旦通过 setCollapsed 写入
     * trip.sidebar.collapsed，这里的「默认状态」断言就会依赖执行顺序。
     * 先开一个页面把键删干净，再开被测页面（模块只在加载时读一次偏好）。
     */
    const cleaner = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await cleaner.waitFor('document.readyState === "complete"', 20000);
    const cleared = await cleaner.eval(
      'try{localStorage.removeItem("trip.sidebar.collapsed");' +
      'return localStorage.getItem("trip.sidebar.collapsed")===null;}catch(e){return false;}');
    check('断言前已清除 trip.sidebar.collapsed 持久化偏好', cleared === true, String(cleared));

    const wide = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await wide.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    const wideState = await wide.eval(
      'return {api:!!TRIP.sidebarState,collapsed:document.documentElement.classList.contains("is-sidebar-collapsed"),' +
      'overlay:document.documentElement.classList.contains("is-sidebar-overlay"),drawer:document.documentElement.classList.contains("is-sidebar-drawer-open")};');
    check('1440 默认展开且状态模块已加载',
      wideState.api && !wideState.collapsed && !wideState.overlay && !wideState.drawer, JSON.stringify(wideState));

    const medium = await open(cdp, 'index.html', '', { w: 1000, h: 800 });
    await medium.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    const mediumState = await medium.eval(
      'return {collapsed:document.documentElement.classList.contains("is-sidebar-collapsed"),' +
      'overlay:document.documentElement.classList.contains("is-sidebar-overlay")};');
    check('1000 默认收起且仍为 rail', mediumState.collapsed && !mediumState.overlay, JSON.stringify(mediumState));

    const narrow = await open(cdp, 'index.html', '', { w: 390, h: 844 });
    await narrow.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    const narrowState = await narrow.eval(
      'return {collapsed:document.documentElement.classList.contains("is-sidebar-collapsed"),' +
      'overlay:document.documentElement.classList.contains("is-sidebar-overlay"),drawer:document.documentElement.classList.contains("is-sidebar-drawer-open")};');
    check('390 默认 overlay 且 drawer 关闭',
      !narrowState.collapsed && narrowState.overlay && !narrowState.drawer, JSON.stringify(narrowState));

    /* ---- 无持久化偏好时，同一页面 1440→1000→390→1440 的默认 class 必须实时变化 ---- */
    const live = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await live.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    /* 用 resize 计数等待事件真正派发，避免读到上一档的滞后状态 */
    await live.eval('window.__sbResizes=0;window.addEventListener("resize",function(){window.__sbResizes+=1;});return true;');
    const LIVE_STATE =
      'var de=document.documentElement,c=de.classList;' +
      'return {w:window.innerWidth,resizes:window.__sbResizes,' +
      'collapsed:c.contains("is-sidebar-collapsed"),overlay:c.contains("is-sidebar-overlay"),' +
      'drawer:c.contains("is-sidebar-drawer-open"),stored:localStorage.getItem("trip.sidebar.collapsed")};';
    const liveSteps = [await live.eval(LIVE_STATE)];
    await live.setViewport(1000, 800);
    await live.waitFor('window.__sbResizes >= 1', 8000);
    liveSteps.push(await live.eval(LIVE_STATE));
    await live.setViewport(390, 844);
    await live.waitFor('window.__sbResizes >= 2', 8000);
    liveSteps.push(await live.eval(LIVE_STATE));
    await live.setViewport(1440, 900);
    await live.waitFor('window.__sbResizes >= 3', 8000);
    liveSteps.push(await live.eval(LIVE_STATE));
    check('无持久化时 resize 1440→1000→390→1440 默认 class 实时变化',
      liveSteps[0].collapsed === false && liveSteps[0].overlay === false && liveSteps[0].drawer === false &&
      liveSteps[1].collapsed === true && liveSteps[1].overlay === false && liveSteps[1].drawer === false &&
      liveSteps[2].collapsed === false && liveSteps[2].overlay === true && liveSteps[2].drawer === false &&
      liveSteps[3].collapsed === false && liveSteps[3].overlay === false && liveSteps[3].drawer === false &&
      liveSteps.every(function (s) { return s.stored === null; }),
      JSON.stringify(liveSteps));

    /* ---- overlay 下 setCollapsed / toggleCollapsed 必须是空操作 ---- */
    const ov = await open(cdp, 'index.html', '', { w: 390, h: 844 });
    await ov.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    const overlayNoop = await ov.eval(
      'var s=TRIP.sidebarState,de=document.documentElement,c=de.classList;' +
      'var before=s.get();' +
      'var afterSet=s.setCollapsed(true);' +
      'var afterToggle=s.toggleCollapsed();' +
      'return {before:before,afterSet:afterSet,afterToggle:afterToggle,' +
      'collapsedClass:c.contains("is-sidebar-collapsed"),overlayClass:c.contains("is-sidebar-overlay"),' +
      'drawerClass:c.contains("is-sidebar-drawer-open"),stored:localStorage.getItem("trip.sidebar.collapsed")};');
    check('overlay 下 setCollapsed / toggleCollapsed 为空操作',
      overlayNoop.before.mode === 'overlay' && overlayNoop.before.collapsed === false &&
      overlayNoop.afterSet.mode === 'overlay' && overlayNoop.afterSet.collapsed === false &&
      overlayNoop.afterToggle.mode === 'overlay' && overlayNoop.afterToggle.collapsed === false &&
      overlayNoop.collapsedClass === false && overlayNoop.overlayClass === true &&
      overlayNoop.drawerClass === false && overlayNoop.stored === null,
      JSON.stringify(overlayNoop));

    /* ---- openDrawer / closeDrawer 与 get() 结构 ---- */
    const drawer = await ov.eval(
      'var s=TRIP.sidebarState,c=document.documentElement.classList;' +
      'var g=s.get();' +
      'var opened=s.openDrawer();' +
      'var openClass=c.contains("is-sidebar-drawer-open");' +
      'var closed=s.closeDrawer();' +
      'return {opened:opened,openClass:openClass,closed:closed,' +
      'closedClass:c.contains("is-sidebar-drawer-open"),' +
      'keys:Object.keys(g).sort().join(","),' +
      'types:[typeof g.mode,typeof g.collapsed,typeof g.drawerOpen].join(","),' +
      'api:["KEY","get","setCollapsed","toggleCollapsed","openDrawer","closeDrawer","isOverlay"]' +
      '.map(function(k){return typeof s[k];}).join(","),' +
      'key:s.KEY,isOverlay:s.isOverlay()};');
    check('openDrawer / closeDrawer 与 get() 结构符合契约',
      drawer.opened.drawerOpen === true && drawer.openClass === true &&
      drawer.closed.drawerOpen === false && drawer.closedClass === false &&
      drawer.keys === 'collapsed,drawerOpen,mode' && drawer.types === 'string,boolean,boolean' &&
      drawer.api === 'string,function,function,function,function,function,function' &&
      drawer.key === 'trip.sidebar.collapsed' && drawer.isOverlay === true,
      JSON.stringify(drawer));

    /* ---- rail 下 setCollapsed 写入值 + 跨页面读取 ---- */
    const store = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await store.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    const writeTrue = await store.eval(
      'var s=TRIP.sidebarState,c=document.documentElement.classList;' +
      'var railDrawer=s.openDrawer();' +
      'var state=s.setCollapsed(true);' +
      'return {state:state,cls:c.contains("is-sidebar-collapsed"),drawerCls:c.contains("is-sidebar-drawer-open"),' +
      'railDrawerOpen:railDrawer.drawerOpen,stored:localStorage.getItem("trip.sidebar.collapsed")};');
    check('rail 下 setCollapsed(true) 写入 "1" 且 class 生效',
      writeTrue.state.mode === 'rail' && writeTrue.state.collapsed === true && writeTrue.cls === true &&
      writeTrue.drawerCls === false && writeTrue.railDrawerOpen === false && writeTrue.stored === '1',
      JSON.stringify(writeTrue));

    const readTrue = await open(cdp, 'capture.html', '', { w: 1440, h: 900 });
    await readTrue.waitFor('document.querySelectorAll("#cap-tasks .task-card").length > 0', 20000);
    const crossTrue = await readTrue.eval(
      'var s=TRIP.sidebarState,c=document.documentElement.classList;' +
      'return {state:s.get(),cls:c.contains("is-sidebar-collapsed"),' +
      'stored:localStorage.getItem("trip.sidebar.collapsed")};');
    check('跨页面读取到 setCollapsed(true) 的持久化偏好（rail 保持真实值）',
      crossTrue.state.mode === 'rail' && crossTrue.state.collapsed === true && crossTrue.cls === true &&
      crossTrue.stored === '1', JSON.stringify(crossTrue));

    const readOverlay = await open(cdp, 'events.html', '', { w: 390, h: 844 });
    await readOverlay.waitFor('document.querySelectorAll("#list-region tbody tr").length > 0', 20000);
    const crossOverlay = await readOverlay.eval(
      'var s=TRIP.sidebarState,c=document.documentElement.classList;' +
      'return {state:s.get(),cls:c.contains("is-sidebar-collapsed"),overlayCls:c.contains("is-sidebar-overlay"),' +
      'stored:localStorage.getItem("trip.sidebar.collapsed")};');
    check('overlay 下即使持久化 collapsed=1，get().collapsed 与 class 均为 false',
      crossOverlay.state.mode === 'overlay' && crossOverlay.state.collapsed === false &&
      crossOverlay.cls === false && crossOverlay.overlayCls === true && crossOverlay.stored === '1',
      JSON.stringify(crossOverlay));

    const writeFalse = await store.eval(
      'var s=TRIP.sidebarState,c=document.documentElement.classList;' +
      'var state=s.setCollapsed(false);' +
      'return {state:state,cls:c.contains("is-sidebar-collapsed"),' +
      'stored:localStorage.getItem("trip.sidebar.collapsed")};');
    check('rail 下 setCollapsed(false) 写入 "0" 且 class 复位',
      writeFalse.state.mode === 'rail' && writeFalse.state.collapsed === false && writeFalse.cls === false &&
      writeFalse.stored === '0', JSON.stringify(writeFalse));

    const readFalse = await open(cdp, 'agent.html', '', { w: 1440, h: 900 });
    await readFalse.waitFor('document.querySelectorAll("#chat-log .msg").length > 0', 20000);
    const crossFalse = await readFalse.eval(
      'var s=TRIP.sidebarState,c=document.documentElement.classList;' +
      'return {state:s.get(),cls:c.contains("is-sidebar-collapsed"),' +
      'stored:localStorage.getItem("trip.sidebar.collapsed")};');
    check('跨页面读取到 setCollapsed(false) 的持久化偏好',
      crossFalse.state.mode === 'rail' && crossFalse.state.collapsed === false && crossFalse.cls === false &&
      crossFalse.stored === '0', JSON.stringify(crossFalse));

    /* ---- localStorage getter 抛错时 setCollapsed 不抛错且 class 正确 ---- */
    const guard = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await guard.waitFor('document.querySelectorAll("#ov-pipeline .pipeline-card").length === 6', 20000);
    const denied = await guard.eval(
      'var s=TRIP.sidebarState,c=document.documentElement.classList;' +
      'var desc=Object.getOwnPropertyDescriptor(window,"localStorage");' +
      'var blocked=false,threw=false,err=null;' +
      'Object.defineProperty(window,"localStorage",{configurable:true,get:function(){throw new Error("denied");}});' +
      'try{var probe=window.localStorage;}catch(e){blocked=true;}' +
      'var before=c.contains("is-sidebar-collapsed");' +
      'try{s.setCollapsed(true);}catch(e){threw=true;err=String(e);}' +
      'var afterTrue=c.contains("is-sidebar-collapsed");' +
      'try{s.setCollapsed(false);}catch(e){threw=true;err=String(e);}' +
      'var afterFalse=c.contains("is-sidebar-collapsed");' +
      'Object.defineProperty(window,"localStorage",desc);' +
      'return {blocked:blocked,threw:threw,err:err,before:before,afterTrue:afterTrue,afterFalse:afterFalse,' +
      'restored:typeof window.localStorage};');
    check('localStorage getter 抛错时 setCollapsed 不抛错且 class 正确',
      denied.blocked === true && denied.threw === false && denied.afterTrue === true &&
      denied.afterFalse === false && denied.restored === 'object', JSON.stringify(denied));

    /* 收尾：清掉本 section 写入的偏好，避免后续任务继承 */
    await cleaner.eval('try{localStorage.removeItem("trip.sidebar.collapsed");return true;}catch(e){return false;}');

    /* ================= Rail 布局、触发器与徽标 ================= */
    section('Rail 布局、触发器与徽标');
    const rail = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await rail.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await rail.waitFor('document.querySelector("[data-nav-count=events]:not([hidden])").textContent === "5"', 20000);
    const railBefore = await rail.eval(
      'var s=document.querySelector("#app-nav"),m=document.querySelector("#main"),r=s.getBoundingClientRect(),mr=m.getBoundingClientRect();' +
      'var count=document.querySelector("[data-nav-count=events]");' +
      'return {sidebarW:Math.round(r.width),mainW:Math.round(mr.width),count:count.textContent,countHidden:count.hasAttribute("hidden"),' +
      'toggle:!!s.querySelector("[data-sidebar-toggle]"),expanded:s.querySelector("[data-sidebar-toggle]").getAttribute("aria-expanded")};');
    check('展开态保留 216px 导航、完整主区和事件数字',
      railBefore.sidebarW === 216 && railBefore.count === '5' && !railBefore.countHidden && railBefore.toggle && railBefore.expanded === 'true',
      JSON.stringify(railBefore));
    await rail.click('#app-nav [data-sidebar-toggle]');
    /* 收起 = 文字淡出 150ms + 宽度 320ms，合计 470ms；留够余量再量终态 */
    await sleep(700);
    const railAfter = await rail.eval(
      'var s=document.querySelector("#app-nav"),m=document.querySelector("#main"),r=s.getBoundingClientRect(),mr=m.getBoundingClientRect();' +
      'var count=document.querySelector("[data-nav-count=events]"),link=count.closest(".nav-item");' +
      'return {sidebarW:Math.round(r.width),mainW:Math.round(mr.width),count:count.textContent,countVisible:getComputedStyle(count).display!=="none",' +
      'label:link.getAttribute("aria-label"),expanded:s.querySelector("[data-sidebar-toggle]").getAttribute("aria-expanded"),' +
      'textWhiteSpace:getComputedStyle(link.querySelector(".nav-item__text")).whiteSpace};');
    check('收起态为 68px rail，图标与红色数字仍可见',
      railAfter.sidebarW === 68 && railAfter.count === '5' && railAfter.countVisible && /事件中心/.test(railAfter.label) &&
      railAfter.expanded === 'false' && railAfter.textWhiteSpace === 'nowrap', JSON.stringify(railAfter));

    /* 收尾：触发器点击会写入持久化偏好，清掉避免后续任务继承 */
    await cleaner.eval('try{localStorage.removeItem("trip.sidebar.collapsed");return true;}catch(e){return false;}');

    /* ================= 展开/收起动效与连续切换 ================= */
    section('展开/收起动效与连续切换');

    /*
     * 每一段都先清掉持久化偏好：页面必须从「展开态」起步，
     * 时序断言才不依赖上一段点击留下的值。
     */
    const CLEAR_PREF = 'try{localStorage.removeItem("trip.sidebar.collapsed");return true;}catch(e){return false;}';

    /* 按属性名取过渡时长：transitionDuration 是逗号列表，必须和 transitionProperty 对位 */
    const DUR_OF = 'function durOf(cs,prop){var ps=String(cs.transitionProperty||"").split(","),' +
      'ds=String(cs.transitionDuration||"").split(",");' +
      'for(var i=0;i<ps.length;i++){if(ps[i].replace(/\\s+/g,"")===prop){' +
      'return String(ds[i]===undefined?ds[ds.length-1]:ds[i]).replace(/\\s+/g,"");}}return "";}';

    /* 1) 收起：文字先淡出 150ms，宽度才从 216px 收窄到 68px */
    await cleaner.eval(CLEAR_PREF);
    const anim = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await anim.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await anim.eval('window.__sidebarSamples=[];window.__sidebarTimer=setInterval(function(){' +
      'var s=document.querySelector("#app-nav").getBoundingClientRect();window.__sidebarSamples.push(Math.round(s.width));},16);return true;');
    await anim.click('#app-nav [data-sidebar-toggle]');
    await sleep(700);
    const collapseAnim = await anim.eval('clearInterval(window.__sidebarTimer);return window.__sidebarSamples;');
    check('收起先保持宽度再缩窄', collapseAnim[0] >= 210 && collapseAnim[collapseAnim.length - 1] === 68 &&
      collapseAnim.some(function (w) { return w > 68 && w < 216; }), JSON.stringify(collapseAnim));

    /* 1b) 精确时序：宽度 320ms + 延迟 150ms，文字淡出 150ms（只打印不算，必须断言） */
    const collapseTiming = await anim.eval(DUR_OF +
      'var cs=getComputedStyle(document.querySelector("#app-nav")),text=getComputedStyle(document.querySelector(".nav-item__text"));' +
      'return {duration:cs.transitionDuration,delay:cs.transitionDelay,textOpacityDur:durOf(text,"opacity")};');
    check('收起侧栏宽度过渡精确为 320ms 且延迟 150ms，文字淡出 150ms',
      collapseTiming.duration === '0.32s, 0.32s' && collapseTiming.delay === '0.15s, 0.15s' &&
      collapseTiming.textOpacityDur === '0.15s', JSON.stringify(collapseTiming));

    /* 1c) 宽度保持期（150ms）内图标与事件数字不得提前跳位，且必须始终可见 */
    await cleaner.eval(CLEAR_PREF);
    const hold = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await hold.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await hold.waitFor('document.querySelector("[data-nav-count=events]:not([hidden])").textContent === "5"', 20000);
    await hold.eval('window.__hold=[];window.__holdTimer=setInterval(function(){' +
      'var nav=document.querySelector("#app-nav"),item=document.querySelector(".nav-item[data-nav-key=events]");' +
      'var icon=item.querySelector(".nav-item__icon"),count=item.querySelector(".nav-item__count");' +
      'var ir=icon.getBoundingClientRect(),cr=count.getBoundingClientRect(),ccs=getComputedStyle(count);' +
      'window.__hold.push({t:Date.now(),collapsed:document.documentElement.classList.contains("is-sidebar-collapsed"),' +
      'w:Math.round(nav.getBoundingClientRect().width),' +
      'iconL:Math.round(ir.left*10)/10,iconW:Math.round(ir.width*10)/10,' +
      'countL:Math.round(cr.left*10)/10,countT:Math.round(cr.top*10)/10,countR:Math.round(cr.right*10)/10,' +
      'countW:Math.round(cr.width*10)/10,countPos:ccs.position,countDisplay:ccs.display});},16);return true;');
    await hold.click('#app-nav [data-sidebar-toggle]');
    await sleep(700);
    const holdSamples = await hold.eval('clearInterval(window.__holdTimer);return window.__hold;');
    const holdStart = holdSamples.findIndex(function (s) { return s.collapsed; });
    const holdBase = holdStart < 0 ? null : holdSamples[holdStart];
    /* 点击后 120ms 内的采样全部落在宽度保持期（过渡 150ms 后才起步） */
    const holdWindow = holdBase ? holdSamples.slice(holdStart).filter(function (s) { return s.t - holdBase.t < 120; }) : [];
    const holdLast = holdSamples[holdSamples.length - 1];
    const holdStable = holdWindow.length >= 4 && holdWindow.every(function (s) {
      return s.w === holdBase.w && s.iconL === holdBase.iconL &&
        s.countL === holdBase.countL && s.countT === holdBase.countT &&
        s.countR === holdBase.countR && s.countW === holdBase.countW;
    });
    const holdVisible = holdSamples.every(function (s) {
      return s.iconW > 0 && s.countW > 0 && s.countDisplay !== 'none';
    });
    const holdAbsolute = holdSamples.every(function (s) { return s.countPos === 'absolute'; });
    check('收起宽度保持期内图标与事件数字不提前跳位且始终可见',
      holdStable && holdVisible && holdAbsolute && holdBase.w === 216 &&
      holdLast.w === 68 && holdLast.countT < holdBase.countT,
      JSON.stringify({ base: holdBase, window: holdWindow, last: holdLast }));

    /* 2) 主内容宽度必须与侧栏同步：任意一帧 侧栏 + 主区 == 文档宽 */
    await cleaner.eval(CLEAR_PREF);
    const syncAnim = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await syncAnim.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await syncAnim.eval('window.__syncSamples=[];window.__syncTimer=setInterval(function(){' +
      'var s=document.querySelector("#app-nav").getBoundingClientRect(),m=document.querySelector("#main").getBoundingClientRect();' +
      'window.__syncSamples.push([Math.round(s.width),Math.round(m.width),document.documentElement.clientWidth]);},16);return true;');
    await syncAnim.click('#app-nav [data-sidebar-toggle]');
    await sleep(700);
    const syncSamples = await syncAnim.eval('clearInterval(window.__syncTimer);return window.__syncSamples;');
    check('收起过程中主内容宽度与侧栏逐帧同步',
      syncSamples.length > 10 && syncSamples.every(function (s) { return Math.abs(s[0] + s[1] - s[2]) <= 2; }) &&
      syncSamples.some(function (s) { return s[0] > 68 && s[0] < 216; }), JSON.stringify(syncSamples.slice(0, 8)));

    /* 3) 展开：分组标题延迟 80ms，菜单文字按 --nav-index 逐项错开 35ms */
    await cleaner.eval(CLEAR_PREF);
    const expand = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await expand.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await expand.eval('TRIP.sidebarState.setCollapsed(true);return true;');
    /* 收起动画合计 470ms（150ms 保持 + 320ms 收窄）：必须等它完全结束再点，
       否则量到的是收起中途的样式，展开时序断言会失真 */
    await sleep(520);
    await expand.click('#app-nav [data-sidebar-toggle]');
    await sleep(500);
    const expandAnim = await expand.eval(
      'var label=document.querySelector(".app-sidebar__label"),first=document.querySelector(".nav-item__text"),second=document.querySelectorAll(".nav-item__text")[1];' +
      'var toggleText=document.querySelector(".app-sidebar__toggle-text"),nav=document.querySelector("#app-nav"),ncs=getComputedStyle(nav);' +
      'return {labelDelay:getComputedStyle(label).transitionDelay,firstDelay:getComputedStyle(first).transitionDelay,' +
      'secondDelay:getComputedStyle(second).transitionDelay,toggleDelay:getComputedStyle(toggleText).transitionDelay,' +
      'duration:ncs.transitionDuration,delay:ncs.transitionDelay};');
    check('展开分组标题延迟 80ms，菜单文字逐项错开 35ms',
      /0\.08s/.test(expandAnim.labelDelay) && /0\.08s/.test(expandAnim.firstDelay) && /0\.115s/.test(expandAnim.secondDelay),
      JSON.stringify(expandAnim));

    /* 3b) 精确时序：展开宽度 360ms 且无延迟；触发器文案与分组标题同为 80ms 延迟 */
    check('展开侧栏宽度过渡精确为 360ms 且无延迟，触发器文案延迟 80ms',
      expandAnim.duration === '0.36s, 0.36s' && expandAnim.delay === '0s, 0s' &&
      /0\.08s/.test(expandAnim.toggleDelay), JSON.stringify(expandAnim));

    /* 4) 连续切换 20 次：终态稳定、无文字换行、无残留 transitioning、active 在动画结束后恢复 */
    await cleaner.eval(CLEAR_PREF);
    const toggle = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await toggle.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    for (let i = 0; i < 20; i++) {
      await toggle.click('#app-nav [data-sidebar-toggle]');
      await sleep(i % 2 ? 90 : 420);
    }
    await sleep(700);
    const stable = await toggle.eval(
      'var s=document.querySelector("#app-nav"),r=s.getBoundingClientRect(),texts=s.querySelectorAll(".nav-item__text");' +
      'var wrapped=0;for(var i=0;i<texts.length;i++){if(texts[i].getBoundingClientRect().height>parseFloat(getComputedStyle(texts[i]).fontSize)*2.2){wrapped+=1;}}' +
      'return {width:Math.round(r.width),wrapped:wrapped,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,' +
      'transitioning:document.documentElement.classList.contains("is-sidebar-transitioning"),active:document.querySelector(".nav-item.is-active").getAttribute("data-nav-key")};');
    check('连续切换 20 次终态稳定且无文字换行',
      (stable.width === 68 || stable.width === 216) && stable.wrapped === 0 && stable.overflow <= 1 &&
      !stable.transitioning && stable.active === 'index', JSON.stringify(stable));

    /* 5) change 抛错时仍必须摘掉 is-sidebar-transitioning，否则 active 高亮永久消失 */
    await cleaner.eval(CLEAR_PREF);
    const boom = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await boom.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await boom.eval('var s=TRIP.sidebarState;s.__orig=s.toggleCollapsed;' +
      's.toggleCollapsed=function(){throw new Error("boom");};return true;');
    await boom.click('#app-nav [data-sidebar-toggle]');
    const boomDuring = await boom.eval('return document.documentElement.classList.contains("is-sidebar-transitioning");');
    /* 700ms 后摘 class，active 底色再用 140ms 淡回：900ms 才量得到完全恢复的终值 */
    await sleep(900);
    const boomAfter = await boom.eval(
      'var a=document.querySelector(".nav-item.is-active"),cs=getComputedStyle(a);' +
      'return {transitioning:document.documentElement.classList.contains("is-sidebar-transitioning"),' +
      'active:a.getAttribute("data-nav-key"),bg:cs.backgroundColor};');
    check('change 抛错时仍会摘掉 is-sidebar-transitioning 并恢复 active 高亮',
      boomDuring === true && boomAfter.transitioning === false && boomAfter.active === 'index' &&
      boomAfter.bg === 'rgb(234, 242, 253)', JSON.stringify({ during: boomDuring, after: boomAfter }));

    /* 收尾：清掉本 section 写入的偏好，避免后续任务继承 */
    await cleaner.eval(CLEAR_PREF);

    /* ================= Rail reduced-motion ================= */
    section('Rail reduced-motion');

    /*
     * 规格 8.5 / 13：reduced-motion 下取消宽度动画、位移与 stagger，
     * 只保留约 120ms 的透明度切换；最终状态与持久化行为不变。
     *   - 不得挂 is-sidebar-transitioning（runSidebarTransition 在 reduced 下不挂 class）
     *   - sidebar / main 不得再声明 width / flex-basis 过渡
     *   - 菜单文字不得有 transform 动画（computed transform 必须是 none）
     *   - 终态宽度必须直接落定：216 → 68 → 216，采样里不得出现中间值
     * 先清持久化偏好，保证页面从展开态起步。
     */
    await cleaner.eval(CLEAR_PREF);
    const rmRail = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await rmRail.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await rmRail.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    /* 必须先确认模拟真的生效，否则后面的「无动画」断言会变成空断言 */
    await rmRail.waitFor('window.matchMedia("(prefers-reduced-motion: reduce)").matches === true', 8000);

    /* MutationObserver 记录 class 是否出现过 is-sidebar-transitioning；采样器记录宽度轨迹 */
    await rmRail.eval(
      'window.__rmSeen=false;' +
      'window.__rmMo=new MutationObserver(function(){' +
      'if(document.documentElement.classList.contains("is-sidebar-transitioning")){window.__rmSeen=true;}});' +
      'window.__rmMo.observe(document.documentElement,{attributes:true,attributeFilter:["class"]});' +
      'window.__rmWidths=[];' +
      'window.__rmTimer=setInterval(function(){' +
      'window.__rmWidths.push(Math.round(document.getElementById("app-nav").getBoundingClientRect().width));},16);' +
      'return true;');

    const RM_STATE =
      'var nav=document.getElementById("app-nav"),main=document.getElementById("main");' +
      'var ncs=getComputedStyle(nav),mcs=getComputedStyle(main);' +
      'var text=nav.querySelector(".nav-item__text"),tcs=getComputedStyle(text);' +
      'var label=nav.querySelector(".app-sidebar__label"),lcs=getComputedStyle(label);' +
      'return {reduced:window.matchMedia("(prefers-reduced-motion: reduce)").matches,' +
      'transitioning:document.documentElement.classList.contains("is-sidebar-transitioning"),' +
      'collapsed:document.documentElement.classList.contains("is-sidebar-collapsed"),' +
      'sidebarW:Math.round(nav.getBoundingClientRect().width),' +
      'mainW:Math.round(main.getBoundingClientRect().width),' +
      'docW:document.documentElement.clientWidth,' +
      'sidebarProp:ncs.transitionProperty,sidebarDur:ncs.transitionDuration,sidebarDelay:ncs.transitionDelay,' +
      'mainProp:mcs.transitionProperty,mainDur:mcs.transitionDuration,' +
      'textProp:tcs.transitionProperty,textDur:tcs.transitionDuration,textTransform:tcs.transform,' +
      'labelProp:lcs.transitionProperty,labelTransform:lcs.transform};';

    const rmBefore = await rmRail.eval(RM_STATE);
    await rmRail.click('#app-nav [data-sidebar-toggle]');
    /* 点击后立刻读一次：非 reduced 路径此时 class 仍在（700ms 后才摘），这里是硬断言 */
    const rmDuring = await rmRail.eval('return document.documentElement.classList.contains("is-sidebar-transitioning");');
    await sleep(600);
    const rmCollapsed = await rmRail.eval(RM_STATE);
    await rmRail.click('#app-nav [data-sidebar-toggle]');
    await sleep(500);
    const rmExpanded = await rmRail.eval(
      'clearInterval(window.__rmTimer);window.__rmMo.disconnect();' +
      'var nav=document.getElementById("app-nav"),main=document.getElementById("main");' +
      'return {seen:window.__rmSeen,widths:window.__rmWidths,' +
      'reduced:window.matchMedia("(prefers-reduced-motion: reduce)").matches,' +
      'transitioning:document.documentElement.classList.contains("is-sidebar-transitioning"),' +
      'collapsed:document.documentElement.classList.contains("is-sidebar-collapsed"),' +
      'sidebarW:Math.round(nav.getBoundingClientRect().width),' +
      'mainW:Math.round(main.getBoundingClientRect().width),' +
      'docW:document.documentElement.clientWidth};');

    check('reduced-motion 下切换 rail 不添加 is-sidebar-transitioning',
      rmBefore.reduced === true && rmBefore.transitioning === false && rmDuring === false &&
      rmCollapsed.transitioning === false && rmExpanded.seen === false && rmExpanded.transitioning === false,
      JSON.stringify({ before: rmBefore.transitioning, during: rmDuring, collapsed: rmCollapsed.transitioning,
        seen: rmExpanded.seen, after: rmExpanded.transitioning }));

    const rmNoWidthTransition =
      rmCollapsed.reduced === true &&
      !/width|flex-basis/.test(rmCollapsed.sidebarProp) &&
      rmCollapsed.mainProp === 'none' &&
      String(rmCollapsed.mainDur).split(',').every(function (v) { return parseFloat(v) === 0; }) &&
      !/transform/.test(rmCollapsed.textProp) && rmCollapsed.textTransform === 'none' &&
      !/transform/.test(rmCollapsed.labelProp) && rmCollapsed.labelTransform === 'none' &&
      rmExpanded.widths.length > 4 &&
      rmExpanded.widths.every(function (w) { return w === 216 || w === 68; });
    check('reduced-motion 下 sidebar / main 无宽度过渡且文字无 transform 动画',
      rmNoWidthTransition,
      JSON.stringify({ sidebarProp: rmCollapsed.sidebarProp, sidebarDur: rmCollapsed.sidebarDur,
        sidebarDelay: rmCollapsed.sidebarDelay, mainProp: rmCollapsed.mainProp, mainDur: rmCollapsed.mainDur,
        textProp: rmCollapsed.textProp, textDur: rmCollapsed.textDur, textTransform: rmCollapsed.textTransform,
        labelTransform: rmCollapsed.labelTransform, widths: rmExpanded.widths }));

    check('reduced-motion 下切换终态宽度正确（216→68→216，无中间值）',
      rmBefore.sidebarW === 216 && rmCollapsed.sidebarW === 68 && rmCollapsed.collapsed === true &&
      Math.abs(rmCollapsed.mainW + rmCollapsed.sidebarW - rmCollapsed.docW) <= 2 &&
      rmExpanded.sidebarW === 216 && rmExpanded.collapsed === false &&
      Math.abs(rmExpanded.mainW + rmExpanded.sidebarW - rmExpanded.docW) <= 2 &&
      rmExpanded.widths.indexOf(68) >= 0 && rmExpanded.widths[rmExpanded.widths.length - 1] === 216,
      JSON.stringify({ before: rmBefore.sidebarW, collapsed: rmCollapsed.sidebarW,
        expanded: rmExpanded.sidebarW, mainW: [rmCollapsed.mainW, rmExpanded.mainW],
        docW: rmExpanded.docW }));

    /* 收尾：清掉本 section 写入的偏好，避免后续任务继承 */
    await cleaner.eval(CLEAR_PREF);

    /* ================= 窄屏 overlay 抽屉 ================= */
    section('窄屏 overlay 抽屉');

    const overlay = await open(cdp, 'index.html', '', { w: 390, h: 844 });
    await overlay.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    const overlayClosed = await overlay.eval(
      'var s=document.querySelector("#app-nav"),r=s.getBoundingClientRect();' +
      'return {trigger:!!document.querySelector("#topbar-sidebar-toggle"),backdrop:!!document.querySelector("#sidebar-backdrop"),' +
      'left:Math.round(r.left),visibility:getComputedStyle(s).visibility,mainW:Math.round(document.querySelector("#main").getBoundingClientRect().width)};');
    check('390 侧栏默认离屏且主内容不被挤压',
      overlayClosed.trigger && overlayClosed.backdrop && overlayClosed.left < 0 && overlayClosed.visibility === 'hidden' &&
      overlayClosed.mainW === 390, JSON.stringify(overlayClosed));
    await overlay.click('#topbar-sidebar-toggle');
    await sleep(300);
    const overlayOpen = await overlay.eval(
      'var s=document.querySelector("#app-nav"),r=s.getBoundingClientRect();' +
      'return {left:Math.round(r.left),width:Math.round(r.width),visibility:getComputedStyle(s).visibility,' +
      'expanded:document.querySelector("#topbar-sidebar-toggle").getAttribute("aria-expanded"),' +
      'scrollLock:document.documentElement.classList.contains("is-sidebar-drawer-open")};');
    check('390 打开 overlay 后导航可见且不挤压主内容',
      overlayOpen.left === 0 && overlayOpen.width <= 336 && overlayOpen.visibility === 'visible' &&
      overlayOpen.expanded === 'true' && overlayOpen.scrollLock, JSON.stringify(overlayOpen));
    check('390 下 overlay 宽度精确为 280px', overlayOpen.width === 280, JSON.stringify(overlayOpen));
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await sleep(300);
    check('Escape 关闭 overlay', (await overlay.eval('return TRIP.sidebarState.get().drawerOpen;')) === false);

    /* ---- 打开期间的遮罩、页面滚动锁与顶栏按钮无障碍状态 ---- */
    await overlay.click('#topbar-sidebar-toggle');
    await sleep(300);
    const overlayParts = await overlay.eval(
      'var bd=document.getElementById("sidebar-backdrop"),bcs=getComputedStyle(bd),br=bd.getBoundingClientRect();' +
      'var nav=document.getElementById("app-nav"),nr=nav.getBoundingClientRect();' +
      'return {backdropVisibility:bcs.visibility,backdropOpacity:Number(bcs.opacity),backdropTop:Math.round(br.top),' +
      'navTop:Math.round(nr.top),navBottom:Math.round(nr.bottom),navHeight:Math.round(nr.height),' +
      'bodyOverflow:getComputedStyle(document.body).overflow,' +
      'triggerLabel:document.getElementById("topbar-sidebar-toggle").getAttribute("aria-label"),' +
      'triggerTitle:document.getElementById("topbar-sidebar-toggle").getAttribute("title"),' +
      'controls:document.getElementById("topbar-sidebar-toggle").getAttribute("aria-controls"),' +
      'closeLabel:document.querySelector("#app-nav [data-sidebar-toggle]").getAttribute("aria-label"),' +
      'closeDisplay:getComputedStyle(document.querySelector("#app-nav [data-sidebar-toggle]")).display};');
    check('遮罩位于顶栏下方、打开时锁定页面滚动且按钮语义正确',
      overlayParts.backdropVisibility === 'visible' && overlayParts.backdropOpacity === 1 &&
      overlayParts.backdropTop === 56 && overlayParts.navTop === 56 &&
      overlayParts.bodyOverflow === 'hidden' && overlayParts.triggerLabel === '关闭导航' &&
      overlayParts.controls === 'app-nav' && overlayParts.closeLabel === '关闭导航' &&
      overlayParts.closeDisplay !== 'none', JSON.stringify(overlayParts));
    check('顶栏菜单触发器带 title 且与 aria-label 同源',
      overlayParts.triggerTitle === '关闭导航', JSON.stringify(overlayParts));

    /*
     * ---- overlay 打开态：事件中心数字 5 必须可见（规格 5.1 / 13）----
     * 只读断言：此时抽屉正开着，量完不改变任何状态，不影响后面的隔离与证据段落。
     * 三条硬要求：文本为 5、真的可见（未 hidden / display / visibility，且盒子有尺寸）、
     * 链接 aria-label 含「事件中心」。
     */
    await overlay.waitFor('document.querySelector("[data-nav-count=events]:not([hidden])").textContent === "5"', 20000);
    const overlayBadge = await overlay.eval(
      'var nav=document.getElementById("app-nav");' +
      'var c=document.querySelector("[data-nav-count=events]"),link=c?c.closest(".nav-item"):null;' +
      'var r=c?c.getBoundingClientRect():null,cs=c?getComputedStyle(c):null;' +
      'return {open:TRIP.sidebarState.get().drawerOpen,inNav:!!(c&&nav.contains(c)),' +
      'text:c?c.textContent:null,hidden:c?c.hasAttribute("hidden"):true,' +
      'display:cs?cs.display:"none",visibility:cs?cs.visibility:"hidden",opacity:cs?cs.opacity:"0",' +
      'width:r?Math.round(r.width):0,height:r?Math.round(r.height):0,' +
      'label:link?link.getAttribute("aria-label"):null};');
    check('overlay 打开态事件中心数字 5 可见且 aria-label 含事件中心',
      overlayBadge.open === true && overlayBadge.inNav === true && overlayBadge.text === '5' &&
      overlayBadge.hidden === false && overlayBadge.display !== 'none' &&
      overlayBadge.visibility === 'visible' && Number(overlayBadge.opacity) > 0 &&
      overlayBadge.width > 0 && overlayBadge.height > 0 &&
      /事件中心/.test(overlayBadge.label || ''), JSON.stringify(overlayBadge));
    /* 高度必须由 top + bottom 决定：navBottom 必须贴到视口底，不能被 100vh 截断 */
    check('overlay 高度由 top+bottom 决定并贴到视口底部（关闭按钮不被 100vh 裁掉）',
      overlayParts.navBottom === 844 && overlayParts.navHeight === 788, JSON.stringify(overlayParts));

    /* ---- 背景隔离：主内容 / skip-link / 顶栏背景控件必须 aria-hidden + inert，菜单触发器例外 ---- */
    const ISO_EXPR =
      'var nodes=[];var main=document.querySelector(".app-main");if(main){nodes.push(main);}' +
      'var skips=document.querySelectorAll(".skip-link");for(var i=0;i<skips.length;i++){nodes.push(skips[i]);}' +
      'var kids=document.querySelector(".app-topbar").children;' +
      'for(var j=0;j<kids.length;j++){if(kids[j].id!=="topbar-sidebar-toggle"){nodes.push(kids[j]);}}' +
      'var bad=[];for(var k=0;k<nodes.length;k++){var n=nodes[k];' +
      'if(n.getAttribute("aria-hidden")!=="true"||!("inert" in n)||n.inert!==true){bad.push(n.id||n.className);}}' +
      'var t=document.getElementById("topbar-sidebar-toggle");' +
      'return {count:nodes.length,bad:bad,triggerHidden:t.getAttribute("aria-hidden"),' +
      'triggerInert:("inert" in t)?!!t.inert:null};';
    const isoOpen = await overlay.eval(ISO_EXPR);
    check('overlay 打开时背景被 aria-hidden + inert 隔离且菜单触发器保持可交互',
      isoOpen.count >= 6 && isoOpen.bad.length === 0 &&
      isoOpen.triggerHidden === null && isoOpen.triggerInert === false, JSON.stringify(isoOpen));

    /* ---- 顶栏刷新在抽屉打开时不可点击（真实鼠标点击 + pointer-events 兜底） ---- */
    await overlay.eval('window.__refreshClicks=0;' +
      'document.getElementById("topbar-refresh").addEventListener("click",function(){window.__refreshClicks+=1;});return true;');
    const refreshPos = await overlay.eval('var n=document.getElementById("topbar-refresh"),r=n.getBoundingClientRect();' +
      'return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),' +
      'pe:getComputedStyle(n).pointerEvents,w:Math.round(r.width)};');
    await overlay.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: refreshPos.x, y: refreshPos.y, button: 'left', buttons: 1, clickCount: 1 });
    await overlay.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: refreshPos.x, y: refreshPos.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(200);
    const refreshBlocked = await overlay.eval('return {clicks:window.__refreshClicks,open:TRIP.sidebarState.get().drawerOpen};');
    check('overlay 打开时顶栏刷新不可点击',
      refreshPos.w > 0 && refreshPos.pe === 'none' && refreshBlocked.clicks === 0 && refreshBlocked.open === true,
      JSON.stringify({ pos: refreshPos, result: refreshBlocked }));

    /* ---- 真实鼠标点击遮罩可见区域（x > 侧栏宽度）关闭 overlay ---- */
    const backdropPos = await overlay.eval('var r=document.getElementById("app-nav").getBoundingClientRect();' +
      'var w=Math.round(r.width);' +
      'return {sidebarW:w,x:Math.round(w+(window.innerWidth-w)/2),y:Math.round(window.innerHeight/2)};');
    await overlay.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: backdropPos.x, y: backdropPos.y, button: 'left', buttons: 1, clickCount: 1 });
    await overlay.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: backdropPos.x, y: backdropPos.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(300);
    const afterBackdrop = await overlay.eval('return TRIP.sidebarState.get().drawerOpen;');
    check('真实鼠标点击遮罩可见区域（x > 侧栏宽度）关闭 overlay',
      backdropPos.x > backdropPos.sidebarW && afterBackdrop === false, JSON.stringify(backdropPos));

    /* ---- 关闭后背景隔离必须完整恢复，且顶栏刷新重新可点 ---- */
    const isoClosed = await overlay.eval(
      'var bad=[];var list=document.querySelectorAll(".app-main,.skip-link,.app-topbar > *");' +
      'for(var i=0;i<list.length;i++){var n=list[i];' +
      'if(n.getAttribute("aria-hidden")==="true"||(("inert" in n)&&n.inert===true)){bad.push(n.id||n.className);}}' +
      'return {bad:bad,refreshPe:getComputedStyle(document.getElementById("topbar-refresh")).pointerEvents};');
    await overlay.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: refreshPos.x, y: refreshPos.y, button: 'left', buttons: 1, clickCount: 1 });
    await overlay.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: refreshPos.x, y: refreshPos.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(300);
    const refreshRestored = await overlay.eval('return window.__refreshClicks;');
    check('关闭 overlay 后背景 aria-hidden / inert 完整恢复且顶栏刷新恢复可点',
      isoClosed.bad.length === 0 && isoClosed.refreshPe === 'auto' && refreshRestored === 1,
      JSON.stringify({ iso: isoClosed, clicks: refreshRestored }));

    /* ---- 侧栏底部关闭按钮 ---- */
    await overlay.click('#topbar-sidebar-toggle');
    await sleep(300);
    await overlay.click('#app-nav [data-sidebar-toggle]');
    await sleep(300);
    check('侧栏底部关闭按钮可关闭 overlay',
      (await overlay.eval('return TRIP.sidebarState.get().drawerOpen;')) === false);

    /* ---- 焦点：真实鼠标点击打开 → 焦点进入导航；关闭后归还顶栏按钮 ---- */
    const trig = await overlay.eval('var r=document.getElementById("topbar-sidebar-toggle").getBoundingClientRect();' +
      'return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};');
    await overlay.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: trig.x, y: trig.y, button: 'left', buttons: 1, clickCount: 1 });
    await overlay.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: trig.x, y: trig.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(320);
    const focusIn = await overlay.eval(
      'var a=document.activeElement,nav=document.getElementById("app-nav");' +
      'return {open:TRIP.sidebarState.get().drawerOpen,inNav:!!(a&&nav.contains(a)),key:a?a.getAttribute("data-nav-key"):null};');
    check('打开 overlay 后焦点进入导航', focusIn.open === true && focusIn.inNav === true, JSON.stringify(focusIn));

    /* ---- 硬焦点范围：范围 = 顶栏触发器 + #app-nav，范围外 Tab 必须 preventDefault 并拉回首项 ---- */
    const SCOPE_POS =
      'var trig=document.getElementById("topbar-sidebar-toggle"),nav=document.getElementById("app-nav");' +
      'var a=document.activeElement;' +
      'var list=[trig].concat(Array.prototype.slice.call(nav.querySelectorAll("a[href],button:not([disabled])")));' +
      'return {inScope:(a===trig)||!!(nav&&nav.contains(a)),idx:list.indexOf(a),len:list.length,' +
      'key:a&&a.getAttribute?a.getAttribute("data-nav-key"):null};';
    const TAB_KEY = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 };
    const outsideTrap = await overlay.eval(
      'if(document.activeElement&&document.activeElement.blur){document.activeElement.blur();}' +
      'var wasBody=document.activeElement===document.body;' +
      'var ev=new KeyboardEvent("keydown",{key:"Tab",bubbles:true,cancelable:true});' +
      'document.body.dispatchEvent(ev);' +
      'var trig=document.getElementById("topbar-sidebar-toggle");' +
      'return {wasBody:wasBody,prevented:ev.defaultPrevented,isFirst:document.activeElement===trig};');
    check('焦点在范围外时 Tab 被 preventDefault 并拉回范围首项',
      outsideTrap.wasBody === true && outsideTrap.prevented === true && outsideTrap.isFirst === true,
      JSON.stringify(outsideTrap));

    /* 真实 Tab / Shift+Tab：超出范围长度后仍必须留在范围内并首尾循环 */
    const forward = [];
    for (let i = 0; i < 16; i++) {
      await overlay.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, TAB_KEY));
      await overlay.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, TAB_KEY));
      forward.push(await overlay.eval(SCOPE_POS));
    }
    const backward = [];
    for (let i = 0; i < 16; i++) {
      await overlay.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', modifiers: 8 }, TAB_KEY));
      await overlay.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp', modifiers: 8 }, TAB_KEY));
      backward.push(await overlay.eval(SCOPE_POS));
    }
    const forwardOk = forward.every((p) => p.inScope === true && p.idx >= 0);
    const backwardOk = backward.every((p) => p.inScope === true && p.idx >= 0);
    const scopeLen = forward[0].len;
    const forwardWrap = forward.some((p, i) => i > 0 && p.idx === 0 && forward[i - 1].idx === scopeLen - 1);
    const backwardWrap = backward.some((p, i) => i > 0 && p.idx === scopeLen - 1 && backward[i - 1].idx === 0);
    check('真实 Tab / Shift+Tab 无法逃出抽屉范围且首尾循环',
      forwardOk && backwardOk && forwardWrap && backwardWrap &&
      new Set(forward.map((p) => p.idx)).size === scopeLen &&
      new Set(backward.map((p) => p.idx)).size === scopeLen,
      JSON.stringify({ len: scopeLen, forward: forward.map((p) => p.idx), backward: backward.map((p) => p.idx) }));

    /* ---- 焦点归还：Escape 关闭后回到顶栏按钮 ---- */
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await sleep(300);
    const focusBack = await overlay.eval(
      'var a=document.activeElement;' +
      'return {open:TRIP.sidebarState.get().drawerOpen,isTrigger:!!(a&&a.id==="topbar-sidebar-toggle"),' +
      'title:document.getElementById("topbar-sidebar-toggle").getAttribute("title")};');
    check('关闭 overlay 后焦点归还顶栏菜单按钮', focusBack.open === false && focusBack.isTrigger === true, JSON.stringify(focusBack));
    check('关闭后顶栏菜单触发器 title 回到「打开导航」', focusBack.title === '打开导航', JSON.stringify(focusBack));

    /* ---- Escape 让位：存在弹窗时不得关闭 overlay ---- */
    await overlay.click('#topbar-sidebar-toggle');
    await sleep(300);
    await overlay.eval('TRIP.ui.modal({title:"让位测试",bodyHtml:"<p>弹窗优先</p>",actions:[{label:"取消",kind:"ghost"}]});return true;');
    await sleep(200);
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await sleep(300);
    const escModal = await overlay.eval('return {drawer:TRIP.sidebarState.get().drawerOpen,modal:document.querySelectorAll(".modal").length};');
    check('存在弹窗时 Escape 让位给弹窗且 overlay 保持打开', escModal.drawer === true && escModal.modal === 0,
      JSON.stringify(escModal));
    await overlay.eval('TRIP.ui.closeAllModals();return true;');

    /* ---- Escape 让位：存在右侧详情抽屉时不得关闭 overlay ---- */
    await overlay.eval('TRIP.ui.drawer({title:"右侧详情",bodyHtml:"<p>详情优先</p>",width:360});return true;');
    await sleep(450);
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await sleep(400);
    const escDrawer = await overlay.eval('return {drawer:TRIP.sidebarState.get().drawerOpen,detail:TRIP.ui.isDrawerOpen()};');
    check('存在右侧详情抽屉时 Escape 让位且 overlay 保持打开',
      escDrawer.drawer === true && escDrawer.detail === false, JSON.stringify(escDrawer));

    /* ---- drawer 开关不持久化 ---- */
    const np2 = await open(cdp, 'capture.html', '', { w: 390, h: 844 });
    await np2.waitFor('document.querySelectorAll("#cap-tasks .task-card").length > 0', 20000);
    const fresh = await np2.eval(
      'return {drawer:TRIP.sidebarState.get().drawerOpen,' +
      'cls:document.documentElement.classList.contains("is-sidebar-drawer-open"),' +
      'keys:Object.keys(localStorage).join(",")};');
    check('overlay 开关不持久化：新开页面默认关闭', fresh.drawer === false && fresh.cls === false &&
      fresh.keys.indexOf('drawer') < 0, JSON.stringify(fresh));

    /* ---- 模式切换：切回 rail 自动关闭 overlay，且不播放宽度动画 ---- */
    await cleaner.eval(CLEAR_PREF);
    const sw = await open(cdp, 'index.html', '', { w: 390, h: 844 });
    await sw.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await sw.click('#topbar-sidebar-toggle');
    await sleep(320);
    await sw.eval('window.__sw=[];window.__swTimer=setInterval(function(){' +
      'window.__sw.push(Math.round(document.getElementById("app-nav").getBoundingClientRect().width));},16);return true;');
    /* 先采到 overlay 态的 280px 基线，再切视口，否则「无中间值」会被误判成通过 */
    await sleep(160);
    await sw.setViewport(1000, 800);
    await sw.waitFor('window.innerWidth === 1000', 8000);
    await sleep(600);
    const switched = await sw.eval('clearInterval(window.__swTimer);' +
      'var de=document.documentElement,c=de.classList;' +
      'return {samples:window.__sw,drawer:TRIP.sidebarState.get().drawerOpen,overlay:c.contains("is-sidebar-overlay"),' +
      'collapsed:c.contains("is-sidebar-collapsed"),triggerDisplay:getComputedStyle(document.getElementById("topbar-sidebar-toggle")).display};');
    /*
     * 允许出现 216：视口变化与 resize 事件之间可能有一帧「新断点 + 旧 class」，
     * 此时侧栏是 rail 的默认展开宽（216），属 Task 1 的默认值语义，不是过渡中间值。
     * 真正的宽度动画会产出 280/216/68 之外的中间值，仍会被下面的过滤抓住。
     */
    const swWidths = switched.samples.filter(function (w) { return w !== 280 && w !== 216 && w !== 68; });
    check('切回 rail 时自动关闭 overlay 且不播放宽度动画',
      switched.drawer === false && switched.overlay === false && switched.collapsed === true &&
      switched.triggerDisplay === 'none' && swWidths.length === 0 &&
      switched.samples.indexOf(280) >= 0 &&
      switched.samples[switched.samples.length - 1] === 68, JSON.stringify(switched));

    /* ---- rail 下顶栏侧栏按钮必须隐藏 ---- */
    const wideTrig = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
    await wideTrig.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    const trigHidden = await wideTrig.eval('var t=document.getElementById("topbar-sidebar-toggle");' +
      'return {exists:!!t,display:t?getComputedStyle(t).display:null,expanded:t?t.getAttribute("aria-expanded"):null};');
    check('rail 下顶栏侧栏按钮隐藏且 aria-expanded=false',
      trigHidden.exists === true && trigHidden.display === 'none' && trigHidden.expanded === 'false', JSON.stringify(trigHidden));

    /* ---- reduced-motion 下 overlay 仍必须离屏 / 可打开（transform 不得被降级规则抹掉） ---- */
    const rm = await open(cdp, 'index.html', '', { w: 390, h: 844 });
    await rm.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await rm.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sleep(200);
    const rmClosed = await rm.eval('var s=document.getElementById("app-nav"),r=s.getBoundingClientRect();' +
      'return {left:Math.round(r.left),visibility:getComputedStyle(s).visibility};');
    await rm.click('#topbar-sidebar-toggle');
    await sleep(200);
    const rmOpen = await rm.eval('var s=document.getElementById("app-nav"),r=s.getBoundingClientRect();' +
      'return {left:Math.round(r.left),visibility:getComputedStyle(s).visibility,drawer:TRIP.sidebarState.get().drawerOpen};');
    check('reduced-motion 下 overlay 仍可离屏与打开',
      rmClosed.left < 0 && rmClosed.visibility === 'hidden' &&
      rmOpen.left === 0 && rmOpen.visibility === 'visible' && rmOpen.drawer === true,
      JSON.stringify({ closed: rmClosed, open: rmOpen }));

    /*
     * ---- hash 导航触发 renderNav 重绘后，抽屉仍打开则焦点必须立刻回到导航 ----
     * 放在本段最后：它会新开一个 target，后面的 overlay 真实按键不再受影响。
     */
    const hashPage = await open(cdp, 'events.html', '', { w: 390, h: 844 });
    await hashPage.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
    await hashPage.click('#topbar-sidebar-toggle');
    await sleep(300);
    await hashPage.eval('document.querySelector("#app-nav .nav-item[data-nav-key=\\"events\\"]").focus();return true;');
    await hashPage.eval('window.location.hash="#analysis";return true;');
    await sleep(400);
    const afterHash = await hashPage.eval(
      'var a=document.activeElement,nav=document.getElementById("app-nav");' +
      'return {open:TRIP.sidebarState.get().drawerOpen,inNav:!!(a&&nav.contains(a)),' +
      'key:a&&a.getAttribute?a.getAttribute("data-nav-key"):null,' +
      'active:!!document.querySelector(".nav-item.is-active[data-nav-key=\\"analysis\\"]")};');
    check('hash 导航重绘后抽屉仍打开且焦点立刻回到导航',
      afterHash.open === true && afterHash.inNav === true && afterHash.key === 'events' && afterHash.active === true,
      JSON.stringify(afterHash));
    /* 重绘后焦点再掉出范围时，真实 Tab 仍不得逃逸 */
    await hashPage.eval('if(document.activeElement&&document.activeElement.blur){document.activeElement.blur();}return true;');
    await hashPage.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, TAB_KEY));
    await hashPage.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, TAB_KEY));
    await sleep(150);
    const afterHashTab = await hashPage.eval(SCOPE_POS);
    check('重绘后焦点掉出范围时真实 Tab 仍被拉回范围首项',
      afterHashTab.inScope === true && afterHashTab.idx === 0, JSON.stringify(afterHashTab));

    /*
     * ---- 全局 R / / 快捷键在 overlay 打开期间必须整段让位 ----
     * 背景已被 aria-hidden + inert 隔离，pointer-events:none 只挡真实指针；
     * script-click 顶栏刷新会真的发起轮询，focus 背景筛选框会把焦点送出抽屉硬范围。
     * 用独立页面：不影响上面 overlay / hashPage 的状态与最终证据。
     * 关闭后再按一次 R，证明守卫只在抽屉打开时生效（没有把既有快捷键一并关掉）。
     */
    const sc = await open(cdp, 'events.html', '', { w: 390, h: 844 });
    await sc.waitFor('document.querySelectorAll("#list-region tbody tr").length > 0', 20000);
    await sc.waitFor('document.querySelector("[data-nav-count=events]:not([hidden])").textContent === "5"', 20000);
    await sc.click('#topbar-sidebar-toggle');
    await sleep(320);
    await sc.eval('window.__scClicks=0;' +
      'document.getElementById("topbar-refresh").addEventListener("click",function(){window.__scClicks+=1;});' +
      'return {open:TRIP.sidebarState.get().drawerOpen,hasSearch:!!document.getElementById("f-q"),' +
      'refreshDisabled:document.getElementById("topbar-refresh").disabled};');
    const R_KEY = { key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82, nativeVirtualKeyCode: 82 };
    const SLASH_KEY = { key: '/', code: 'Slash', windowsVirtualKeyCode: 191, nativeVirtualKeyCode: 191 };
    await sc.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, R_KEY));
    await sc.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, R_KEY));
    await sc.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, SLASH_KEY));
    await sc.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, SLASH_KEY));
    await sleep(260);
    const scBlocked = await sc.eval(
      'var a=document.activeElement,nav=document.getElementById("app-nav");' +
      'return {open:TRIP.sidebarState.get().drawerOpen,clicks:window.__scClicks,' +
      'isSearch:!!(a&&a.id==="f-q"),inNav:!!(a&&nav.contains(a)),isTrigger:!!(a&&a.id==="topbar-sidebar-toggle")};');
    check('overlay 打开期间 R / / 快捷键整段让位（不触发背景刷新、不聚焦背景筛选框）',
      scBlocked.open === true && scBlocked.clicks === 0 && scBlocked.isSearch === false &&
      (scBlocked.inNav === true || scBlocked.isTrigger === true), JSON.stringify(scBlocked));

    await sc.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await sc.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await sleep(320);
    await sc.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, R_KEY));
    await sc.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, R_KEY));
    await sleep(260);
    const scAllowed = await sc.eval(
      'return {open:TRIP.sidebarState.get().drawerOpen,clicks:window.__scClicks};');
    check('overlay 关闭后 R 快捷键恢复生效（守卫只在抽屉打开时生效）',
      scAllowed.open === false && scAllowed.clicks === 1, JSON.stringify(scAllowed));

    await cleaner.eval(CLEAR_PREF);

    /* ================= 最终视觉证据 ================= */
    section('最终视觉证据');

    /*
     * ---- 证据前置状态守卫（真实读页面运行态，不新增 check()，通过总数仍为 158）----
     * 每张证据截图之前先读一次真实状态（TRIP.sidebarState.get() 与 html class 交叉核对），
     * 与预期不符就直接 throw，由外层 catch 记成「验证过程未中断」失败，
     * 避免状态漂移时落盘一张名不副实的证据图：
     *   wide    → rail 且展开   （collapsed=false / drawerOpen=false）
     *   medium  → rail 且收起   （collapsed=true  / drawerOpen=false）
     *   narrow  → overlay 且抽屉关闭（drawerOpen=false）
     *   overlay → overlay 且抽屉打开（drawerOpen=true）
     *
     * 断言之后 wide / medium / narrow 三个页面不再被触碰：只做 Page.captureScreenshot，
     * 不点击、不改视口、不写偏好，所以守卫通过即等于截图时刻仍是该状态。
     * 当前 sidebarState 只监听 resize，没有 storage 事件监听，
     * 因此其它标签页清/写 localStorage（包括上面 cleaner 的 CLEAR_PREF）不会同步到它们。
     * 后续若给 sidebarState 增加跨标签（storage 事件）同步，必须重新验证本证据块的前置状态，
     * 否则「断言后不再被触碰」这条前提不再成立。
     *
     * 四个页面都是本轮早已打开的标签页，截图前必须先 bringToFront：
     * 后台标签页的合成帧可能不是当前状态，证据会失真。
     * overlay 页此刻仍停在「抽屉打开」态（上面 Escape 让位两段都不关它），
     * 先用真实 Escape 走一次完整关闭路径，再按简报真实点击触发器，
     * 保证「overlay打开」证据确实是打开态，而不是把已开的抽屉关掉。
     */
    const EVIDENCE_STATE =
      'var s=TRIP.sidebarState.get(),c=document.documentElement.classList;' +
      'return {mode:s.mode,collapsed:s.collapsed,drawerOpen:s.drawerOpen,' +
      'cCollapsed:c.contains("is-sidebar-collapsed"),cOverlay:c.contains("is-sidebar-overlay"),' +
      'cDrawer:c.contains("is-sidebar-drawer-open"),w:window.innerWidth};';

    async function guardEvidence(page, label, expect) {
      const st = await page.eval(EVIDENCE_STATE);
      /* API 与 class 必须自洽（同一套 effective* 计算），否则证据同样不可信 */
      const consistent = st.cCollapsed === st.collapsed &&
        st.cOverlay === (st.mode === 'overlay') && st.cDrawer === st.drawerOpen;
      const matched = st.mode === expect.mode && st.collapsed === expect.collapsed &&
        st.drawerOpen === expect.drawerOpen;
      if (!consistent || !matched) {
        throw new Error('证据前置状态不符：' + label + ' 期望 ' + JSON.stringify(expect) +
          '，实际 ' + JSON.stringify(st));
      }
    }

    await wide.send('Page.bringToFront');
    await guardEvidence(wide, 'UI-侧栏-展开-1440x900', { mode: 'rail', collapsed: false, drawerOpen: false });
    await shot(wide, 'UI-侧栏-展开-1440x900');

    await medium.send('Page.bringToFront');
    await guardEvidence(medium, 'UI-侧栏-收起-1000x800', { mode: 'rail', collapsed: true, drawerOpen: false });
    await shot(medium, 'UI-侧栏-收起-1000x800');

    await narrow.send('Page.bringToFront');
    await guardEvidence(narrow, 'UI-侧栏-overlay关闭-390x844', { mode: 'overlay', collapsed: false, drawerOpen: false });
    await shot(narrow, 'UI-侧栏-overlay关闭-390x844');

    await overlay.send('Page.bringToFront');
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await overlay.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await sleep(400);
    await overlay.click('#topbar-sidebar-toggle');
    await sleep(320);
    await guardEvidence(overlay, 'UI-侧栏-overlay打开-390x844', { mode: 'overlay', collapsed: false, drawerOpen: true });
    await shot(overlay, 'UI-侧栏-overlay打开-390x844');
  } catch (e) {
    check('验证过程未中断', false, String(e && e.message ? e.message : e));
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n通过 ' + (results.length - failed.length) + ' 项，失败 ' + failed.length + ' 项');
  process.exit(failed.length ? 1 : 0);
})();
