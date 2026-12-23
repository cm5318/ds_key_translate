import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequestBody, buildSystemPrompt } from '../src/lib/prompt.js';

test('system prompt 要求翻译成简体中文、只输出译文并保留结构', () => {
  const sys = buildSystemPrompt();
  assert.match(sys, /简体中文/);
  assert.match(sys, /只输出译文/);
  assert.match(sys, /换行/);
  assert.match(sys, /列表/);
  assert.match(sys, /不要任何解释/);
});

test('请求体字段符合 DeepSeek chat/completions 约定', () => {
  const body = buildRequestBody('Hello world');
  assert.equal(body.model, 'deepseek-chat');
  assert.equal(body.stream, false);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].role, 'user');
  assert.equal(body.messages[1].content, 'Hello world');
});

test('请求体显式给 max_tokens，足以覆盖 2000 字符输入', () => {
  const body = buildRequestBody('你好');
  assert.equal(typeof body.max_tokens, 'number');
  assert.ok(body.max_tokens >= 3000, `max_tokens=${body.max_tokens} 应能覆盖 2000 字符原文的译文`);
  assert.ok(body.max_tokens <= 8192, '不超过 deepseek-chat 的输出上限');
});

test('原文只进 user 消息，不拼进 system', () => {
  const source = 'UNIQUE_SOURCE_MARKER_42';
  const body = buildRequestBody(source);
  assert.equal(body.messages[1].content, source);
  assert.ok(!body.messages[0].content.includes(source));
});

test('保留原文换行和列表结构', () => {
  const source = 'Intro:\n- one\n- two\n\n1. first\n2. second';
  const body = buildRequestBody(source);
  assert.equal(body.messages[1].content, source);
});

test('空文本或非字符串抛 TypeError', () => {
  assert.throws(() => buildRequestBody(''), TypeError);
  assert.throws(() => buildRequestBody('   \n '), TypeError);
  assert.throws(() => buildRequestBody(null), TypeError);
  assert.throws(() => buildRequestBody(undefined), TypeError);
});
