import test from 'node:test';
import assert from 'node:assert/strict';

const EXT_ID = 'test-ext-id';
const listeners = { message: [], installed: [] };
const storage = {};
let openedOptions = 0;

globalThis.chrome = {
  runtime: {
    id: EXT_ID,
    onMessage: { addListener: (fn) => listeners.message.push(fn) },
    onInstalled: { addListener: (fn) => listeners.installed.push(fn) },
    openOptionsPage: () => { openedOptions += 1; },
  },
  storage: {
    local: {
      get: async (key) => ({ [key]: storage[key] }),
      set: async (obj) => { Object.assign(storage, obj); },
    },
  },
};

await import('../src/background.js');

const webSender = { id: EXT_ID, url: 'https://example.com/article' };
const fileSender = { id: EXT_ID, url: 'file:///C:/tmp/page.html' };
const optionsSender = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/src/options.html` };

function send(message, sender) {
  return new Promise((resolve) => {
    const listener = listeners.message[0];
    let responded = false;
    const sendResponse = (value) => {
      responded = true;
      resolve({ responded: true, value });
    };
    const returned = listener(message, sender, sendResponse);
    if (returned !== true) {
      queueMicrotask(() => {
        if (!responded) resolve({ responded: false, value: undefined, returned });
      });
    }
  });
}

function withFetch(handler, fn) {
  return async () => {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return handler(url, init);
    };
    try {
      await fn(calls);
    } finally {
      globalThis.fetch = original;
    }
  };
}

const okJson = (content) => ({
  ok: true,
  status: 200,
  async json() {
    return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] };
  },
});

test.beforeEach(() => {
  for (const key of Object.keys(storage)) delete storage[key];
  openedOptions = 0;
});

test('sender 不合法时完全不处理（不响应、不发请求、不开设置页）', async () => {
  storage.deepseekApiKey = 'sk-stored-key';
  const badSenders = [
    undefined,
    null,
    {},
    { id: 'other-extension', url: 'https://example.com' },
    { id: EXT_ID, url: '' },
    { id: EXT_ID, url: 'chrome-extension://someone-else/src/options.html' },
    { id: EXT_ID, url: 'data:text/html,hi' },
  ];
  await withFetch(() => okJson('x'), async (calls) => {
    for (const sender of badSenders) {
      const r1 = await send({ type: 'QT_TRANSLATE', text: 'Hello' }, sender);
      assert.equal(r1.responded, false, `translate sender=${JSON.stringify(sender)}`);
      const r2 = await send({ type: 'QT_OPEN_OPTIONS' }, sender);
      assert.equal(r2.responded, false, `open options sender=${JSON.stringify(sender)}`);
      const r3 = await send({ type: 'QT_TEST_CONNECTION', apiKey: 'sk-temp' }, sender);
      assert.equal(r3.responded, false, `test connection sender=${JSON.stringify(sender)}`);
    }
    assert.equal(calls.length, 0, '不应发出任何翻译请求');
  })();
  assert.equal(openedOptions, 0);
});

test('message 不是对象时不崩、不响应', async () => {
  for (const message of [null, undefined, 'QT_TRANSLATE', 42, []]) {
    const res = await send(message, webSender);
    assert.equal(res.responded, false, `message=${JSON.stringify(message)}`);
    assert.equal(res.returned, undefined);
  }
});

test('未知消息类型不响应', async () => {
  const res = await send({ type: 'SOMETHING_ELSE' }, webSender);
  assert.equal(res.responded, false);
});

test('QT_TRANSLATE 没存 key → 返回 NO_KEY，且不发请求', async () => {
  await withFetch(() => okJson('x'), async (calls) => {
    const res = await send({ type: 'QT_TRANSLATE', text: 'Hello' }, webSender);
    assert.equal(res.responded, true);
    assert.equal(res.value.ok, false);
    assert.equal(res.value.code, 'NO_KEY');
    assert.equal(res.value.openOptions, true);
    assert.equal(calls.length, 0);
  })();
});

test('QT_TRANSLATE 用已保存的 key 发请求并返回译文', async () => {
  storage.deepseekApiKey = '  sk-stored-key  ';
  await withFetch(() => okJson('你好，世界'), async (calls) => {
    const res = await send({ type: 'QT_TRANSLATE', text: 'Hello, world' }, webSender);
    assert.equal(res.value.ok, true);
    assert.equal(res.value.translation, '你好，世界');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-stored-key');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.messages[1].content, 'Hello, world');
  })();
});

test('QT_TRANSLATE 来自 file:// 页面也接受', async () => {
  storage.deepseekApiKey = 'sk-stored-key';
  await withFetch(() => okJson('你好'), async () => {
    const res = await send({ type: 'QT_TRANSLATE', text: 'Hi' }, fileSender);
    assert.equal(res.value.ok, true);
  })();
});

test('QT_TEST_CONNECTION 只接受本扩展页面：网页 sender 不处理', async () => {
  await withFetch(() => okJson('x'), async (calls) => {
    const webRes = await send({ type: 'QT_TEST_CONNECTION', apiKey: 'sk-temp' }, webSender);
    assert.equal(webRes.responded, false, '网页 sender 发 QT_TEST_CONNECTION 应被忽略');
    const fileRes = await send({ type: 'QT_TEST_CONNECTION', apiKey: 'sk-temp' }, fileSender);
    assert.equal(fileRes.responded, false, 'file:// sender 发 QT_TEST_CONNECTION 应被忽略');
    assert.equal(calls.length, 0);
  })();
});

test('QT_TEST_CONNECTION 用消息里的临时 key 试连，不写入 storage', async () => {
  storage.deepseekApiKey = 'sk-old-key';
  await withFetch(() => okJson('你好，世界。这是连接测试。'), async (calls) => {
    const res = await send({ type: 'QT_TEST_CONNECTION', apiKey: 'sk-temp-key' }, optionsSender);
    assert.equal(res.value.ok, true);
    assert.match(res.value.translation, /连接测试/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-temp-key');
    assert.equal(storage.deepseekApiKey, 'sk-old-key', '临时 key 不应覆盖已保存的 key');
  })();
});

test('QT_TEST_CONNECTION 不带 key 时回退到已保存的 key', async () => {
  storage.deepseekApiKey = 'sk-stored-key';
  await withFetch(() => okJson('你好'), async (calls) => {
    const res = await send({ type: 'QT_TEST_CONNECTION' }, optionsSender);
    assert.equal(res.value.ok, true);
    assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-stored-key');
  })();
});

test('QT_TEST_CONNECTION 没有 key 也没有 apiKey → NO_KEY', async () => {
  await withFetch(() => okJson('x'), async (calls) => {
    const res = await send({ type: 'QT_TEST_CONNECTION', apiKey: '   ' }, optionsSender);
    assert.equal(res.value.ok, false);
    assert.equal(res.value.code, 'NO_KEY');
    assert.equal(calls.length, 0);
  })();
});

test('QT_TEST_CONNECTION 的 apiKey 非字符串或超长时当作没带', async () => {
  await withFetch(() => okJson('x'), async (calls) => {
    const r1 = await send({ type: 'QT_TEST_CONNECTION', apiKey: 12345 }, optionsSender);
    assert.equal(r1.value.code, 'NO_KEY');
    const r2 = await send({ type: 'QT_TEST_CONNECTION', apiKey: 'sk-' + 'a'.repeat(600) }, optionsSender);
    assert.equal(r2.value.code, 'NO_KEY');
    assert.equal(calls.length, 0);
  })();
});

test('QT_TEST_CONNECTION 上游 401 时透传 INVALID_KEY', async () => {
  await withFetch(() => ({ ok: false, status: 401, async json() { return {}; } }), async () => {
    const res = await send({ type: 'QT_TEST_CONNECTION', apiKey: 'sk-bad' }, optionsSender);
    assert.equal(res.value.ok, false);
    assert.equal(res.value.code, 'INVALID_KEY');
    assert.equal(res.value.openOptions, true);
  })();
});

test('QT_OPEN_OPTIONS 从网页/扩展页发来会打开设置页并回 ok', async () => {
  const r1 = await send({ type: 'QT_OPEN_OPTIONS' }, webSender);
  assert.deepEqual(r1.value, { ok: true });
  assert.equal(openedOptions, 1);
  const r2 = await send({ type: 'QT_OPEN_OPTIONS' }, optionsSender);
  assert.deepEqual(r2.value, { ok: true });
  assert.equal(openedOptions, 2);
});

test('QT_TRANSLATE_BATCH 没存 key → NO_KEY，不发请求', async () => {
  await withFetch(() => okJson('x'), async (calls) => {
    const res = await send({ type: 'QT_TRANSLATE_BATCH', text: '[1]\nHello' }, webSender);
    assert.equal(res.responded, true);
    assert.equal(res.value.ok, false);
    assert.equal(res.value.code, 'NO_KEY');
    assert.equal(res.value.openOptions, true);
    assert.equal(calls.length, 0);
  })();
});

test('QT_TRANSLATE_BATCH 用批翻译 prompt，且不受 2000 字符上限限制', async () => {
  storage.deepseekApiKey = 'sk-stored-key';
  const big = '[1]\n' + 'a'.repeat(2500);
  await withFetch(() => okJson('[1]\n译文'), async (calls) => {
    const res = await send({ type: 'QT_TRANSLATE_BATCH', text: big }, webSender);
    assert.equal(res.value.ok, true);
    assert.equal(res.value.translation, '[1]\n译文');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-stored-key');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.messages[1].content, big);
    assert.match(body.messages[0].content, /编号/);
    assert.match(body.messages[0].content, /只输出译文/);
    assert.ok(!body.messages[0].content.includes('aaaa'), '原文不应拼进 system');
  })();
});

test('QT_TRANSLATE_BATCH 空文本 → EMPTY，不发请求', async () => {
  storage.deepseekApiKey = 'sk-stored-key';
  await withFetch(() => okJson('x'), async (calls) => {
    const res = await send({ type: 'QT_TRANSLATE_BATCH', text: '   ' }, webSender);
    assert.equal(res.value.ok, false);
    assert.equal(res.value.code, 'EMPTY');
    assert.equal(calls.length, 0);
  })();
});

test('QT_TRANSLATE_BATCH 来自 file:// 页面也接受', async () => {
  storage.deepseekApiKey = 'sk-stored-key';
  await withFetch(() => okJson('[1]\n你好'), async () => {
    const res = await send({ type: 'QT_TRANSLATE_BATCH', text: '[1]\nHi' }, fileSender);
    assert.equal(res.value.ok, true);
  })();
});

test('首次安装时打开设置页，更新时不打扰', () => {
  assert.equal(listeners.installed.length, 1);
  listeners.installed[0]({ reason: 'install' });
  assert.equal(openedOptions, 1);
  listeners.installed[0]({ reason: 'update' });
  assert.equal(openedOptions, 1);
});
