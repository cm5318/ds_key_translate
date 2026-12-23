# 夸克划词翻译（DeepSeek）

一个 Chrome Manifest V3 扩展：在网页上选中文字后，旁边浮出一个「译」按钮，点一下才用 DeepSeek 翻译成简体中文，译文显示在贴着选区的浮层气泡里。

第一版只做划词翻译：不做整页翻译，不做多语言选择。

## 目录结构

```
manifest.json          MV3 清单（权限、service worker、content script、设置页、图标）
package.json           仅用于 node --test（"type": "module"），无任何第三方依赖
icons/                 icon16/32/48/128.png（由 tools/make-icons.mjs 本地生成）
src/
  background.js        service worker：校验 sender、读 key、发 DeepSeek 请求、响应错误统一结构
  content.js           选词监听、「译」按钮、shadow DOM 里的浮层气泡、复制并还原选区、错误态
  styles.js            UI 样式文本（普通 content script，挂在全局，由 content.js 用 adoptedStyleSheets 注入 shadow）
  options.html         设置页（内联样式，无内联脚本）
  options.js           保存/显示隐藏 Key、测试连接（只试连不落盘）
  lib/
    constants.js       endpoint、model、最大文本长度、max_tokens、存储 key、超时
    prompt.js          system prompt 与请求体构建（原文只进 user 消息）
    parse.js           解析 chat/completions 响应，取译文（检查 finish_reason 截断）
    errors.js          错误码 → 可读中文提示（401/429/402/5xx/网络/超时/截断等）
    validate.js        选区文本归一化与长度校验（按码点计数，上限 2000）
    translate.js       组合上面几块并调用 fetch（可注入 fetchImpl，方便 mock 测试）
tools/make-icons.mjs   生成图标的脚本（node:zlib 写 PNG，零依赖）
tests/                 零依赖 node 断言测试（node:test + node:assert，含 DOM/chrome mock）
```

## 安装

### 夸克 PC 浏览器（7.7.0.1113）

> 说明：夸克是 Chromium 内核，理论上有 `quark://extensions` 扩展管理页，但**夸克是否允许「加载已解压的扩展程序」尚未验证**。如果下面的步骤走不通（页面打不开、没有开发者模式、或加载后被禁用），请直接用下面的 Chrome 备选方案，扩展本身是标准 MV3，行为一致。

1. 地址栏输入 `quark://extensions` 回车。
2. 打开右上角的「开发者模式」开关。
3. 点「加载已解压的扩展程序」，选择目录 `C:\Code\quark-translate`。
4. 加载成功后会自动打开设置页。
5. **新装的扩展默认可能被收进工具栏的拼图（扩展）菜单里，不在工具栏上直接显示**：先点拼图图标，在本扩展旁边点固定（图钉），把它固定到工具栏，之后点图标即可打开设置页。

### Chrome 备选（已确认可用）

1. 地址栏输入 `chrome://extensions` 回车。
2. 打开右上角「开发者模式」。
3. 点「加载已解压的扩展程序」，选择 `C:\Code\quark-translate`。
4. 同样先在拼图菜单里把本扩展固定到工具栏，再点图标打开设置页。

注意：`chrome://` 等内置页面和扩展商店页面不允许 content script 运行，这些页面上划词不会出现「译」按钮。本地 `file://` 页面需要在扩展详情里打开「允许访问文件网址」才能用。

## 填写 API Key

1. 点工具栏的扩展图标（或从 `quark://extensions` / `chrome://extensions` 的「扩展程序选项」）打开设置页。
2. 在「DeepSeek API Key」里粘贴你的 Key（默认遮住，可点「显示」查看）。
3. 点「保存」写入 `chrome.storage.local`。
4. 点「测试连接」会发一句很短的英文测试翻译，成功会显示返回的译文，失败会显示具体原因（Key 无效、额度不足、网络异常等）。**「测试连接」只用输入框里当前这个 Key 试连一次，不会保存到 `chrome.storage.local`，也不会覆盖已保存的 Key；要保存必须点「保存」。**

Key 只保存在本机浏览器里，只用于在 service worker 里向 `https://api.deepseek.com/chat/completions` 发请求，不会注入到网页、不会打印到 console、不会上传到别的地方。留空保存可清除已保存的 Key。

## 使用

1. 在网页上选中要翻译的文字。
2. 选区旁边出现「译」按钮，点它（不点不会发请求）。
3. 气泡贴着选区末尾出现：先显示「翻译中…」，成功后显示译文和「复制」按钮（复制后会把页面原来的选区还原回去），失败显示原因；没填 Key 或 Key 无效时会带一个「打开设置页」按钮。
4. 点页面空白处、按 `Esc`、滚动页面或调整窗口大小，气泡和按钮都会收起。选区超过 2000 字符时不显示「译」按钮，只给一条提示，不会发送请求。
5. 超时兜底：background 发 DeepSeek 请求超时 20s，content script / 设置页等 background 回包超时 35s；任一端超时都会显示「请求超时，请检查网络后重试」，不会一直卡在「翻译中…」或把「测试连接」按钮卡在禁用态。
6. 输出被截断（`finish_reason: "length"`）时不当作成功渲染，而是提示「译文被截断，请选中短一点的内容再试」；请求体固定带 `max_tokens: 4096`。

