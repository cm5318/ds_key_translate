import { MODEL, MAX_OUTPUT_TOKENS } from './constants.js';

const SYSTEM_PROMPT = [
  '你是一名专业翻译，只负责把用户发来的文本翻译成简体中文。',
  '规则：',
  '1. 只输出译文本身，不要任何解释、说明、补充、注释或前后缀。',
  '2. 保留原文的换行、空行、段落和列表结构（包括列表符号、编号和缩进）。',
  '3. 原文中的代码、命令、URL 与专有名词保持原样，不翻译、不改写。',
  '4. 如果原文已经是简体中文，输出更通顺的简体中文改写，仍然只输出译文。',
].join('\n');

export function buildSystemPrompt() {
  return SYSTEM_PROMPT;
}

/**
 * 构造 DeepSeek chat/completions 请求体。
 * 原文只放在 user 消息里，不拼进 system prompt。
 */
export function buildRequestBody(sourceText) {
  if (typeof sourceText !== 'string' || !sourceText.trim()) {
    throw new TypeError('sourceText must be a non-empty string');
  }
  return {
    model: MODEL,
    stream: false,
    temperature: 1.3,
    max_tokens: MAX_OUTPUT_TOKENS,
    messages: [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: sourceText },
    ],
  };
}

const BATCH_SYSTEM_PROMPT = [
'你是一名专业翻译，把用户发来的多段文本逐段翻译成简体中文。',
'输入格式：每段以独占一行的 [编号] 开头，编号下方是该段原文，段与段之间用空行分隔。',
'规则：',
'1. 只输出译文，不要任何解释、说明、补充、注释或前后缀。',
'2. 按输入编号与顺序，逐段输出以 [编号] 开头的译文；编号必须与输入一一对应，不能增删、改序或合并。',
'3. 每段译文放在对应 [编号] 的下一行，保留段内换行与列表结构（包括列表符号、编号和缩进）。',
'4. 原文中的代码、命令、URL、专有名词与行内链接、行内代码保持原样，不翻译、不改写。',
'5. 如果某段已经是简体中文，输出更通顺的简体中文改写，仍然只输出译文。',
].join('\n');

/** 整页批翻译专用 system prompt（要求按编号逐段对应返回） */
export function buildBatchSystemPrompt() {
return BATCH_SYSTEM_PROMPT;
}

/**
 * 构造整页批翻译请求体。原文（含 [编号] 标记）只放在 user 消息里。
 */
export function buildBatchRequestBody(sourceText) {
if (typeof sourceText !== 'string' || !sourceText.trim()) {
  throw new TypeError('sourceText must be a non-empty string');
}
return {
  model: MODEL,
  stream: false,
  temperature: 1.3,
  max_tokens: MAX_OUTPUT_TOKENS,
  messages: [
    { role: 'system', content: buildBatchSystemPrompt() },
    { role: 'user', content: sourceText },
  ],
};
}
