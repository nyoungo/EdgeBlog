/**
 * 正文分段接力时的完整性判定与续写文本清理。
 *
 * 上游模型经常在正文中途返回 `finish_reason: "stop"`（甚至附带
 * `<!-- 后续接续：... -->` 这类写作计划注释），只信 finish_reason 会把半篇文章
 * 当成写完。这里用一组纯函数从「实际文本」判断是否收尾，并清理续写痕迹、
 * 去掉段间重复内容；不依赖 Env，服务端与测试共用。
 */
import { countWords } from './sanitize';

export type IncompleteReason =
  | 'empty'
  | 'finish_length'
  | 'continuation_marker'
  | 'unclosed_code_fence'
  | 'truncated_ending'
  | 'below_requested_length';

export interface CompletionAssessment {
  complete: boolean;
  reason?: IncompleteReason;
}

export interface WordRequirement {
  /** 写作要求里期望的目标字数。 */
  target: number;
  /** 可接受的最低字数（按「不少于」等措辞取不同比例）。 */
  min: number;
}

/** 看起来像「写作计划 / 待续」的 HTML 注释。 */
const CONTINUATION_COMMENT_RE =
  /(待续|未完|后续|接续|续写|继续写|接下页|下接|to be continued|continued|continue)/i;
const TRAILING_COMMENT_RE = /\s*<!--([\s\S]*?)-->\s*$/;

/** 整行都是续写提示（可能带括号与冒号说明）。 */
const TRAILING_MARKER_LINE_RE =
  /^[ \t]*(?:[（(【[]\s*)?(?:未完待续|待续|后续接续|后续内容|续写|继续写|接下页|下接|to be continued|continued)(?:[：:][^\n]*)?(?:\s*[）)】\]])?[ \t]*$/i;

/** 句末括号里的续写提示，例如「……（未完待续）」。 */
const TRAILING_PAREN_MARKER_RE =
  /\s*[（(【[]\s*(?:(?:未完)?待续|后续接续|下接)(?:[：:][^）)】\]]*)?\s*[）)】\]]\s*$/;

/** 句末自然跟出的无括号提示，只有前面是标点/换行时才当提示删掉。 */
const TRAILING_BARE_MARKER_RE =
  /((?:[。！？.!?…]\s*|\r?\n\s*))(?:未完待续|待续|后续接续[：:][^\n]*)\s*$/;

/** 续写段开头常见的过渡语（不是正文）。 */
const PREAMBLE_LINE_RE =
  /^(?:(?:好的|收到)[，,。.!！]?\s*)?(?:以下是|下面是|接下来是)?\s*(?:续写|继续写|接着写|继续正文|续写正文|接下来的正文|后续内容|续写内容)(?:内容)?\s*[：:。.!！]?\s*$/;
const SHORT_CONTINUATION_LINE_RE = /^[（(【[]\s*(?:续|续写|未完待续|待续)\s*[）)】\]]$/;

function isPreambleLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return PREAMBLE_LINE_RE.test(trimmed) || SHORT_CONTINUATION_LINE_RE.test(trimmed);
}

function isTrailingMarkerLine(line: string): boolean {
  return TRAILING_MARKER_LINE_RE.test(line);
}

/**
 * 清理一段模型输出里的续写痕迹，并标记是否出现过续写提示。
 *
 * 只处理开头/结尾的提示，不改正文中间的内容；没有痕迹时原样返回，避免破坏
 * 正常段落换行。
 */
