import { streamAiGenerate } from './ai-chat';

/**
 * 分段接力生成正文。
 *
 * 一次请求只生成一段(服务端限制本段输出 token),返回 `complete=false` 时把已
 * 生成内容作为 `partial` 再请求下一段。这样每个 HTTP 请求的耗时都可预期,
 * 不会出现「一个请求憋 5 分钟最后超时」。编辑器与 AI 助手共用这条链路。
 */
export const DEFAULT_MAX_SEGMENTS = 30;

export interface GenerateArticleOptions {
  title: string;
  /** 参考资料(仅第一段带上;后续段落只带已写内容末尾)。 */
  contentMd?: string;
  /** 写作要求 / 提纲 / 字数。 */
  hint?: string;
  maxSegments?: number;
  signal?: AbortSignal;
  /** 每完成一段回调一次,参数是累计后的完整正文与已请求段数。 */
  onProgress?: (text: string, segment: number) => void;
  /** 正文分片实时回调:累计后的完整正文(含本段已到达的部分)与当前段数。 */
  onDelta?: (text: string, segment: number) => void;
  /** 推理模型的思考分片。 */
  onThinking?: (delta: string, segment: number) => void;
}

export interface GenerateArticleResult {
  text: string;
  /** 模型自然收尾为 true;达到分段上限仍被截断为 false。 */
  complete: boolean;
  segments: number;
}

export async function generateArticleInSegments(
  options: GenerateArticleOptions,
): Promise<GenerateArticleResult> {
  const maxSegments = options.maxSegments ?? DEFAULT_MAX_SEGMENTS;
  let text = '';
  let index = 0;
  let complete = false;

  while (index < maxSegments) {
    if (options.signal?.aborted) {
      throw new DOMException('已取消生成', 'AbortError');
    }
    let live = '';
    const before = text;
    const data = await streamAiGenerate({
      title: options.title,
      contentMd: options.contentMd,
      hint: options.hint,
      partial: text,
      index,
      signal: options.signal,
      onThinking: (delta) => options.onThinking?.(delta, index + 1),
      onDelta: (delta) => {
        live += delta;
        options.onDelta?.(text + live, index + 1);
      },
    });
    const piece = data.text;
    // 续写段整段重复已有正文（常见于模型摆烂重复上一段、或把上一段原样
    // 再抄一遍再加个句号）或一个字都没返回：再请求只会死循环，保留已有
    // 内容并标记未完成。
    const trimmedPiece = piece.trim();
    const trimmedBefore = before.trim();
    const duplicate =
      trimmedPiece.length >= 20 &&
      (before.includes(trimmedPiece) ||
        (trimmedBefore.length >= 20 && trimmedPiece.startsWith(trimmedBefore)));
    if (piece.trim() && !duplicate) {
      text += piece;
      options.onProgress?.(text, index + 1);
    }
    index += 1;
    if (duplicate) break;
    if (data.complete) {
      complete = true;
      break;
    }
    // 本段撞了 token 上限却一个字都没返回:继续请求只会死循环。
    if (!piece.trim()) break;
  }

  return { text, complete, segments: index };
}

/**
 * 把文章配图按 URL 去重后补到正文末尾（与工作流 `ensureGeneratedImages` 同口径）。
 * 正文已经引用过的图片不会重复追加。
 */
export function appendArticleImages(contentMd: string, urls: string[]): string {
  const missing = [...new Set(urls.map((url) => url.trim()).filter(Boolean))].filter(
    (url) => !contentMd.includes(url),
  );
  if (missing.length === 0) return contentMd;
  const gallery = missing.map((url) => `![文章配图](${url})`).join('\n\n');
  const body = contentMd.replace(/\s+$/, '');
  return body ? `${body}\n\n${gallery}\n` : `${gallery}\n`;
}
