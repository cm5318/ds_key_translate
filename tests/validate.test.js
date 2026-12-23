import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAX_TEXT_LENGTH, REQUEST_TIMEOUT_MS, CLIENT_TIMEOUT_MS } from '../src/lib/constants.js';
import { normalizeSelection, validateSourceText } from '../src/lib/validate.js';

test('normalizeSelection 统一换行、去首尾空白、保留段落', () => {
  assert.equal(normalizeSelection('  hello\r\nworld  '), 'hello\nworld');
  assert.equal(normalizeSelection('a\u00a0b'), 'a b');
  assert.equal(normalizeSelection('line  \nnext'), 'line\nnext');
  assert.equal(normalizeSelection('a\n\n\n\nb'), 'a\n\nb');
  assert.equal(normalizeSelection('   \n\t '), '');
  assert.equal(normalizeSelection(null), '');
  assert.equal(normalizeSelection(undefined), '');
});

test('空选区返回 EMPTY', () => {
  const res = validateSourceText('   \n ');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'EMPTY');
  assert.ok(res.message.length > 0);
  assert.equal(res.text, '');
});

test('长度边界：2000 通过，2001 拒绝', () => {
  const ok = validateSourceText('a'.repeat(MAX_TEXT_LENGTH));
  assert.equal(ok.ok, true);
  assert.equal(ok.text.length, MAX_TEXT_LENGTH);

  const tooLong = validateSourceText('a'.repeat(MAX_TEXT_LENGTH + 1));
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, 'TOO_LONG');
  assert.match(tooLong.message, new RegExp(String(MAX_TEXT_LENGTH)));
});

test('按字符（码点）计数，emoji 不算两个', () => {
  const text = '😀'.repeat(MAX_TEXT_LENGTH);
  assert.equal(validateSourceText(text).ok, true);
  assert.equal(validateSourceText(text + 'a').ok, false);
});

test('超长文本不会被发送（text 为空）', () => {
  const res = validateSourceText('x'.repeat(MAX_TEXT_LENGTH + 5));
  assert.equal(res.ok, false);
  assert.equal(res.text, '');
});

test('content.js / options.js 里镜像的常量与 lib 一致', () => {
  const content = readFileSync(fileURLToPath(new URL('../src/content.js', import.meta.url)), 'utf8');
  const options = readFileSync(fileURLToPath(new URL('../src/options.js', import.meta.url)), 'utf8');

  const maxMatch = content.match(/MAX_TEXT_LENGTH\s*=\s*(\d+)/);
  assert.ok(maxMatch, 'content.js 里应有 MAX_TEXT_LENGTH 常量');
  assert.equal(Number(maxMatch[1]), MAX_TEXT_LENGTH);

  const contentClient = content.match(/CLIENT_TIMEOUT_MS\s*=\s*(\d+)/);
  assert.ok(contentClient, 'content.js 里应有 CLIENT_TIMEOUT_MS 常量');
  assert.equal(Number(contentClient[1]), CLIENT_TIMEOUT_MS);

  const optionsClient = options.match(/CLIENT_TIMEOUT_MS\s*=\s*(\d+)/);
  assert.ok(optionsClient, 'options.js 里应有 CLIENT_TIMEOUT_MS 常量');
  assert.equal(Number(optionsClient[1]), CLIENT_TIMEOUT_MS);
});

test('客户端超时比 background 请求超时略长，留出回包余量', () => {
  assert.ok(REQUEST_TIMEOUT_MS < CLIENT_TIMEOUT_MS, '客户端超时应大于服务端请求超时');
  assert.ok(REQUEST_TIMEOUT_MS <= 25000, 'background 请求超时不宜超过 MV3 空闲回收阈值太多');
});