## 权限与隐私

- `storage`：在本机保存 API Key。
- `host_permissions: https://api.deepseek.com/*`：MV3 的 service worker 跨域 `fetch` 需要它（否则会被 CORS 拦）。
- `content_scripts: <all_urls>`：需要在网页上监听选区。脚本只读取当前选中的文字，选中并点击「译」后仅把这段文字发给 DeepSeek，不采集、不上传任何其他页面内容。
- 不引入第三方库，不加载远程脚本或 CDN；用户文本和译文都用 `textContent` 写入 DOM。
- 页面 UI（按钮/气泡/提示）放在 `attachShadow` 宿主里，样式文本在 `src/styles.js`，由 content.js 用 `new CSSStyleSheet()` + `shadow.adoptedStyleSheets` 注入（不经过页面上下文，不依赖站点 CSP，无异步加载竞态；不支持构造式样式表时退回 shadow 内 `<style>`）。宿主节点自身的 `position/top/left/width/height/z-index/pointer-events` 用内联 `!important` 兜住，避免被页面 CSS 压过；页面 CSS/脚本拿不到 shadow 内部节点。`background.js` 的 `onMessage` 校验 `sender.id === chrome.runtime.id` 且 `sender.url` 是网页（http/https/file）或本扩展页面，否则不处理；`QT_TEST_CONNECTION` 额外只接受本扩展页面（`chrome-extension://<本扩展id>/`）。

## 开发与测试

需要 Node 18+（本机为 Node 22），不需要 `npm install`：

```bash
node --test
# 或 npm test
```

测试全部用 mock 覆盖，不会发真实 API 请求（当前 75 条）：

- `tests/prompt.test.js` / `parse.test.js` / `errors.test.js` / `validate.test.js`：prompt 构建与 `max_tokens`、响应解析与 `finish_reason` 截断、错误码映射、文本归一化与长度校验、镜像常量一致性。
- `tests/translate.test.js`：mock `fetch` 覆盖成功 / 401 / 402 / 429 / 5xx / 网络异常 / 超时 / 非 JSON / 空译文 / 截断，并断言 key 只在 Authorization 头里、错误信息不含 key。
- `tests/background.test.js`：用最小 `chrome` stub 行为测试 `onMessage`——sender 校验失败不处理、没 key 返回 `NO_KEY`、`QT_TEST_CONNECTION` 用临时 key 且不写 storage、非对象 message 不崩、`QT_OPEN_OPTIONS`、点图标与安装时打开设置页。
- `tests/content.test.js`：用最小 DOM mock（含 shadow root、adoptedStyleSheets、selection、range、clipboard、chrome.runtime）测试——宿主内联样式与样式注入、选区 → 按钮显隐与定位（用选区末尾 rect）、超长不弹按钮、点「译」→ 加载/成功/失败态、复制真实时序（mousedown 阻止选区折叠 → click 复制并还原选区）、客户端超时、Esc/滚动/点空白关闭、点 UI 内部不关闭。
- `tests/manifest.test.js`：MV3 字段、引用文件存在、图标是有效 PNG、零依赖/无远程资源/无内联脚本/无 innerHTML/eval。

真实联调（真实 Key + DeepSeek 接口）留给用户按上面的步骤手动验证。

## 已知限制与未做的

- **夸克未验证**：`quark://extensions` 与「加载已解压的扩展程序」在夸克 7.7.0.1113 上是否可用没有实测过，见上面的备选方案。
- **只在主文档生效**：content script 不注入 iframe，iframe 里的文字选中不会弹按钮。
- **超长选区不截断翻译**：超过 2000 字符只提示、不发送，避免只翻译半段造成误导。
- **不翻译 `<input>` / `<textarea>` 内部选中的文字**：浏览器 `window.getSelection()` 不包含表单控件内的选区。
- 不做整页翻译、不做目标语言选择、不做历史记录。
- 译文来自 `deepseek-chat`（`stream: false`，非流式），长文本需要等整段返回。
- shadow DOM 样式走 `adoptedStyleSheets`（Chrome 73+ 支持；不支持的旧内核会退回 shadow 内 `<style>`，该路径可能受站点 `style-src` 影响）。宿主关键样式已内联 `!important`，页面普通 CSS 无法压过。
- MV3 service worker 在进行中的 `fetch` 期间是否会被空闲回收，不同 Chromium 版本行为不一致，仍需真机慢响应场景确认；客户端 35s 超时是兜底。
- `finish_reason` 只认 `'stop'`；`length` 提示截断，`content_filter`、缺失/`null`/空串与其它非 `stop` 值都按失败提示，不会把半截/未完成的输出当成功渲染。
