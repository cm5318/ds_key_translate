import test from 'node:test';
import assert from 'node:assert/strict';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- 最小 DOM mock（零依赖） ----------

class FakeText {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = value;
    this.parentNode = null;
  }
}

class FakeShadowRoot {
  constructor(host) {
    this.host = host;
    this.nodeType = 11;
    this.childNodes = [];
    this.parentNode = null;
    this.adoptedStyleSheets = [];
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i !== -1) this.childNodes.splice(i, 1);
    child.parentNode = null;
    return child;
  }
  contains(node) {
    if (node === this) return true;
    for (const c of this.childNodes) {
      if (c === node) return true;
      if (c.nodeType === 1 && c.contains(node)) return true;
    }
    return false;
  }
}

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.nodeType = 1;
    this.childNodes = [];
    this.parentNode = null;
    this.hidden = false;
    this.className = '';
    this.id = '';
    this.attrs = new Map();
    this._offsetWidth = 0;
    this._offsetHeight = 0;
    this.rect = { left: 0, top: 0, right: 200, bottom: 24, width: 200, height: 24 };
    this.style = {
      setProperty(name, value) { this[name] = value; },
      removeProperty(name) { delete this[name]; },
    };
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get nextSibling() {
    const parent = this.parentNode;
    if (!parent) return null;
    const i = parent.childNodes.indexOf(this);
    return i >= 0 && i + 1 < parent.childNodes.length ? parent.childNodes[i + 1] : null;
  }
  get textContent() {
    let out = '';
    for (const c of this.childNodes) {
      if (c.nodeType === 3) out += c.nodeValue;
      else if (c.nodeType === 1) out += c.textContent;
    }
    return out;
  }
  set textContent(value) {
    this.childNodes = [];
    this.appendChild(new FakeText(String(value)));
  }
  get offsetWidth() { return this._offsetWidth; }
  get offsetHeight() { return this._offsetHeight; }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i !== -1) this.childNodes.splice(i, 1);
    child.parentNode = null;
    return child;
  }
  insertBefore(newNode, ref) {
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    newNode.parentNode = this;
    if (i === -1) this.childNodes.push(newNode);
    else this.childNodes.splice(i, 0, newNode);
    return newNode;
  }
  replaceChild(newNode, ref) {
    const i = this.childNodes.indexOf(ref);
    if (i === -1) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    newNode.parentNode = this;
    this.childNodes[i] = newNode;
    ref.parentNode = null;
    return ref;
  }
  cloneNode(deep) {
    const c = new FakeElement(this.tagName);
    c.attrs = new Map(this.attrs);
    c.hidden = this.hidden;
    c.className = this.className;
    c.id = this.id;
    if (deep) {
      for (const child of this.childNodes) {
        c.appendChild(child.nodeType === 3 ? new FakeText(child.nodeValue) : child.cloneNode(true));
      }
    }
    return c;
  }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  hasAttribute(name) { return this.attrs.has(name); }
  removeAttribute(name) { this.attrs.delete(name); }
  attachShadow() {
    this.shadowRoot = new FakeShadowRoot(this);
    return this.shadowRoot;
  }
  getBoundingClientRect() { return this.rect; }
  contains(node) {
    for (const c of this.childNodes) {
      if (c === node) return true;
      if (c.nodeType === 1 && c.contains(node)) return true;
    }
    return false;
  }
}

class FakeCSSStyleSheet {
  replaceSync(text) { this.cssText = text; }
}
globalThis.CSSStyleSheet = FakeCSSStyleSheet;

const EXT_ID = 'test-ext-id';
const documentListeners = new Map();
const windowListeners = new Map();
const addListener = (map, type, fn) => {
  if (!map.has(type)) map.set(type, []);
  map.get(type).push(fn);
};

const htmlEl = new FakeElement('HTML');
const bodyEl = new FakeElement('BODY');
htmlEl.appendChild(bodyEl);

