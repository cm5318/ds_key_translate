export class TranslationParseError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TranslationParseError';
    this.code = code;
  }
}

const BAD_RESPONSE_MESSAGE = 'DeepSeek 返回的数据无法解析，请稍后重试。';
const EMPTY_TRANSLATION_MESSAGE = 'DeepSeek 返回了空译文，请重试。';
const TRUNCATED_MESSAGE = '译文被截断，请选中短一点的内容再试。';
const FILTERED_MESSAGE = 'DeepSeek 拒绝了这段内容，请换一段再试。';
const INCOMPLETE_MESSAGE = 'DeepSeek 没有完成翻译，请稍后重试。';

/**
 * 从 chat/completions 响应 JSON 里取出译文。
 * 结构不对 → TranslationParseError('BAD_RESPONSE')
 * finish_reason === 'length'（输出被截断）→ TranslationParseError('TRUNCATED')
 * finish_reason === 'content_filter' → TranslationParseError('BAD_RESPONSE')
 * finish_reason 是其它非 'stop' 值（如 insufficient_system_resource 等）→ TranslationParseError('BAD_RESPONSE')
 * 译文为空 → TranslationParseError('EMPTY_TRANSLATION')
 */
export function extractTranslation(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new TranslationParseError('BAD_RESPONSE', BAD_RESPONSE_MESSAGE);
  }
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new TranslationParseError('BAD_RESPONSE', BAD_RESPONSE_MESSAGE);
  }
  const choice = choices[0];
  if (!choice || typeof choice !== 'object') {
    throw new TranslationParseError('BAD_RESPONSE', BAD_RESPONSE_MESSAGE);
  }

  const reason = choice.finish_reason;
  if (reason === 'length') {
    throw new TranslationParseError('TRUNCATED', TRUNCATED_MESSAGE);
  }
  if (reason === 'content_filter') {
    throw new TranslationParseError('BAD_RESPONSE', FILTERED_MESSAGE);
  }
  // 只认正常结束 'stop'；缺失 / null / 空串或其它值一律视为未完成
  if (reason !== 'stop') {
    throw new TranslationParseError('BAD_RESPONSE', INCOMPLETE_MESSAGE);
  }

  const message = choice.message;
  if (!message || typeof message.content !== 'string') {
    throw new TranslationParseError('BAD_RESPONSE', BAD_RESPONSE_MESSAGE);
  }
  const translation = message.content.trim();
  if (!translation) {
    throw new TranslationParseError('EMPTY_TRANSLATION', EMPTY_TRANSLATION_MESSAGE);
  }
  return translation;
}
