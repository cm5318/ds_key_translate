import test from 'node:test';
import assert from 'node:assert/strict';
import { ERROR_MESSAGES, makeError, mapException, mapStatusToError } from '../src/lib/errors.js';

test('HTTP 状态码映射到错误码', () => {
  assert.equal(mapStatusToError(400).code, 'BAD_REQUEST');
  assert.equal(mapStatusToError(401).code, 'INVALID_KEY');
  assert.equal(mapStatusToError(402).code, 'INSUFFICIENT_BALANCE');
  assert.equal(mapStatusToError(429).code, 'RATE_LIMIT');
  assert.equal(mapStatusToError(500).code, 'SERVER_ERROR');
  assert.equal(mapStatusToError(503).code, 'SERVER_ERROR');
  assert.equal(mapStatusToError(418).code, 'UNKNOWN');
  assert.match(mapStatusToError(418).message, /418/);
});

test('所有错误码都有非空中文提示', () => {
  const codes = [
    'EMPTY', 'TOO_LONG', 'NO_KEY', 'INVALID_KEY', 'INSUFFICIENT_BALANCE', 'RATE_LIMIT',
    'BAD_REQUEST', 'SERVER_ERROR', 'NETWORK', 'TIMEOUT', 'BAD_RESPONSE',
    'EMPTY_TRANSLATION', 'TRUNCATED', 'UNKNOWN',
  ];
  for (const code of codes) {
    const err = makeError(code);
    assert.equal(err.ok, false);
    assert.equal(err.code, code);
    assert.ok(err.message.length > 0, `${code} 应有提示`);
    assert.match(err.message, /[\u4e00-\u9fa5]/, `${code} 提示应为中文`);
  }
});

test('NO_KEY 和 INVALID_KEY 允许打开设置页', () => {
  assert.equal(makeError('NO_KEY').openOptions, true);
  assert.equal(makeError('INVALID_KEY').openOptions, true);
  assert.equal(makeError('RATE_LIMIT').openOptions, false);
  assert.equal(mapStatusToError(401).openOptions, true);
});

test('未知 code 归一化为 UNKNOWN', () => {
  assert.equal(makeError('SOMETHING_ELSE').code, 'UNKNOWN');
  assert.equal(makeError('SOMETHING_ELSE').message, ERROR_MESSAGES.UNKNOWN);
});

test('网络异常与超时映射', () => {
  assert.equal(mapException(new TypeError('Failed to fetch')).code, 'NETWORK');
  const abort = new Error('aborted');
  abort.name = 'AbortError';
  assert.equal(mapException(abort).code, 'TIMEOUT');
  const timeout = new Error('timeout');
  timeout.name = 'TimeoutError';
  assert.equal(mapException(timeout).code, 'TIMEOUT');
  assert.equal(mapException(undefined).code, 'NETWORK');
});

test('无 key 提示指向设置页', () => {
  assert.match(ERROR_MESSAGES.NO_KEY, /API Key/);
  assert.match(ERROR_MESSAGES.NO_KEY, /设置页/);
});