const documentMock = {
  readyState: 'complete',
  documentElement: htmlEl,
  body: bodyEl,
  createElement: (tag) => new FakeElement(tag),
  getElementById(id) {
    const walk = (node) => {
      if (node.id === id) return node;
      for (const c of node.childNodes) {
        if (c.nodeType === 1) {
          const hit = walk(c);
          if (hit) return hit;
        }
      }
      return null;
    };
    return walk(htmlEl);
  },
  addEventListener: (type, fn) => addListener(documentListeners, type, fn),
};

const windowMock = {
  innerWidth: 1200,
  innerHeight: 800,
  addEventListener: (type, fn) => addListener(windowListeners, type, fn),
};

let sent = [];
let responder = null; // (message) => result
let deferred = false;
let pending = [];    // [{ message, cb }]
let contentListener = null;

globalThis.chrome = {
  runtime: {
    id: EXT_ID,
    lastError: undefined,
    onMessage: { addListener: (fn) => { contentListener = fn; } },
    sendMessage: (message, cb) => {
      sent.push(message);
      if (message.type === 'QT_TRANSLATE_BATCH') {
        if (deferred) pending.push({ message, cb });
        else if (responder && cb) cb(responder(message));
        else if (cb) cb({ ok: false, code: 'UNKNOWN', message: '未配置响应', openOptions: false });
      } else if (cb) {
        cb(undefined);
      }
    },
  },
};

globalThis.window = windowMock;
globalThis.document = documentMock;

await import('../src/page-core.js');
await import('../src/page-styles.js');
await import('../src/page-translate.js');
await sleep(0);

// ---------- 辅助 ----------

const batchRequests = () => sent.filter((m) => m.type === 'QT_TRANSLATE_BATCH');

function sendContent(message) {
  let res;
  let responded = false;
  const sendResponse = (v) => { responded = true; res = v; };
  contentListener(message, { id: EXT_ID, url: 'https://example.com' }, sendResponse);
  return { res, responded };
}

function pEl(text) {
  const p = new FakeElement('P');
  p.appendChild(new FakeText(text));
  return p;
}

function bigEl(ch, len) {
  return pEl(ch.repeat(len));
}

function setBody(...children) {
  for (const c of bodyEl.childNodes.slice()) bodyEl.removeChild(c);
  for (const c of children) bodyEl.appendChild(c);
}

function resetPage() {
  if (contentListener) sendContent({ type: 'QT_PAGE_RESTORE' });
  sent.length = 0;
  responder = null;
  deferred = false;
  pending.length = 0;
}

function getTooltip() {
  const host = documentMock.getElementById('quark-translate-page-root');
  return host && host.shadowRoot ? host.shadowRoot.childNodes[0] : null;
}

function fireDocument(type, event) {
  const ev = Object.assign(
    { type, target: bodyEl, button: 0, preventDefault() {}, stopPropagation() {} },
    event || {},
  );
  for (const fn of (documentListeners.get(type) || []).slice()) fn(ev);
}

function okBatch(message) {
  const blocks = message.text.split(/\n\n/);
  return blocks.map((b) => {
    const nl = b.indexOf('\n');
    const head = b.slice(0, nl);
    const text = b.slice(nl + 1);
    return head + '\n译(' + text + ')';
  }).join('\n');
}

const okResponder = (message) => ({ ok: true, translation: okBatch(message) });

test.beforeEach(resetPage);

// ---------- 测试 ----------

test('初始化：整页翻译 host 挂进 shadow，注入 page 样式', () => {
  const host = documentMock.getElementById('quark-translate-page-root');
  assert.ok(host, 'host 应存在');
  assert.equal(host.parentNode, htmlEl);
  assert.ok(host.shadowRoot, '应有 shadowRoot');
  assert.equal(host.shadowRoot.adoptedStyleSheets.length, 1);
  assert.match(host.shadowRoot.adoptedStyleSheets[0].cssText, /qt-pt-tooltip/);
  assert.equal(host.style.position, 'fixed');
  assert.equal(host.style['z-index'], '2147483645');
  const tooltip = getTooltip();
  assert.ok(tooltip);
  assert.equal(tooltip.hidden, true);
});

