(() => {
  'use strict';

  if (window.__quarkPageTranslateInjected) return;
  window.__quarkPageTranslateInjected = true;

  const API = globalThis.__QT_PAGE__ || {};
  const CONCURRENCY = typeof API.CONCURRENCY === 'number' ? API.CONCURRENCY : 2;
  // 与 src/lib/constants.js 的 CLIENT_TIMEOUT_MS 保持一致（content script 是普通脚本，不能 import）
  const CLIENT_TIMEOUT_MS = 35000;

  const HOST_ID = 'quark-translate-page-root';
  const MARK_ATTR = API.MARK_ATTR || 'data-qt-translated';
  const TRANS_ATTR = API.TRANS_ATTR || 'data-qt-page-translation';

  // ---------- 状态 ----------
  let host = null;
  let shadow = null;
  let tooltip = null;

  let state = 'idle'; // idle | translating | done | canceled | error
  let currentMode = 'bilingual'; // full | bilingual | hover
  let records = [];     // 已翻译片段（含 translation）
  let segments = [];    // 本次运行的收集结果
  let totalSegments = 0;
  let doneSegments = 0;
  let errorSegments = 0;
  let globalError = null; // { code, message, openOptions }
  let runId = 0;
  let canceled = false;

  let hoverMap = typeof WeakMap === 'function' ? new WeakMap() : null;

  // ---------- 基础工具 ----------

  function viewportSize() {
    const de = document.documentElement;
    const width = de && de.clientWidth ? de.clientWidth : window.innerWidth;
    const height = de && de.clientHeight ? de.clientHeight : window.innerHeight;
    return { width: width || 0, height: height || 0 };
  }

  function clamp(value, min, max) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
  }

  function snapshot() {
    return {
      status: state,
      mode: currentMode,
      doneSegments: doneSegments,
      totalSegments: totalSegments,
      errorSegments: errorSegments,
      error: globalError,
    };
  }

  function broadcast() {
    try {
      chrome.runtime.sendMessage({ type: 'QT_PAGE_STATE', state: snapshot() }, () => {
        void chrome.runtime.lastError;
      });
    } catch (err) {
      // 弹窗已关闭等情况忽略
    }
  }

  function sendToBackground(message) {
    return new Promise((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(value);
      };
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

  // ---------- UI（悬停气泡宿主） ----------

  function applyHostStyles() {
    const styles = [
      ['position', 'fixed'],
      ['top', '0'],
      ['left', '0'],
      ['width', '0'],
      ['height', '0'],
      ['z-index', '2147483645'],
      ['pointer-events', 'none'],
      ['display', 'block'],
    ];
    for (let i = 0; i < styles.length; i += 1) {
      host.style.setProperty(styles[i][0], styles[i][1], 'important');
    }
  }

  function applyShadowStyles() {
    const css = typeof globalThis.__QT_PAGE_STYLES__ === 'string' ? globalThis.__QT_PAGE_STYLES__ : '';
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
      // 退回 shadow 内 <style>
    }
    const style = document.createElement('style');
    style.textContent = css;
    shadow.appendChild(style);
  }

  function buildHost() {
    const parent = document.documentElement || document.body;
    if (!parent) return;

    const stale = document.getElementById(HOST_ID);
    if (stale && stale.parentNode) stale.parentNode.removeChild(stale);

    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('translate', 'no');
    applyHostStyles();

    shadow = host.attachShadow({ mode: 'open' });
    applyShadowStyles();

    tooltip = document.createElement('div');
    tooltip.className = 'qt-pt-tooltip';
    tooltip.hidden = true;
    tooltip.setAttribute('role', 'tooltip');
    shadow.appendChild(tooltip);

    parent.appendChild(host);
  }

  function isInsideTooltip(target) {
    if (!host || !shadow || !target) return false;
    if (target === host) return true;
    const node = target.nodeType === 1 ? target : target.parentElement;
    return !!(node && (node === shadow || shadow.contains(node)));
  }

  function positionTooltip(rect) {
    const vp = viewportSize();
    tooltip.style.maxWidth = Math.max(200, Math.min(520, vp.width - 16)) + 'px';
    tooltip.style.maxHeight = Math.max(120, Math.min(400, vp.height * 0.6)) + 'px';

    const w = tooltip.offsetWidth || Math.min(520, vp.width - 16);
    const h = tooltip.offsetHeight || 200;

    let left = rect.left;
    if (left + w > vp.width - 8) left = vp.width - 8 - w;
    left = clamp(left, 8, Math.max(8, vp.width - 8 - w));

    const spaceBelow = vp.height - rect.bottom - 8;
    let top = spaceBelow >= h ? rect.bottom + 8 : rect.top - h - 8;
    top = clamp(top, 8, Math.max(8, vp.height - 8 - h));

    tooltip.style.left = Math.round(left) + 'px';
    tooltip.style.top = Math.round(top) + 'px';
  }

  function showTooltip(translation, rect) {
    tooltip.textContent = translation;
    tooltip.hidden = false;
    positionTooltip(rect);
  }

  function hideTooltip() {
    if (tooltip) {
      tooltip.hidden = true;
      tooltip.textContent = '';
    }
  }

  function rectOf(target) {
    try {
      let node = target;
      while (node && node.nodeType === 1) {
        if (typeof node.getBoundingClientRect === 'function') {
          const r = node.getBoundingClientRect();
          if (r && (r.width > 0 || r.height > 0)) return r;
        }
        node = node.parentNode;
      }
    } catch (err) {
      // 拿不到矩形时用视口兜底
    }
    const vp = viewportSize();
    return { left: 8, top: 8, right: vp.width - 8, bottom: vp.height - 8, width: vp.width - 16, height: vp.height - 16 };
  }

  function findHoverTranslation(target) {
    if (!hoverMap) return null;
    let node = target && target.nodeType === 1 ? target : target && target.parentElement;
    while (node && node.nodeType === 1) {
      if (hoverMap.has(node)) return hoverMap.get(node);
      node = node.parentNode;
    }
    return null;
  }

  // ---------- 渲染 ----------

  function applyBilingualStyles(el) {
    const props = [
      ['all', 'initial'],
      ['display', 'block'],
      ['margin', '4px 0 8px 0'],
      ['padding', '8px 12px'],
      ['border-left', '3px solid #4a7dff'],
      ['border-radius', '0 4px 4px 0'],
      ['background', 'rgba(122, 143, 255, 0.10)'],
      ['color', 'inherit'],
      ['font-size', '14px'],
      ['line-height', '1.65'],
      ['white-space', 'pre-wrap'],
      ['overflow-wrap', 'anywhere'],
      ['word-break', 'break-word'],
    ];
    for (let i = 0; i < props.length; i += 1) {
      el.style.setProperty(props[i][0], props[i][1], 'important');
    }
  }

  function markTranslated(seg) {
    if (seg.kind === 'element') {
      if (typeof seg.node.setAttribute === 'function') seg.node.setAttribute(MARK_ATTR, '1');
    } else if (seg.node.parentNode && seg.node.parentNode.nodeType === 1) {
      if (typeof seg.node.parentNode.setAttribute === 'function') seg.node.parentNode.setAttribute(MARK_ATTR, '1');
    }
  }

  function renderFull(seg) {
    if (seg.kind === 'element') seg.node.textContent = seg.translation;
    else seg.node.nodeValue = seg.translation;
  }

  function renderBilingual(seg) {
    const div = document.createElement('div');
    div.setAttribute(TRANS_ATTR, '1');
    div.setAttribute('translate', 'no');
    div.textContent = seg.translation;
    applyBilingualStyles(div);
    seg.node.parentNode.insertBefore(div, seg.node.nextSibling);
    seg.translationEl = div;
  }

  function renderHover(seg) {
    if (!hoverMap) return;
    const target = seg.kind === 'element' ? seg.node : seg.node.parentNode;
    if (target && target.nodeType === 1) hoverMap.set(target, seg.translation);
  }

  function renderSegment(seg, mode) {
    if (mode === 'full') renderFull(seg);
    else if (mode === 'bilingual') renderBilingual(seg);
    else renderHover(seg);
    markTranslated(seg);
  }

  /** 撤销当前模式的渲染：移除注入的译文块、恢复原文，但保留 records（用于切模式重排）。 */
  function undoRender() {
    for (const seg of records) {
      if (seg.kind === 'element') {
        const fresh = seg.clone.cloneNode(true);
        if (seg.node.parentNode) seg.node.parentNode.replaceChild(fresh, seg.node);
        seg.node = fresh;
      } else {
        seg.node.nodeValue = seg.rawText;
        if (seg.node.parentNode && seg.node.parentNode.nodeType === 1) {
          seg.node.parentNode.removeAttribute(MARK_ATTR);
        }
      }
      if (seg.translationEl && seg.translationEl.parentNode) {
        seg.translationEl.parentNode.removeChild(seg.translationEl);
      }
      seg.translationEl = null;
    }
    hoverMap = typeof WeakMap === 'function' ? new WeakMap() : null;
    hideTooltip();
  }

  function renderAll(mode) {
    for (const seg of records) renderSegment(seg, mode);
  }

  // ---------- 应用翻译结果 ----------

  function applySegment(seg, translation) {
    seg.translation = translation;
    if (seg.kind === 'element') seg.clone = seg.node.cloneNode(true);
    records.push(seg);
    renderSegment(seg, currentMode);
    doneSegments += 1;
    broadcast();
  }

  function markSegmentFailed() {
    errorSegments += 1;
    broadcast();
  }

  function failGlobal(result) {
    globalError = {
      code: result && result.code ? result.code : 'UNKNOWN',
      message: result && result.message ? result.message : '翻译失败，请稍后重试。',
      openOptions: !!(result && result.openOptions),
    };
    canceled = true;
    runId += 1;
    state = 'error';
    broadcast();
  }

  // ---------- 批处理 ----------

  async function processSingle(seg, myRun) {
    if (myRun !== runId) return;
    const result = await sendToBackground({ type: 'QT_TRANSLATE_BATCH', text: API.buildBatchText([seg]) });
    if (myRun !== runId) return;

    if (!result.ok) {
      if (result.openOptions) failGlobal(result);
      else markSegmentFailed();
      return;
    }
    const parsed = API.parseBatchResponse(result.translation, 1);
    if (parsed.ok && parsed.translations[0]) {
      applySegment(seg, parsed.translations[0]);
    } else {
      markSegmentFailed();
    }
  }

  async function processBatch(batch, myRun) {
    if (myRun !== runId) return;
    const text = API.buildBatchText(batch);

    let result = await sendToBackground({ type: 'QT_TRANSLATE_BATCH', text: text });
    if (myRun !== runId) return;

    if (!result.ok) {
      if (result.openOptions) { failGlobal(result); return; }
      // 其它错误（429/402/5xx/超时/截断等）：只标这一批，其余继续
      for (let i = 0; i < batch.length; i += 1) markSegmentFailed();
      return;
    }

    let parsed = API.parseBatchResponse(result.translation, batch.length);
    if (parsed.ok) {
      applyParsed(batch, parsed.translations, myRun);
      return;
    }

    // 段数对不上：整批重试一次
    result = await sendToBackground({ type: 'QT_TRANSLATE_BATCH', text: text });
    if (myRun !== runId) return;
    if (!result.ok) {
      if (result.openOptions) { failGlobal(result); return; }
      for (let i = 0; i < batch.length; i += 1) markSegmentFailed();
      return;
    }
    parsed = API.parseBatchResponse(result.translation, batch.length);
    if (parsed.ok) {
      applyParsed(batch, parsed.translations, myRun);
      return;
    }

    // 仍对不上：拆成单段重发，避免把错位译文贴到别的段落
    for (const seg of batch) {
      await processSingle(seg, myRun);
      if (myRun !== runId) return;
    }
  }

  function applyParsed(batch, translations, myRun) {
    for (let i = 0; i < batch.length; i += 1) {
      if (myRun !== runId) return;
      const t = translations[i];
      if (t) applySegment(batch[i], t);
      else markSegmentFailed();
    }
  }

  async function runQueue(batches, myRun) {
    await API.runWithConcurrency(batches, CONCURRENCY, (batch) => {
      if (myRun !== runId) return Promise.resolve();
      return processBatch(batch, myRun);
    });
    if (myRun !== runId) return;
    if (!canceled) {
      state = 'done';
      broadcast();
    }
  }

  // ---------- 顶层操作 ----------

  function startTranslate() {
    if (state === 'translating') return { ok: true, started: false, state: snapshot() };

    runId += 1;
    const myRun = runId;
    canceled = false;
    globalError = null;

    segments = typeof API.collectSegments === 'function'
      ? API.collectSegments(document.body)
      : [];

    if (segments.length === 0) {
      state = 'done';
      totalSegments = 0;
      doneSegments = 0;
      errorSegments = 0;
      broadcast();
      return { ok: false, code: 'EMPTY', message: '页面上没有找到可翻译的文本。', openOptions: false };
    }

    totalSegments = segments.length;
    doneSegments = 0;
    errorSegments = 0;
    state = 'translating';
    broadcast();

    const batches = API.packBatches(segments);
    runQueue(batches, myRun);

    return { ok: true, started: true, state: snapshot() };
  }

  function cancelTranslate() {
    if (state !== 'translating') return;
    canceled = true;
    runId += 1;
    state = 'canceled';
    broadcast();
  }

  function setMode(mode) {
    if (mode !== 'full' && mode !== 'bilingual' && mode !== 'hover') return;
    if (mode === currentMode) return;
    currentMode = mode;
    if (records.length) {
      undoRender();
      renderAll(mode);
    }
    broadcast();
  }

  function restoreOriginal() {
    runId += 1;
    canceled = true;
    undoRender();
    records = [];
    segments = [];
    doneSegments = 0;
    totalSegments = 0;
    errorSegments = 0;
    globalError = null;
    state = 'idle';
    broadcast();
  }

  // ---------- 事件 ----------

  function onMouseOver(event) {
    if (!tooltip) return;
    const target = event.target;
    if (!target || target.nodeType !== 1) return;
    if (isInsideTooltip(target)) return;
    const translation = findHoverTranslation(target);
    if (translation) showTooltip(translation, rectOf(target));
  }

  function onMouseOut(event) {
    const to = event.relatedTarget;
    if (to && to.nodeType === 1) {
      if (isInsideTooltip(to)) return;
      if (findHoverTranslation(to)) return;
    }
    hideTooltip();
  }

  function onScrollCapture(event) {
    if (isInsideTooltip(event.target)) return;
    hideTooltip();
  }

  function onResize() {
    hideTooltip();
  }

  // ---------- 消息协议 ----------

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object') return undefined;
    if (!sender || sender.id !== chrome.runtime.id) return undefined;

    switch (message.type) {
      case 'QT_PAGE_START':
        sendResponse(startTranslate());
        return false;
      case 'QT_PAGE_CANCEL':
        cancelTranslate();
        sendResponse({ ok: true });
        return false;
      case 'QT_PAGE_SET_MODE':
        setMode(message.mode);
        sendResponse({ ok: true, state: snapshot() });
        return false;
      case 'QT_PAGE_RESTORE':
        restoreOriginal();
        sendResponse({ ok: true });
        return false;
      case 'QT_PAGE_GET_STATE':
        sendResponse({ ok: true, state: snapshot() });
        return false;
      default:
        return undefined;
    }
  });

  // ---------- 启动 ----------

  function init() {
    buildHost();
    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mouseout', onMouseOut, true);
    window.addEventListener('scroll', onScrollCapture, true);
    window.addEventListener('resize', onResize);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
