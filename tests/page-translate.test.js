import test from 'node:test';
import assert from 'node:assert/strict';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- 最小 DOM mock（零依赖） ----------

class FakeText {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = value;
    this.parentNode = null;
    this.rect = null;
  }
  getClientRects() { return this.rect ? [this.rect] : []; }
  getBoundingClientRect() { return this.rect; }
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
      this.listeners = new Map();
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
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
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const arr = this.listeners.get(type) || [];
    const i = arr.indexOf(fn);
    if (i !== -1) arr.splice(i, 1);
  }
}

class FakeRange {
  selectNodeContents(node) { this._node = node; }
  getClientRects() {
    if (this._node && typeof this._node.getClientRects === 'function') return this._node.getClientRects();
    return [];
  }
}

class FakeDocumentFragment {
  constructor() {
    this.nodeType = 11;
    this.childNodes = [];
    this.parentNode = null;
  }
  get firstChild() { return this.childNodes[0] || null; }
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
  createDocumentFragment: () => new FakeDocumentFragment(),
  createRange: () => new FakeRange(),
  caretRangeFromPoint: () => null,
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

test('初始化与还原：host 挂进 shadow 注入样式，还原后彻底移除', () => {
  // beforeEach 的 RESTORE 会移除 host；START 会 ensureHost 重建
  setBody(pEl('Hello'));
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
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

  sendContent({ type: 'QT_PAGE_RESTORE' });
  assert.equal(documentMock.getElementById('quark-translate-page-root'), null, '还原应移除 host/shadow/气泡');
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
  await sleep(200);
    assert.equal(getTooltip().hidden, true, '移开原文后延迟收起');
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
  assert.ok(p1.nextSibling && p1.nextSibling.tagName === 'DIV', '第一段已插入译文块');
  assert.equal(p2.nextSibling, p3, '第二段后不应有译文块');
  assert.equal(p3.nextSibling, null, '第三段后不应有译文块');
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
  assert.ok(p1.nextSibling && p1.nextSibling.tagName === 'DIV', '第一段有译文块');
  assert.equal(p2.nextSibling, p3, '失败段落无译文块');
  assert.ok(p3.nextSibling && p3.nextSibling.tagName === 'DIV', '第三段有译文块');
  assert.deepEqual(state.errors, [{ code: 'RATE_LIMIT', message: '请求太频繁' }], '保留具体错误码与提示');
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
  assert.equal(again.res.ok, true, '已翻完再点应返回成功（完成态）');
  assert.equal(again.res.started, false);
  assert.equal(again.res.state.status, 'done');
  assert.equal(again.res.state.doneSegments, 3);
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

test('full 模式不删除受保护子树：混合块拆成文本段，只替换可翻文本', async () => {
const div = new FakeElement('DIV');
div.appendChild(new FakeText('Hello'));
div.appendChild(new FakeElement('INPUT'));
const pre = new FakeElement('PRE');
pre.appendChild(new FakeText('code'));
div.appendChild(pre);
const noTrans = new FakeElement('SPAN');
noTrans.setAttribute('translate', 'no');
noTrans.appendChild(new FakeText('Keep'));
div.appendChild(noTrans);
setBody(div);
sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'full' });
responder = okResponder;
sendContent({ type: 'QT_PAGE_START' });
await sleep(5);

assert.equal(div.childNodes[0].nodeValue, '译(Hello)');
assert.ok(div.childNodes.some((c) => c.nodeType === 1 && c.tagName === 'INPUT'), 'input 不应被删');
assert.ok(div.childNodes.some((c) => c.nodeType === 1 && c.tagName === 'PRE'), 'pre 不应被删');
const span = div.childNodes.find((c) => c.nodeType === 1 && c.tagName === 'SPAN');
assert.equal(span.textContent, 'Keep', 'translate=no 不应被删');
});

test('full 模式：含行内元素的段落也整段替换，还原后复用原节点且监听保留', async () => {
const p1 = new FakeElement('P');
p1.appendChild(new FakeText('Run '));
const code = new FakeElement('CODE');
code.appendChild(new FakeText('npm i'));
p1.appendChild(code);
let clicks = 0;
code.addEventListener('click', () => { clicks += 1; });
setBody(p1);
sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'full' });
responder = okResponder;
sendContent({ type: 'QT_PAGE_START' });
await sleep(5);

assert.equal(p1.textContent, '译(Run npm i)', '原文应被译文替换');
  assert.equal(p1.childNodes.length, 1, '只剩译文文本节点');

