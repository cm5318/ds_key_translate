# 夸克划词翻译（DeepSeek）

一个 Chrome Manifest V3 扩展：在网页上选中文字后，旁边浮出一个「译」按钮，点一下才用 DeepSeek 翻译成简体中文，译文显示在贴着选区的浮层气泡里；也可以点工具栏图标弹出面板，对整页做翻译（全文替换 / 上下对照 / 悬停三种显示模式）。

目标语言固定简体中文，暂不做多语言选择。

## 目录结构

```
manifest.json          MV3 清单（权限、service worker、content script、设置页、图标）
package.json           仅用于 node --test（"type": "module"），无任何第三方依赖
icons/                 icon16/32/48/128.png（由 tools/make-icons.mjs 本地生成）
src/
  background.js        service worker：校验 sender、读 key、发 DeepSeek 请求（单段 + 整页批翻译）、响应错误统一结构
  content.js           选词监听、「译」按钮、shadow DOM 里的浮层气泡、复制并还原选区、错误态
  styles.js            UI 样式文本（普通 content script，挂在全局，由 content.js 用 adoptedStyleSheets 注入 shadow）
  page-core.js         整页翻译纯逻辑：切段、合批、编号解析、并发调度（挂在 globalThis.__QT_PAGE__，测试可直接 import）
  page-styles.js       整页翻译悬停气泡样式文本（挂在 globalThis.__QT_PAGE_STYLES__）
  page-translate.js    整页翻译：切段收集、批请求、三种模式渲染、还原、取消、与 popup 的消息协议
  popup.html           工具栏图标弹出的面板（翻译整页 / 还原 / 模式切换 / 打开设置页）
  popup.js             面板逻辑：tabs 通信、进度、状态、模式切换
  options.html         设置页（内联样式，无内联脚本）
  options.js           保存/显示隐藏 Key、测试连接（只试连不落盘）
  lib/
    constants.js       endpoint、model、最大文本长度、max_tokens、存储 key、超时
    prompt.js          system prompt 与请求体构建（单段 + 批翻译两套；原文只进 user 消息）
    parse.js           解析 chat/completions 响应，取译文（检查 finish_reason 截断）
    errors.js          错误码 → 可读中文提示（401/429/402/5xx/网络/超时/截断等）
    validate.js        选区文本归一化与长度校验（按码点计数，上限 2000）
    translate.js       组合上面几块并调用 fetch（单段 translateText + 批翻译 translateBatch）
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
5. **新装的扩展默认可能被收进工具栏的拼图（扩展）菜单里，不在工具栏上直接显示**：先点拼图图标，在本扩展旁边点固定（图钉），把它固定到工具栏，之后点图标即可打开翻译面板（首次安装会自动打开设置页填 Key）。

### Chrome 备选（已确认可用）

1. 地址栏输入 `chrome://extensions` 回车。
2. 打开右上角「开发者模式」。
3. 点「加载已解压的扩展程序」，选择 `C:\Code\quark-translate`。
4. 同样先在拼图菜单里把本扩展固定到工具栏，再点图标打开翻译面板。

注意：`chrome://` 等内置页面和扩展商店页面不允许 content script 运行，这些页面上划词不会出现「译」按钮。本地 `file://` 页面需要在扩展详情里打开「允许访问文件网址」才能用。

## 填写 API Key

1. 点工具栏图标弹出面板，点面板里的「打开设置页」按钮（或从 `quark://extensions` / `chrome://extensions` 的「扩展程序选项」）打开设置页。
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

## 整页翻译

1. 点工具栏的扩展图标，弹出翻译面板。
2. 选一种显示模式：
   - **全文**：直接用译文替换原文文本。
   - **对照**：原文下方插一块译文（淡底 + 左侧竖线）。
   - **悬停**：页面只显示原文，鼠标移到段落上浮出译文（长译文可在气泡内滚动；鼠标移开即收起，滚动页面时气泡跟着段落重新定位）。
3. 点「翻译整页」开始，面板显示「已翻译 X / Y 段」进度，可随时点「取消」（已翻译的段落保留，不回滚）。
4. 翻译中可随时切换模式：切换只重排已拿到的译文，不会重新发请求。
5. 点「还原原文」移除所有注入的译文节点与样式，恢复原文（含原文的行内格式）。
6. 没填 Key 或 Key 无效时，面板提示原因并给出「打开设置页」入口；某一段翻译失败（429/402/5xx/超时/截断等）只标那一段，其余继续，可再点「翻译整页」重试失败段。