test('START：收集段落、发 QT_TRANSLATE_BATCH、进度走到完成', async () => {
  setBody(pEl('Hello world'), pEl('Second paragraph'), pEl('Third paragraph'));
  responder = okResponder;
  const start = sendContent({ type: 'QT_PAGE_START' });
  assert.equal(start.res.ok, true);
  assert.equal(start.res.started, true);
  assert.equal(start.res.state.status, 'translating');
  assert.equal(start.res.state.totalSegments, 3);

  await sleep(5);
  assert.equal(batchRequests().length, 1);
  const state = sendContent({ type: 'QT_PAGE_GET_STATE' }).res.state;
  assert.equal(state.status, 'done');
  assert.equal(state.doneSegments, 3);
  assert.equal(state.errorSegments, 0);
});

test('bilingual 模式：译文块插在原文下方，还原整块删掉', async () => {
  const p1 = pEl('Hello world');
  setBody(p1, pEl('Second paragraph'), pEl('Third paragraph'));
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);

  const div = p1.nextSibling;
  assert.ok(div && div.tagName === 'DIV', '应有译文块');
  assert.equal(div.getAttribute('data-qt-page-translation'), '1');
  assert.equal(div.textContent, '译(Hello world)');
  assert.equal(p1.textContent, 'Hello world', '原文应保留');
  assert.equal(p1.getAttribute('data-qt-translated'), '1');

  sendContent({ type: 'QT_PAGE_RESTORE' });
  assert.equal(bodyEl.childNodes.length, 3, '译文块应被删除');
  assert.equal(bodyEl.childNodes[0].textContent, 'Hello world');
});

test('full 模式：替换 textContent，还原恢复原文', async () => {
  setBody(pEl('Hello world'), pEl('Second paragraph'), pEl('Third paragraph'));
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'full' });
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);

  assert.equal(bodyEl.childNodes[0].textContent, '译(Hello world)');
  assert.equal(bodyEl.childNodes[0].getAttribute('data-qt-translated'), '1');

  sendContent({ type: 'QT_PAGE_RESTORE' });
  assert.equal(bodyEl.childNodes.length, 3);
  assert.equal(bodyEl.childNodes[0].textContent, 'Hello world');
});

test('hover 模式：页面只显示原文，hover 浮出译文，移开收起', async () => {
  const p1 = pEl('Hello world');
  setBody(p1, pEl('Second paragraph'), pEl('Third paragraph'));
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);

  assert.equal(p1.textContent, 'Hello world', '页面应只显示原文');
  assert.equal(bodyEl.childNodes.length, 3, '不应插入译文块');
  assert.equal(bodyEl.children.some((c) => c.getAttribute('data-qt-page-translation')), false, '无译文块');

  fireDocument('mouseover', { target: p1 });
  const tooltip = getTooltip();
  assert.equal(tooltip.hidden, false);
  assert.equal(tooltip.textContent, '译(Hello world)');

  fireDocument('mouseout', { relatedTarget: null });
  assert.equal(getTooltip().hidden, true);
});

test('切模式重排不重发请求', async () => {
  setBody(pEl('Hello world'), pEl('Second paragraph'), pEl('Third paragraph'));
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);
  assert.equal(batchRequests().length, 1);

  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'full' });
  assert.equal(bodyEl.childNodes[0].textContent, '译(Hello world)');

  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  assert.equal(bodyEl.childNodes[0].textContent, 'Hello world');

  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'bilingual' });
  assert.equal(bodyEl.childNodes[0].nextSibling.tagName, 'DIV');

  assert.equal(batchRequests().length, 1, '切模式不应再发请求');
});

