import test from 'node:test';
import assert from 'node:assert/strict';

// ---------- 最小 DOM mock（零依赖） ----------

function fakeEl() {
  const el = {
    textContent: '',
    dataset: {},
    hidden: false,
    disabled: false,
    style: {},
    attrs: {},
    listeners: {},
    _classes: new Set(),
  };
  el.classList = {
    toggle(c, force) {
      const on = force === undefined ? !el._classes.has(c) : !!force;
      if (on) el._classes.add(c);
      else el._classes.delete(c);
    },
    add(c) { el._classes.add(c); },
  };
  el.setAttribute = (name, value) => { el.attrs[name] = value; };
  el.addEventListener = (type, fn) => { (el.listeners[type] = el.listeners[type] || []).push(fn); };
  return el;
}

const els = {};
for (const id of [
  'translateBtn', 'cancelBtn', 'restoreBtn', 'settingsBtn',
  'progressWrap', 'progressFill', 'progressText', 'status',
]) els[id] = fakeEl();

const modeBtns = ['full', 'bilingual', 'hover'].map((m) => {
  const b = fakeEl();
  b.dataset.mode = m;
  return b;
});

const documentMock = {
  getElementById: (id) => els[id],
  querySelectorAll: (sel) => (sel === '.seg-btn' ? modeBtns : []),
};
globalThis.document = documentMock;

let runtimeListener = null;
const TAB_ID = 42;
const chromeMock = {
  runtime: {
    lastError: undefined,
    openOptionsPage: () => {},
    onMessage: { addListener: (fn) => { runtimeListener = fn; } },
  },
  tabs: {
    query: (q, cb) => { cb([{ id: TAB_ID }]); },
    sendMessage: (tabId, message, cb) => {
      if (cb) {
        cb({ ok: true, state: { status: 'idle', mode: 'bilingual', doneSegments: 0, totalSegments: 0, errorSegments: 0, errors: [], error: null } });
      }
    },
  },
};
globalThis.chrome = chromeMock;

await import('../src/popup.js');

// ---------- 测试 ----------

test('状态广播按 tabId 过滤：忽略其它标签页，渲染当前标签页', () => {
  assert.ok(runtimeListener, '应注册广播监听');
  const doneState = {
    status: 'done', mode: 'full', doneSegments: 9, totalSegments: 9,
    errorSegments: 0, errors: [], error: null,
  };

  // 其它标签页的广播 → 不渲染
  runtimeListener({ type: 'QT_PAGE_STATE', state: doneState }, { tab: { id: 999 } });
  assert.equal(els.status.textContent, '', '其它标签页的广播不应渲染到当前面板');

  // 当前标签页的广播 → 渲染
  runtimeListener({ type: 'QT_PAGE_STATE', state: doneState }, { tab: { id: TAB_ID } });
  assert.match(els.status.textContent, /翻译完成/);
});

test('面板显示具体失败原因（错误码中文提示）', () => {
  const failState = {
    status: 'done', mode: 'bilingual', doneSegments: 2, totalSegments: 3,
    errorSegments: 1,
    errors: [{ code: 'RATE_LIMIT', message: '请求太频繁或额度已用尽，请稍后再试。' }],
    error: null,
  };
  runtimeListener({ type: 'QT_PAGE_STATE', state: failState }, { tab: { id: TAB_ID } });
  assert.match(els.status.textContent, /1 段翻译失败/);
  assert.match(els.status.textContent, /请求太频繁/);
});