export function cleanArticleSegment(segment: string): { text: string; hadMarker: boolean } {
  let text = segment;
  let hadMarker = false;

  // 开头的「（续）」「以下是续写：」等过渡行，最多剥两行。
  let removedPreamble = false;
  for (let i = 0; i < 2; i++) {
    const leading = /^[ \t]*(?:\r?\n[ \t]*)*/.exec(text)?.[0] ?? '';
    const rest = text.slice(leading.length);
    if (!rest) break;
    const newline = rest.indexOf('\n');
    const firstLine = newline === -1 ? rest : rest.slice(0, newline);
    if (!isPreambleLine(firstLine)) break;
    removedPreamble = true;
    text = leading + (newline === -1 ? '' : rest.slice(newline + 1));
  }
  if (removedPreamble) text = text.replace(/^(?:[ \t]*\r?\n)+/, '');

  // 末尾的续写 HTML 注释（可能连续多条）。
  for (;;) {
    const match = TRAILING_COMMENT_RE.exec(text);
    if (!match) break;
    if (!CONTINUATION_COMMENT_RE.test(match[1] ?? '')) break;
    hadMarker = true;
    text = text.slice(0, match.index);
  }

  // 末尾括号/裸写的「未完待续」。
  for (;;) {
    const match = TRAILING_PAREN_MARKER_RE.exec(text);
    if (!match) break;
    hadMarker = true;
    text = text.slice(0, match.index);
  }
  const bare = TRAILING_BARE_MARKER_RE.exec(text);
  if (bare) {
    hadMarker = true;
    text = text.slice(0, bare.index) + (bare[1] ?? '').replace(/\s+$/, '');
  }

  // 末尾整行提示（例如单独一行的「后续接续：胡同与市井的秋天」）。
  for (;;) {
    const lines = text.split('\n');
    let last = lines.length - 1;
    while (last >= 0 && !(lines[last] ?? '').trim()) last -= 1;
    if (last < 0) break;
    if (!isTrailingMarkerLine((lines[last] ?? '').trim())) break;
    hadMarker = true;
    lines.splice(last);
    text = lines.join('\n');
  }

  return { text, hadMarker };
}

/**
 * 合并续写段：清理提示并去掉与已写内容末尾重叠的部分。
 *
 * 模型续写时经常把上一段最后一句再抄一遍；只去掉真正重叠的尾部，不做模糊
 * 匹配，避免误删正常续写。
 */
export function mergeArticleSegment(
  partial: string,
  rawSegment: string,
): { piece: string; full: string; hadMarker: boolean } {
  const cleaned = cleanArticleSegment(rawSegment);
  let piece = cleaned.text;
  if (partial && piece) {
    // 模型经常先换行再重复上一段末尾；比较重叠时忽略开头的空白，
    // 但不能在没命中重叠时删掉它（正文分段依赖原始换行）。
    const lead = /^\s*/.exec(piece)?.[0].length ?? 0;
    const head = piece.slice(lead);
    const maxOverlap = Math.min(600, partial.length, head.length);
    for (let len = maxOverlap; len >= 8; len -= 1) {
      if (partial.endsWith(head.slice(0, len))) {
        piece = head.slice(len);
        break;
      }
    }
  }
  return { piece, full: partial + piece, hadMarker: cleaned.hadMarker };
}

