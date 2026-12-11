/**
 * HTML → Markdown 转换（供「原样转发」节点使用）。
 *
 * 为什么要转成 Markdown：公众号排版的 HTML 全部靠内联样式，前台渲染时会
 * 被 DOMPurify 剥掉 `style`，只剩一堆没有层级的 `<div>/<section>`；存成
 * Markdown 后，站点用 `.prose-article` 排版，公众号推送也走同一套 Markdown
 * 渲染，样式才和站内其它文章一致。
 *
 * 这里不引入解析器（Workers 里没必要），用一个小型分词器建出节点树再渲染：
 * - 结构：h1–h6 / p / ul / ol / blockquote / pre / table / hr / figure；
 * - 行内：strong / em / del / a / img / code / br；
 * - 公众号里常见的行内样式会被识别：`font-weight:600+` 加粗、
 *   `font-style:italic` 斜体、`display:inline-block` 的分段补空格、
 *   带左边框的块转成引用块（「点评」这种卡片）。
 *
 * 输出只依赖纯字符串，Node 测试与 Worker 运行时都能直接跑。
 */
import { decodeHtmlEntities } from './html-to-text';

type TextNode = { type: 'text'; value: string };
type ElementNode = { type: 'element'; tag: string; attrs: Record<string, string>; children: HtmlNode[] };
type HtmlNode = TextNode | ElementNode;

/** 自闭合/空元素。 */
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** 整块丢弃的元素：要么不可见，要么是表单控件。 */
const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe',
  'object', 'embed', 'head', 'title', 'meta', 'link', 'base', 'form',
  'select', 'option', 'textarea', 'button', 'input',
]);

/** 会独占一行的块级元素。 */
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'dt', 'dd',
  'fieldset', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

/** 段落里的硬换行先用哨兵占位，避免后续清理行尾空格时被吃掉。 */
const BR = '\u0001';
/** 行内块元素（公众号的标签、徽章）在原 HTML 里靠 margin 分隔，转换后补一个空格。 */
const SPACED_STYLE = /(?:display\s*:\s*inline(?:-block)?|margin-right\s*:\s*[1-9])/i;
/** `font-weight:600` 这类内联字重等价于 <strong>。 */
const BOLD_STYLE = /font-weight\s*:\s*(?:bold|bolder|[6-9]\d{2})/i;
const ITALIC_STYLE = /font-style\s*:\s*italic/i;

function parseAttrs(input: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([:@A-Za-z_][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(input)) !== null) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    attrs[name] = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

/** 找到与 `from` 处标签配对的闭合位置（只用于跳过 script/style 这类整块元素）。 */
function findClose(html: string, tag: string, from: number): number {
  const re = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = from;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    if (match[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) return match.index + match[0].length;
    } else if (!match[0].endsWith('/>')) {
      depth += 1;
    }
  }
  return html.length;
}

/**
 * 把 HTML 片段解析成节点树。
 *
 * 只做转换需要的那部分：属性、层级、文本。标签不配对时按最近的同类标签
 * 闭合，遇到孤立的结束标签直接忽略——源页面再脏也不该抛错。
 */
function parseHtml(html: string): HtmlNode[] {
  const root: ElementNode = { type: 'element', tag: '#root', attrs: {}, children: [] };
  const stack: ElementNode[] = [root];
  const parent = (): ElementNode => stack[stack.length - 1]!;
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (i < html.length) parent().children.push({ type: 'text', value: html.slice(i) });
      break;
    }
    if (lt > i) parent().children.push({ type: 'text', value: html.slice(i, lt) });

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }

    // 属性值里可能有 ">"，找结束尖括号时要跳过引号内的内容。
    let j = lt + 1;
    let quote = '';
    for (; j < html.length; j += 1) {
      const ch = html[j]!;
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
    }
    if (j >= html.length) {
      parent().children.push({ type: 'text', value: html.slice(lt) });
      break;
    }

    const raw = html.slice(lt + 1, j);
    i = j + 1;

    if (raw.startsWith('/')) {
      const tag = raw.slice(1).trim().toLowerCase();
      for (let k = stack.length - 1; k > 0; k -= 1) {
        if (stack[k]!.tag === tag) {
          stack.length = k;
          break;
        }
      }
      continue;
    }

    const selfClosing = raw.endsWith('/');
    const inner = selfClosing ? raw.slice(0, -1) : raw;
    const name = /^([A-Za-z][\w:-]*)/.exec(inner)?.[1];
    if (!name) continue;
    const tag = name.toLowerCase();

    if (SKIP_TAGS.has(tag)) {
      // script/style 里的内容可能包含 "<"，整块跳过；其它表单控件只是丢掉标签。
      if (
        !VOID_TAGS.has(tag) &&
        !selfClosing &&
        ['script', 'style', 'noscript', 'template', 'svg', 'iframe'].includes(tag)
      ) {
        i = findClose(html, tag, i);
      }
      continue;
    }

    const node: ElementNode = {
      type: 'element',
      tag,
      attrs: parseAttrs(inner.slice(name.length)),
      children: [],
    };
    parent().children.push(node);
    if (!VOID_TAGS.has(tag) && !selfClosing) stack.push(node);
  }

  return root.children;
}

