/** Pure text helpers: slug generation, excerpt/meta derivation, word counting. */

/** Escape a string for safe interpolation into HTML. Used for server-rendered meta. */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f]/g;

/** 字符统计明细（注意与 `countWords` 的词数口径不同：这里按字符算）。 */
export interface CharStats {
  /** Markdown 源码的 Unicode 码点数（含标点、空白与 Markdown 标记）。 */
  chars: number;
  /** 去掉所有空白后的码点数。 */
  charsNoSpace: number;
  /** 去掉 Markdown 标记后的正文码点数。 */
  plainChars: number;
  /** 正文去掉所有空白后的码点数，最接近「有多少字」。 */
  plainCharsNoSpace: number;
  /** 非空行数，用于粗估段落数。 */
  lines: number;
}

/** 按 Unicode 码点计数：一个汉字、一个 emoji 都算 1，不会被 UTF-16 拆成 2。 */
const codePointLength = (text: string): number => Array.from(text).length;

export function charStats(markdown: string): CharStats {
  const plain = stripMarkdown(markdown);
  return {
    chars: codePointLength(markdown),
    charsNoSpace: codePointLength(markdown.replace(/\s+/g, '')),
    plainChars: codePointLength(plain),
    plainCharsNoSpace: codePointLength(plain.replace(/\s+/g, '')),
    lines: markdown.split(/\r?\n/).filter((line) => line.trim().length > 0).length,
  };
}

/**
 * Count "words": each CJK char counts as one, latin runs count as one each.
 *
 * 围栏代码块、行内代码与表格里的文字同样算正文：质量标准（定时发文的「质检」下限）
 * 与文章字数都走这个口径。早先这里复用 `stripMarkdown`，会把代码块整段丢掉，
 * 于是「图片提示词」这类正文主体就是一个代码块的任务会被判成「只有 21 字」。
 */
export function countWords(markdown: string): number {
  const plain = flattenMarkdown(markdown, true);
  const cjk = plain.match(CJK)?.length ?? 0;
  const latin = plain.replace(CJK, ' ').match(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g)?.length ?? 0;
  return cjk + latin;
}

/** Strip Markdown syntax down to plain text (for excerpts, meta descriptions). */
export function stripMarkdown(markdown: string): string {
  return flattenMarkdown(markdown, false);
}

/**
 * 抹掉 Markdown 标记，得到可直接计数的纯文本。
 *
 * `keepBlocks` 为真时保留代码块与表格内容（字数统计），为假时整段丢弃
 * （摘要、meta 描述只需要自然语言，混进代码或表格会很难看）。
 */
/** 粗略判断正文是不是旧版「原样转发」存的 HTML，避免把标签当正文统计。 */
function looksLikeHtmlBody(text: string): boolean {
  const value = text.trimStart();
  if (!value.startsWith('<')) return false;
  return (
    /^<(?:!doctype|html|body|div|section|article|main|p|h[1-6]|table|ul|ol|blockquote|pre)\b/i.test(
      value,
    ) || /\bid=["']wx-article["']/i.test(text)
  );
}

const HTML_ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

/** HTML → 纯文本：丢脚本/样式/注释与标签，保留可见文字。 */
function htmlToPlainText(html: string): string {
  return html
    .replace(/<\s*(script|style|noscript)[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39|apos);/gi, (entity) => HTML_ENTITIES[entity.toLowerCase()] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}

function flattenMarkdown(markdown: string, keepBlocks: boolean): string {
  // 旧版「原样转发」的文章存的是 HTML：先把标签剥掉，否则字数/摘要会把 style、
  // base64（已转存，不会出现）和标签全算进去。Markdown 规则不再套用。
  if (looksLikeHtmlBody(markdown)) return htmlToPlainText(markdown);

  let text: string;
  if (keepBlocks) {
    // 去掉围栏行本身，保留围栏里的内容。
    text = markdown.replace(/^[ \t]*(?:```|~~~)[^\n]*$/gm, ' ');
  } else {
    text = markdown
      .replace(/```[\s\S]*?```/g, ' ') // fenced code
      .replace(/~~~[\s\S]*?~~~/g, ' ')
      .replace(/`[^`]*`/g, ' '); // inline code
  }

  text = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links -> text
    .replace(/^\s{0,3}#{1,6}\s+/gm, '') // headings
    .replace(/^\s{0,3}>+\s?/gm, '') // blockquotes
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1') // emphasis
    .replace(/^\s*[-*+]\s+/gm, '') // list markers
    .replace(/^\s*\d+\.\s+/gm, '');

  if (!keepBlocks) text = text.replace(/^\s*\|.*\|\s*$/gm, ' '); // tables

  return text.replace(/\s+/g, ' ').trim();
}

/** Take the first N characters of a plain-text string, on a word/sentence boundary. */
export function truncate(input: string, max = 160): string {
  const text = input.trim();
  if (text.length <= max) return text;
  const slice = text.slice(0, max);
  const cut = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('，'), slice.lastIndexOf('。'));
  return `${(cut > max * 0.5 ? slice.slice(0, cut) : slice).trim()}…`;
}

/** Build an excerpt from the body when the author left it blank. */
export function deriveExcerpt(markdown: string, max = 160): string {
  return truncate(stripMarkdown(markdown), max);
}

/**
 * URL slug. Unicode-aware: keeps CJK letters/numbers, lowercases latin,
 * collapses whitespace to single dashes, strips everything else.
 */
export function slugify(input: string): string {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `item-${Date.now().toString(36)}`;
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

/** Keywords that, combined with link drops, strongly indicate spam. */
const SPAM_KEYWORDS = /(viagra|cialis|casino|porn|xxx|代开发票|加微信|免费(?:领取|下载|观看|咨询|加群))/i;

/**
 * Small abuse heuristic — not a classifier. It only short-circuits obvious
 * cases so a normal comment with one or two links still reaches moderation.
 */
export function looksLikeSpam(content: string): boolean {
  const links = content.match(/https?:\/\//gi)?.length ?? 0;
  if (links >= 4) return true;
  if (links >= 2 && SPAM_KEYWORDS.test(content)) return true;
  return false;
}
