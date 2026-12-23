import test from 'node:test';
import assert from 'node:assert/strict';

// ---------- 最小 DOM mock（零依赖） ----------

const realSetTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));
// 把 1s 以上的长定时器（客户端 35s 超时、提示 2.6s、复制按钮 1.5s）压缩，测试不用真等
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms >= 1000 ? 150 : ms, ...args);

let documentRef = null;

class FakeCSSStyleSheet {
  constructor() {
    this.cssText = '';
  }
  replaceSync(text) {
    this.cssText = text;
  }
}
globalThis.CSSStyleSheet = FakeCSSStyleSheet;

class FakeShadowRoot {
  constructor(host) {
    this.host = host;
    this.nodeType = 11;
    this.children = [];
    this.parentNode = null;
    this.adoptedStyleSheets = [];
  }
  get textContent() {
    return this.children.map((c) => c.textContent).join('');
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    if (child.tagName === 'LINK') queueMicrotask(() => child.dispatch('load', {}));
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  contains(node) {
    if (node === this) return true;
    for (const child of this.children) {
      if (child === node) return true;
      if (child.contains && child.contains(node)) return true;
    }
    return false;
  }
  addEventListener() {}
}

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName || '').toUpperCase();
    this.nodeType = 1;
    this.id = '';
    this.className = '';
    this.children = [];
    this.parentNode = null;
    this.hidden = false;
    this.title = '';
    this.type = '';
    this.disabled = false;
    this.value = '';
    this.attrs = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = {
      setProperty(name, value) {
        this[name] = value;
      },
      removeProperty(name) {
        delete this[name];
      },
    };
    this._text = '';
    this.shadowRoot = null;
    if (this.tagName === 'BUTTON') {
      this.offsetWidth = 28;
      this.offsetHeight = 28;
    } else if (this.tagName === 'DIV') {
      this.offsetWidth = 200;
      this.offsetHeight = 60;
    } else {
      this.offsetWidth = 0;
      this.offsetHeight = 0;
    }
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  get isConnected() {
    let node = this;
    let guard = 0;
    while (node && guard < 100) {
      guard += 1;
      if (node === documentRef.documentElement) return true;
      if (node.host) {
        node = node.host;
        continue;
      }
      node = node.parentNode;
    }
    return false;
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(value) {
    this.children = [];
    this._text = value == null ? '' : String(value);
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    if (child.tagName === 'LINK') queueMicrotask(() => child.dispatch('load', {}));
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  contains(node) {
    if (node === this) return true;
    for (const child of this.children) {
      if (child === node) return true;
      if (child.contains && child.contains(node)) return true;
    }
    return false;
  }
  attachShadow() {
    const root = new FakeShadowRoot(this);
    this.shadowRoot = root;
    return root;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener() {}
  dispatch(type, event) {
    const ev = Object.assign(
      { type, target: this, preventDefault() {}, stopPropagation() {} },
      event || {},
    );
    for (const fn of (this.listeners.get(type) || []).slice()) fn(ev);
    return ev;
  }
  getBoundingClientRect() {
    const left = parseFloat(this.style.left) || 0;
    const top = parseFloat(this.style.top) || 0;
    const width = this.offsetWidth;
    const height = this.offsetHeight;
    return { left, top, right: left + width, bottom: top + height, width, height };
  }
}

const documentListeners = new Map();
const windowListeners = new Map();
const addListener = (map, type, fn) => {
  if (!map.has(type)) map.set(type, []);
  map.get(type).push(fn);
};

const doc = {
  readyState: 'complete',
  documentElement: new FakeElement('html'),
  body: new FakeElement('body'),
  createElement: (tag) => new FakeElement(tag),
  getElementById(id) {
    const walk = (node) => {
      if (node.id === id) return node;
      for (const child of node.children || []) {
        const hit = walk(child);
        if (hit) return hit;
      }
      return null;
    };
    return walk(doc.documentElement);
  },
  addEventListener: (type, fn) => addListener(documentListeners, type, fn),
  removeEventListener: () => {},
  execCommand: () => false,
};
doc.documentElement.appendChild(doc.body);
documentRef = doc;

const selectionState = { collapsed: true, text: '', ranges: [] };
const selection = {
  get isCollapsed() { return selectionState.collapsed; },
  get rangeCount() { return selectionState.ranges.length; },
  toString() { return selectionState.text; },
  getRangeAt(i) { return selectionState.ranges[i]; },
  removeAllRanges() {
    selectionState.ranges = [];
    selectionState.collapsed = true;
  },
  addRange(range) {
    selectionState.ranges = [range];
    selectionState.collapsed = false;
  },
};

const win = {
  innerWidth: 1200,
  innerHeight: 800,
  getSelection: () => selection,
  addEventListener: (type, fn) => addListener(windowListeners, type, fn),
  removeEventListener: () => {},
};

const clipboardWrites = [];
const clipboardMock = {
  writeText: async (text) => {
    clipboardWrites.push(text);
  },
};
try {
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: clipboardMock },
    configurable: true,
    writable: true,
  });
} catch (err) {
  // Node 版本不允许覆盖 navigator 时，下面的复制断言会如实失败
}