  sendContent({ type: 'QT_PAGE_RESTORE' });
  assert.equal(p1.textContent, 'Run npm i');
  const codeNode = p1.childNodes.find((c) => c.nodeType === 1 && c.tagName === 'CODE');
  assert.equal(codeNode, code, '还原应复用原 code 节点');
  assert.equal(codeNode.listeners.get('click').length, 1, '监听仍在');
});

test('还原不复用 cloneNode：节点身份与事件监听保留', async () => {
const p1 = pEl('Hello world');
let clicks = 0;
p1.addEventListener('click', () => { clicks += 1; });
setBody(p1, pEl('Second paragraph'));
sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'full' });
responder = okResponder;
sendContent({ type: 'QT_PAGE_START' });
await sleep(5);
assert.equal(p1.textContent, '译(Hello world)');

sendContent({ type: 'QT_PAGE_RESTORE' });
assert.equal(bodyEl.childNodes[0], p1, '还原应保持原节点对象（不 clone 替换）');
assert.equal(p1.textContent, 'Hello world');
assert.equal(p1.listeners.get('click').length, 1, '事件监听应保留');
});

test('悬停气泡：移出原文后进入气泡保持显示，移开延迟收起', async () => {
const p1 = pEl('Hello world');
setBody(p1, pEl('Second paragraph'));
sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
responder = okResponder;
sendContent({ type: 'QT_PAGE_START' });
await sleep(5);

fireDocument('mouseover', { target: p1 });
assert.equal(getTooltip().hidden, false);

fireDocument('mouseout', { relatedTarget: null });
const host = documentMock.getElementById('quark-translate-page-root');
fireDocument('mouseover', { target: host });
await sleep(200);
assert.equal(getTooltip().hidden, false, '移入气泡后应保持显示');

fireDocument('mouseout', { relatedTarget: bodyEl });
await sleep(200);
assert.equal(getTooltip().hidden, true, '移开气泡后延迟收起');
});

test('悬停气泡：进入 host 后连续 mousemove（target 重定向到 host）气泡保持显示', async () => {
const p1 = pEl('Hello world');
setBody(p1, pEl('Second paragraph'));
sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
responder = okResponder;
sendContent({ type: 'QT_PAGE_START' });
await sleep(5);

fireDocument('mouseover', { target: p1 });
assert.equal(getTooltip().hidden, false, '先在原文上显示气泡');

// 离开原文进入气泡：mouseout 先布防 150ms 延迟收起，mouseover(host) 再取消
fireDocument('mouseout', { relatedTarget: null });
const host = documentMock.getElementById('quark-translate-page-root');
fireDocument('mouseover', { target: host });

// 真实 shadow DOM 下气泡内 mousemove 被重定向为 host target；连续多次越过 150ms 窗口
for (let i = 0; i < 4; i += 1) {
  fireDocument('mousemove', { target: host, clientX: 10 + i, clientY: 10 });
  await sleep(60);
}
await sleep(200);
assert.equal(getTooltip().hidden, false, '光标一直在气泡内，连续 mousemove 不应收起气泡');
});

test('悬停气泡对照：进入 host 后移到空白，mousemove 仍会延迟收起', async () => {
const p1 = pEl('Hello world');
setBody(p1);
sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
responder = okResponder;
sendContent({ type: 'QT_PAGE_START' });
await sleep(5);

fireDocument('mouseover', { target: p1 });
assert.equal(getTooltip().hidden, false);

// 先移出原文（布防 150ms 收起），再进入气泡取消，模拟真实进入路径
fireDocument('mouseout', { relatedTarget: null });
const host = documentMock.getElementById('quark-translate-page-root');
fireDocument('mouseover', { target: host });

// 真正移到无命中的空白区域：坐标落在 p1 默认矩形(0,0,200,24) 之外，caret 不可用、几何也不命中
fireDocument('mousemove', { target: bodyEl, clientX: 300, clientY: 400 });
await sleep(60); // 越过 50ms 节流，执行命中解析
assert.equal(getTooltip().hidden, false, '延迟收起窗口内仍显示');
await sleep(200); // 越过 150ms 收起延时
assert.equal(getTooltip().hidden, true, '移到空白后应延迟收起');
});

