/**
 * HTML 正文的内联样式过滤（纯字符串，无 DOM，便于单测）。
 *
 * 「原样转发」的文章排版全靠 `style` 属性：字号层级、卡片背景、点评色块都在里面，
 * 所以渲染时不能像 Markdown 那样把 `style` 一并剥掉。但直接放行整个 `style` 也不行：
 * `position: fixed` / `z-index` 能把元素盖到导航和弹窗上面，`expression()` 与
 * `javascript:` 是上古 XSS 手法。这里按「属性黑名单 + 值检查」保留排版、丢掉危险声明。
 */

/** 允许的排版完全用不到，却能改变页面结构或执行脚本的属性。 */
const BLOCKED_STYLE_PROPS = new Set([
  'position',
  'z-index',
  'top',
  'right',
  'bottom',
  'left',
  'inset',
  'inset-block',
  'inset-inline',
  'behavior',
  '-moz-binding',
  'content',
  'filter',
  'backdrop-filter',
]);

/** 值里出现这些就算危险，整条声明丢掉。 */
const UNSAFE_STYLE_VALUE = /expression\s*\(|javascript:|vbscript:/i;

/** `url()` 只允许站内路径（不以 `//` 开头的）、http(s) 与图片 data URI。 */
const SAFE_URL_TARGET = /^(?:https?:\/\/|\/(?!\/)|data:image\/)/i;

/**
 * 按顶层分号切分 style 声明。
 *
 * 不能直接 `split(';')`：`url(data:image/png;base64,…)` 与 `content: "a;b"` 里的
 * 分号属于值本身，切开会把后半段当成一条独立声明。
 */
export function splitStyleDeclarations(style: string): string[] {
  const out: string[] = [];
  let buffer = '';
  let depth = 0;
  let quote = '';

  for (const char of style) {
    if (quote) {
      buffer += char;
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      buffer += char;
      continue;
    }
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);

    if (char === ';' && depth === 0) {
      if (buffer.trim()) out.push(buffer.trim());
      buffer = '';
      continue;
    }
    buffer += char;
  }
  if (buffer.trim()) out.push(buffer.trim());
  return out;
}

/** 一条声明里的 `url()` 目标是否安全（多个 url 全部要过）。 */
function hasSafeUrls(value: string): boolean {
  for (const match of value.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) {
    if (!SAFE_URL_TARGET.test((match[2] ?? '').trim())) return false;
  }
  return true;
}

/**
 * 过滤一条 `style` 属性，返回可安全写回 DOM 的字符串（全部声明都被丢掉时返回空串）。
 *
 * 只做减法：属性名不在黑名单、值里没有脚本、`url()` 目标合法，就原样保留——
 * 排版细节（`letter-spacing`、`border-radius`、渐变色）都交给来源页面自己决定。
 */
export function sanitizeInlineStyle(style: string): string {
  return splitStyleDeclarations(style)
    .map((declaration) => declaration.trim())
    .filter(Boolean)
    .filter((declaration) => {
      const colon = declaration.indexOf(':');
      if (colon <= 0) return false;
      const name = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration.slice(colon + 1).trim();
      if (!name || !value) return false;
      if (BLOCKED_STYLE_PROPS.has(name)) return false;
      if (UNSAFE_STYLE_VALUE.test(value)) return false;
      return hasSafeUrls(value);
    })
    .join(';');
}