test('取消：已翻的段落保留，不翻译未翻段落', async () => {
  const p1 = bigEl('a', 1000);
  const p2 = bigEl('b', 1000);
  const p3 = bigEl('c', 1000);
  setBody(p1, p2, p3);
  deferred = true;

  sendContent({ type: 'QT_PAGE_START' });
  await sleep(0);
  // 并发 2：先发出两批
  assert.equal(pending.length, 2);
  // 完成第一批（p1），worker 会再取第三批
  const first = pending.shift();
  first.cb({ ok: true, translation: okBatch(first.message) });
  await sleep(0);
  // 现在 pending 里是第二批 + 新取出的第三批
  assert.equal(pending.length, 2);

  sendContent({ type: 'QT_PAGE_CANCEL' });
  // 剩余的请求被丢弃（cancel 后 runId 变化，processBatch 直接返回）
  while (pending.length) pending.shift().cb({ ok: true, translation: '' });
  await sleep(5);

  const state = sendContent({ type: 'QT_PAGE_GET_STATE' }).res.state;
  assert.equal(state.status, 'canceled');
  assert.equal(state.doneSegments, 1, '只保留已翻译的第一段');
  assert.equal(state.totalSegments, 3);
  assert.equal(p1.getAttribute('data-qt-translated'), '1', '第一段已标记');
  assert.equal(p2.getAttribute('data-qt-translated'), null, '第二段未翻译');
  assert.equal(p3.getAttribute('data-qt-translated'), null, '第三段未翻译');
});

test('单批失败不影响其它批：失败的段落不标记，其余正常翻译', async () => {
  const p1 = bigEl('a', 1000);
  const p2 = bigEl('b', 1000);
  const p3 = bigEl('c', 1000);
  setBody(p1, p2, p3);
  responder = (message) => {
    if (message.text.includes('bbb')) {
      return { ok: false, code: 'RATE_LIMIT', message: '请求太频繁', openOptions: false };
    }
    return { ok: true, translation: okBatch(message) };
  };
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(10);

  const state = sendContent({ type: 'QT_PAGE_GET_STATE' }).res.state;
  assert.equal(state.status, 'done');
  assert.equal(state.doneSegments, 2);
  assert.equal(state.errorSegments, 1);
  assert.equal(p1.getAttribute('data-qt-translated'), '1');
  assert.equal(p2.getAttribute('data-qt-translated'), null, '失败段落不标记');
  assert.equal(p3.getAttribute('data-qt-translated'), '1');
});

test('NO_KEY 中止整页翻译并标记可打开设置页', async () => {
  const p1 = bigEl('a', 1000);
  const p2 = bigEl('b', 1000);
  const p3 = bigEl('c', 1000);
  setBody(p1, p2, p3);
  responder = () => ({ ok: false, code: 'NO_KEY', message: '还没有填写 DeepSeek API Key。', openOptions: true });
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(10);

  const state = sendContent({ type: 'QT_PAGE_GET_STATE' }).res.state;
  assert.equal(state.status, 'error');
  assert.equal(state.error.openOptions, true);
  assert.match(state.error.message, /API Key/);
  assert.equal(state.doneSegments, 0);
});

test('重复点「翻译整页」不重复请求已翻译段落', async () => {
  setBody(pEl('Hello world'), pEl('Second paragraph'), pEl('Third paragraph'));
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);
  assert.equal(batchRequests().length, 1);

  const again = sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);
  assert.equal(batchRequests().length, 1, '不应再发请求');
  assert.equal(again.res.ok, false);
  assert.equal(again.res.code, 'EMPTY');
});

test('并发上限：同一时刻在途批请求不超过 2', async () => {
  setBody(
    bigEl('a', 1000), bigEl('b', 1000), bigEl('c', 1000), bigEl('d', 1000), bigEl('e', 1000),
  );
  deferred = true;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(0);
  assert.equal(pending.length, 2, '初始并发应为 2');

  const a = pending.shift();
  a.cb({ ok: true, translation: okBatch(a.message) });
  await sleep(0);
  assert.equal(pending.length, 2, '补位后仍不超过 2');

  const b = pending.shift();
  b.cb({ ok: true, translation: okBatch(b.message) });
  await sleep(0);
  assert.equal(pending.length, 2, '继续补位仍不超过 2');

  // 收尾，避免残留
  sendContent({ type: 'QT_PAGE_CANCEL' });
  while (pending.length) pending.shift().cb({ ok: true, translation: '' });
  await sleep(5);
});
