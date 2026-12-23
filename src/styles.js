// 划词翻译 UI 的样式文本。浏览器里作为 content script 普通脚本加载（manifest 里排在 content.js 前面），
// 把样式挂到 globalThis 上；node 测试里可以直接 import 本文件读取同一份文本。
// content.js 通过 shadow.adoptedStyleSheets = [new CSSStyleSheet().replaceSync(css)] 注入，
// 不经过页面上下文，也不依赖站点 CSP。
globalThis.__QT_STYLES__ = `
:host {
  all: initial;
  position: fixed;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  z-index: 2147483646;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  font-size: 14px;
  line-height: 1.6;
  color: #1f2328;
  text-align: left;
  direction: ltr;
  --qt-bg: #ffffff;
  --qt-fg: #1f2328;
  --qt-muted: #6b7280;
  --qt-border: rgba(15, 23, 42, 0.12);
  --qt-shadow: 0 8px 28px rgba(15, 23, 42, 0.18), 0 1px 3px rgba(15, 23, 42, 0.12);
  --qt-action-bg: #f1f3f5;
  --qt-action-fg: #1f2328;
  --qt-action-hover: #e5e8eb;
  --qt-accent: #2563eb;
  --qt-accent-fg: #ffffff;
  --qt-error: #b42318;
  --qt-spinner: #9ca3af;
}

@media (prefers-color-scheme: dark) {
  :host {
    --qt-bg: #232529;
    --qt-fg: #eceef1;
    --qt-muted: #a3a8b3;
    --qt-border: rgba(255, 255, 255, 0.14);
    --qt-shadow: 0 10px 30px rgba(0, 0, 0, 0.55), 0 1px 3px rgba(0, 0, 0, 0.4);
    --qt-action-bg: #33363c;
    --qt-action-fg: #eceef1;
    --qt-action-hover: #3f434a;
    --qt-accent: #60a5fa;
    --qt-accent-fg: #0b1220;
    --qt-error: #fca5a5;
    --qt-spinner: #8b93a1;
  }
}

.qt-btn {
  all: initial;
  position: fixed;
  box-sizing: border-box;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 28px;
  padding: 0 8px;
  margin: 0;
  border-radius: 8px;
  border: 1px solid var(--qt-border);
  background: var(--qt-bg);
  color: var(--qt-accent);
  font: 600 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  cursor: pointer;
  box-shadow: var(--qt-shadow);
  user-select: none;
  -webkit-user-select: none;
  white-space: nowrap;
  text-transform: none;
}

.qt-btn:hover {
  background: var(--qt-action-hover);
}

.qt-btn:active {
  transform: translateY(1px);
}

.qt-bubble {
  all: initial;
  position: fixed;
  box-sizing: border-box;
  pointer-events: auto;
  display: block;
  max-width: 360px;
  max-height: min(55vh, 340px);
  overflow-y: auto;
  overflow-x: hidden;
  padding: 10px 12px;
  margin: 0;
  border-radius: 12px;
  border: 1px solid var(--qt-border);
  background: var(--qt-bg);
  color: var(--qt-fg);
  box-shadow: var(--qt-shadow);
  font: 400 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  text-align: left;
  user-select: text;
  -webkit-user-select: text;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.qt-bubble-body {
  display: block;
  margin: 0;
  padding: 0;
  color: var(--qt-fg);
  font: inherit;
}

.qt-loading-text {
  color: var(--qt-muted);
  font: inherit;
}

.qt-spinner {
  all: initial;
  display: inline-block;
  width: 12px;
  height: 12px;
  margin-right: 8px;
  border: 2px solid var(--qt-spinner);
  border-top-color: transparent;
  border-radius: 50%;
  vertical-align: -1px;
  animation: qt-spin 0.8s linear infinite;
}

@keyframes qt-spin {
  to {
    transform: rotate(360deg);
  }
}

.qt-translation {
  white-space: pre-wrap;
  color: var(--qt-fg);
  font: inherit;
  margin: 0;
}

.qt-error {
  color: var(--qt-error);
  font: inherit;
  margin: 0;
}

.qt-bubble-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 8px;
}

.qt-action {
  all: initial;
  box-sizing: border-box;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 26px;
  padding: 0 10px;
  margin: 0;
  border-radius: 7px;
  border: 1px solid var(--qt-border);
  background: var(--qt-action-bg);
  color: var(--qt-action-fg);
  font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  white-space: nowrap;
}

.qt-action:hover {
  background: var(--qt-action-hover);
}

.qt-action:disabled {
  opacity: 0.7;
  cursor: default;
}

.qt-action-primary {
  background: var(--qt-accent);
  color: var(--qt-accent-fg);
  border-color: transparent;
}

.qt-notice {
  all: initial;
  position: fixed;
  box-sizing: border-box;
  pointer-events: none;
  display: block;
  max-width: 280px;
  padding: 6px 10px;
  margin: 0;
  border-radius: 8px;
  border: 1px solid var(--qt-border);
  background: var(--qt-bg);
  color: var(--qt-muted);
  box-shadow: var(--qt-shadow);
  font: 400 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  text-align: left;
  word-break: break-word;
}

/* 必须放在最后：隐藏态优先级要高于上面的 display 声明 */
[hidden] {
  display: none !important;
}
`;
