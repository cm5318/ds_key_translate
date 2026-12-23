export const ERROR_MESSAGES = {
  EMPTY: '没有选中可翻译的文本。',
  TOO_LONG: '选中文本过长，请缩短选区后再试。',
  NO_KEY: '还没有填写 DeepSeek API Key。请点击下方按钮打开设置页填写。',
  INVALID_KEY: 'API Key 无效或已过期，请到设置页检查。',
  INSUFFICIENT_BALANCE: 'DeepSeek 账户余额不足，请充值后再试。',
  RATE_LIMIT: '请求太频繁或额度已用尽，请稍后再试。',
  BAD_REQUEST: '请求被 DeepSeek 拒绝（400），请稍后重试或缩短选中文本。',
  SERVER_ERROR: 'DeepSeek 服务暂时不可用，请稍后重试。',
  NETWORK: '网络异常，无法连接 DeepSeek，请检查网络后重试。',
  TIMEOUT: '请求超时，请检查网络后重试。',
  BAD_RESPONSE: 'DeepSeek 返回的数据无法解析，请稍后重试。',
  EMPTY_TRANSLATION: 'DeepSeek 返回了空译文，请重试。',
  TRUNCATED: '译文被截断，请选中短一点的内容再试。',
  UNKNOWN: '翻译失败，请稍后重试。',
};

const OPEN_OPTIONS_CODES = new Set(['NO_KEY', 'INVALID_KEY']);

/** 统一错误结构：{ ok: false, code, message, openOptions } */
export function makeError(code, message) {
  const finalCode = Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, code) ? code : 'UNKNOWN';
  return {
    ok: false,
    code: finalCode,
    message: message || ERROR_MESSAGES[finalCode] || ERROR_MESSAGES.UNKNOWN,
    openOptions: OPEN_OPTIONS_CODES.has(finalCode),
  };
}

/** HTTP 状态码 → 可读中文错误 */
export function mapStatusToError(status) {
  let code = 'UNKNOWN';
  if (status === 400) code = 'BAD_REQUEST';
  else if (status === 401) code = 'INVALID_KEY';
  else if (status === 402) code = 'INSUFFICIENT_BALANCE';
  else if (status === 429) code = 'RATE_LIMIT';
  else if (status >= 500) code = 'SERVER_ERROR';

  if (code === 'UNKNOWN') {
    return makeError('UNKNOWN', `翻译失败（HTTP ${status}），请稍后重试。`);
  }
  return makeError(code);
}

/** fetch 抛出的异常 → 可读中文错误 */
export function mapException(err) {
  const name = err && err.name;
  if (name === 'AbortError' || name === 'TimeoutError') {
    return makeError('TIMEOUT');
  }
  return makeError('NETWORK');
}