整页翻译不设字符上限（成本由你自己控制）：把页面可见的块级文本（段落、标题、列表项、表格单元格、引用等）按约 1200 字符打包成批，最多 2 个请求并发。每批里给每段编号，模型按编号返回译文，段数对不上时整批重试一次、仍失败则拆成单段重发，避免把错位译文贴到别的段落。切段跳过 `script/style/noscript/pre/textarea/input/select/contenteditable`、`translate=no` 节点、已翻译节点、不可见节点、纯空白/纯符号文本；行内 `<code>` / 链接文字保留原文不翻译。

## 权限与隐私

- `storage`：在本机保存 API Key。
- `host_permissions: https://api.deepseek.com/*`：MV3 的 service worker 跨域 `fetch` 需要它（否则会被 CORS 拦）。
- `content_scripts: <all_urls>`：需要在网页上监听选区、收集整页文本。脚本只读取当前选中/整页要翻译的文字并把它发给 DeepSeek，不采集、不上传任何其他页面内容。
- 面板用 `chrome.tabs.query({active:true,currentWindow:true})` 拿当前标签页 id，再用 `chrome.tabs.sendMessage` 与 content script 通信——二者都不需要额外 `tabs` 权限，因此本功能**没有新增任何权限**。
- 不引入第三方库，不加载远程脚本或 CDN；用户文本和译文都用 `textContent` 写入 DOM。
- 页面 UI（按钮/气泡/提示）放在 `attachShadow` 宿主里，样式文本在 `src/styles.js`，由 content.js 用 `new CSSStyleSheet()` + `shadow.adoptedStyleSheets` 注入（不经过页面上下文，不依赖站点 CSP，无异步加载竞态；不支持构造式样式表时退回 shadow 内 `<style>`）。宿主节点自身的 `position/top/left/width/height/z-index/pointer-events` 用内联 `!important` 兜住，避免被页面 CSS 压过；页面 CSS/脚本拿不到 shadow 内部节点。`background.js` 的 `onMessage` 校验 `sender.id === chrome.runtime.id` 且 `sender.url` 是网页（http/https/file）或本扩展页面，否则不处理；`QT_TEST_CONNECTION` 额外只接受本扩展页面（`chrome-extension://<本扩展id>/`）。

## 开发与测试

需要 Node 18+（本机为 Node 22），不需要 `npm install`：

```bash
node --test
# 或 npm test
```

测试全部用 mock 覆盖，不会发真实 API 请求（当前 138 条）：

- `tests/prompt.test.js` / `parse.test.js` / `errors.test.js` / `validate.test.js`：prompt 构建与 `max_tokens`、响应解析与 `finish_reason` 截断、错误码映射、文本归一化与长度校验、镜像常量一致性。
- `tests/translate.test.js`：mock `fetch` 覆盖成功 / 401 / 402 / 429 / 5xx / 网络异常 / 超时 / 非 JSON / 空译文 / 截断，并断言 key 只在 Authorization 头里、错误信息不含 key。
- `tests/background.test.js`：用最小 `chrome` stub 行为测试 `onMessage`——sender 校验失败不处理、没 key 返回 `NO_KEY`、`QT_TEST_CONNECTION` 用临时 key 且不写 storage、非对象 message 不崩、`QT_OPEN_OPTIONS`、`QT_TRANSLATE_BATCH`（不受 2000 上限、批翻译 prompt）、安装时打开设置页。
- `tests/content.test.js`：用最小 DOM mock（含 shadow root、adoptedStyleSheets、selection、range、clipboard、chrome.runtime）测试——宿主内联样式与样式注入、选区 → 按钮显隐与定位（用选区末尾 rect）、超长不弹按钮、点「译」→ 加载/成功/失败态、复制真实时序（mousedown 阻止选区折叠 → click 复制并还原选区）、客户端超时、Esc/滚动/点空白关闭、点 UI 内部不关闭。
- `tests/page-core.test.js`：切段与跳过节点、合批与字符统计、编号解析（含段数不符降级）、并发上限。
- `tests/page-translate.test.js`：三种模式的插入与还原、切模式重排不重发请求、取消保留已翻、单批失败不影响其它批、NO_KEY 中止、重复翻译去重、并发上限、popup 与 content 的消息协议；悬停的空白进入/离开、重叠矩形前景优先、切模式清理、气泡内 mousemove 不误收起。
- `tests/manifest.test.js`：MV3 字段、引用文件存在（含 popup 与新 content script）、图标是有效 PNG、零依赖/无远程资源/无内联脚本/无 innerHTML/eval。

