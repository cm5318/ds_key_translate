import { MAX_TEXT_LENGTH } from './constants.js';

/**
 * 归一化选区文本：统一换行、去掉首尾空白、压缩多余空行。
 * 不做任何翻译层面的改写，换行和列表结构保留。
 */
export function normalizeSelection(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 按 Unicode 码点计数，避免 emoji 被算成两个字符 */
export function countChars(text) {
  return Array.from(text).length;
}

/**
 * 校验待翻译文本。
 * 成功：{ ok: true, code: null, message: '', text }
 * 失败：{ ok: false, code: 'EMPTY' | 'TOO_LONG', message, text: '' }
 */
export function validateSourceText(raw, maxLength = MAX_TEXT_LENGTH) {
  const text = normalizeSelection(raw);
  if (!text) {
    return { ok: false, code: 'EMPTY', message: '没有选中可翻译的文本。', text: '' };
  }
  if (countChars(text) > maxLength) {
    return {
      ok: false,
      code: 'TOO_LONG',
      message: `选中文本超过 ${maxLength} 字符，请缩短选区后再试。`,
      text: '',
    };
  }
  return { ok: true, code: null, message: '', text };
}