test('游离文本成功后不标记父容器：未完成子段可被再次翻译', async () => {
const div = new FakeElement('DIV');
const leadText = new FakeText('Lead');
div.appendChild(leadText);
const pChild = bigEl('x', 1300); // 超 1200 → 独占一批
div.appendChild(pChild);
setBody(div);

responder = (message) => {
  if (message.text.includes('xxx')) return { ok: false, code: 'RATE_LIMIT', message: '请求太频繁', openOptions: false };
  return { ok: true, translation: okBatch(message) };
};
sendContent({ type: 'QT_PAGE_START' });
await sleep(10);
const state1 = sendContent({ type: 'QT_PAGE_GET_STATE' }).res.state;
assert.equal(state1.doneSegments, 1, '只有游离文本成功');
assert.equal(state1.errorSegments, 1);

responder = okResponder;
sendContent({ type: 'QT_PAGE_START' });
await sleep(10);
const state2 = sendContent({ type: 'QT_PAGE_GET_STATE' }).res.state;
assert.equal(state2.status, 'done');
assert.equal(state2.doneSegments, 1, '补齐未完成的子段');
assert.equal(state2.errorSegments, 0);
});

test('悬停模式：同父多段文本按文本节点为键，各自显示各自译文', async () => {
  const div = new FakeElement('DIV');
  const firstText = new FakeText('First');
  div.appendChild(firstText);
  div.appendChild(new FakeElement('INPUT'));
  const secondText = new FakeText('Second');
  div.appendChild(secondText);
  setBody(div);
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);

  let caretTextNode = null;
  documentMock.caretRangeFromPoint = () => ({ startContainer: caretTextNode });

  caretTextNode = firstText;
  fireDocument('mouseover', { target: div, clientX: 1, clientY: 1 });
  assert.equal(getTooltip().textContent, '译(First)', '悬停 First 显示 First 译文');

  // 同父文本间移动：目标仍是 div，不会再触发 mouseover，靠 mousemove 重命中刷新
  caretTextNode = secondText;
  fireDocument('mousemove', { target: div, clientX: 2, clientY: 2 });
  await sleep(60);
  assert.equal(getTooltip().textContent, '译(Second)', 'mousemove 后应刷新为 Second 译文');
});

test('SPA 原位更新正文后可再次翻译并显示新译文', async () => {
  const p1 = pEl('Old');
  setBody(p1);
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);
  assert.equal(batchRequests().length, 1);

  // SPA 在同一节点上原位更新正文
  p1.textContent = 'New';
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);
  assert.equal(batchRequests().length, 2, '应有新请求');

  fireDocument('mouseover', { target: p1 });
  assert.equal(getTooltip().textContent, '译(New)', '悬停显示新译文');
});

test('编号异常：整批重试一次后拆单段重发', async () => {
  const p1 = pEl('Alpha');
  const p2 = pEl('Beta');
  setBody(p1, p2);
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'bilingual' });
  let batchCount = 0;
  let singleCount = 0;
  responder = (message) => {
    const markers = (message.text.match(/^\[\d+\]/gm) || []).length;
    if (markers > 1) {
      batchCount += 1;
      return { ok: true, translation: '[1]\n错误\n[1]\n重复' };
    }
    singleCount += 1;
    return { ok: true, translation: okBatch(message) };
  };
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(20);

  assert.equal(batchCount, 2, '整批应请求两次（重试一次）');
  assert.equal(singleCount, 2, '应拆成 2 个单段请求');
  const state = sendContent({ type: 'QT_PAGE_GET_STATE' }).res.state;
  assert.equal(state.status, 'done');
  assert.equal(state.doneSegments, 2);
  assert.equal(p1.nextSibling.textContent, '译(Alpha)');
  assert.equal(p2.nextSibling.textContent, '译(Beta)');
});