/* ------------------------------------------------------------- 行内渲染 */

function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/([*_`[\]<>])/g, '\\$1');
}

function normalizeInlineWhitespace(value: string): string {
  return value.replace(/[\t\r\n\f\v ]+/g, ' ');
}

/** 取节点树里所有可见文字（给 alt、代码块用）。 */
function textContent(nodes: HtmlNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') out += node.value;
    else if (node.tag === 'br') out += '\n';
    else out += textContent(node.children);
  }
  return decodeHtmlEntities(out);
}

function longestBacktickRun(value: string): number {
  return Math.max(0, ...(value.match(/`+/g) ?? []).map((run) => run.length));
}

function inlineCode(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const fence = '`'.repeat(longestBacktickRun(text) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function wrapEmphasis(marker: string, inner: string): string {
  const core = inner.trim();
  if (!core) return inner;
  // <strong><span style="font-weight:600">…</span></strong> 这类重复标记只保留一层。
  const unwrapped =
    core.startsWith(marker) && core.endsWith(marker) && core.length > marker.length * 2
      ? core.slice(marker.length, -marker.length).trim()
      : core;
  if (!unwrapped) return inner;
  const lead = inner.slice(0, inner.indexOf(inner.trim()));
  const tail = inner.slice(inner.trimEnd().length);
  return `${lead}${marker}${unwrapped}${marker}${tail}`;
}

function linkDestination(url: string): string {
  const value = url.trim();
  if (!value) return '';
  if (/[\s()]/.test(value)) return `<${value.replace(/</g, '%3C').replace(/>/g, '%3E')}>`;
  return value;
}

function safeHref(href: string): string {
  const value = href.trim();
  if (!value) return '';
  if (/^(?:https?:|mailto:|tel:)/i.test(value)) return value;
  if (value.startsWith('#')) return value;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  return '';
}

interface InlineContext {
  /** 标题里的字号、字重本来就由标题层级表达，不再重复加粗/斜体。 */
  heading?: boolean;
}

function renderInline(nodes: HtmlNode[], ctx: InlineContext = {}): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') {
      out += escapeText(normalizeInlineWhitespace(decodeHtmlEntities(node.value)));
      continue;
    }

    const tag = node.tag;
    const style = (node.attrs.style ?? '').toLowerCase();
    const inner = () => renderInline(node.children, ctx);

    switch (tag) {
      case 'br':
        out += BR;
        break;

      case 'img': {
        const src = (node.attrs.src ?? '').trim();
        if (!src) break;
        const alt = normalizeInlineWhitespace(node.attrs.alt ?? '').trim().replace(/[[\]]/g, '');
        out += `![${alt}](${linkDestination(src)})`;
        break;
      }

      case 'a': {
        const href = safeHref(node.attrs.href ?? '');
        const text = inner();
        if (!href) {
          out += text;
          break;
        }
        const title = node.attrs.title ? ` "${node.attrs.title.replace(/"/g, '\\"')}"` : '';
        out += `[${text}](${linkDestination(href)}${title})`;
        break;
      }

      case 'code': {
        out += inlineCode(textContent(node.children));
        break;
      }

      case 'strong':
      case 'b':
        out += ctx.heading ? inner() : wrapEmphasis('**', inner());
        break;

      case 'em':
      case 'i':
        out += ctx.heading ? inner() : wrapEmphasis('*', inner());
        break;

      case 'del':
      case 's':
      case 'strike':
        out += ctx.heading ? inner() : wrapEmphasis('~~', inner());
        break;

      default: {
        let text = inner();
        if (!ctx.heading && BOLD_STYLE.test(style)) text = wrapEmphasis('**', text);
        if (!ctx.heading && ITALIC_STYLE.test(style)) text = wrapEmphasis('*', text);
        out += text;
        // 公众号的徽章/标签是 inline-block，源码里没有空白，转换后要补一个空格；
        // 逐字拆开做字距的标题（每个 span 一个字）不补，否则会变成「写 在 最 后」。
        const visible = text.replace(/[*_~`]/g, '').trim();
        if (SPACED_STYLE.test(style) && text && !/\s$/.test(text) && Array.from(visible).length > 1) {
          out += ' ';
        }
        break;
      }
    }
  }
  // 相邻徽章各自补的空格可能叠在一起，行内统一压成一个。
  return out.replace(/ {2,}/g, ' ');
}

/* ------------------------------------------------------------- 块级渲染 */

function hasBlockChild(nodes: HtmlNode[]): boolean {
  return nodes.some((node) => node.type === 'element' && BLOCK_TAGS.has(node.tag));
}

function isQuoteStyle(style: string): boolean {
  return /border-left\s*:\s*[1-9]/.test(style);
}

/** `letter-spacing` 只是视觉字距，源页面为它补的空格要收掉（「写 在 最 后」→「写在最后」）。 */
function compactLetterSpacedText(text: string): string {
  return text.replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1');
}

function renderHeading(node: ElementNode): string {
  const depth = Number(node.tag.slice(1)) || 2;
  const text = renderInline(node.children, { heading: true })
    .split(BR)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? `${'#'.repeat(Math.min(6, Math.max(1, depth)))} ${text}` : '';
}

function renderPre(node: ElementNode): string {
  const codeEl = node.children.find(
    (child): child is ElementNode => child.type === 'element' && child.tag === 'code',
  );
  const source = textContent((codeEl ?? node).children).replace(/^\n+/, '').replace(/\s+$/, '');
  if (!source.trim()) return '';
  const className = codeEl?.attrs.class ?? node.attrs.class ?? '';
  const language = /(?:language|lang)-([\w+#.-]+)/i.exec(className)?.[1] ?? '';
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(source) + 1));
  return `${fence}${language}\n${source}\n${fence}`;
}

function renderBlockquote(node: ElementNode): string {
  const inner = renderBlocks(node.children);
  if (!inner) return '';
  return inner
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

function renderList(node: ElementNode): string {
  const ordered = node.tag === 'ol';
  let index = Number.parseInt(node.attrs.start ?? '1', 10);
  if (!Number.isFinite(index) || index < 1) index = 1;

  const lines: string[] = [];
  for (const child of node.children) {
    if (child.type !== 'element' || child.tag !== 'li') continue;

    const inlineNodes: HtmlNode[] = [];
    const nested: string[] = [];
    for (const item of child.children) {
      if (item.type === 'element' && (item.tag === 'ul' || item.tag === 'ol')) {
        nested.push(renderList(item));
      } else {
        inlineNodes.push(item);
      }
    }

    const text = (hasBlockChild(inlineNodes) ? renderBlocks(inlineNodes) : renderInline(inlineNodes))
      .split(BR)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const marker = ordered ? `${index}. ` : '- ';
    index += 1;
    lines.push(`${marker}${text}`);
    for (const block of nested) {
      if (!block) continue;
      lines.push(
        block
          .split('\n')
          .map((line) => (line ? `  ${line}` : ''))
          .join('\n'),
      );
    }
  }
  return lines.join('\n');
}

interface TableRow {
  cells: string[];
  header: boolean;
}

function collectTableRows(node: ElementNode): TableRow[] {
  const rows: TableRow[] = [];
  const walk = (nodes: HtmlNode[], inHead: boolean) => {
    for (const child of nodes) {
      if (child.type !== 'element') continue;
      if (child.tag === 'tr') {
        const cells = child.children
          .filter(
            (cell): cell is ElementNode =>
              cell.type === 'element' && (cell.tag === 'th' || cell.tag === 'td'),
          )
          .map((cell) =>
            renderInline(cell.children)
              .split(BR)
              .join(' ')
              .replace(/\s+/g, ' ')
              .replace(/\|/g, '\\|')
              .trim(),
          );
        rows.push({
          cells,
          header: inHead || child.children.some((cell) => cell.type === 'element' && cell.tag === 'th'),
        });
        continue;
      }
      walk(child.children, inHead || child.tag === 'thead');
    }
  };
  walk(node.children, false);
  return rows.filter((row) => row.cells.some((cell) => cell !== ''));
}

function renderTable(node: ElementNode): string {
  const rows = collectTableRows(node);
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((row) => row.cells.length));
  const pad = (cells: string[]) => {
    const filled = [...cells];
    while (filled.length < width) filled.push('');
    return filled;
  };
  const line = (cells: string[]) => `| ${pad(cells).join(' | ')} |`;

  // GFM 表格必须有表头：原文没有 thead 时把第一行当表头。
  const header = rows[0]!;
  const body = rows.slice(1);
  const out = [line(header.cells), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`];
  for (const row of body) out.push(line(row.cells));
  return out.join('\n');
}

function renderBlock(node: ElementNode): string {
  const tag = node.tag;
  const style = (node.attrs.style ?? '').toLowerCase();

  if (tag === 'hr') return '---';
  if (/^h[1-6]$/.test(tag)) return renderHeading(node);
  if (tag === 'pre') return renderPre(node);
  if (tag === 'blockquote') return renderBlockquote(node);
  if (tag === 'ul' || tag === 'ol') return renderList(node);
  if (tag === 'table') return renderTable(node);

  // 公众号的「点评」卡片只是带左边框的 div，转成引用块才像一张卡片。
  if ((tag === 'div' || tag === 'section') && isQuoteStyle(style)) return renderBlockquote(node);

  if (tag === 'p' || tag === 'li' || tag === 'figcaption') {
    if (hasBlockChild(node.children)) return renderBlocks(node.children);
    let text = renderInline(node.children).trim();
    // 「本期速览」「开源项目」这类小标签的加粗写在 p 的 style 上。
    if (text && BOLD_STYLE.test(style)) text = wrapEmphasis('**', text);
    if (text && ITALIC_STYLE.test(style)) text = wrapEmphasis('*', text);
    if (text && /letter-spacing/i.test(style)) text = compactLetterSpacedText(text);
    return text;
  }

  if (tag === 'figure' || tag === 'details' || tag === 'summary') {
    return renderBlocks(node.children);
  }

  if (hasBlockChild(node.children)) return renderBlocks(node.children);
  let text = renderInline(node.children).trim();
  if (text && /letter-spacing/i.test(style)) text = compactLetterSpacedText(text);
  return text;
}

/**
 * 渲染一组节点：连续的块级元素各占一段，零散的行内节点合并成一段。
 */
function renderBlocks(nodes: HtmlNode[]): string {
  const blocks: string[] = [];
  let buffer: HtmlNode[] = [];

  const flush = () => {
    if (buffer.length === 0) return;
    const text = renderInline(buffer).trim();
    if (text) blocks.push(text);
    buffer = [];
  };

  for (const node of nodes) {
    if (node.type === 'element' && BLOCK_TAGS.has(node.tag)) {
      flush();
      const block = renderBlock(node).trim();
      if (block) blocks.push(block);
    } else {
      buffer.push(node);
    }
  }
  flush();
  return blocks.join('\n\n');
}

/** 收尾清理：压缩连续空行，最后再把哨兵还原成 Markdown 硬换行。 */
function normalizeOutput(markdown: string): string {
  return markdown
    .replace(/\n{3,}/g, '\n\n')
    // 相邻的同款加粗合并成一段：`**01** **安全**` → `**01 安全**`，避免标记碎片。
    .replace(/\*\*([^*\n]+)\*\* \*\*([^*\n]+)\*\*/g, '**$1 $2**')
    .replace(/^\s+|\s+$/g, '')
    .split(BR)
    .join('  \n')
    .trim();
}

/** 把一段 HTML 转成 Markdown。空输入返回空串，绝不抛错。 */
export function htmlToMarkdown(html: string): string {
  if (!html || !html.trim()) return '';
  return normalizeOutput(renderBlocks(parseHtml(html)));
}
