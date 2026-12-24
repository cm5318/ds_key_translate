(() => {
  'use strict';

  if (window.__quarkPageTranslateInjected) return;
  window.__quarkPageTranslateInjected = true;

  const API = globalThis.__QT_PAGE__ || {};
  const CONCURRENCY = typeof API.CONCURRENCY === 'number' ? API.CONCURRENCY : 2;
  // 与 src/lib/constants.js 的 CLIENT_TIMEOUT_MS 保持一致（content script 是普通脚本，不能 import）
  const CLIENT_TIMEOUT_MS = 35000;

  const HOST_ID = 'quark-translate-page-root';
  const TRANS_ATTR = API.TRANS_ATTR || 'data-qt-page-translation';
  const HOVER_HIDE_DELAY_MS = 150;

  // ---------- 状态 ----------
  let host = null;
  let shadow = null;
  let tooltip = null;

  let state = 'idle'; // idle | translating | done | canceled | error
  let currentMode = 'bilingual'; // full | bilingual | hover
  let records = [];     // 已翻译片段（含 translation）
  let segments = [];    // 本次运行的收集结果
  let doneNodes = typeof Set === 'function' ? new Set() : null; // 已完成的节点（去重/识别未完成）
  let totalSegments = 0;
  let doneSegments = 0;
  let errorSegments = 0;
  let errors = [];      // 去重后的失败原因 { code, message }
  let globalError = null; // { code, message, openOptions }
  let runId = 0;
  let canceled = false;

  let hoverMap = typeof WeakMap === 'function' ? new WeakMap() : null;
  let hoverHideTimer = 0;
  let hoverNode = null;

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
      errors: errors.slice(),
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

  function ensureHost() {
    if (!host || !host.parentNode) buildHost();
  }

  function removeHost() {
    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = 0;
    }
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
    shadow = null;
    tooltip = null;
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

    // 与原文贴合（无间隙），鼠标可直接移入气泡
    const spaceBelow = vp.height - rect.bottom;
    let top = spaceBelow >= h ? rect.bottom : rect.top - h;
    top = clamp(top, 8, Math.max(8, vp.height - 8 - h));

    tooltip.style.left = Math.round(left) + 'px';
    tooltip.style.top = Math.round(top) + 'px';
  }

  function showTooltip(translation, rect, node) {
    ensureHost();
    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = 0;
    }
    hoverNode = node;
    tooltip.textContent = translation;
    tooltip.hidden = false;
    positionTooltip(rect);
  }

  function hideTooltip(immediate) {
    if (immediate) {
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = 0;
      }
      if (tooltip) {
        tooltip.hidden = true;
        tooltip.textContent = '';
      }
      hoverNode = null;
      return;
    }
    // 延迟关闭：留出移入气泡的时间，移入会取消
    if (hoverHideTimer) clearTimeout(hoverHideTimer);
    hoverHideTimer = setTimeout(() => {
      hoverHideTimer = 0;
      if (tooltip) {
        tooltip.hidden = true;
        tooltip.textContent = '';
      }
      hoverNode = null;
    }, HOVER_HIDE_DELAY_MS);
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

  function findHoverNode(target) {
    if (!hoverMap) return null;
    let node = target && target.nodeType === 1 ? target : target && target.parentElement;
    while (node && node.nodeType === 1) {
      if (hoverMap.has(node)) return node;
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

  function renderFull(seg) {
    if (seg.kind === 'element') {
      if (seg.fullSafe) {
        seg.node.textContent = seg.translation;
        seg.renderedFull = true;
        return;
      }
      // 含行内元素（b/a/code 等）或非纯文本：不能 textContent 替换，退回插入译文块
      renderBilingual(seg);
      return;
    }
    // 文本节点：nodeValue 替换，还原时写回 rawText
    seg.node.nodeValue = seg.translation;
    seg.renderedFull = true;
  }

  function renderBilingual(seg) {
    const div = document.createElement('div');
    div.setAttribute(TRANS_ATTR, '1');
    div.setAttribute('translate', 'no');
    div.textContent = seg.translation;
    applyBilingualStyles(div);
    seg.node.parentNode.insertBefore(div, seg.node.nextSibling);
    seg.translationEl = div;
    seg.renderedFull = false;
  }

  function renderHover(seg) {
    if (!hoverMap) return;
    const target = seg.kind === 'element' ? seg.node : seg.node.parentNode;
    if (target && target.nodeType === 1) hoverMap.set(target, seg.translation);
    seg.renderedFull = false;
  }

  function renderSegment(seg, mode) {
    if (mode === 'full') renderFull(seg);
    else if (mode === 'bilingual') renderBilingual(seg);
    else renderHover(seg);
  }

  /** 撤销当前模式的渲染：只恢复自己改过的文本、移除自己注入的节点，绝不复用 cloneNode 替换原节点。 */
  function undoRender() {
    for (const seg of records) {
      if (seg.renderedFull) {
        if (seg.kind === 'element') seg.node.textContent = seg.rawText;
        else seg.node.nodeValue = seg.rawText;
        seg.renderedFull = false;
      }
      if (seg.translationEl && seg.translationEl.parentNode) {
        seg.translationEl.parentNode.removeChild(seg.translationEl);
        seg.translationEl = null;
      }
    }
    hoverMap = typeof WeakMap === 'function' ? new WeakMap() : null;
    hoverNode = null;
    hideTooltip(true);
  }

  function renderAll(mode) {
    for (const seg of records) renderSegment(seg, mode);
  }

  // ---------- 应用翻译结果 ----------

  function applySegment(seg, translation) {
    seg.translation = translation;
    records.push(seg);
    if (doneNodes) doneNodes.add(seg.node);
    renderSegment(seg, currentMode);
    doneSegments += 1;
    broadcast();
  }

  function recordError(code, message) {
    if (!errors.some((e) => e.code === code)) {
      errors.push({ code: code, message: message || '翻译失败，请稍后重试。' });
    }
  }

  function markSegmentFailed(code, message) {
    errorSegments += 1;
    recordError(code || 'UNKNOWN', message);
    broadcast();
  }

  function markBatchFailed(batch, result) {
    for (let i = 0; i < batch.length; i += 1) {
      markSegmentFailed(result && result.code, result && result.message);
    }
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
      else markSegmentFailed(result.code, result.message);
      return;
    }
    const parsed = API.parseBatchResponse(result.translation, 1);
    if (parsed.ok && parsed.translations[0]) {
      applySegment(seg, parsed.translations[0]);
    } else {
      markSegmentFailed('BAD_RESPONSE', 'DeepSeek 返回的数据无法解析，请稍后重试。');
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
      markBatchFailed(batch, result);
      return;
    }

    let parsed = API.parseBatchResponse(result.translation, batch.length);
    if (parsed.ok) {
      applyParsed(batch, parsed.translations, myRun);
      return;
    }

    // 编号异常（重复/缺号/越界/空段/行首 [N]）：整批重试一次
    result = await sendToBackground({ type: 'QT_TRANSLATE_BATCH', text: text });
    if (myRun !== runId) return;
    if (!result.ok) {
      if (result.openOptions) { failGlobal(result); return; }
      markBatchFailed(batch, result);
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
      else markSegmentFailed('BAD_RESPONSE', 'DeepSeek 返回的数据无法解析，请稍后重试。');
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

    ensureHost();
    runId += 1;
    const myRun = runId;
    canceled = false;
    globalError = null;

    const collected = typeof API.collectSegments === 'function'
      ? API.collectSegments(document.body)
      : [];
    segments = doneNodes ? collected.filter((s) => !doneNodes.has(s.node)) : collected;

    if (segments.length === 0) {
      if (doneNodes && doneNodes.size > 0) {
        // 已全部翻完：保持完成态，不清空进度
        state = 'done';
        broadcast();
        return { ok: true, started: false, state: snapshot() };
      }
      state = 'done';
      totalSegments = 0;
      doneSegments = 0;
      errorSegments = 0;
      errors = [];
      broadcast();
      return { ok: false, code: 'EMPTY', message: '页面上没有找到可翻译的文本。', openOptions: false };
    }

    totalSegments = segments.length;
    doneSegments = 0;
    errorSegments = 0;
    errors = [];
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
    if (doneNodes) doneNodes.clear();
    doneSegments = 0;
    totalSegments = 0;
    errorSegments = 0;
    errors = [];
    globalError = null;
    state = 'idle';
    removeHost();
    broadcast();
  }

  // ---------- 事件 ----------

  function onMouseOver(event) {
    const target = event.target;
    if (!target || target.nodeType !== 1) return;
    if (isInsideTooltip(target)) {
      // 鼠标进入气泡：取消延迟关闭，保持显示
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = 0;
      }
      return;
    }
    const node = findHoverNode(target);
    if (node) showTooltip(hoverMap.get(node), rectOf(node), node);
  }

  function onMouseOut(event) {
    const to = event.relatedTarget;
    if (to && to.nodeType === 1) {
      if (isInsideTooltip(to)) return; // 移入气泡：保持
      if (findHoverNode(to)) return;   // 移到另一个已译节点
    }
    hideTooltip(false);
  }

  function onScrollCapture(event) {
    if (isInsideTooltip(event.target)) return;
    if (tooltip && !tooltip.hidden && hoverNode) {
      positionTooltip(rectOf(hoverNode));
    }
  }

  function onResize() {
    if (tooltip && !tooltip.hidden && hoverNode) {
      positionTooltip(rectOf(hoverNode));
    }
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
