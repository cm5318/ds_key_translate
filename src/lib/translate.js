import { ENDPOINT, REQUEST_TIMEOUT_MS } from './constants.js';
import { buildRequestBody, buildBatchRequestBody } from './prompt.js';
import { extractTranslation, TranslationParseError } from './parse.js';
import { makeError, mapException, mapStatusToError } from './errors.js';
import { validateSourceText, normalizeSelection } from './validate.js';

/**
 * 请求核心：构造请求体 → 带超时 fetch → 解析译文。
 * 文本校验（非空/长度）由调用方完成；buildBody 决定用单段还是批翻译 prompt。
 * 永远不抛异常；不打印、不返回 API Key。
 */
async function performRequest({ sourceText, apiKey, fetchImpl, endpoint, timeoutMs, buildBody }) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key) return makeError('NO_KEY');
  if (typeof fetchImpl !== 'function') {
    return makeError('UNKNOWN', '当前环境不支持 fetch，无法翻译。');
  }

  let body;
  try {
    body = JSON.stringify(buildBody(sourceText));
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

/**
 * 划词单段翻译。fetchImpl 可注入，方便在 node 里用 mock 测试。
 * 返回 { ok: true, translation } 或 { ok: false, code, message, openOptions }。
 * 文本上限 MAX_TEXT_LENGTH（2000）。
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

  return performRequest({
    sourceText: check.text,
    apiKey,
    fetchImpl,
    endpoint,
    timeoutMs,
    buildBody: buildRequestBody,
  });
}

/**
 * 整页批翻译：不设字符上限（成本由用户自行控制），使用批翻译 system prompt。
 * 只做非空校验，长度/合批交给 content 侧策略。
 */
export async function translateBatch(options = {}) {
  const {
    text,
    apiKey,
    fetchImpl = globalThis.fetch,
    endpoint = ENDPOINT,
    timeoutMs = REQUEST_TIMEOUT_MS,
  } = options || {};

  const sourceText = normalizeSelection(text);
  if (!sourceText) return makeError('EMPTY');

  return performRequest({
    sourceText,
    apiKey,
    fetchImpl,
    endpoint,
    timeoutMs,
    buildBody: buildBatchRequestBody,
  });
}
