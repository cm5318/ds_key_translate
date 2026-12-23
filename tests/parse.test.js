import test from 'node:test';
import assert from 'node:assert/strict';
import { extractTranslation, TranslationParseError } from '../src/lib/parse.js';

const payload = (content) => ({
  id: 'chatcmpl-mock',
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
});

test('解析成功译文并去除首尾空白', () => {
  assert.equal(extractTranslation(payload('  你好，世界  \n')), '你好，世界');
});

test('保留译文内部换行与列表结构', () => {
  const content = '标题\n\n- 第一项\n- 第二项';
  assert.equal(extractTranslation(payload(content)), content);
});

test('缺少 choices 或 content 时抛出 BAD_RESPONSE', () => {
  const bads = [
    null,
    undefined,
    {},
    { choices: [] },
    { choices: [{}] },
    { choices: [{ message: {} }] },
    { choices: [{ message: { content: 123 } }] },
    'not-json',
  ];
  for (const bad of bads) {
    assert.throws(
      () => extractTranslation(bad),
      (err) => err instanceof TranslationParseError && err.code === 'BAD_RESPONSE',
    );
  }
});

test('空译文抛出 EMPTY_TRANSLATION', () => {
  assert.throws(
    () => extractTranslation(payload('   \n ')),
    (err) => err instanceof TranslationParseError && err.code === 'EMPTY_TRANSLATION',
  );
});

test('finish_reason 为 length（输出被截断）时抛出 TRUNCATED，不当成功渲染', () => {
  const truncated = {
    choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: '半截译文' } }],
  };
  assert.throws(
    () => extractTranslation(truncated),
    (err) => err instanceof TranslationParseError && err.code === 'TRUNCATED' && /截断/.test(err.message),
  );
});

test('finish_reason 为 content_filter 时抛出 BAD_RESPONSE', () => {
  const filtered = {
    choices: [{ index: 0, finish_reason: 'content_filter', message: { role: 'assistant', content: '' } }],
  };
  assert.throws(
    () => extractTranslation(filtered),
    (err) => err instanceof TranslationParseError && err.code === 'BAD_RESPONSE',
  );
});

test('非 stop 的 finish_reason（含缺失 / null / 空串 / 其它值）一律当失败', () => {
  const reasons = [undefined, null, '', 'insufficient_system_resource', 'tool_calls', 'other', 'unknown_reason'];
  for (const reason of reasons) {
    const choice = { index: 0, message: { role: 'assistant', content: '看起来像译文' } };
    if (reason !== undefined) choice.finish_reason = reason;
    const payload = { choices: [choice] };
    assert.throws(
      () => extractTranslation(payload),
      (err) => err instanceof TranslationParseError && err.code === 'BAD_RESPONSE',
      `finish_reason=${JSON.stringify(reason)} 不应被当成功`,
    );
  }
});

test('finish_reason 为 stop 时正常返回译文', () => {
  const stopped = {
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: ' 你好 ' } }],
  };
  assert.equal(extractTranslation(stopped), '你好');
});
