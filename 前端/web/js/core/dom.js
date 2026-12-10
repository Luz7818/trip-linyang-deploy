/*
 * DOM 工具：XSS 转义、元素创建、事件委托、焦点管理。
 * 所有拼接 HTML 的数据都必须经过 escapeHtml。
 */
(function (TRIP) {
  'use strict';

  var ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' };

  function escapeHtml(value) {
    if (value === null || value === undefined) { return ''; }
    return String(value).replace(/[&<>'"]/g, function (ch) { return ESCAPE_MAP[ch]; });
  }

  /* 安全取值：空值统一给「—」 */
  function pick(obj, key, fallback) {
    var fb = fallback === undefined ? TRIP.format.DASH : fallback;
    if (!obj) { return fb; }
    var v = obj[key];
    if (v === undefined || v === null || v === '') { return fb; }
    return v;
  }

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    var list = (root || document).querySelectorAll(sel);
    return Array.prototype.slice.call(list);
  }

  /* el('div', {class:'x', onclick:fn}, [child|string]) */
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) { continue; }
        var v = attrs[k];
        if (v === null || v === undefined || v === false) { continue; }
        if (k === 'class') { node.className = v; }
        else if (k === 'html') { node.innerHTML = v; }
        else if (k === 'text') { node.textContent = v; }
        else if (k === 'style' && typeof v === 'object') { node.setAttribute('style', styleString(v)); }
        else if (k.indexOf('on') === 0 && typeof v === 'function') { node.addEventListener(k.slice(2), v); }
        else if (v === true) { node.setAttribute(k, ''); }
        else { node.setAttribute(k, String(v)); }
      }
    }
    appendChildren(node, children);
    return node;
  }

  function styleString(obj) {
    var parts = [];
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) { parts.push(k + ':' + obj[k]); }
    }
    return parts.join(';');
  }

  function appendChildren(node, children) {
    if (children === null || children === undefined) { return; }
    var list = Array.isArray(children) ? children : [children];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c === null || c === undefined || c === false) { continue; }
      if (Array.isArray(c)) { appendChildren(node, c); continue; }
      if (c.nodeType) { node.appendChild(c); continue; }
      node.appendChild(document.createTextNode(String(c)));
    }
  }

  function on(node, type, handler) {
    if (!node) { return function () {}; }
    node.addEventListener(type, handler);
    return function () { node.removeEventListener(type, handler); };
  }

  /* 事件委托：on(root,'click','[data-act]',fn) */
  function delegate(root, type, selector, handler) {
    if (!root) { return function () {}; }
    var fn = function (ev) {
      var target = ev.target;
      while (target && target !== root) {
        if (target.nodeType === 1 && matches(target, selector)) {
          handler.call(target, ev, target);
          return;
        }
        target = target.parentNode;
      }
    };
    root.addEventListener(type, fn);
    return function () { root.removeEventListener(type, fn); };
  }

  function matches(node, selector) {
    if (node.matches) { return node.matches(selector); }
    if (node.msMatchesSelector) { return node.msMatchesSelector(selector); }
    return false;
  }

  function setHtml(node, html) {
    if (!node) { return; }
    node.innerHTML = html === null || html === undefined ? '' : String(html);
  }

  function clear(node) { if (node) { node.innerHTML = ''; } }

  function show(node, visible) {
    if (!node) { return; }
    if (visible) { node.classList.remove('is-hidden'); node.removeAttribute('hidden'); }
    else { node.classList.add('is-hidden'); node.setAttribute('hidden', 'hidden'); }
  }

  function toggleClass(node, name, on) {
    if (!node) { return; }
    if (on) { node.classList.add(name); } else { node.classList.remove(name); }
  }

  /* 焦点管理：记录触发元素，关闭时归还 */
  var focusStack = [];
  function rememberFocus() {
    var active = document.activeElement;
    focusStack.push(active && active !== document.body ? active : null);
  }
  function restoreFocus() {
    var node = focusStack.pop();
    if (node && node.focus) { try { node.focus(); } catch (e) { /* 忽略 */ } }
  }
  function focusFirst(container) {
    if (!container) { return; }
    var sel = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    var list = $$(sel, container);
    for (var i = 0; i < list.length; i++) {
      if (list[i].offsetParent !== null || list[i] === document.activeElement) {
        try { list[i].focus(); } catch (e) { /* 忽略 */ }
        return;
      }
    }
  }

  /* 焦点陷阱：把 Tab 限制在容器内 */
  function trapFocus(container, ev) {
    if (ev.key !== 'Tab' || !container) { return; }
    var sel = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    var list = $$(sel, container).filter(function (n) { return n.offsetParent !== null; });
    if (!list.length) { return; }
    var first = list[0], last = list[list.length - 1];
    if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
  }

  function ready(fn) {
    if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', fn); }
    else { fn(); }
  }

  /* 把 <template> 风格的字符串转成片段 */
  function fragment(html) {
    var tpl = document.createElement('template');
    tpl.innerHTML = String(html || '');
    if (tpl.content) { return tpl.content; }
    var div = document.createElement('div');
    div.innerHTML = String(html || '');
    return div;
  }

  /* CSV 下载（带 BOM，Excel 打开中文不乱码） */
  function downloadText(fileName, text, mime) {
    var blob = new Blob(['\ufeff' + text], { type: (mime || 'text/csv') + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function downloadBlob(fileName, blob) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  TRIP.dom = TRIP.register('dom', {
    escapeHtml: escapeHtml,
    pick: pick,
    $: $,
    $$: $$,
    el: el,
    on: on,
    delegate: delegate,
    matches: matches,
    setHtml: setHtml,
    clear: clear,
    show: show,
    toggleClass: toggleClass,
    rememberFocus: rememberFocus,
    restoreFocus: restoreFocus,
    focusFirst: focusFirst,
    trapFocus: trapFocus,
    ready: ready,
    fragment: fragment,
    downloadText: downloadText,
    downloadBlob: downloadBlob
  });
})(window.TRIP = window.TRIP || {});
