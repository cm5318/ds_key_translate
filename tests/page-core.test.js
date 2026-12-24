import test from 'node:test';
import assert from 'node:assert/strict';

await import('../src/page-core.js');
const P = globalThis.__QT_PAGE__;

// ---------- 最小 DOM mock（零依赖） ----------

class FakeNode {
  constructor(tag) {
    if (tag) {
      this.nodeType = 1;
      this.tagName = String(tag).toUpperCase();
      this.nodeValue = null;
    } else {
      this.nodeType = 3;
      this.tagName = undefined;
      this.nodeValue = '';
    }
    this.childNodes = [];
    this.parentNode = null;
    this.hidden = false;
    this.attrs = new Map();
    this.style = {};
  }
  get children() {
    return this.childNodes.filter((c) => c.nodeType === 1);
  }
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
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  hasAttribute(name) {
    return this.attrs.has(name);
  }
  getComputedStyle() {
    return {
      display: this.style.display === 'none' ? 'none' : 'block',
      visibility: this.style.visibility || 'visible',
    };
  }
}

const el = (tag) => new FakeNode(tag);
const txt = (value) => {
  const n = new FakeNode(null);
  n.nodeValue = value;
  return n;
};

function bodyWith(...children) {
  const body = el('BODY');
  for (const c of children) body.appendChild(c);
  return body;
}

function p(text) {
  const node = el('P');
  node.appendChild(txt(text));
  return node;
}

// ---------- 切段 ----------

test('collectSegments：收集段落/标题/列表项/表格单元格/引用等块级文本', () => {
  const body = bodyWith(
    p('Hello world'),
    (() => { const h = el('H1'); h.appendChild(txt('Title')); return h; })(),
    (() => { const li = el('LI'); li.appendChild(txt('Item one')); return li; })(),
    (() => { const td = el('TD'); td.appendChild(txt('Cell')); return td; })(),
    (() => { const bq = el('BLOCKQUOTE'); bq.appendChild(txt('Quote')); return bq; })(),
  );
  const segs = P.collectSegments(body);
  assert.equal(segs.length, 5);
  assert.equal(segs[0].text, 'Hello world');
  assert.equal(segs[1].text, 'Title');
  assert.equal(segs[2].text, 'Item one');
  assert.equal(segs[3].text, 'Cell');
  assert.equal(segs[4].text, 'Quote');
  for (const s of segs) assert.equal(s.kind, 'element');
});

test('collectSegments：跳过 script/style/noscript/pre/textarea/input/select/contenteditable', () => {
  const body = bodyWith(
    (() => { const s = el('SCRIPT'); s.appendChild(txt('var x=1;')); return s; })(),
    (() => { const s = el('STYLE'); s.appendChild(txt('.a{color:red}')); return s; })(),
    (() => { const s = el('NOSCRIPT'); s.appendChild(txt('no js')); return s; })(),
    (() => { const s = el('PRE'); s.appendChild(txt('code block')); return s; })(),
    (() => { const s = el('TEXTAREA'); s.appendChild(txt('input text')); return s; })(),
    el('INPUT'),
    el('SELECT'),
    (() => { const d = el('DIV'); d.setAttribute('contenteditable', 'true'); d.appendChild(txt('editable')); return d; })(),
    p('visible paragraph'),
  );
  const segs = P.collectSegments(body);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].text, 'visible paragraph');
});

test('collectSegments：跳过 translate=no、已翻译节点与不可见节点', () => {
  const marked = p('already done');
  marked.setAttribute('data-qt-translated', '1');
  const noTranslate = p('do not translate');
  noTranslate.setAttribute('translate', 'no');
  const hiddenP = p('hidden text');
  hiddenP.hidden = true;
  const displayNone = p('display none');
  displayNone.style.display = 'none';
  const body = bodyWith(marked, noTranslate, hiddenP, displayNone, p('keep me'));
  const segs = P.collectSegments(body);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].text, 'keep me');
});

test('collectSegments：跳过纯空白与纯符号（无字母）片段', () => {
  const body = bodyWith(p('   \n\t  '), p('12345 !!!...—'), p('Real text'));
  const segs = P.collectSegments(body);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].text, 'Real text');
});