function hasUnclosedCodeFence(text: string): boolean {
  const fences = text.match(/^[ \t]*```/gm);
  return (fences?.length ?? 0) % 2 === 1;
}

/**
 * 文本结尾是否明显没写完：
 *   * 最后一个非空行只有标题 / 列表符；
 *   * 结尾是逗号、顿号、分号、冒号；
 *   * 结尾停在汉字/字母/数字上，没有句末标点；
 *   * 结尾是「……」之外没有任何收尾。
 */
export function looksTruncatedEnding(text: string): boolean {
  const trimmed = text.replace(/\s+$/, '');
  if (!trimmed) return true;
  const lines = trimmed.split(/\r?\n/);
  let last = lines.length - 1;
  while (last >= 0 && !(lines[last] ?? '').trim()) last -= 1;
  if (last < 0) return true;
  const line = (lines[last] ?? '').trim();
  if (!line) return true;

  // 已闭合的代码围栏本身就是完整块结尾（未闭合的情况单独判定）。
  if (/^```/.test(line)) return false;
  if (/^#{1,6}\s+/.test(line)) return true;
  if (/^(?:[-*+]|\d+[.)])\s*$/.test(line)) return true;
  if (/^>\s*$/.test(line)) return true;
  // 列表项与引用行的正文本来就不一定用句号收尾，别把它们当截断。
  if (/^(?:[-*+]|\d+[.)])\s+\S/.test(line)) return false;
  if (/^>\s+\S/.test(line)) return false;
  if (/^[-*_]{3,}$/.test(line)) return false;
  if (/^(?:全文完|全文结束|（完）|\(完\)|—+\s*完)$/.test(line)) return false;
  if (/[（(]\s*(?:完|全文完|结束)\s*[）)]\s*$/.test(line)) return false;
  // 表格行以 | 收尾，结构上是完整的。
  if (/^\|.*\|\s*$/.test(line) && (line.match(/\|/g)?.length ?? 0) >= 2) return false;

  // 以图片 / 链接 / HTML 标签收尾是合法的 Markdown 结尾。
  if (/(?:!?\[[^\]]*\]\([^)]+\)|<\/[a-zA-Z][^>\n]*>)\s*$/.test(line)) return false;

  // 去掉结尾的强调符号、引号与右括号后再看最后一个字符。
  const core = line.replace(/[\s*_`"'”’」』）)\]】》〉]+$/, '');
  if (!core) return false;
  const lastChar = core[core.length - 1] ?? '';
  if (/[。！？.!?…]/.test(lastChar)) return false;
  return true;
}

/**
 * 从写作要求里提取字数约束（例如「写一篇 3000 字左右的文章」「不少于 2000 字」）。
 *
 * 只认中文文章字数口径（数字后跟「字 / 字符」，或「字数：2000」），忽略
 * 「不超过 / 最多」这类上限描述。返回目标值与可接受下限。
 */
export function requestedWordRequirement(hint: string): WordRequirement | null {
  const text = hint ?? '';
  if (!text.trim()) return null;
  let best: WordRequirement | null = null;

  const consider = (lowRaw: number, highRaw: number, context: string): void => {
    if (!Number.isFinite(lowRaw) || lowRaw < 100) return;
    if (/不超过|最多|至多|上限|以内|别超过|不要超过/.test(context)) return;
    const target = Math.min(lowRaw, highRaw);
    const strict = /不少于|至少|不低于|必须|务必|硬性/.test(context);
    const min = Math.floor(target * (strict ? 0.95 : 0.8));
    if (!best || target > best.target) best = { target, min };
  };

  const rangeRe = /(\d{2,5})\s*(?:[-~～—–至到]\s*(\d{2,5}))?\s*(?:字|字符)/g;
  for (const match of text.matchAll(rangeRe)) {
    const low = Number(match[1]);
    const high = match[2] ? Number(match[2]) : low;
    const index = match.index ?? 0;
    consider(low, high, text.slice(Math.max(0, index - 14), index));
  }

  const fieldRe = /字数[^\d]{0,8}(\d{2,5})(?:\s*[-~～—–至到]\s*(\d{2,5}))?/g;
  for (const match of text.matchAll(fieldRe)) {
    const low = Number(match[1]);
    const high = match[2] ? Number(match[2]) : low;
    consider(low, high, '');
  }

  return best;
}

/** 当前累计字数仍未达到写作要求时，给下一段模型的一句提醒。 */
export function describeRequestedLength(hint: string, currentText: string): string {
  const requirement = requestedWordRequirement(hint);
  if (!requirement) return '';
  const words = countWords(currentText);
  if (words >= requirement.min) return '';
  const remain = Math.max(1, requirement.target - words);
  return `整篇正文要求约 ${requirement.target} 字，目前已写约 ${words} 字（还差约 ${remain} 字），请继续把剩余内容写完再收尾，不要提前结束。`;
}

/**
 * 综合 finish_reason、续写痕迹、结尾形态与字数要求，判断整篇是否已经写完。
 */
export function assessArticleCompletion(input: {
  total: string;
  finish?: string;
  hint?: string;
  hadContinuationMarker?: boolean;
}): CompletionAssessment {
  if (!input.total.trim()) return { complete: false, reason: 'empty' };
  if (input.finish === 'length') return { complete: false, reason: 'finish_length' };
  if (input.hadContinuationMarker) return { complete: false, reason: 'continuation_marker' };
  if (hasUnclosedCodeFence(input.total)) {
    return { complete: false, reason: 'unclosed_code_fence' };
  }
  if (looksTruncatedEnding(input.total)) {
    return { complete: false, reason: 'truncated_ending' };
  }
  const requirement = requestedWordRequirement(input.hint ?? '');
  if (requirement && countWords(input.total) < requirement.min) {
    return { complete: false, reason: 'below_requested_length' };
  }
  return { complete: true };
}
