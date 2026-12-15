import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import markdown from 'highlight.js/lib/languages/markdown';
import nginx from 'highlight.js/lib/languages/nginx';
import php from 'highlight.js/lib/languages/php';
import plaintext from 'highlight.js/lib/languages/plaintext';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import scss from 'highlight.js/lib/languages/scss';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { marked, type Tokens } from 'marked';
import { looksLikeHtmlBody } from '@shared/content';
import { sanitizeInlineStyle, makeBackgroundTranslucent, isBlockLevelTag } from './html-content';

/**
 * The ONE place where Markdown becomes HTML. Rendered output is always passed
 * through DOMPurify before it reaches `dangerouslySetInnerHTML`.
 *
 * Runs client-side only: Workers have no DOM, so the server never renders
 * article bodies (it only injects meta tags into the HTML shell — see
 * functions/lib/seo.ts).
 */

marked.setOptions({ gfm: true, breaks: false });

// `highlight.js/lib/common` ships ~40 grammars (plus their aliases) in the
// main bundle. Register only what a technical blog actually uses; every other
// language renders as plain text instead of adding ~100 kB of grammar nobody
// downloads.
const LANGUAGES = {
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  dockerfile,
  go,
  ini,
  java,
  javascript,
  json,
  kotlin,
  markdown,
  nginx,
  php,
  plaintext,
  powershell,
  python,
  ruby,
  rust,
  scss,
  shell,
  sql,
  swift,
  typescript,
  xml,
  yaml,
};
for (const [name, grammar] of Object.entries(LANGUAGES)) {
  hljs.registerLanguage(name, grammar);
}

const ALLOWED_TAGS = [
  'a', 'p', 'br', 'hr', 'strong', 'em', 'del', 'code', 'pre', 'span',
  'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'img', 'figure', 'figcaption', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'div', 'sup', 'sub', 'kbd', 'mark', 'input',
];

const ALLOWED_ATTR = [
  'href', 'title', 'alt', 'src', 'class', 'id', 'target', 'rel', 'colspan', 'rowspan',
  'loading', 'type', 'checked', 'disabled',
];

// GFM task lists render `<input type="checkbox" disabled>`; drop every other input.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.nodeName === 'INPUT' && node.getAttribute('type') !== 'checkbox') {
    node.parentNode?.removeChild(node);
  }
});

function slugifyHeading(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'section'
  );
}

const renderer = {
  heading(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, token: Tokens.Heading): string {
    const text = this.parser.parseInline(token.tokens);
    const id = slugifyHeading(token.text);
    return `<h${token.depth} id="${id}">${text}</h${token.depth}>\n`;
  },
  link(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, token: Tokens.Link): string {
    const text = this.parser.parseInline(token.tokens);
    const external = /^https?:\/\//i.test(token.href);
    const attrs = external ? ' target="_blank" rel="noopener noreferrer nofollow"' : '';
    const title = token.title ? ` title="${token.title}"` : '';
    return `<a href="${token.href}"${title}${attrs}>${text}</a>`;
  },
  image(token: Tokens.Image): string {
    const title = token.title ? ` title="${token.title}"` : '';
    return `<img src="${token.href}" alt="${token.text}"${title} loading="lazy" decoding="async" />`;
  },
};

marked.use({ renderer: renderer as never });

/** Render Markdown to sanitised HTML (safe for innerHTML). */
export function renderMarkdown(md: string): string {
  const raw = marked.parse(md ?? '', { async: false }) as string;
  return DOMPurify.sanitize(raw, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ADD_ATTR: ['target', 'rel', 'loading', 'type', 'checked', 'disabled'],
    FORBID_TAGS: ['script', 'style', 'iframe', 'form'],
    FORBID_ATTR: ['style', 'onerror', 'onload'],
  });
}

/**
 * Wrapper markup for a code block plus its "copy" button. Built here (rather
 * than at the call site) so every Markdown surface gets it for free.
 */
const COPY_BUTTON_CLASS = 'code-copy';
export const COPY_BUTTON_SELECTOR = '[data-copy]';

