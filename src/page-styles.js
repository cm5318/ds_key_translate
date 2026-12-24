// 整页翻译 UI（悬停译文气泡）的样式文本。与 src/styles.js 同样的注入方式：
// 普通 content script 挂到 globalThis，由 page-translate.js 用 adoptedStyleSheets 注入 shadow。
// 上下对照模式里插入页面正文的译文块不用这份样式（页面 CSS 会作用于正文节点），
// 而是由 page-translate.js 用内联 !important 样式兜底。
globalThis.__QT_PAGE_STYLES__ = `
:host {
  all: initial;
  position: fixed;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  z-index: 2147483645;
  pointer-events: none;
}

.qt-pt-tooltip {
  all: initial;
  position: fixed;
  box-sizing: border-box;
  pointer-events: auto;
  display: block;
  max-width: 520px;
  max-height: min(60vh, 400px);
  overflow-y: auto;
  overflow-x: hidden;
  padding: 10px 12px;
  margin: 0;
  border: 1px solid rgba(15, 23, 42, 0.12);
  border-radius: 10px;
  background: #ffffff;
  color: #1f2328;
  box-shadow: 0 8px 28px rgba(15, 23, 42, 0.18), 0 1px 3px rgba(15, 23, 42, 0.12);
  font: 400 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  text-align: left;
  user-select: text;
  -webkit-user-select: text;
  word-break: break-word;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

@media (prefers-color-scheme: dark) {
  .qt-pt-tooltip {
    background: #232529;
    color: #eceef1;
    border-color: rgba(255, 255, 255, 0.14);
  }
}

[hidden] {
  display: none !important;
}
`;