test('collectSegments：叶子块展平内联 code/a 文本，但跳过嵌套块；游离文本单独成段', () => {
  const para = el('P');
  para.appendChild(txt('Run '));
  const code = el('CODE');
  code.appendChild(txt('npm i'));
  para.appendChild(code);
  para.appendChild(txt(' now'));
  const a = el('A');
  a.appendChild(txt('link'));
  para.appendChild(a);

  const wrapper = el('DIV');
  wrapper.appendChild(txt('Lead text'));
  wrapper.appendChild(para);

  const segs = P.collectSegments(bodyWith(wrapper));
  assert.equal(segs.length, 2);
  // 游离文本（div 的非块子文本节点）单独成段
  assert.equal(segs[0].kind, 'text');
  assert.equal(segs[0].text, 'Lead text');
  assert.equal(segs[0].rawText, 'Lead text');
  // 段落展平后包含行内 code 与链接文字
  assert.equal(segs[1].kind, 'element');
  assert.equal(segs[1].text, 'Run npm i nowlink');
});

test('collectSegments：<br> 转成换行保留行内结构', () => {
  const para = el('P');
  para.appendChild(txt('line1'));
  para.appendChild(el('BR'));
  para.appendChild(txt('line2'));
  const segs = P.collectSegments(bodyWith(para));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].text, 'line1\nline2');
});

// ---------- 合批 ----------

test('packBatches：按目标字符数贪心打包，单个超长片段独占一批', () => {
  const mk = (n, len) => ({ text: 'a'.repeat(len) });
  const segs = [mk(0, 600), mk(1, 600), mk(2, 600), mk(3, 1500), mk(4, 100)];
  const batches = P.packBatches(segs, 1200);
  assert.equal(batches.length, 4);
  assert.deepEqual(batches[0].map((s) => s.text.length), [600, 600]);
  assert.deepEqual(batches[1].map((s) => s.text.length), [600]);
  assert.deepEqual(batches[2].map((s) => s.text.length), [1500]);
  assert.deepEqual(batches[3].map((s) => s.text.length), [100]);
});

test('packBatches：空列表返回空数组', () => {
  assert.deepEqual(P.packBatches([], 1200), []);
});

test('buildBatchText：给每段加独占一行的 [编号]', () => {
  const text = P.buildBatchText([{ text: 'Hello' }, { text: 'World' }]);
  assert.equal(text, '[1]\nHello\n\n[2]\nWorld');
});

// ---------- 编号解析 ----------

test('parseBatchResponse：按编号对应返回译文', () => {
  const raw = '[1]\n你好\n[2]\n世界';
  const res = P.parseBatchResponse(raw, 2);
  assert.equal(res.ok, true);
  assert.deepEqual(res.translations, ['你好', '世界']);
});

test('parseBatchResponse：支持 [编号] 与译文同行', () => {
  const raw = '[1] 你好\n[2] 世界';
  const res = P.parseBatchResponse(raw, 2);
  assert.equal(res.ok, true);
  assert.deepEqual(res.translations, ['你好', '世界']);
});

test('parseBatchResponse：段数缺失（少了某段）返回 ok=false', () => {
  const res = P.parseBatchResponse('[1]\n你好', 2);
  assert.equal(res.ok, false);
  assert.equal(res.translations[0], '你好');
  assert.equal(res.translations[1], null);
});

test('parseBatchResponse：译文内部的行首方括号不当作编号标记', () => {
  const raw = '[1]\n译文 [2] 保留\n[2]\n世界';
  const res = P.parseBatchResponse(raw, 2);
  assert.equal(res.ok, true);
  assert.deepEqual(res.translations, ['译文 [2] 保留', '世界']);
});

test('parseBatchResponse：非字符串或非法输入返回 ok=false', () => {
  assert.equal(P.parseBatchResponse(null, 2).ok, false);
  assert.equal(P.parseBatchResponse('', 2).ok, false);
  assert.equal(P.parseBatchResponse('没有编号', 2).ok, false);
  assert.equal(P.parseBatchResponse('[1]\n你好', 0).ok, false);
});

// ---------- 并发调度 ----------

test('runWithConcurrency：并发上限为 2，且全部完成', async () => {
  const items = [1, 2, 3, 4, 5];
  let active = 0;
  let maxActive = 0;
  const done = [];
  await P.runWithConcurrency(items, 2, async (item) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    done.push(item);
    active -= 1;
  });
  assert.equal(done.length, 5);
  assert.deepEqual(done.sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  assert.ok(maxActive <= 2, `maxActive=${maxActive} 不应超过 2`);
});

test('runWithConcurrency：limit 为 1 时串行', async () => {
  const items = [1, 2, 3];
  let active = 0;
  let maxActive = 0;
  await P.runWithConcurrency(items, 1, async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active -= 1;
  });
  assert.equal(maxActive, 1);
});
