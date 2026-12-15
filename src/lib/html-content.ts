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

/**
 * 正文块背景的默认透明度。
 *
 * 「原样转发」的 HTML 正文把卡片背景写在内联样式里（`background:#fffdf8`），
 * 于是整块是不透明的；而 Markdown 正文的引用块 / 代码块一直是半透明的
 * （`bg-surface-2/50` 与 `/70`），页面底图能透出来。这里按块级别把不透明背景
 * 压到同一档（75%），让 HTML 文章的色块不再是一块块实心板。
 */
export const HTML_BLOCK_BG_ALPHA = 0.75;

/** 背景声明只处理这两个属性；`background-image` 等一律不动。 */
const BACKGROUND_PROPS = new Set(['background', 'background-color']);

const HEX_COLOR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR =
  /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*(?:,\s*([0-9.]+)\s*)?\)$/i;

/** 解析纯色（hex / rgb / rgba）。渐变、命名色、百分比通道都返回 null。 */
function parseColor(value: string): { r: number; g: number; b: number; a: number } | null {
  const hex = HEX_COLOR.exec(value);
  if (hex) {
    let digits = hex[1] ?? '';
    // #rgb / #rgba 先展开成 #rrggbb / #rrggbbaa。
    if (digits.length === 3 || digits.length === 4) {
      digits = digits
        .split('')
        .map((char) => char + char)
        .join('');
    }
    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
      a: digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1,
    };
  }
  const fn = RGB_COLOR.exec(value);
  if (fn) {
    const [red = '0', green = '0', blue = '0', alphaRaw] = fn.slice(1);
    const channel = (raw: string) => Math.max(0, Math.min(255, Math.round(Number(raw))));
    const alpha = alphaRaw === undefined ? 1 : Math.max(0, Math.min(1, Number(alphaRaw)));
    return { r: channel(red), g: channel(green), b: channel(blue), a: alpha };
  }
  return null;
}

/**
 * 把内联样式里的**不透明纯色背景**改成半透明，其余声明原样保留。
 *
 * 只动 `background` / `background-color` 的单色值：
 *
 *   * 渐变、背景图、命名色（`white`）与已经带 alpha 的值不改——无法可靠地
 *     给它们加透明度，硬改会破坏来源页面的排版；
 *   * 嵌套块会叠加透明度（外层 0.75、内层再 0.75 ≈ 0.94），越往里的卡片越接近
 *     实底，这正是「外层大色块透、内层小卡片稳」的预期层次。
 */
export function makeBackgroundTranslucent(style: string, alpha = HTML_BLOCK_BG_ALPHA): string {
  const target = Math.max(0, Math.min(0.95, alpha));
  return splitStyleDeclarations(style)
    .map((declaration) => {
      const colon = declaration.indexOf(':');
      if (colon <= 0) return declaration;
      const name = declaration.slice(0, colon).trim().toLowerCase();
      if (!BACKGROUND_PROPS.has(name)) return declaration;
      const color = parseColor(declaration.slice(colon + 1).trim());
      if (!color || color.a < 0.999) return declaration;
      return `${name}:rgba(${color.r}, ${color.g}, ${color.b}, ${target})`;
    })
    .join(';');
}

/**
 * 哪些标签的内联背景算「块状内容」。
 *
 * 只改块级元素：行内高亮、彩色小徽标（`span` / `a`）保持来源颜色与不透明度，
 * 避免把正文里的强调色全部洗淡。
 */
const BLOCK_LEVEL_TAGS = new Set([
  'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav',
  'blockquote', 'pre', 'figure', 'figcaption', 'table', 'thead', 'tbody',
  'tfoot', 'tr', 'td', 'th', 'dl', 'dt', 'dd', 'ul', 'ol', 'li', 'p',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'center',
]);

export function isBlockLevelTag(tag: string): boolean {
  return BLOCK_LEVEL_TAGS.has(tag.toLowerCase());
}