/** Render + syntax-highlight, returning final safe HTML. Call from a `useMemo`. */
export function renderMarkdownHighlighted(md: string): string {
  const html = renderMarkdown(md);
  const container = document.createElement('div');
  container.innerHTML = html;
  container.querySelectorAll<HTMLElement>('pre code').forEach((block) => {
    try {
      hljs.highlightElement(block);
    } catch {
      /* unknown language — leave as-is */
    }
  });

  // Wrap each block with a copy button. Runs after sanitising, so the markup is
  // entirely ours and never round-trips through DOMPurify.
  container.querySelectorAll<HTMLElement>('pre').forEach((pre) => {
    if (pre.parentElement?.classList.contains('code-block')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'code-block';
    pre.replaceWith(wrapper);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = COPY_BUTTON_CLASS;
    button.setAttribute('data-copy', '');
    button.setAttribute('aria-label', '复制代码');
    button.textContent = '复制';
    wrapper.append(button, pre);
  });

  // 表格在窄屏放不下时只在自身范围内横向滚动（手机上尤其常见），
  // 不包这一层会把整个页面撑出横向滚动条。
  container.querySelectorAll<HTMLElement>('table').forEach((table) => {
    if (table.parentElement?.classList.contains('table-scroll')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'table-scroll';
    table.replaceWith(wrapper);
    wrapper.append(table);
  });

  return container.innerHTML;
}

/**
 * HTML 正文的标签白名单：在 Markdown 的基础上补公众号排版常用的容器与排版标签。
 *
 * `style` 单独放行，属性值再由 `sanitizeInlineStyle()` 逐条过滤；不带 `style` 的话
 * 「原样转发」的文章会失去字号层级、卡片背景与色块，退化成没有层级的 div。
 */
const HTML_ALLOWED_TAGS = Array.from(
  new Set([
    ...ALLOWED_TAGS,
    'section', 'article', 'header', 'footer', 'aside', 'nav', 'main',
    'dl', 'dt', 'dd', 'font', 'center', 'small', 'big', 'time', 'abbr',
  ]),
);

const HTML_ALLOWED_ATTR = Array.from(
  new Set([
    ...ALLOWED_ATTR,
    'style', 'width', 'height', 'align', 'valign', 'bgcolor', 'border',
    'cellpadding', 'cellspacing', 'color', 'face', 'size',
  ]),
);

/** 给没有 id 的标题补锚点——来源页面的 h2 通常没有 id，目录会因此为空。 */
function ensureHeadingIds(container: HTMLElement): void {
  const used = new Set<string>();
  container.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6').forEach((heading) => {
    const existing = heading.id.trim();
    if (existing && !used.has(existing)) {
      used.add(existing);
      return;
    }
    const base = slugifyHeading(heading.textContent ?? '');
    let id = base;
    let suffix = 2;
    while (used.has(id)) {
      id = `${base}-${suffix}`;
      suffix += 1;
    }
    heading.id = id;
    used.add(id);
  });
}

/**
 * 渲染「原样转发」的 HTML 正文：保留来源页面的内联样式，只做安全清理。
 *
 * 与 Markdown 链路的区别是**不过 marked**——正文本来就是 HTML，再过一遍 Markdown
 * 只会把标签全部丢掉。清理范围：
 *
 *   * DOMPurify 去掉 script/style/iframe/form 等可执行内容；
 *   * `sanitizeInlineStyle()` 逐条过滤内联样式（丢掉定位、脚本与非法 `url()`）；
 *   * 标题补 id，目录与锚点才可用；
 *   * 表格包一层 `.table-scroll`、图片懒加载、外链新窗口打开，与 Markdown 保持一致。
 */
export function renderHtmlContent(html: string): string {
  const clean = DOMPurify.sanitize(html ?? '', {
    ALLOWED_TAGS: HTML_ALLOWED_TAGS,
    ALLOWED_ATTR: HTML_ALLOWED_ATTR,
    FORBID_TAGS: [
      'script', 'style', 'iframe', 'object', 'embed', 'form',
      'link', 'meta', 'base', 'svg', 'math', 'template', 'noscript',
    ],
    FORBID_ATTR: ['onerror', 'onload'],
  });

  const container = document.createElement('div');
  container.innerHTML = clean;

  container.querySelectorAll<HTMLElement>('[style]').forEach((el) => {
    let style = sanitizeInlineStyle(el.getAttribute('style') ?? '');
    // 块级色块的不透明背景压成半透明，与 Markdown 引用块 / 代码块保持同一通透度。
    if (style && isBlockLevelTag(el.tagName)) style = makeBackgroundTranslucent(style);
    if (style) el.setAttribute('style', style);
    else el.removeAttribute('style');
  });

  ensureHeadingIds(container);

  container.querySelectorAll<HTMLElement>('table').forEach((table) => {
    if (table.parentElement?.classList.contains('table-scroll')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'table-scroll';
    table.replaceWith(wrapper);
    wrapper.append(table);
  });

  container.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
    if (!img.hasAttribute('loading')) img.setAttribute('loading', 'lazy');
    if (!img.hasAttribute('decoding')) img.setAttribute('decoding', 'async');
  });

  container.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((link) => {
    if (!/^https?:\/\//i.test(link.getAttribute('href') ?? '')) return;
    link.target = '_blank';
    link.rel = 'noopener noreferrer nofollow';
  });

  return container.innerHTML;
}

/**
 * 渲染一篇文章的正文：内容是 HTML 就按 HTML 渲染，是 Markdown 就按 Markdown 渲染。
 *
 * 判定口径与公众号推送、字数/摘要统计共用 `@shared/content` 的 `looksLikeHtmlBody()`。
 */
export function renderContent(content: string): string {
  return looksLikeHtmlBody(content) ? renderHtmlContent(content) : renderMarkdownHighlighted(content);
}

export interface TocEntry {
  id: string;
  text: string;
  depth: number;
}

/** Extract a table of contents from rendered HTML. */
export function extractToc(html: string): TocEntry[] {
  const container = document.createElement('div');
  container.innerHTML = html;
  return Array.from(container.querySelectorAll<HTMLElement>('h2[id], h3[id]')).map((el) => ({
    id: el.id,
    text: el.textContent ?? '',
    depth: el.tagName === 'H2' ? 2 : 3,
  }));
}

/** Plain-text excerpt derived from Markdown (fallback when no excerpt set). */
export function markdownToPlainText(md: string, max = 160): string {
  const text = (md ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