const sent = [];
let responder = null;
globalThis.chrome = {
  runtime: {
    id: 'test-ext-id',
    lastError: undefined,
    getURL: (p) => 'chrome-extension://test-ext-id/' + p,
    sendMessage: (message, cb) => {
      sent.push(message);
      if (responder) responder(message, cb);
    },
  },
};

globalThis.window = win;
globalThis.document = doc;

function fireDocument(type, event) {
  const ev = Object.assign(
    { type, target: doc.body, button: 0, key: '', preventDefault() {}, stopPropagation() {} },
    event || {},
  );
  for (const fn of (documentListeners.get(type) || []).slice()) fn(ev);
  return ev;
}

function fireWindow(type, event) {
  const ev = Object.assign(
    { type, target: doc, preventDefault() {}, stopPropagation() {} },
    event || {},
  );
  for (const fn of (windowListeners.get(type) || []).slice()) fn(ev);
  return ev;
}

function setSelection(text, rect, rects) {
  selectionState.text = text;
  selectionState.collapsed = false;
  const make = () => ({
    getBoundingClientRect: () => rect,
    getClientRects: () => rects || [rect],
  });
  const range = make();
  range.cloneRange = () => {
    const copy = make();
    copy.cloned = true;
    return copy;
  };
  selectionState.ranges = [range];
  return range;
}

function clearSelection() {
  selectionState.text = '';
  selectionState.collapsed = true;
  selectionState.ranges = [];
}

function findByClass(rootNode, cls) {
  const out = [];
  const walk = (node) => {
    if (typeof node.className === 'string' && node.className.split(/\s+/).indexOf(cls) !== -1) {
      out.push(node);
    }
    for (const child of node.children || []) walk(child);
  };
  walk(rootNode);
  return out;
}

const RECT_MID = { left: 200, top: 100, right: 300, bottom: 120, width: 100, height: 20 };
const RECT_UNION_HUGE = { left: 10, top: 10, right: 1100, bottom: 780, width: 1090, height: 770 };

await import('../src/styles.js');
await import('../src/content.js');
await sleep(5);

const host = doc.getElementById('quark-translate-root');
const shadow = host.shadowRoot;
const uiButton = () => findByClass(shadow, 'qt-btn')[0];
const uiBubble = () => findByClass(shadow, 'qt-bubble')[0];
const uiNotice = () => findByClass(shadow, 'qt-notice')[0];
const uiActions = () => findByClass(shadow, 'qt-bubble-actions')[0];

function resetUi() {
  fireDocument('keydown', { key: 'Escape' });
  clearSelection();
  sent.length = 0;
  responder = null;
}

function selectAndShowButton(text, rect, rects) {
  setSelection(text, rect, rects);
  fireDocument('mouseup', { target: doc.body, button: 0 });
  return sleep(5);
}

function clickTranslate() {
  uiButton().dispatch('click');
}

async function openSuccessBubble(text, rect, rects, translation) {
  resetUi();
  responder = (message, cb) => cb({ ok: true, translation: translation || '你好，世界' });
  await selectAndShowButton(text, rect, rects);
  clickTranslate();
  await sleep(5);
}

// 模拟真实浏览器在按钮上按下鼠标：mousedown 没被 preventDefault 时，默认动作会把页面选区折叠
function browserPress(el, forceCollapse) {
  let prevented = false;
  el.dispatch('mousedown', {
    target: el,
    button: 0,
    preventDefault() { prevented = true; },
    stopPropagation() {},
  });
  if (forceCollapse || !prevented) {
    selectionState.ranges = [];
    selectionState.collapsed = true;
  }
  return prevented;
}