## 手动验证

自动测试全部用 mock，真实联调（真实 Key + DeepSeek 接口）在浏览器里按这份清单过一遍：

1. **加载扩展**：`chrome://extensions`（夸克试 `quark://extensions`）→ 打开「开发者模式」→「加载已解压的扩展程序」→ 选 `C:\Code\quark-translate` → 在拼图（扩展）菜单里把本扩展固定到工具栏。
2. **填 Key**：点工具栏图标 → 面板里点「打开设置页」→ 填 DeepSeek API Key → 点「保存」→ 点「测试连接」，能看到一句测试译文。
3. **划词翻译**：在网页上选中一段文字 → 出现「译」按钮 → 点它 → 气泡先显示「翻译中…」，再显示译文和「复制」；点「复制」后选区还原；点空白 / `Esc` / 滚动页面，气泡收起。
4. **面板入口**：点工具栏图标，能看到模式切换（全文 / 对照 / 悬停）和「翻译整页 / 取消 / 还原原文 / 打开设置页」。
5. **三种模式**：
   - 全文：点「翻译整页」后，纯文本段落直接被译文替换。
   - 对照：原文下方出现译文块（淡底 + 左侧竖线）。
   - 悬停：页面只显示原文，鼠标移到段落上浮出译文气泡。
   - 翻译过程中切换模式：只重排已有译文，不重新发请求。
6. **进度和取消**：翻译时面板显示「已翻译 X / Y 段」；点「取消」后停止，已翻译的段落保留。
7. **悬停气泡**：移到段落上出译文；在气泡里移动鼠标、滚动气泡里的长译文，气泡不消失；鼠标移开才收起；滚动页面时气泡跟着段落走。
8. **还原原文**：点「还原原文」后，注入的译文节点和样式全部移除，原文（含行内格式）恢复。
9. **错误态**：清空 Key 或填错 Key 再点「翻译整页」，面板提示原因并给出「打开设置页」入口。
10. **分段与跳过**：找一篇带列表、表格、代码块的长文章，确认列表项和表格单元格都翻到，`<pre>` 代码块、表单控件和 `translate=no` 的内容被跳过。

## 已知限制与未做的

- **夸克未验证**：`quark://extensions` 与「加载已解压的扩展程序」在夸克 7.7.0.1113 上是否可用没有实测过，见上面的备选方案。
- **只在主文档生效**：content script 不注入 iframe，iframe 里的文字不会弹按钮，整页翻译也不翻 iframe 内容（v1 已知限制）。
- **超长选区不截断翻译**：划词超过 2000 字符只提示、不发送，避免只翻译半段造成误导；整页翻译不受此限制（分批发送）。
- **不翻译 `<input>` / `<textarea>` 内部选中的文字**：浏览器 `window.getSelection()` 不包含表单控件内的选区；整页翻译也会跳过表单控件、`contenteditable` 与 `<pre>` 代码块。
- **「全文」模式**：纯文本段落（无行内元素）直接替换文本、还原时写回原文；含行内元素（`<b>/<em>/<code>` 等）或受保护子树（表单/代码块/`translate=no`）的段落不整块替换，改用下方插入译文块，原文与这些子树保持不变。
- **悬停模式依赖鼠标事件**：在触摸屏/无鼠标悬停的环境下不好触发；长译文在气泡内滚动。
- 不做目标语言选择、不做历史记录。
- 译文来自 `deepseek-chat`（`stream: false`，非流式），长文本需要等整段返回。
- shadow DOM 样式走 `adoptedStyleSheets`（Chrome 73+ 支持；不支持的旧内核会退回 shadow 内 `<style>`，该路径可能受站点 `style-src` 影响）。宿主关键样式已内联 `!important`，页面普通 CSS 无法压过。
- MV3 service worker 在进行中的 `fetch` 期间是否会被空闲回收，不同 Chromium 版本行为不一致，仍需真机慢响应场景确认；客户端 35s 超时是兜底。
- `finish_reason` 只认 `'stop'`；`length` 提示截断，`content_filter`、缺失/`null`/空串与其它非 `stop` 值都按失败提示，不会把半截/未完成的输出当成功渲染。
