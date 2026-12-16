/* ============================================================================
 * 子页面轻交互辅助模块（Apple 分段 Tab / ⓘ 说明浮层 / 可折叠高级筛选）
 * 严格 ES5，兼容 Chromium 80+，不干扰原有业务 API 与事件绑定。
 * ============================================================================ */
(function () {
  'use strict';

  function initInfoPopovers() {
    var btns = document.querySelectorAll('[data-sub-info]');
    for (var i = 0; i < btns.length; i++) {
      (function (btn) {
        var targetId = btn.getAttribute('data-sub-info');
        var pop = targetId ? document.getElementById(targetId) : null;
        if (!pop) return;
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          var open = pop.hasAttribute('hidden');
          closeAllPopovers();
          if (open) {
            pop.removeAttribute('hidden');
            btn.setAttribute('aria-expanded', 'true');
          }
        });
      })(btns[i]);
    }
    document.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.sub-info-wrap')) return;
      closeAllPopovers();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeAllPopovers();
    });
  }

  function closeAllPopovers() {
    var pops = document.querySelectorAll('.sub-info-pop');
    for (var i = 0; i < pops.length; i++) {
      pops[i].setAttribute('hidden', '');
    }
    var btns = document.querySelectorAll('[data-sub-info]');
    for (var j = 0; j < btns.length; j++) {
      btns[j].setAttribute('aria-expanded', 'false');
    }
  }

  function initSubDecks() {
    var decks = document.querySelectorAll('[data-sub-deck]');
    for (var i = 0; i < decks.length; i++) {
      (function (deck) {
        var tabs = deck.querySelectorAll('[data-deck-tab]');
        var panels = deck.querySelectorAll('[data-deck-panel]');
        if (!tabs.length) return;

        function activate(key) {
          for (var t = 0; t < tabs.length; t++) {
            var isAct = tabs[t].getAttribute('data-deck-tab') === key;
            tabs[t].classList.toggle('is-active', isAct);
            tabs[t].setAttribute('aria-selected', isAct ? 'true' : 'false');
          }
          for (var p = 0; p < panels.length; p++) {
            var match = panels[p].getAttribute('data-deck-panel') === key;
            if (match) panels[p].removeAttribute('hidden');
            else panels[p].setAttribute('hidden', '');
          }
        }

        for (var k = 0; k < tabs.length; k++) {
          (function (tab) {
            tab.addEventListener('click', function () {
              activate(tab.getAttribute('data-deck-tab'));
            });
          })(tabs[k]);
        }
      })(decks[i]);
    }
  }

  function initAdvToggles() {
    var toggles = document.querySelectorAll('[data-adv-toggle]');
    for (var i = 0; i < toggles.length; i++) {
      (function (btn) {
        var targetId = btn.getAttribute('data-adv-toggle');
        var row = targetId ? document.getElementById(targetId) : null;
        if (!row) return;

        /* 若 URL 已带时间参数则自动展开 */
        var inputs = row.querySelectorAll('input');
        var hasVal = false;
        for (var j = 0; j < inputs.length; j++) {
          if (inputs[j].value && inputs[j].value.trim()) hasVal = true;
        }
        if (hasVal) {
          row.removeAttribute('hidden');
          btn.setAttribute('aria-expanded', 'true');
        }

        btn.addEventListener('click', function () {
          var isHidden = row.hasAttribute('hidden');
          if (isHidden) {
            row.removeAttribute('hidden');
            btn.setAttribute('aria-expanded', 'true');
          } else {
            row.setAttribute('hidden', '');
            btn.setAttribute('aria-expanded', 'false');
          }
        });
      })(toggles[i]);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      initInfoPopovers();
      initSubDecks();
      initAdvToggles();
    });
  } else {
    initInfoPopovers();
    initSubDecks();
    initAdvToggles();
  }
})();
