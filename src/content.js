(() => {
  'use strict';

  if (window.__quarkTranslateInjected) return;
  window.__quarkTranslateInjected = true;

  // 与 src/lib/constants.js 保持一致（content script 是普通脚本，不能直接 import）
  const MAX_TEXT_LENGTH = 2000;
  const CLIENT_TIMEOUT_MS = 35000;

  const ROOT_ID = 'quark-translate-root';
  const MSG_TRANSLATE = 'QT_TRANSLATE';
  const MSG_OPEN_OPTIONS = 'QT_OPEN_OPTIONS';
  const NOTICE_DURATION_MS = 2600;
  const MARGIN = 8;
  const GAP = 8;
  const MAX_BUBBLE_WIDTH = 360;

  let host = null;
  let shadow = null;
  let button = null;
  let bubble = null;
  let bubbleBody = null;
  let bubbleActions = null;
  let notice = null;

  let lastSelection = null; // { text, rect, endRect }
  let bubbleState = null; // { text, rect }
  let pendingCopyRange = null; // 复制按钮 mousedown 时存下的页面选区
  let requestSeq = 0;
  let noticeTimer = 0;
  let updateTimer = 0;

  // ---------- 基础工具 ----------

  function createEl(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function clamp(value, min, max) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
  }

  function viewportSize() {
    const de = document.documentElement;
    const width = de && de.clientWidth ? de.clientWidth : window.innerWidth;
    const height = de && de.clientHeight ? de.clientHeight : window.innerHeight;
    return { width: width || 0, height: height || 0 };
  }

  function normalizeSelectionText(raw) {
    if (typeof raw !== 'string') return '';
    return raw
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function charLength(text) {
    return Array.from(text).length;
  }

  function isInsideUI(target, event) {
    if (!host || !target) return false;
    if (target === host) return true;
    const node = target.nodeType === 1 ? target : target.parentElement;
    if (node && shadow && (node === shadow || shadow.contains(node))) return true;
    if (event && typeof event.composedPath === 'function') {
      try {
        const path = event.composedPath();
        if (path && (path.indexOf(host) !== -1 || path.indexOf(shadow) !== -1)) return true;
      } catch (err) {
        // composedPath 不可用时忽略
      }
    }
    return false;
  }

  // ---------- 构建 UI（shadow DOM 隔离） ----------

  // 宿主节点是被插进页面的普通 div，页面 CSS 会压过 shadow 内的 :host，
  // 所以关键定位样式必须内联 + important。
  function applyHostStyles() {
    const styles = [
      ['position', 'fixed'],
      ['top', '0'],
      ['left', '0'],
      ['width', '0'],
      ['height', '0'],
      ['z-index', '2147483646'],
      ['pointer-events', 'none'],
      ['display', 'block'],
    ];
    for (let i = 0; i < styles.length; i += 1) {
      host.style.setProperty(styles[i][0], styles[i][1], 'important');
    }
  }

  // 样式文本来自 src/styles.js（挂在 globalThis.__QT_STYLES__），用构造式样式表注入 shadow，
  // 不经过页面上下文、不受站点 CSP 影响，也没有异步加载竞态。
  function applyShadowStyles() {
    const css = typeof globalThis.__QT_STYLES__ === 'string' ? globalThis.__QT_STYLES__ : '';
    if (!css) return;
    try {
      if (
        typeof CSSStyleSheet === 'function'
        && shadow.adoptedStyleSheets
        && typeof shadow.adoptedStyleSheets.length === 'number'
      ) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        shadow.adoptedStyleSheets = [sheet];
        return;
      }
    } catch (err) {
      // 构造式样式表不可用时退回 <style> 元素
    }
    const style = document.createElement('style');
    style.textContent = css;
    shadow.appendChild(style);
  }

  function buildUI() {
    const parent = document.documentElement || document.body;
    if (!parent) return;

    const stale = document.getElementById(ROOT_ID);
    if (stale && stale.parentNode) stale.parentNode.removeChild(stale);

    host = createEl('div');
    host.id = ROOT_ID;
    host.setAttribute('translate', 'no');
    applyHostStyles();

    shadow = host.attachShadow({ mode: 'open' });
    applyShadowStyles();

    button = createEl('button', 'qt-btn');
    button.type = 'button';
    button.textContent = '译';
    button.title = '用 DeepSeek 翻译成简体中文';
    button.hidden = true;
    // 防止点按钮时页面选区被清掉
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener('click', onTranslateClick);

    bubble = createEl('div', 'qt-bubble');
    bubble.hidden = true;
    bubble.setAttribute('role', 'dialog');
    bubble.setAttribute('aria-live', 'polite');
    bubble.setAttribute('aria-label', '划词翻译结果');

    bubbleBody = createEl('div', 'qt-bubble-body');
    bubbleActions = createEl('div', 'qt-bubble-actions');
    bubbleActions.hidden = true;
    bubble.appendChild(bubbleBody);
    bubble.appendChild(bubbleActions);

    notice = createEl('div', 'qt-notice');
    notice.hidden = true;
    notice.setAttribute('role', 'status');

    shadow.appendChild(button);
    shadow.appendChild(bubble);
    shadow.appendChild(notice);

    parent.appendChild(host);
  }

  // ---------- 定位 ----------

  function placeFloating(el, rect, options) {
    const opts = options || {};
    const gap = typeof opts.gap === 'number' ? opts.gap : GAP;
    const maxWidth = typeof opts.maxWidth === 'number' ? opts.maxWidth : MAX_BUBBLE_WIDTH;
    const vp = viewportSize();

    el.style.maxWidth = Math.max(160, Math.min(maxWidth, vp.width - MARGIN * 2)) + 'px';
    const box = el.getBoundingClientRect();
    const w = box.width || el.offsetWidth || 0;
    const h = box.height || el.offsetHeight || 0;

    let left = rect.left;
    if (left + w > vp.width - MARGIN) left = vp.width - MARGIN - w;
    left = clamp(left, MARGIN, Math.max(MARGIN, vp.width - MARGIN - w));

    const spaceBelow = vp.height - rect.bottom - gap - MARGIN;
    const spaceAbove = rect.top - gap - MARGIN;
    const preferBelow = spaceBelow >= h || spaceBelow >= spaceAbove;
    let top = preferBelow ? rect.bottom + gap : rect.top - gap - h;
    top = clamp(top, MARGIN, Math.max(MARGIN, vp.height - MARGIN - h));

    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
    el.dataset.placement = top < rect.top ? 'above' : 'below';
  }

  function positionButton(rect) {
    const vp = viewportSize();
    const bw = button.offsetWidth || 28;
    const bh = button.offsetHeight || 28;
    const gap = 6;

    let left = rect.right + gap;
    if (left + bw > vp.width - MARGIN) left = rect.right - bw;
    left = clamp(left, MARGIN, Math.max(MARGIN, vp.width - MARGIN - bw));

    let top = rect.top - bh - 2;
    if (top < MARGIN) top = rect.bottom + 2;
    top = clamp(top, MARGIN, Math.max(MARGIN, vp.height - MARGIN - bh));

    button.style.left = Math.round(left) + 'px';
    button.style.top = Math.round(top) + 'px';
  }

  // ---------- 选区读取 ----------

  function isUsableRect(r) {
    return !!r
      && (r.width > 0 || r.height > 0)
      && Number.isFinite(r.left)
      && Number.isFinite(r.top)
      && Number.isFinite(r.bottom)
      && Number.isFinite(r.right);
  }

  function toRect(r) {
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }

  function pickEndRect(range) {
    const rects = range.getClientRects();
    for (let i = rects.length - 1; i >= 0; i -= 1) {
      if (isUsableRect(rects[i])) return toRect(rects[i]);
    }
    const box = range.getBoundingClientRect();
    return isUsableRect(box) ? toRect(box) : null;
  }

  function readSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    const text = normalizeSelectionText(sel.toString());
    if (!text) return null;

    const range = sel.getRangeAt(0);
    // 按钮和气泡都用选区末尾那块 rect，避免跨多行/整页选区时 union box 覆盖整个视口
    const endRect = pickEndRect(range);
    if (!endRect) return null;

    const vp = viewportSize();
    if (endRect.bottom < 0 || endRect.top > vp.height || endRect.right < 0 || endRect.left > vp.width) return null;

    return { text: text, rect: endRect, endRect: endRect };
  }

  // ---------- 按钮 / 提示 ----------

  function showButton(rect) {
    button.hidden = false;
    positionButton(rect);
  }

  function hideButton() {
    if (button) button.hidden = true;
  }

  function hideNotice() {
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = 0;
    }
    if (notice) {
      notice.hidden = true;
      notice.textContent = '';
    }
  }

  function showNotice(rect, message) {
    if (!notice) return;
    notice.textContent = message;
    notice.hidden = false;
    placeFloating(notice, rect, { maxWidth: 280 });
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeTimer = 0;
      hideNotice();
    }, NOTICE_DURATION_MS);
  }

  function updateFromSelection() {
    const info = readSelection();
    if (!info) {
      lastSelection = null;
      hideButton();
      hideNotice();
      return;
    }

    // 气泡还开着且还是同一段选区：不重弹按钮，也不收起气泡
    if (bubbleState && bubbleState.text === info.text && bubble && !bubble.hidden) {
      lastSelection = info;
      hideButton();
      hideNotice();
      return;
    }

    const length = charLength(info.text);
    if (length > MAX_TEXT_LENGTH) {
      lastSelection = null;
      hideButton();
      if (bubble && !bubble.hidden) closeBubble();
      showNotice(info.endRect, '选中文本过长（' + length + ' 字符，最多 ' + MAX_TEXT_LENGTH + '），请缩短选区后再试');
      return;
    }

    hideNotice();
    if (bubble && !bubble.hidden) closeBubble();
    lastSelection = info;
    showButton(info.endRect);
  }

  function scheduleUpdate() {
    if (updateTimer) clearTimeout(updateTimer);
    updateTimer = setTimeout(() => {
      updateTimer = 0;
      updateFromSelection();
    }, 0);
  }

  // ---------- 气泡 ----------

  function renderLoading() {
    bubbleBody.textContent = '';
    const spinner = createEl('span', 'qt-spinner');
    spinner.setAttribute('aria-hidden', 'true');
    const text = createEl('span', 'qt-loading-text');
    text.textContent = '翻译中…';
    bubbleBody.appendChild(spinner);
    bubbleBody.appendChild(text);
    bubbleActions.textContent = '';
    bubbleActions.hidden = true;
  }

  function renderSuccess(translation) {
    bubbleBody.textContent = '';
    const content = createEl('div', 'qt-translation');
    content.textContent = translation;
    bubbleBody.appendChild(content);

    bubbleActions.textContent = '';
    bubbleActions.hidden = false;
    const copyBtn = createEl('button', 'qt-action');
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    // 复制按钮：mousedown 时就把页面选区存下来，并 preventDefault 阻止默认动作折叠选区
    copyBtn.addEventListener('mousedown', (event) => {
      pendingCopyRange = saveSelectionRange();
      event.preventDefault();
      event.stopPropagation();
    });
    copyBtn.addEventListener('pointerdown', () => {
      if (!pendingCopyRange) pendingCopyRange = saveSelectionRange();
    });
    copyBtn.addEventListener('click', () => onCopyClick(copyBtn, translation));
    bubbleActions.appendChild(copyBtn);
  }

  function renderError(error) {
    bubbleBody.textContent = '';
    const content = createEl('div', 'qt-error');
    content.textContent = (error && error.message) || '翻译失败，请稍后重试。';
    bubbleBody.appendChild(content);

    bubbleActions.textContent = '';
    if (error && error.openOptions) {
      bubbleActions.hidden = false;
      const btn = createEl('button', 'qt-action qt-action-primary');
      btn.type = 'button';
      btn.textContent = '打开设置页';
      btn.addEventListener('click', openOptionsPage);
      bubbleActions.appendChild(btn);
    } else {
      bubbleActions.hidden = true;
    }
  }

  function closeBubble() {
    if (!bubble) return;
    requestSeq += 1;
    pendingCopyRange = null;
    bubble.hidden = true;
    bubbleState = null;
    bubbleBody.textContent = '';
    bubbleActions.textContent = '';
    bubbleActions.hidden = true;
  }

  function closeAll() {
    requestSeq += 1;
    lastSelection = null;
    hideButton();
    hideNotice();
    closeBubble();
  }

  // ---------- 翻译 ----------

  function sendMessage(message) {
    return new Promise((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(value);
      };
      // 客户端兜底超时：background 没回包（service worker 被回收、扩展重载等）也不能一直卡在加载态
      timer = setTimeout(() => {
        finish({ ok: false, code: 'TIMEOUT', message: '请求超时，请检查网络后重试。', openOptions: false });
      }, CLIENT_TIMEOUT_MS);
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            finish({ ok: false, code: 'UNKNOWN', message: '扩展后台暂时不可用，请刷新页面后重试。', openOptions: false });
            return;
          }
          finish(response || { ok: false, code: 'UNKNOWN', message: '翻译失败，请稍后重试。', openOptions: false });
        });
      } catch (err) {
        finish({ ok: false, code: 'UNKNOWN', message: '扩展已更新，请刷新页面后重试。', openOptions: false });
      }
    });
  }

  function onTranslateClick(event) {
    event.preventDefault();
    event.stopPropagation();
    if (!lastSelection) return;
    const selection = lastSelection;
    hideButton();
    hideNotice();
    openTranslate(selection.text, selection.endRect);
  }

  function openTranslate(text, rect) {
    bubbleState = { text: text, rect: rect };
    pendingCopyRange = null;
    requestSeq += 1;
    const seq = requestSeq;

    bubble.hidden = false;
    renderLoading();
    placeFloating(bubble, rect);

    sendMessage({ type: MSG_TRANSLATE, text: text }).then((result) => {
      if (seq !== requestSeq || !bubble || bubble.hidden) return;
      if (result && result.ok && typeof result.translation === 'string') {
        renderSuccess(result.translation);
      } else {
        renderError(result);
      }
      placeFloating(bubble, rect);
    });
  }

  function openOptionsPage() {
    sendMessage({ type: MSG_OPEN_OPTIONS });
  }

  // ---------- 复制（并还原页面原选区） ----------

  function saveSelectionRange() {
    try {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      const range = sel.getRangeAt(0);
      return typeof range.cloneRange === 'function' ? range.cloneRange() : range;
    } catch (err) {
      return null;
    }
  }

  function restoreSelectionRange(range) {
    if (!range) return;
    try {
      const sel = window.getSelection();
      if (!sel) return;
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (err) {
      // 选区无法还原时忽略，不影响复制结果
    }
  }

  function legacyCopy(text) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(area);
      return !!ok;
    } catch (err) {
      return false;
    }
  }

  function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text).then(() => true, () => legacyCopy(text));
      }
    } catch (err) {
      // fall through
    }
    return Promise.resolve(legacyCopy(text));
  }

  function onCopyClick(btn, text) {
    // 优先用 mousedown/pointerdown 时存下的选区；键盘触发 click 时再临时取一次
    const savedRange = pendingCopyRange || saveSelectionRange();
    pendingCopyRange = null;
    copyText(text).then((ok) => {
      restoreSelectionRange(savedRange);
      btn.textContent = ok ? '已复制' : '复制失败';
      btn.disabled = true;
      setTimeout(() => {
        if (btn.isConnected) {
          btn.textContent = '复制';
          btn.disabled = false;
        }
      }, 1500);
    });
  }

  // ---------- 事件 ----------

  function onDocumentMouseDown(event) {
    if (isInsideUI(event.target, event)) return;
    closeBubble();
    hideButton();
    hideNotice();
  }

  function onDocumentMouseUp(event) {
    if (event.button !== 0) return;
    if (isInsideUI(event.target, event)) return;
    scheduleUpdate();
  }

  function isSelectionKey(event) {
    const key = event.key || '';
    if (key === 'Shift' || key === 'Control' || key === 'Alt' || key === 'Meta') return true;
    if (key.indexOf('Arrow') === 0) return true;
    if (key === 'Home' || key === 'End' || key === 'PageUp' || key === 'PageDown') return true;
    if ((event.ctrlKey || event.metaKey) && (key === 'a' || key === 'A')) return true;
    return false;
  }

  function onDocumentKeyUp(event) {
    if (event.key === 'Escape') return;
    if (isInsideUI(event.target, event)) return;
    if (!isSelectionKey(event)) return;
    scheduleUpdate();
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') closeAll();
  }

  function onSelectionChange() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      // 气泡开着时（例如点复制导致选区暂时收起）保留 lastSelection，靠 bubbleState 管理气泡
      if (!bubbleState) lastSelection = null;
      hideButton();
      hideNotice();
    }
  }

  function onScroll(event) {
    if (isInsideUI(event.target, event)) return;
    closeAll();
  }

  function onResize() {
    closeAll();
  }

  // ---------- 启动 ----------

  function init() {
    if (!document.documentElement) return;
    buildUI();
    document.addEventListener('mousedown', onDocumentMouseDown, true);
    document.addEventListener('mouseup', onDocumentMouseUp, true);
    document.addEventListener('keyup', onDocumentKeyUp, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