// ---------- 测试 ----------

test('初始化：UI 挂进 shadow DOM，宿主内联关键样式，样式用 adoptedStyleSheets 注入', () => {
  assert.ok(host, 'host 应挂到 documentElement');
  assert.equal(host.parentNode, doc.documentElement);
  assert.ok(shadow, 'host 应有 shadowRoot');
  // 宿主是被插进页面的普通 div，页面 CSS 会压过 :host，关键定位必须内联
  assert.equal(host.style.position, 'fixed');
  assert.equal(host.style.top, '0');
  assert.equal(host.style.left, '0');
  assert.equal(host.style.width, '0');
  assert.equal(host.style.height, '0');
  assert.equal(host.style['z-index'], '2147483646');
  assert.equal(host.style['pointer-events'], 'none');
  // 样式文本经构造式样式表注入，不再依赖 <link>/content.css
  assert.equal(shadow.adoptedStyleSheets.length, 1);
  const css = shadow.adoptedStyleSheets[0].cssText;
  assert.match(css, /:host/);
  assert.match(css, /\.qt-bubble/);
  assert.match(css, /\.qt-btn/);
  assert.equal(shadow.children.some((c) => c.tagName === 'LINK'), false, '不应再用 <link> 加载样式');
  assert.equal(uiButton().hidden, true);
  assert.equal(uiBubble().hidden, true);
  assert.equal(uiNotice().hidden, true);
});

test('选区 → mouseup：显示「译」按钮，位置贴着选区末尾那块 rect（不是 union box）', async () => {
  resetUi();
  const endRect = { left: 900, top: 700, right: 1000, bottom: 720, width: 100, height: 20 };
  await selectAndShowButton('Hello world', RECT_UNION_HUGE, [RECT_MID, endRect]);
  const btn = uiButton();
  assert.equal(btn.hidden, false);
  assert.equal(btn.style.left, '1006px'); // endRect.right + 6
  assert.equal(btn.style.top, '670px'); // endRect.top - 28 - 2
  assert.equal(uiBubble().hidden, true);
});

test('空选区（collapsed）不显示按钮', async () => {
  resetUi();
  fireDocument('mouseup', { target: doc.body, button: 0 });
  await sleep(5);
  assert.equal(uiButton().hidden, true);
});

test('超长选区（>2000 字符）：不弹按钮、显示过长提示、不发任何请求', async () => {
  resetUi();
  await selectAndShowButton('a'.repeat(2001), RECT_MID);
  assert.equal(uiButton().hidden, true);
  assert.equal(uiNotice().hidden, false);
  assert.match(uiNotice().textContent, /2000/);
  assert.equal(sent.length, 0);
});

test('点「译」→ 加载态 → 成功态：显示译文与复制按钮，气泡贴着末尾 rect', async () => {
  resetUi();
  let pending = null;
  responder = (message, cb) => { pending = cb; };
  const endRect = { left: 200, top: 100, right: 300, bottom: 120, width: 100, height: 20 };
  await selectAndShowButton('Hello world', RECT_UNION_HUGE, [RECT_MID, endRect]);
  clickTranslate();

  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { type: 'QT_TRANSLATE', text: 'Hello world' });

  const bubble = uiBubble();
  assert.equal(bubble.hidden, false);
  assert.equal(uiButton().hidden, true);
  assert.match(bubble.textContent, /翻译中…/);
  assert.equal(uiActions().hidden, true);
  assert.equal(bubble.style.left, '200px');
  assert.equal(bubble.style.top, '128px'); // endRect.bottom + 8

  assert.ok(pending, '应有挂起的响应回调');
  pending({ ok: true, translation: '你好，世界' });
  await sleep(5);

  const translation = findByClass(shadow, 'qt-translation')[0];
  assert.ok(translation, '成功态应渲染译文节点');
  assert.equal(translation.textContent, '你好，世界');
  assert.equal(uiActions().hidden, false);
  const copyBtn = findByClass(shadow, 'qt-action')[0];
  assert.equal(copyBtn.textContent, '复制');
  assert.equal(bubble.style.left, '200px');
});

