import test from 'node:test';
import assert from 'node:assert/strict';
import { translateText, translateBatch } from '../src/lib/translate.js';
import { ENDPOINT, MAX_TEXT_LENGTH } from '../src/lib/constants.js';

function mockFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  impl.calls = calls;
  return impl;
}

const okResponse = (content) => ({
  ok: true,
  status: 200,
  async json() {
    return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] };
  },
});

test('成功：请求格式正确且译文解析正确', async () => {
  const fetchImpl = mockFetch(() => okResponse('你好，世界'));
  const res = await translateText({ text: 'Hello, world', apiKey: 'sk-test-key', fetchImpl });
  assert.deepEqual(res, { ok: true, translation: '你好，世界' });

  assert.equal(fetchImpl.calls.length, 1);
  const call = fetchImpl.calls[0];
  assert.equal(call.url, ENDPOINT);
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers['Content-Type'], 'application/json');
  assert.equal(call.init.headers.Authorization, 'Bearer sk-test-key');

  const body = JSON.parse(call.init.body);
  assert.equal(body.model, 'deepseek-chat');
  assert.equal(body.stream, false);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].role, 'user');
  assert.equal(body.messages[1].content, 'Hello, world');
  assert.ok(!body.messages[0].content.includes('Hello, world'), '原文不应拼进 system');
});

test('没有 key：不发请求，返回 NO_KEY 且可打开设置页', async () => {
  const fetchImpl = mockFetch(() => okResponse('x'));
  for (const key of ['', '   ', undefined, null]) {
    const res = await translateText({ text: 'Hello', apiKey: key, fetchImpl });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'NO_KEY');
    assert.equal(res.openOptions, true);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('空文本：不发请求，返回 EMPTY', async () => {
  const fetchImpl = mockFetch(() => okResponse('x'));
  const res = await translateText({ text: '  \n ', apiKey: 'sk-test', fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'EMPTY');
  assert.equal(fetchImpl.calls.length, 0);
});

test('超长文本：不发请求，返回 TOO_LONG', async () => {
  const fetchImpl = mockFetch(() => okResponse('x'));
  const res = await translateText({ text: 'a'.repeat(MAX_TEXT_LENGTH + 1), apiKey: 'sk-test', fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'TOO_LONG');
  assert.equal(fetchImpl.calls.length, 0);
});

test('非 2xx 状态码映射为可读错误，且不泄露 key', async () => {
  const cases = [
    [400, 'BAD_REQUEST'],
    [401, 'INVALID_KEY'],
    [402, 'INSUFFICIENT_BALANCE'],
    [429, 'RATE_LIMIT'],
    [500, 'SERVER_ERROR'],
    [503, 'SERVER_ERROR'],
    [418, 'UNKNOWN'],
  ];
  for (const [status, code] of cases) {
    const fetchImpl = mockFetch(() => ({
      ok: false,
      status,
      async json() {
        return { error: { message: 'mock upstream error' } };
      },
    }));
    const res = await translateText({ text: 'Hello', apiKey: 'sk-secret-key', fetchImpl });
    assert.equal(res.ok, false, `status ${status}`);
    assert.equal(res.code, code, `status ${status}`);
    assert.ok(res.message.length > 0);
    assert.ok(!res.message.includes('sk-secret-key'), '错误信息不应包含 key');
    assert.ok(!res.message.includes('mock upstream error'), '不应把上游原文直接暴露给用户');
  }
});

test('网络异常 → NETWORK', async () => {
  const fetchImpl = mockFetch(() => {
    throw new TypeError('Failed to fetch');
  });
  const res = await translateText({ text: 'Hello', apiKey: 'sk-test', fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NETWORK');
});

test('响应不是 JSON → BAD_RESPONSE', async () => {
  const fetchImpl = mockFetch(() => ({
    ok: true,
    status: 200,
    async json() {
      throw new SyntaxError('Unexpected token < in JSON');
    },
  }));
  const res = await translateText({ text: 'Hello', apiKey: 'sk-test', fetchImpl });
  assert.equal(res.code, 'BAD_RESPONSE');
});

test('空译文 → EMPTY_TRANSLATION', async () => {
  const fetchImpl = mockFetch(() => okResponse('   '));
  const res = await translateText({ text: 'Hello', apiKey: 'sk-test', fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'EMPTY_TRANSLATION');
});

test('输出被截断（finish_reason=length）→ TRUNCATED，不当成功', async () => {
  const fetchImpl = mockFetch(() => ({
    ok: true,
    status: 200,
    async json() {
      return { choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '半截' } }] };
    },
  }));
  const res = await translateText({ text: 'Hello', apiKey: 'sk-test', fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'TRUNCATED');
  assert.match(res.message, /截断/);
  assert.equal(res.translation, undefined);
});

test('超时 → TIMEOUT', async () => {
  const fetchImpl = mockFetch((url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
  }));
  const res = await translateText({ text: 'Hello', apiKey: 'sk-test', fetchImpl, timeoutMs: 20 });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'TIMEOUT');
});

test('translateBatch：不设长度上限，超 2000 字符仍发请求，用批翻译请求体', async () => {
  const big = '[1]\n' + 'a'.repeat(2500);
  const fetchImpl = mockFetch(() => okResponse('[1]\n你好'));
  const res = await translateBatch({ text: big, apiKey: 'sk-test', fetchImpl });
  assert.deepEqual(res, { ok: true, translation: '[1]\n你好' });
  assert.equal(fetchImpl.calls.length, 1);
  const body = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(body.messages[1].content, big);
  assert.match(body.messages[0].content, /编号/);
});

test('translateBatch：空文本 → EMPTY，不发请求', async () => {
  const fetchImpl = mockFetch(() => okResponse('x'));
  const res = await translateBatch({ text: '   \n ', apiKey: 'sk-test', fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'EMPTY');
  assert.equal(fetchImpl.calls.length, 0);
});

test('translateBatch：没有 key → NO_KEY，不发请求', async () => {
  const fetchImpl = mockFetch(() => okResponse('x'));
  const res = await translateBatch({ text: '[1]\nHello', apiKey: '   ', fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NO_KEY');
  assert.equal(fetchImpl.calls.length, 0);
});
