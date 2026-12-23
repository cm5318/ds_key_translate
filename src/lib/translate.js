import { ENDPOINT, REQUEST_TIMEOUT_MS } from './constants.js';
import { buildRequestBody } from './prompt.js';
import { extractTranslation, TranslationParseError } from './parse.js';
import { makeError, mapException, mapStatusToError } from './errors.js';
import { validateSourceText } from './validate.js';

/**
 * 调 DeepSeek 翻译。fetchImpl 可注入，方便在 node 里用 mock 测试。
 * 永远不抛异常，返回 { ok: true, translation } 或 { ok: false, code, message, openOptions }。
 * 不打印、不返回 API Key。
 */
export async function translateText(options = {}) {
  const {
    text,
    apiKey,
    fetchImpl = globalThis.fetch,
    endpoint = ENDPOINT,
    timeoutMs = REQUEST_TIMEOUT_MS,
  } = options || {};

  const check = validateSourceText(text);
  if (!check.ok) return makeError(check.code, check.message);

  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key) return makeError('NO_KEY');
  if (typeof fetchImpl !== 'function') {
    return makeError('UNKNOWN', '当前环境不支持 fetch，无法翻译。');
  }

  let body;
  try {
    body = JSON.stringify(buildRequestBody(check.text));
  } catch (err) {
    return makeError('UNKNOWN');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body,
        signal: controller.signal,
      });
    } catch (err) {
      return mapException(err);
    }

    if (!response || typeof response.status !== 'number') {
      return makeError('BAD_RESPONSE');
    }
    const ok = typeof response.ok === 'boolean'
      ? response.ok
      : response.status >= 200 && response.status < 300;
    if (!ok) return mapStatusToError(response.status);

    let payload;
    try {
      payload = await response.json();
    } catch (err) {
      if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
        return makeError('TIMEOUT');
      }
      return makeError('BAD_RESPONSE');
    }

    try {
      const translation = extractTranslation(payload);
      return { ok: true, translation };
    } catch (err) {
      if (err instanceof TranslationParseError) return makeError(err.code, err.message);
      return makeError('BAD_RESPONSE');
    }
  } finally {
    clearTimeout(timer);
  }
}