test('复制译文：真实时序（mousedown → click），mousedown 阻止选区折叠，复制后选区还原', async () => {
  await openSuccessBubble('Hello world', RECT_MID, null, '你好，世界');
  const copyBtn = findByClass(shadow, 'qt-action')[0];
  assert.ok(copyBtn);
  const writesBefore = clipboardWrites.length;

  const prevented = browserPress(copyBtn, false);
  assert.equal(prevented, true, '复制按钮 mousedown 应 preventDefault，避免页面选区被折叠');
  assert.equal(selectionState.collapsed, false, 'mousedown 后页面选区应保留');
  assert.equal(selectionState.ranges.length, 1);

  copyBtn.dispatch('click');
  await sleep(5);

  assert.equal(clipboardWrites.length, writesBefore + 1);
  assert.equal(clipboardWrites[clipboardWrites.length - 1], '你好，世界');
  assert.equal(selectionState.collapsed, false, '复制后应还原页面选区');
  assert.equal(selectionState.ranges.length, 1);
  assert.equal(selectionState.ranges[0].getBoundingClientRect().top, RECT_MID.top, '还原的应是原来的选区');
  assert.equal(copyBtn.textContent, '已复制');
});

test('复制译文：即使 mousedown 后选区仍被折叠，也能用 mousedown 时存下的 range 还原', async () => {
  await openSuccessBubble('Hello world', RECT_MID, null, '你好，世界');
  const copyBtn = findByClass(shadow, 'qt-action')[0];

  browserPress(copyBtn, true); // 强制折叠，模拟极端环境
  assert.equal(selectionState.collapsed, true);
  assert.equal(selectionState.ranges.length, 0);

  copyBtn.dispatch('click');
  await sleep(5);

  assert.equal(selectionState.collapsed, false, '应还原 mousedown 时存下的选区');
  assert.equal(selectionState.ranges.length, 1);
  assert.equal(selectionState.ranges[0].getBoundingClientRect().top, RECT_MID.top);
  assert.equal(copyBtn.textContent, '已复制');
});

test('复制过程中选区被收起（selectionchange 折叠）不会关掉气泡', async () => {
  await openSuccessBubble('Hello world', RECT_MID, null, '你好，世界');
  clearSelection();
  fireDocument('selectionchange');
  assert.equal(uiBubble().hidden, false);
  assert.equal(uiButton().hidden, true);
});

test('气泡下方空间不足时翻到选区上方，左右不溢出视口', async () => {
  const lowRect = { left: 1100, top: 740, right: 1180, bottom: 780, width: 80, height: 40 };
  await openSuccessBubble('Hello', lowRect);
  const bubble = uiBubble();
  // 宽 200：left 先按 rect.left=1100，1100+200>1192 则左移，且不小于 8
  const left = parseFloat(bubble.style.left);
  const top = parseFloat(bubble.style.top);
  assert.ok(left >= 8 && left + 200 <= 1200 - 8, `left=${left} 应在视口内`);
  assert.ok(top + 60 <= lowRect.top, `top=${top} 应在选区上方`);
  assert.equal(bubble.dataset.placement, 'above');
});

test('失败态：无 key 时显示提示和「打开设置页」按钮，点击发送 QT_OPEN_OPTIONS', async () => {
  resetUi();
  responder = (message, cb) => cb({
    ok: false,
    code: 'NO_KEY',
    message: '还没有填写 DeepSeek API Key。请点击下方按钮打开设置页填写。',
    openOptions: true,
  });
  await selectAndShowButton('Hello', RECT_MID);
  clickTranslate();
  await sleep(5);

  const errorNode = findByClass(shadow, 'qt-error')[0];
  assert.ok(errorNode, '失败态应渲染错误节点');
  assert.match(errorNode.textContent, /API Key/);
  assert.equal(uiBubble().hidden, false);
  const openBtn = findByClass(shadow, 'qt-action-primary')[0];
  assert.ok(openBtn, '应提供打开设置页按钮');
  assert.equal(openBtn.textContent, '打开设置页');

  openBtn.dispatch('click');
  await sleep(5);
  assert.ok(sent.some((m) => m.type === 'QT_OPEN_OPTIONS'), '应发送 QT_OPEN_OPTIONS');
});

