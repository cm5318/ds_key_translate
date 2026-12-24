import { STORAGE_KEY } from './lib/constants.js';
import { makeError } from './lib/errors.js';
import { translateText, translateBatch } from './lib/translate.js';

const TEST_TEXT = 'Hello, world. This is a connection test.';
const MAX_KEY_LENGTH = 512;

/**
 * 只接受来自本扩展 content script 或扩展页面的消息：
 * sender.id 必须等于本扩展 id，sender.url 必须是网页（http/https/file）或本扩展页面。
 */
function isTrustedSender(sender) {
  if (!sender || typeof sender !== 'object') return false;
  const runtimeId = chrome.runtime.id;
  if (sender.id !== runtimeId) return false;
  const url = typeof sender.url === 'string' ? sender.url : '';
  if (!url) return false;
  if (url.startsWith('chrome-extension://' + runtimeId + '/')) return true;
  return /^(https?|file):\/\//i.test(url);
}

/** 只接受本扩展页面（设置页）发来的消息 */
function isExtensionPageSender(sender) {
  if (!sender || typeof sender !== 'object') return false;
  const runtimeId = chrome.runtime.id;
  if (sender.id !== runtimeId) return false;
  const url = typeof sender.url === 'string' ? sender.url : '';
  return url.startsWith('chrome-extension://' + runtimeId + '/');
}

async function readStoredKey() {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    return data && typeof data[STORAGE_KEY] === 'string' ? data[STORAGE_KEY].trim() : '';
  } catch (err) {
    return '';
  }
}

function normalizeKey(value) {
  if (typeof value !== 'string') return '';
  const key = value.trim();
  if (!key || key.length > MAX_KEY_LENGTH) return '';
  return key;
}

async function handleTranslate(text) {
  const apiKey = await readStoredKey();
  if (!apiKey) return makeError('NO_KEY');
  return translateText({ text, apiKey });
}

// 整页批翻译：不设字符上限（成本由用户控制），走批翻译 system prompt。
async function handleTranslateBatch(text) {
  const apiKey = await readStoredKey();
  if (!apiKey) return makeError('NO_KEY');
  return translateBatch({ text, apiKey });
}

// 测试连接优先用消息里带的临时 Key（不落盘），没带才回退到已保存的 Key。
async function handleTestConnection(providedKey) {
  const apiKey = normalizeKey(providedKey) || await readStoredKey();
  if (!apiKey) return makeError('NO_KEY');
  return translateText({ text: TEST_TEXT, apiKey });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isTrustedSender(sender)) return undefined;
  if (!message || typeof message !== 'object') return undefined;

  if (message.type === 'QT_TRANSLATE') {
    const text = typeof message.text === 'string' ? message.text : '';
    handleTranslate(text)
      .then(sendResponse)
      .catch(() => sendResponse(makeError('UNKNOWN')));
    return true;
  }

  if (message.type === 'QT_TRANSLATE_BATCH') {
    const text = typeof message.text === 'string' ? message.text : '';
    handleTranslateBatch(text)
      .then(sendResponse)
      .catch(() => sendResponse(makeError('UNKNOWN')));
    return true;
  }

  if (message.type === 'QT_TEST_CONNECTION') {
    // 只有设置页会发测试连接，单独收紧到本扩展页面
    if (!isExtensionPageSender(sender)) return undefined;
    handleTestConnection(message.apiKey)
      .then(sendResponse)
      .catch(() => sendResponse(makeError('UNKNOWN')));
    return true;
  }

  if (message.type === 'QT_OPEN_OPTIONS') {
    try {
      chrome.runtime.openOptionsPage();
    } catch (err) {
      // 打不开设置页时不影响回包
    }
    sendResponse({ ok: true });
    return false;
  }

  return undefined;
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details && details.reason === 'install') {
    chrome.runtime.openOptionsPage();
  }
});
