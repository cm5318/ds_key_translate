// 整页翻译的纯逻辑（切段、合批、编号解析、并发调度）。
// 浏览器里作为 content script 普通脚本加载（manifest 里排在 page-translate.js 前面），
// 把函数挂到 globalThis.__QT_PAGE__ 上；node 测试里可以直接 import 本文件读取同一份逻辑。
(() => {
  'use strict';

  const BATCH_TARGET_CHARS = 1200; // 每批打包的目标字符数（按码点计）
  const CONCURRENCY = 2;           // 并发请求上限
  const MARK_ATTR = 'data-qt-translated';      // 已翻译节点的标记
  const TRANS_ATTR = 'data-qt-page-translation'; // 注入的译文块标记

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'PRE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
    'IFRAME', 'OBJECT', 'EMBED', 'CANVAS', 'SVG', 'VIDEO', 'AUDIO', 'MAP',
  ]);

  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'DD', 'DETAILS', 'DIV',
    'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2',
    'H3', 'H4', 'H5', 'H6', 'HEADER', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'SECTION',
    'SUMMARY', 'TD', 'TH', 'UL',
  ]);

  /** 文本是否有“可翻译”意义：去掉空白后至少含一个 Unicode 字母（跳过纯空白、纯数字/符号）。 */
  function hasMeaningfulText(text) {
    if (typeof text !== 'string') return false;
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t) return false;
    return /\p{L}/u.test(t);
  }

  /** 元素是否整体跳过（脚本、样式、表单控件、代码块、可编辑区、已翻译、translate=no 等）。 */
  function isSkipElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = (el.tagName || '').toUpperCase();
    if (SKIP_TAGS.has(tag)) return true;
    if (typeof el.getAttribute === 'function') {
      const ce = el.getAttribute('contenteditable');
      if (ce === 'true' || ce === '') return true;
      if (el.getAttribute('translate') === 'no') return true;
    }
    if (typeof el.hasAttribute === 'function') {
      if (el.hasAttribute(MARK_ATTR) || el.hasAttribute(TRANS_ATTR)) return true;
    }
    return false;
  }

  /** 元素是否可见（hidden、内联或计算样式里的 display/visibility 隐藏）。 */
  function isVisible(el) {
    if (!el || el.nodeType !== 1) return true;
    if (el.hidden) return false;
    const style = el.style || {};
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }
    try {
      let cs = null;
      const win = el.ownerDocument && el.ownerDocument.defaultView;
      if (win && typeof win.getComputedStyle === 'function') cs = win.getComputedStyle(el);
      else if (typeof el.getComputedStyle === 'function') cs = el.getComputedStyle();
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) {
        return false;
      }
    } catch (err) {
      // 拿不到计算样式时不据此判断
    }
    return true;
  }

  /** 归一化一段文本：统一换行、压缩空白，保留段落结构。 */
  function normalizeText(raw) {
    return String(raw || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /**
   * 展平一个元素内的可见文本（跳过被整体跳过的子元素），用于合批与判断“叶子块”。
   * 内联 <code>/<a>/<b>/<em> 等的文本会被保留（批翻译 prompt 要求代码/链接原样）。
   */
  function collectDirectText(el) {
    let out = '';
    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        out += node.nodeValue || '';
        return;
      }
      if (node.nodeType !== 1) return;
      if (isSkipElement(node)) return;
      if ((node.tagName || '').toUpperCase() === 'BR') {
        out += '\n';
        return;
      }
      for (const child of node.childNodes || []) walk(child);
    }
    walk(el);
    return out;
  }

  function hasTextInBlock(el) {
    return hasMeaningfulText(collectDirectText(el));
  }

  /** 叶子块：块级元素，且没有任何“含文本的块级子元素”（避免父子重复收集）。 */
  function isLeafBlock(el) {
    for (const child of el.children || []) {
      if (!child || child.nodeType !== 1) continue;
      if (isSkipElement(child)) continue;
      if (BLOCK_TAGS.has((child.tagName || '').toUpperCase()) && hasTextInBlock(child)) {
        return false;
      }
    }
    return true;
  }

  /**
   * 从 root 起收集可翻译的片段。
   * 返回 [{ kind:'element', node, text } | { kind:'text', node, text, rawText }]。
   * - element：叶子块元素（段落/标题/列表项/表格单元格/引用等），text 是展平后的文本。
   * - text：非叶子块容器里的“游离/引导”文本节点，rawText 保留原文用于还原。
   * 跳过：跳过标签、contenteditable、translate=no、已翻译/已注入节点、不可见节点、纯空白/纯符号文本。
   */
  function collectSegments(root) {
    const segments = [];
    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        const raw = node.nodeValue || '';
        if (hasMeaningfulText(raw)) {
          segments.push({ kind: 'text', node: node, text: normalizeText(raw), rawText: raw });
        }
        return;
      }
      if (node.nodeType !== 1) return;
      if (isSkipElement(node)) return;
      if (!isVisible(node)) return;
      const tag = (node.tagName || '').toUpperCase();
      if (BLOCK_TAGS.has(tag) && isLeafBlock(node)) {
        const text = normalizeText(collectDirectText(node));
        if (hasMeaningfulText(text)) {
          segments.push({ kind: 'element', node: node, text: text });
        }
        return;
      }
      for (const child of node.childNodes || []) walk(child);
    }
    walk(root);
    return segments;
  }

  /**
   * 把片段按目标字符数贪心打包成批；单个超长片段独占一批（不硬拆，避免断句错译）。
   * 返回片段数组的数组。
   */
  function packBatches(segments, targetChars) {
    const target = typeof targetChars === 'number' && targetChars > 0 ? targetChars : BATCH_TARGET_CHARS;
    const batches = [];
    let current = [];
    let size = 0;
    for (const seg of segments || []) {
      const len = Array.from(seg.text || '').length;
      if (current.length > 0 && size + len > target) {
        batches.push(current);
        current = [];
        size = 0;
      }
      current.push(seg);
      size += len;
    }
    if (current.length) batches.push(current);
    return batches;
  }

  /** 构造一批的用户消息：每段以独占一行的 [编号] 开头。 */
  function buildBatchText(segs) {
    return (segs || []).map((s, i) => '[' + (i + 1) + ']\n' + s.text).join('\n\n');
  }

  /**
   * 解析模型返回的编号译文。
   * 规则：以独占一行（或行首）的 [N] 作为段落起始；后续行直到下一个 [N] 都算该段译文。
   * 返回 { ok, translations }：translations 与输入一一对应（1..expectedCount），
   * ok=false 表示段数对不上或某段缺失（调用方据此降级）。
   */
  function parseBatchResponse(raw, expectedCount) {
    const count = typeof expectedCount === 'number' && expectedCount > 0 ? expectedCount : 0;
    const translations = new Array(count).fill(null);
    if (typeof raw !== 'string' || count === 0) return { ok: false, translations: translations };

    const buffers = new Map();
    let current = -1;
    for (const line of raw.split(/\r?\n/)) {
      const m = /^\[(\d{1,4})\][ \t]*(.*)$/.exec(line);
      if (m) {
        current = Number(m[1]);
        if (!buffers.has(current)) buffers.set(current, []);
        if (m[2]) buffers.get(current).push(m[2]);
        continue;
      }
      if (current > 0 && buffers.has(current)) buffers.get(current).push(line);
    }

    for (const [idx, parts] of buffers) {
      if (idx >= 1 && idx <= count) {
        translations[idx - 1] = parts.join('\n').trim();
      }
    }

    const ok = translations.every((t, i) => typeof t === 'string' && t.length > 0);
    return { ok: ok, translations: translations };
  }

  /** 以固定并发上限运行队列；worker(item) 返回 Promise，全部完成后 resolve。 */
  async function runWithConcurrency(items, limit, worker) {
    const list = items || [];
    const n = Math.max(1, Math.min(typeof limit === 'number' && limit > 0 ? limit : 1, list.length));
    let index = 0;
    async function next() {
      while (index < list.length) {
        const item = list[index];
        index += 1;
        await worker(item);
      }
    }
    const runners = [];
    for (let i = 0; i < n; i += 1) runners.push(next());
    await Promise.all(runners);
  }

  globalThis.__QT_PAGE__ = {
    BATCH_TARGET_CHARS: BATCH_TARGET_CHARS,
    CONCURRENCY: CONCURRENCY,
    MARK_ATTR: MARK_ATTR,
    TRANS_ATTR: TRANS_ATTR,
    hasMeaningfulText: hasMeaningfulText,
    isSkipElement: isSkipElement,
    isVisible: isVisible,
    normalizeText: normalizeText,
    collectSegments: collectSegments,
    packBatches: packBatches,
    buildBatchText: buildBatchText,
    parseBatchResponse: parseBatchResponse,
    runWithConcurrency: runWithConcurrency,
  };
})();
