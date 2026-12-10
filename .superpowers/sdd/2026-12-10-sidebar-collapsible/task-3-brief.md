### Task 3: 展开/收起动效与连续切换

**Files:**
- Modify: `前端/web/js/pages/shared.js`
- Modify: `前端/web/assets/css/tokens.css`
- Modify: `前端/web/assets/css/components.css`
- Modify: `前端/web/assets/css/layout.css`
- Test: `前端/tools/verify-ui.js`

**Interfaces:**
- Consumes: `TRIP.sidebarState.toggleCollapsed()` and rail markup from Task 2.
- Produces: `html.is-sidebar-transitioning`, animation tokens, no queued transition timers.

- [ ] **Step 1: 写动画时序失败测试**

新增测试采样：

```js
const anim = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
await anim.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
await anim.eval('window.__sidebarSamples=[];window.__sidebarTimer=setInterval(function(){' +
  'var s=document.querySelector("#app-nav").getBoundingClientRect();window.__sidebarSamples.push(Math.round(s.width));},16);return true;');
await anim.click('#app-nav [data-sidebar-toggle]');
await sleep(700);
const collapseAnim = await anim.eval('clearInterval(window.__sidebarTimer);return window.__sidebarSamples;');
check('收起先保持宽度再缩窄', collapseAnim[0] >= 210 && collapseAnim[collapseAnim.length - 1] === 68 &&
  collapseAnim.some(function (w) { return w > 68 && w < 216; }), JSON.stringify(collapseAnim));

const expand = await open(cdp, 'index.html', '', { w: 1440, h: 900 });
await expand.waitFor('document.querySelectorAll("#app-nav .nav-item").length === 11', 20000);
await expand.eval('TRIP.sidebarState.setCollapsed(true);return true;');
await sleep(450);
await expand.click('#app-nav [data-sidebar-toggle]');
await sleep(500);
const expandAnim = await expand.eval(
  'var label=document.querySelector(".app-sidebar__label"),first=document.querySelector(".nav-item__text"),second=document.querySelectorAll(".nav-item__text")[1];' +
  'return {labelDelay:getComputedStyle(label).transitionDelay,firstDelay:getComputedStyle(first).transitionDelay,' +
  'secondDelay:getComputedStyle(second).transitionDelay,duration:getComputedStyle(document.querySelector("#app-nav")).transitionDuration};');
check('展开分组标题延迟 80ms，菜单文字逐项错开 35ms',
  /0\.08s/.test(expandAnim.labelDelay) && /0\.08s/.test(expandAnim.firstDelay) && /0\.115s/.test(expandAnim.secondDelay),
  JSON.stringify(expandAnim));
```

- [ ] **Step 2: 写 20 次切换与 active 延迟测试**

```js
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
```

- [ ] **Step 3: 运行测试确认失败**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: 动效采样、delay 与 20 次稳定性断言失败。

- [ ] **Step 4: 增加动效 token**

```css
--sidebar-expand-dur: 360ms;
--sidebar-collapse-dur: 320ms;
--sidebar-label-out-dur: 150ms;
--sidebar-label-in-delay: 80ms;
--sidebar-item-stagger: 35ms;
--sidebar-text-shift: 8px;
```

- [ ] **Step 5: 实现文字与分组标题时序**

```css
.app-sidebar__label,
.nav-item__text,
.app-sidebar__toggle-text {
  opacity: 1;
  transform: translateX(0);
  transition: opacity var(--dur-normal) var(--ease),
              transform var(--dur-normal) var(--ease),
              max-width 0s linear var(--sidebar-label-in-delay),
              margin-left 0s linear var(--sidebar-label-in-delay);
}
.app-sidebar__label { transition-delay: var(--sidebar-label-in-delay); }
.nav-item__text {
  transition-delay: calc(var(--sidebar-label-in-delay) + var(--nav-index, 0) * var(--sidebar-item-stagger));
}
html.is-sidebar-collapsed .app-sidebar__label,
html.is-sidebar-collapsed .nav-item__text,
html.is-sidebar-collapsed .app-sidebar__toggle-text {
  opacity: 0;
  transform: translateX(var(--sidebar-text-shift));
  transition: opacity var(--sidebar-label-out-dur) var(--ease),
              transform var(--sidebar-label-out-dur) var(--ease),
              max-width 0s linear var(--sidebar-label-out-dur),
              margin-left 0s linear var(--sidebar-label-out-dur);
}
```

- [ ] **Step 6: 实现 active 延迟与单 timer**

在 `shared.js` 增加：

```js
var sidebarTimer = null;
function runSidebarTransition(change) {
  var html = document.documentElement;
  if (sidebarTimer) { clearTimeout(sidebarTimer); sidebarTimer = null; }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    change();
    syncSidebarUi();
    return;
  }
  html.classList.add('is-sidebar-transitioning');
  change();
  syncSidebarUi();
  sidebarTimer = setTimeout(function () {
    html.classList.remove('is-sidebar-transitioning');
    sidebarTimer = null;
  }, 700);
}
```

toggle 点击调用：

```js
runSidebarTransition(function () { TRIP.sidebarState.toggleCollapsed(); });
```

CSS：

```css
html.is-sidebar-transitioning .nav-item.is-active {
  background: transparent;
  color: var(--text-secondary);
}
html.is-sidebar-transitioning .nav-item.is-active .nav-item__icon { color: inherit; }
```

- [ ] **Step 7: reduced-motion 降级**

```css
@media (prefers-reduced-motion: reduce) {
  .app-sidebar,
  .app-main,
  .app-sidebar__label,
  .nav-item__text,
  .app-sidebar__toggle-text {
    transition: opacity 120ms linear !important;
    transition-delay: 0s !important;
    transform: none !important;
  }
}
```

JS 在 reduced-motion 下不添加 `is-sidebar-transitioning`。

- [ ] **Step 8: 运行测试确认通过**

Run: `cd 前端 && node tools/verify-ui.js`

Expected: 展开/收起时序、20 次切换和 active 断言通过。

---

