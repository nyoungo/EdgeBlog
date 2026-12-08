/**
 * 微信公众号草稿正文渲染（服务端专用）。
 *
 * 与前端 `src/lib/markdown.ts` 不能复用：那条链路依赖 DOMPurify + DOM，
 * Workers 运行时没有 DOM。这里只用 marked 做纯字符串渲染，并遵守微信的硬约束：
 *
 *   * 微信会剥掉 `<style>` 与外链样式，所有样式必须**内联**在标签上；
 *   * 正文图片 URL 必须来自 `media/uploadimg`，外链会被过滤 —— 所以图片先渲染成
 *     占位符 `{{WXIMG:n}}`，由调用方上传后再替换成真实 URL；
 *   * 原始 HTML 一律丢弃（微信会清 JS，服务端也没有安全的 DOM 清洗器），
 *     文章内容应以 Markdown 表达。
 *
 * 本模块保持纯函数（无 env / 网络），便于单测。
 */
import { Marked, type Tokens } from 'marked';
import { escapeHtml } from './sanitize';

/** draft/add 的硬约束（已核对官方文档）。 */
export const WECHAT_TITLE_MAX = 32;
export const WECHAT_DIGEST_MAX = 120;
export const WECHAT_CONTENT_MAX_CHARS = 20_000;
export const WECHAT_CONTENT_MAX_BYTES = 1024 * 1024;

/**
 * 图片消息（贴图 newspic）的正文上限：微信只允许 1000 字，且只支持纯文本。
 *
 * 这个限制和图文消息的「2 万字符」不是一回事：图片消息的 `content` 在后台
 * 编辑器里就是「描述」，超过 1000 字会被 `draft/add` 直接判成 45166
 * invalid content（不是 40007 之类的参数错误，容易误判成字符/图片问题）。
 */
export const WECHAT_NEWSPIC_CONTENT_MAX_CHARS = 1000;

/** 正文图片占位符前缀；调用方按索引替换成 uploadimg 返回的 URL。 */
export const WX_IMAGE_PLACEHOLDER = '{{WXIMG:';

/** 按 Unicode 码点截断，避免把代理对（emoji）截成半个字符。 */
export function truncateChars(input: string, max: number): string {
  const chars = Array.from(input);
  return chars.length <= max ? input : chars.slice(0, max).join('');
}

/** 微信正文常用配色：正文深灰、链接蓝、代码块浅灰底。 */
const LINK_STYLE = 'color:#576b95;text-decoration:none;word-break:break-all;';
const H_STYLE = 'margin:24px 0 16px;font-weight:700;color:#1a1a1a;line-height:1.4;';
const TEXT_STYLE = 'font-size:16px;line-height:1.75;color:#3f3f3f;';

/** 只保留安全的链接协议；相对链接、锚点、邮件地址仍可用。 */
function safeLinkHref(raw: string): string | null {
  const href = raw.trim();
  if (!href || href.startsWith('//')) return null;
  if (href.startsWith('/') || href.startsWith('#')) return href;
  try {
    const url = new URL(href);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? href : null;
  } catch {
    // 无协议的普通相对地址可保留；其他无法解析的格式不输出为链接。
    return /^[\p{L}\p{N}._~-]/u.test(href) ? href : null;
  }
}

export interface WechatRenderedContent {
  /** 含 `{{WXIMG:n}}` 占位符的 HTML，调用方替换后即为最终正文。 */
  html: string;
  /** 按出现顺序记录的图片地址（与占位符索引一一对应）。 */
  images: string[];
}

/* ------------------------------------------------------------- 小程序卡片 */

/**
 * 文末「小程序卡片」配置。
 *
 * 微信正文里插入小程序只有文字链接（`<a data-miniprogram-appid>`）与官方卡片
 * 组件两种写法；实测 `draft/add` 会拒绝官方 `<mp-common-miniprogram>` 标签
 * （报 45166 invalid content），但接受并保留文字链接的属性。所以这里自绘一个
 * 内联样式的卡片外观，用文字链接承载跳转。
 */