test('悬停模式：caretRangeFromPoint 不可用时按 Range 命中回退', async () => {
  const div = new FakeElement('DIV');
  const firstText = new FakeText('First');
  firstText.rect = { left: 0, top: 0, right: 50, bottom: 20 };
  div.appendChild(firstText);
  div.appendChild(new FakeElement('INPUT'));
  const secondText = new FakeText('Second');
  secondText.rect = { left: 60, top: 0, right: 120, bottom: 20 };
  div.appendChild(secondText);
  setBody(div);
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);

  documentMock.caretRangeFromPoint = () => null; // caret 不可用

  fireDocument('mouseover', { target: div, clientX: 10, clientY: 10 });
  assert.equal(getTooltip().textContent, '译(First)', '命中 First');

  fireDocument('mouseover', { target: div, clientX: 80, clientY: 10 });
  assert.equal(getTooltip().textContent, '译(Second)', '命中 Second');
});

test('译文含连续空格：再点翻译不重发请求，还原回到最初原文', async () => {
  const p1 = pEl('Original');
  setBody(p1);
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'full' });
  responder = () => ({ ok: true, translation: '[1]\n译文  空格' });
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);
  assert.equal(batchRequests().length, 1);
  assert.equal(p1.textContent, '译文  空格');

  // 再点翻译：当前文本归一化后等于已记录译文，不应重发请求
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);
  assert.equal(batchRequests().length, 1, '不应重发请求');

  // 还原应回到最初原文
  sendContent({ type: 'QT_PAGE_RESTORE' });
  assert.equal(bodyEl.childNodes[0].textContent, 'Original');
});

test('悬停：从空白进入文本（caret 不可用）能首次出现气泡', async () => {
  const div = new FakeElement('DIV');
  const firstText = new FakeText('First');
  firstText.rect = { left: 50, top: 0, right: 100, bottom: 20 };
  div.appendChild(firstText);
  div.appendChild(new FakeElement('INPUT'));
  const secondText = new FakeText('Second');
  secondText.rect = { left: 120, top: 0, right: 180, bottom: 20 };
  div.appendChild(secondText);
  setBody(div);
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);

  documentMock.caretRangeFromPoint = () => null;

  fireDocument('mouseover', { target: div, clientX: 10, clientY: 10 });
  assert.equal(getTooltip().hidden, true, '空白处不显示');

  fireDocument('mousemove', { target: div, clientX: 60, clientY: 10 });
  await sleep(60);
  assert.equal(getTooltip().hidden, false, '移到文本应出现气泡');
  assert.equal(getTooltip().textContent, '译(First)');
});

test('悬停：从文本移到空白后气泡延迟收起', async () => {
  const div = new FakeElement('DIV');
  const firstText = new FakeText('First');
  firstText.rect = { left: 0, top: 0, right: 50, bottom: 20 };
  div.appendChild(firstText);
  div.appendChild(new FakeElement('INPUT')); // 使 firstText 成为文本段（div 不整体成段）
  setBody(div);
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);

  documentMock.caretRangeFromPoint = () => null;

  fireDocument('mouseover', { target: div, clientX: 10, clientY: 10 });
  assert.equal(getTooltip().hidden, false, '文本上显示气泡');

  fireDocument('mousemove', { target: div, clientX: 200, clientY: 10 });
  await sleep(300);
  assert.equal(getTooltip().hidden, true, '移到空白后收起');
});

test('悬停：重叠矩形优先事件目标（前景段）', async () => {
  const back = pEl('Back');
  back.rect = { left: 0, top: 0, right: 100, bottom: 20 };
  const front = pEl('Front');
  front.rect = { left: 0, top: 0, right: 100, bottom: 20 };
  setBody(back, front);
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);

  documentMock.caretRangeFromPoint = () => null;

  fireDocument('mouseover', { target: front, clientX: 50, clientY: 10 });
  assert.equal(getTooltip().textContent, '译(Front)', '应显示前景段译文');
});

test('切模式清除 mousemove 节流定时器与 lastPointer，不重新弹气泡', async () => {
  const p1 = pEl('Hello world');
  setBody(p1);
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  responder = okResponder;
  sendContent({ type: 'QT_PAGE_START' });
  await sleep(5);

  fireDocument('mouseover', { target: p1 });
  assert.equal(getTooltip().hidden, false);

  fireDocument('mousemove', { target: p1, clientX: 1, clientY: 1 });
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'full' });
  sendContent({ type: 'QT_PAGE_SET_MODE', mode: 'hover' });
  await sleep(60);

  assert.equal(getTooltip().hidden, true, '切模式后旧 mousemove 定时器不应重新弹出气泡');
});