test('客户端超时：background 不回包时气泡不会永久停在「翻译中…」', async () => {
  resetUi();
  responder = () => {}; // 永不回包
  await selectAndShowButton('Hello', RECT_MID);
  clickTranslate();
  await sleep(5);
  assert.match(uiBubble().textContent, /翻译中…/);

  await sleep(220); // 150ms 的压缩超时定时器已触发
  const bubble = uiBubble();
  assert.equal(bubble.hidden, false);
  assert.doesNotMatch(bubble.textContent, /翻译中…/);
  const errorNode = findByClass(shadow, 'qt-error')[0];
  assert.ok(errorNode, '超时应渲染错误态');
  assert.match(errorNode.textContent, /超时/);
  assert.equal(uiActions().hidden, true);
});

test('Esc、滚动页面、点页面空白 都会收起气泡与按钮', async () => {
  await openSuccessBubble('Hello', RECT_MID);
  assert.equal(uiBubble().hidden, false);

  fireDocument('keydown', { key: 'Escape' });
  assert.equal(uiBubble().hidden, true);
  assert.equal(uiButton().hidden, true);

  await openSuccessBubble('Hello', RECT_MID);
  fireWindow('scroll', { target: doc });
  assert.equal(uiBubble().hidden, true);

  await openSuccessBubble('Hello', RECT_MID);
  fireDocument('mousedown', { target: doc.body });
  assert.equal(uiBubble().hidden, true);
});

test('点气泡/按钮等 UI 内部、滚动气泡内部不会关闭气泡', async () => {
  await openSuccessBubble('Hello', RECT_MID);
  fireDocument('mousedown', { target: host });
  assert.equal(uiBubble().hidden, false);
  fireWindow('scroll', { target: host });
  assert.equal(uiBubble().hidden, false);
});

test('同一段选区时气泡开着，再次 mouseup 不重弹按钮', async () => {
  await openSuccessBubble('Hello', RECT_MID);
  fireDocument('mouseup', { target: doc.body, button: 0 });
  await sleep(5);
  assert.equal(uiButton().hidden, true);
  assert.equal(uiBubble().hidden, false);
});

test('复制译文：pointerdown 先存下的 range 也能在选区被折叠后还原（不经过 mousedown）', async () => {
  await openSuccessBubble('Hello world', RECT_MID, null, '你好，世界');
  const copyBtn = findByClass(shadow, 'qt-action')[0];
  assert.ok(copyBtn);

  copyBtn.dispatch('pointerdown', { target: copyBtn, button: 0 });
  // 模拟随后的默认动作折叠选区，且这次不走 mousedown 处理器
  selectionState.ranges = [];
  selectionState.collapsed = true;
  assert.equal(selectionState.collapsed, true);

  copyBtn.dispatch('click');
  await sleep(5);

  assert.equal(selectionState.collapsed, false, 'pointerdown 存下的选区应被还原');
  assert.equal(selectionState.ranges.length, 1);
  assert.equal(selectionState.ranges[0].getBoundingClientRect().top, RECT_MID.top);
  assert.equal(copyBtn.textContent, '已复制');
});

test('CSSStyleSheet 不可用时退回 shadow 内 <style> 注入样式', async () => {
  const savedSheet = globalThis.CSSStyleSheet;
  delete win.__quarkTranslateInjected;
  globalThis.CSSStyleSheet = undefined;
  try {
    // 带 query 的 import 会作为新模块重新执行 content.js
    await import('../src/content.js?fallback-style=1');
    await sleep(5);
  } finally {
    globalThis.CSSStyleSheet = savedSheet;
  }

  const freshHost = doc.getElementById('quark-translate-root');
  assert.ok(freshHost && freshHost.shadowRoot, '应重新构建 host 与 shadow');
  const freshShadow = freshHost.shadowRoot;
  assert.equal(freshShadow.adoptedStyleSheets.length, 0, '没有构造式样式表时不应写 adoptedStyleSheets');
  const styleEl = freshShadow.children.find((c) => c.tagName === 'STYLE');
  assert.ok(styleEl, '应退回 shadow 内的 <style> 元素');
  assert.match(styleEl.textContent, /\.qt-bubble/);
  assert.match(styleEl.textContent, /:host/);
  assert.equal(freshHost.style.position, 'fixed');
  assert.equal(freshHost.style['pointer-events'], 'none');
});