export interface WechatMiniProgramCard {
  /** 目标小程序 AppID。 */
  appId: string;
  /** 小程序页面路径，与 app.json 一致，可带参数。 */
  path: string;
  /** 卡片主标题。 */
  title: string;
  /** 卡片描述（选填）。 */
  desc?: string;
  /** 卡片配图地址；非空时计入正文图片，需经 uploadimg 换成 mmbiz URL。 */
  image?: string;
  /** 按钮文字。 */
  button?: string;
  /** 文字链接的兜底 href（老客户端不支持小程序跳转时用），可为空。 */
  fallbackHref?: string;
}

/** 小程序卡片视觉样式：浅底、圆角、描边，与正文内联样式一致。 */
const CARD_BOX_STYLE =
  'margin:24px 0 8px;padding:16px;border:1px solid #e6e8eb;border-radius:12px;background:#f7f9fb;';
const CARD_TITLE_STYLE = 'margin:0 0 6px;font-size:16px;font-weight:700;color:#1a1a1a;line-height:1.5;';
const CARD_DESC_STYLE = 'margin:0;font-size:13px;color:#8a8a8a;line-height:1.6;';
const CARD_BUTTON_STYLE =
  'display:inline-block;margin-top:14px;padding:9px 20px;background:#07c160;color:#ffffff;' +
  'font-size:14px;font-weight:600;border-radius:22px;text-decoration:none;';
const CARD_IMAGE_STYLE = 'display:block;width:100%;border-radius:8px;margin-bottom:12px;';

/**
 * 渲染文末小程序卡片 HTML。
 *
 * `imageSrc` 为空表示无图卡片；非空时由调用方传入正文图片占位符或已替换的 URL。
 * 链接统一用 `data-miniprogram-appid` / `data-miniprogram-path`，这是实测微信
 * 草稿接口会保留的写法。
 */
export function renderMiniprogramCard(card: WechatMiniProgramCard, imageSrc = ''): string {
  const appId = card.appId.trim();
  const path = card.path.trim();
  if (!appId || !path) return '';

  const href = escapeHtml(card.fallbackHref ?? '');
  const linkAttrs = `href="${href}" data-miniprogram-appid="${escapeHtml(appId)}" data-miniprogram-path="${escapeHtml(path)}"`;
  const title = escapeHtml(card.title ?? '');
  const desc = escapeHtml(card.desc ?? '');
  const button = escapeHtml(card.button ?? '') || title;

  const image = imageSrc
    ? `<a ${linkAttrs} style="text-decoration:none;display:block;"><img src="${imageSrc}" alt="${title}" style="${CARD_IMAGE_STYLE}" /></a>`
    : '';

  const titleBlock = title
    ? `<p style="${CARD_TITLE_STYLE}">${title}</p>`
    : '';
  const descBlock = desc ? `<p style="${CARD_DESC_STYLE}">${desc}</p>` : '';

  // 标题/描述也包在链接里：点击卡片上半部分即可跳转；底部按钮是更明显的入口。
  const body = titleBlock || descBlock ? `<a ${linkAttrs} style="text-decoration:none;display:block;">${titleBlock}${descBlock}</a>` : '';

  return (
    `<section style="${CARD_BOX_STYLE}">` +
    image +
    body +
    `<a ${linkAttrs} style="${CARD_BUTTON_STYLE}">${button}</a>` +
    `</section>`
  );
}

/** 渲染参数：可选的文末小程序卡片。 */
export interface WechatRenderOptions {
  card?: WechatMiniProgramCard;
}

/**
 * 把 Markdown 渲染成微信可用的内联样式 HTML，并收集图片地址。
 *
 * 每次调用创建独立的 marked 实例与图片收集器，避免多个请求之间互相串味。
 * marked 在调用渲染器时才注入 `this.parser`，因此这里用普通函数接收 this。
 */
