export const ENDPOINT = 'https://api.deepseek.com/chat/completions';
export const MODEL = 'deepseek-chat';
export const MAX_TEXT_LENGTH = 2000;
export const MAX_OUTPUT_TOKENS = 4096;
export const STORAGE_KEY = 'deepseekApiKey';
// background 侧请求超时（留出余量，避免正好撞上 MV3 service worker 空闲回收阈值）
export const REQUEST_TIMEOUT_MS = 20000;
// 客户端（content script / options 页）等待 background 回包的超时，必须大于 REQUEST_TIMEOUT_MS
export const CLIENT_TIMEOUT_MS = 35000;