export function renderWechatContent(markdown: string): WechatRenderedContent {
  const images: string[] = [];
  const instance = new Marked({ gfm: true, breaks: false });

  type This = { parser: { parse: (tokens: Tokens.Generic[], top?: boolean) => string; parseInline: (tokens: Tokens.Generic[]) => string } };

  const renderer = {
    heading(this: This, token: Tokens.Heading): string {
      const text = this.parser.parseInline(token.tokens);
      const sizes: Record<number, string> = { 1: '22px', 2: '20px', 3: '18px', 4: '17px', 5: '16px', 6: '15px' };
      const size = sizes[token.depth] ?? '16px';
      return `<h${token.depth} style="${H_STYLE}font-size:${size};">${text}</h${token.depth}>`;
    },
    paragraph(this: This, token: Tokens.Paragraph): string {
      const text = this.parser.parseInline(token.tokens);
      return `<p style="margin:0 0 16px;${TEXT_STYLE}">${text}</p>`;
    },
    blockquote(this: This, token: Tokens.Blockquote): string {
      const body = this.parser.parse(token.tokens as Tokens.Generic[]);
      return `<blockquote style="margin:0 0 16px;padding:8px 16px;border-left:3px solid #d0d0d0;background:#f7f7f7;color:#666;${TEXT_STYLE}">${body}</blockquote>`;
    },
    list(this: This, token: Tokens.List): string {
      const tag = token.ordered ? 'ol' : 'ul';
      const start = token.ordered && typeof token.start === 'number' && token.start !== 1 ? ` start="${token.start}"` : '';
      const items = token.items
        .map((item) => `<li style="margin:4px 0;${TEXT_STYLE}">${this.parser.parse(item.tokens, !!item.loose)}</li>`)
        .join('');
      return `<${tag}${start} style="margin:0 0 16px;padding-left:24px;">${items}</${tag}>`;
    },
    code({ text, lang }: Tokens.Code): string {
      const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : '';
      return `<pre${langAttr} style="margin:0 0 16px;padding:12px 14px;background:#f6f8fa;border-radius:6px;overflow-x:auto;"><code style="font-family:Consolas,Monaco,monospace;font-size:13px;line-height:1.6;color:#24292e;">${escapeHtml(text)}</code></pre>`;
    },
    codespan({ text }: Tokens.Codespan): string {
      return `<code style="padding:1px 5px;background:#f2f2f2;border-radius:4px;font-family:Consolas,Monaco,monospace;font-size:14px;color:#c7254e;">${escapeHtml(text)}</code>`;
    },
    strong(this: This, token: Tokens.Strong): string {
      return `<strong style="font-weight:700;color:#1a1a1a;">${this.parser.parseInline(token.tokens)}</strong>`;
    },
    em(this: This, token: Tokens.Em): string {
      return `<em style="font-style:italic;">${this.parser.parseInline(token.tokens)}</em>`;
    },
    del(this: This, token: Tokens.Del): string {
      return `<span style="text-decoration:line-through;">${this.parser.parseInline(token.tokens)}</span>`;
    },
    link(this: This, token: Tokens.Link): string {
      const text = this.parser.parseInline(token.tokens);
      const href = safeLinkHref(token.href);
      return href
        ? `<a href="${escapeHtml(href)}" style="${LINK_STYLE}">${text}</a>`
        : text;
    },
    image(token: Tokens.Image): string {
      const index = images.length;
      images.push(token.href);
      const alt = escapeHtml(token.text ?? '');
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
      // src 先放占位符，上传成功后再替换成 mmbiz URL。
      return `<img src="${WX_IMAGE_PLACEHOLDER}${index}}}" alt="${alt}"${title} style="max-width:100%;height:auto;display:block;margin:8px auto;" />`;
    },
    hr(): string {
      return '<hr style="margin:24px 0;border:none;border-top:1px solid #e5e5e5;" />';
    },
    br(): string {
      return '<br />';
    },
    // 原始 HTML 直接丢弃：服务端没有 DOM 清洗器，微信也会清 JS。
    html(): string {
      return '';
    },
    table(this: This, token: Tokens.Table): string {
      const head = token.header
        .map(
          (cell) =>
            `<th style="padding:8px 10px;border:1px solid #e0e0e0;background:#f7f7f7;font-weight:700;text-align:left;">${this.parser.parseInline(cell.tokens)}</th>`,
        )
        .join('');
      const body = token.rows
        .map(
          (row) =>
            `<tr>${row
              .map((cell) => `<td style="padding:8px 10px;border:1px solid #e0e0e0;">${this.parser.parseInline(cell.tokens)}</td>`)
              .join('')}</tr>`,
        )
        .join('');
      return `<table style="width:100%;border-collapse:collapse;margin:0 0 16px;font-size:15px;"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    },
  };

  instance.use({ renderer: renderer as never });
  const tokens = instance.lexer(markdown ?? '');
  const html = instance.parser(tokens);
  return { html, images };
}

/**
 * 判断正文是不是「原样转发」存的 HTML 文档。
 *
 * 只认明显的块级标签开头或编辑器约定的 `wx-article` 容器，避免把以 `<`
 * 开头的普通 Markdown（例如一行引用或尖括号示例）误判成 HTML。
 */
export function looksLikeHtmlDocument(text: string): boolean {
  const value = (text ?? '').trimStart();
  if (!value.startsWith('<')) return false;
  return (
    /^<(?:!doctype|html|body|div|section|article|main|p|h[1-6]|table|ul|ol|blockquote|pre)\b/i.test(
      value,
    ) || /\bid=["']wx-article["']/i.test(text)
  );
}

/** 内联样式里的危险属性：事件处理器、`javascript:` 协议。 */
function stripUnsafeAttributes(html: string): string {
  return html
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:href|src)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)/gi, '');
}

/**
 * 原样转发的正文渲染：保留作者写的内联样式，只做必要清理。
 *
 * 与 `renderWechatContent` 的区别是**不经过 marked**——原样转发的 HTML 本来
 * 就是公众号编辑器可接受的形态，再过一遍 Markdown 只会把标签全部丢掉。
 * 这里仍然清掉 `<script>/<style>`、注释、`on*` 事件与 `javascript:` 协议，
 * 并把 `<img>` 换成统一占位符，交给调用方上传 `media/uploadimg` 后回填。
 */
export function renderWechatHtmlContent(html: string): WechatRenderedContent {
  const images: string[] = [];
  let out = (html ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\s*(script|style|noscript|iframe|object|embed|svg)[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<(?:meta|link|base|title)\b[^>]*\/?>/gi, '')
    .replace(/<\/?(?:html|body|head)\b[^>]*>/gi, '');

  out = stripUnsafeAttributes(out);

  out = out.replace(/<img\b[^>]*>/gi, (tag) => {
    const match = /\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    const src = (match?.[2] ?? match?.[3] ?? '').trim();
    if (!src) return '';
    const index = images.length;
    images.push(src);
    return `<img src="${WX_IMAGE_PLACEHOLDER}${index}}}" style="max-width:100%;height:auto;display:block;margin:8px auto;" />`;
  });

  return { html: out.trim(), images };
}

/** marked 渲染文本时会转义的常见实体；用于把 HTML 还原成纯文本。 */
const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const point = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(point) ? String.fromCodePoint(point) : match;
    }
    if (code.startsWith('#')) {
      const point = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(point) ? String.fromCodePoint(point) : match;
    }
    return HTML_ENTITIES[code.toLowerCase()] ?? match;
  });
}

/**
 * 把渲染后的正文 HTML 还原成纯文本。
 *
 * 图片消息（newspic）的 `content` 只接受纯文本（与少量商品标签），HTML 标签、
 * 内联样式、表格、小程序卡片都会被微信过滤或拒绝。所以这里只保留可见文字：
 * 块级标签换行、列表项加项目符号、`<br>` 换行，其余标签一律剥掉。
 */
export function htmlToPlainText(html: string): string {
  const text = (html ?? '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<hr[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|blockquote|pre|li|tr|table)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/(?:td|th)>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 图片消息的正文：Markdown → 纯文本 + 按出现顺序的图片地址。
 *
 * 与 `buildWechatBody` 不同，这里不插入正文封面、也不追加小程序卡片——
 * 图片消息的图片走 `image_info.image_list`，正文只放文字。
 */
export function renderWechatPlainText(markdown: string): { text: string; images: string[] } {
  const rendered = renderWechatContent(markdown ?? '');
  return { text: htmlToPlainText(rendered.html), images: rendered.images };
}

/**
 * 把正文里的图片占位符替换成真实 URL。
 * `urls` 与 `renderWechatContent().images` 一一对应。
 */
export function substituteWechatImages(html: string, urls: string[]): string {
  let out = html;
  urls.forEach((url, index) => {
    out = out.split(`${WX_IMAGE_PLACEHOLDER}${index}}}`).join(url);
  });
  return out;
}

/** 在微信正文的块级内容边界插入封面；中间位置按 HTML 长度选接近一半的段落边界。 */
export function insertBodyCover(
  html: string,
  coverHtml: string,
  position: 'none' | 'top' | 'middle' | 'bottom',
): string {
  if (!coverHtml || position === 'none') return html;
  if (position === 'top' || !html) return `${coverHtml}${html}`;
  if (position === 'bottom') return `${html}${coverHtml}`;

  const boundaryPattern = /<\/(?:p|h[1-6]|li|blockquote|pre|table|ul|ol)>/gi;
  const boundaries: number[] = [];
  while (boundaryPattern.exec(html) !== null) {
    boundaries.push(boundaryPattern.lastIndex);
  }
  if (boundaries.length === 0) return `${coverHtml}${html}`;

  const midpoint = html.length / 2;
  let insertionPoint = boundaries[0] ?? 0;
  let closestDistance = Math.abs(insertionPoint - midpoint);
  for (const boundary of boundaries.slice(1)) {
    const distance = Math.abs(boundary - midpoint);
    if (distance < closestDistance) {
      insertionPoint = boundary;
      closestDistance = distance;
    }
  }
  return `${html.slice(0, insertionPoint)}${coverHtml}${html.slice(insertionPoint)}`;
}

/** 正文体积测量结果:微信要求 < 2 万字符且 < 1M。 */
export interface WechatContentSize {
  chars: number;
  bytes: number;
  /** 至少要删减多少字符才进限制,未超为 0。 */
  overChars: number;
  /** 至少要删减多少字节才进限制,未超为 0。 */
  overBytes: number;
  ok: boolean;
}

export function measureWechatContent(html: string): WechatContentSize {
  // 按 Unicode 码点计数:一个汉字、一个 emoji 都算 1 个字符。
  const chars = Array.from(html).length;
  const bytes = new TextEncoder().encode(html).byteLength;
  return {
    chars,
    bytes,
    overChars: chars >= WECHAT_CONTENT_MAX_CHARS ? chars - WECHAT_CONTENT_MAX_CHARS + 1 : 0,
    overBytes: bytes >= WECHAT_CONTENT_MAX_BYTES ? bytes - WECHAT_CONTENT_MAX_BYTES + 1 : 0,
    ok: chars < WECHAT_CONTENT_MAX_CHARS && bytes < WECHAT_CONTENT_MAX_BYTES,
  };
}

/**
 * 正文体积校验:微信要求 < 2 万字符且 < 1M。
 *
 * 微信统计的是**渲染后的 HTML 字符串**(含标签与内联样式),不是 Markdown 字数。
 * `markdownChars` 只用来在报错里点明两个口径的差距,避免误以为正文真有两万多字。
 */
export function validateWechatContent(html: string, markdownChars?: number): string | null {
  const size = measureWechatContent(html);
  const origin = markdownChars === undefined ? '' : `(原文 Markdown ${markdownChars} 字符)`;
  if (size.overChars > 0) {
    return `公众号正文 ${size.chars} 字符${origin},超过微信 2 万字符上限,至少需删减 ${size.overChars} 字符后再推送`;
  }
  if (size.overBytes > 0) {
    return `公众号正文 ${Math.round(size.bytes / 1024)}KB${origin},超过微信 1MB 上限,请精简后再推送`;
  }
  return null;
}

/**
 * 图片消息（贴图）的正文校验：纯文本、最多 1000 字。
 *
 * 不要复用 `validateWechatContent()`：那个按渲染后的 HTML 统计 2 万字符，
 * 图片消息的 `content` 是纯文本、上限 1000 字，超了微信只回 45166
 * invalid content，看不出是字数问题。
 */
export function validateNewspicContent(text: string): string | null {
  const chars = Array.from(text).length;
  if (chars <= WECHAT_NEWSPIC_CONTENT_MAX_CHARS) return null;
  const over = chars - WECHAT_NEWSPIC_CONTENT_MAX_CHARS;
  return `图片消息正文 ${chars} 字，超过微信 ${WECHAT_NEWSPIC_CONTENT_MAX_CHARS} 字上限（至少需删减 ${over} 字）。图片消息只支持纯文本，请精简正文后再推送，或改用「图文消息」。`;
}
