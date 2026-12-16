/**
 * 服务端写作任务。
 *
 * 一次调用内跑完「分段写正文 → 按最终正文配图 → 封面 → 落库」:正文分段、
 * 完整性判定、配图提示词、封面都在这里完成，前端只负责展示进度。
 *
 * 为什么不在前端接力:
 *   * 前端接力要把「写了多少、还差多少、要不要配图」这些判断搬到浏览器，
 *     只能靠正则猜用户意图，配图还会和最终正文脱节；
 *   * 每段都要走一次完整 HTTP，出错时只有浏览器知道进度。
 *
 * 这里每写完一段就把已写内容落库(checkpoint)：预算耗尽、上游超时、客户端
 * 断开都不会让整篇丢失，调用方拿同一个 `postId` 就能接着写。
 */
import type {
  AiArticleWritingProgress,
  AiArticleWriteResult,
  AiSettings,
} from '@shared/types';
import { AppError } from './errors';
import type { Env, SessionUser } from './env';
import { aiChatStreamDetailed, readAiSettings, type ChatMessage } from './ai';
import {
  assessArticleCompletion,
  describeRequestedLength,
  mergeArticleSegment,
} from './article-completion';
import {
  buildArticleIllustrationPrompt,
  ensureGeneratedImages,
  stripImageFailureNotes,
  stripInvalidImageRefs,
} from './article-text';
import { countWords, deriveExcerpt } from './sanitize';
import { generateImageToMedia } from './image-gen';
import { getPostById } from './posts-repo';
import { resolvePublishedAt, resolveTagIds, setPostTags, uniqueSlug } from './posts-write';
import { run } from './db';

/**
 * 一次写作任务的总预算(毫秒)。
 *
 * HTTP 触发的 Worker 没有硬性 wall time 上限,但运行时更新只给 20 分钟宽限，
 * 而免费版每次请求只有 50 个子请求。12 分钟 + 8 段的上限留足了余量。
 */
export const ARTICLE_WRITE_BUDGET_MS = 720_000;
/** 收尾(落库、发事件)预留。 */
const WRITE_TAIL_RESERVE_MS = 30_000;
/** 剩余时间低于这个值就不再发起新的分段请求。 */
const MIN_SEGMENT_BUDGET_MS = 20_000;
/**
 * 分段上限。
 *
 * 每段至少占 1 次 AI 子请求 + 1 次落库;配图与封面还要各占几次。免费版
 * 每次请求只有 50 个子请求，所以不能像前端那样给到 30 段。
 */
export const MAX_WRITE_SEGMENTS = 8;
/** 正文配图上限(生图每张都要下载 + 写 R2 + 写库)。 */
export const MAX_WRITE_IMAGES = 3;
/** 参考资料上限:只在第一段带上。 */
export const CONTENT_INPUT_LIMIT = 12_000;
/** 每段的输出上限:把单次请求压在可预期的时长内。 */
export const CONTENT_SEGMENT_TOKENS = 900;
/** 首段输出上限：第一段常常自带标题 + 开场，900 会把它卡在半句里。 */
export const CONTENT_FIRST_SEGMENT_TOKENS = 1400;
/** 续写时只带已写内容的末尾这些字，上下文不随文章变长无限膨胀。 */
export const CONTENT_PARTIAL_TAIL_CHARS = 6000;

export const CONTENT_SEGMENT_DIRECTIVE = [
  '这篇文章会分多次请求接力写完:每次请求只输出接下来的内容。',
  '请紧接着「已写好的正文」的最后一个字继续写,不要重复已有内容,不要重新开头,不要加开场白,不要总结全文;如果上一段停在句子中间,请先把那句话补完整再继续。',
  '不要写「未完待续」「后续接续」「待续」之类的提示,也不要输出 HTML 注释、写作计划或续写说明。',
  '用 Markdown 写作;整篇文章写完时以完整句子自然收尾(句号/问号/感叹号),不要在章节中途提前结束。',
].join('\n');

function tailChars(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : chars.slice(-maxChars).join('');
}

export interface ContentMessageInput {
  title: string;
  hint: string;
  contentMd: string;
  partial: string;
}

/**
 * 构造「写一段正文」的消息。
 *
 * 编辑器、`/ai/generate` 与服务端写作任务共用这一份，避免三处提示词漂移。
 */
export function buildContentMessages(
  settings: AiSettings,
  body: ContentMessageInput,
): ChatMessage[] {
  const source = body.contentMd.slice(0, CONTENT_INPUT_LIMIT);
  const partial = body.partial;
  const hasPartial = partial.trim().length > 0;
  const parts: string[] = [];
  if (body.title) parts.push(`标题：${body.title}`);
  if (body.hint) parts.push(`要求：${body.hint}`);
  if (hasPartial) {
    const lengthReminder = describeRequestedLength(body.hint, partial);
    parts.push(
      `已写好的正文（只附上末尾 ${CONTENT_PARTIAL_TAIL_CHARS} 字以内，前面的内容已经写好）：\n\n${tailChars(partial, CONTENT_PARTIAL_TAIL_CHARS)}\n\n请紧接着上面的结尾继续写，不要重复已有内容。${lengthReminder ? `\n${lengthReminder}` : ''}`,
    );
  } else {
    // 参考内容只在这一篇的第一段带上:后面几段只保留标题/要求/已写部分,
    // 否则每段都要重读一遍参考资料,请求既慢又费 token。
    if (source.trim()) parts.push(`参考内容：\n${source}`);
    parts.push('请开始写作。');
  }
  return [
    { role: 'system', content: `${settings.contentPrompt}\n\n${CONTENT_SEGMENT_DIRECTIVE}` },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

/**
 * 把模型在正文开头写出的一级标题摘出去。
 *
 * 编辑器里标题是单独字段，正文里再来一个 `# 标题` 会重复；AI 助手建草稿时
 * 模型又常常自己加标题，摘出来正好回填。没有标题行时原样返回。
 */
export function takeHeading(text: string): { title: string | null; body: string } {
  const lines = text.split('\n');
  let index = 0;
  while (index < lines.length && !(lines[index] ?? '').trim()) index += 1;
  if (index >= lines.length) return { title: null, body: text };
  const match = /^#{1,3}\s+(.+?)\s*#*$/.exec((lines[index] ?? '').trim());
  if (!match) return { title: null, body: text };
  const title = (match[1] ?? '').trim().slice(0, 200);
  const rest = [...lines.slice(0, index), ...lines.slice(index + 1)].join('\n');
  return { title: title || null, body: rest.replace(/^(?:[ \t]*\r?\n)+/, '') };
}

/** 配图数量夹取到 0–3。 */
export function clampIllustrationCount(value: unknown): number {
  const count = Number(value);
  if (!Number.isFinite(count)) return 0;
  return Math.min(MAX_WRITE_IMAGES, Math.max(0, Math.round(count)));
}

export interface WriteArticleInput {
  /** 标题；续写已有草稿时可留空，用草稿原标题。 */
  title?: string;
  /** 写作要求 / 提纲 / 字数。 */
  hint?: string;
  /** 参考资料，仅第一段带上。 */
  sourceMd?: string;
  /** 已有草稿 id：在它的正文后面接着写，并把结果写回这篇。 */
  postId?: number | null;
  /** 正文配图数量（0–3）。 */
  illustrationCount?: number;
  /** 是否按最终正文生成封面；已有 coverUrl 时不会覆盖。 */
  cover?: boolean;
  /** 用户已指定的封面图。 */
  coverUrl?: string;
  tags?: string[];
  excerpt?: string;
  /**
   * 是否落库（默认 true）。
   *
   * 编辑器「AI 生成正文」只想要文本、由编辑器自己保存，传 false：不新建草稿、
   * 不写 posts 表，避免每次生成都在后台多出一篇空文章。
   */
  persist?: boolean;
}

export interface WriteArticleOptions {
  /** 本次任务的总预算；省略用 `ARTICLE_WRITE_BUDGET_MS`。 */
  budgetMs?: number;
  /** 进度回调：正文分片、配图、封面、落库。 */
  onProgress?: (progress: AiArticleWritingProgress) => void;
}

export interface WriteArticleContext {
  env: Env;
  /** 新建草稿需要作者身份；只续写已有草稿时可以传 null。 */
  user: SessionUser | null;
}

/** 把一段已写内容写进草稿（checkpoint 与最终落库共用）。 */
async function saveContent(
  env: Env,
  postId: number,
  contentMd: string,
  extra: { coverUrl?: string | null; excerpt?: string; title?: string } = {},
): Promise<void> {
  const sets = ['content_md = ?', 'word_count = ?', "updated_at = datetime('now')"];
  const binds: unknown[] = [contentMd, countWords(contentMd)];
  if (extra.coverUrl !== undefined) {
    sets.push('cover_url = ?');
    binds.push(extra.coverUrl);
  }
  if (extra.excerpt !== undefined) {
    sets.push('excerpt = ?');
    binds.push(extra.excerpt);
  }
  if (extra.title !== undefined) {
    sets.push('title = ?');
    binds.push(extra.title);
  }
  binds.push(postId);
  await run(env, `UPDATE posts SET ${sets.join(', ')} WHERE id = ?`, ...binds);
}

async function createDraft(
  env: Env,
  user: SessionUser,
  input: WriteArticleInput,
  title: string,
): Promise<{ id: number; slug: string }> {
  const slug = await uniqueSlug(env, title, null);
  const result = await run(
    env,
    `INSERT INTO posts
       (slug, title, excerpt, content_md, cover_url, status, published_at,
        meta_title, meta_description, og_image, word_count, featured, author_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    slug,
    title,
    input.excerpt?.trim() ?? '',
    '',
    input.coverUrl ?? null,
    'draft',
    resolvePublishedAt('draft', null),
    null,
    null,
    null,
    0,
    0,
    user.id,
  );
  const id = Number(result.meta.last_row_id);
  if (input.tags && input.tags.length > 0) {
    await setPostTags(env, id, await resolveTagIds(env, input.tags));
  }
  return { id, slug };
}

/**
 * 跑完一次写作任务。
 *
 * 顺序是硬约束:正文全部写完、清理过失败说明与无效图片地址之后，才按**最终
 * 正文**生成配图与封面 —— 否则画面会和成稿脱节。
 */
export async function writeArticle(
  ctx: WriteArticleContext,
  input: WriteArticleInput,
  options: WriteArticleOptions = {},
): Promise<AiArticleWriteResult> {
  const { env, user } = ctx;
  const ai = await readAiSettings(env);
  if (!ai.enabled) throw AppError.badRequest('AI 功能尚未启用，请先在「AI 设置」中开启');

  const emit = (progress: AiArticleWritingProgress): void => {
    try {
      options.onProgress?.(progress);
    } catch {
      // 推送失败不影响写作本身继续执行。
    }
  };

  const notes: string[] = [];
  const persist = input.persist !== false;
  let postId = input.postId ?? null;
  let title = (input.title ?? '').trim();
  let partial = '';
  let slug: string | null = null;

  if (postId) {
    const existing = await getPostById(env, postId);
    if (!existing) throw AppError.notFound('文章不存在');
    if (!title) title = existing.title;
    partial = existing.content_md ?? '';
    slug = existing.slug;
  } else if (persist) {
    if (!user) throw AppError.badRequest('新建草稿需要登录用户身份');
    if (!title) throw AppError.badRequest('请先提供文章标题，再开始写作');
  } else if (!title && !(input.sourceMd ?? '').trim() && !(input.hint ?? '').trim()) {
    // 编辑器「AI 生成正文」可以只有已有正文/要点，没有标题也允许继续写。
    throw AppError.badRequest('请先提供文章标题或写作要求，再开始写作');
  }

  const budget = Math.min(options.budgetMs ?? ARTICLE_WRITE_BUDGET_MS, ARTICLE_WRITE_BUDGET_MS);
  const deadline = Date.now() + budget;
  /** 本次调用还能等多久；留出收尾余量。 */
  const usable = (): number => deadline - Date.now() - WRITE_TAIL_RESERVE_MS;
  const take = (cap: number): number => Math.max(0, Math.min(cap, usable()));

  if (persist && !postId) {
    const created = await createDraft(env, user as SessionUser, input, title);
    postId = created.id;
    slug = created.slug;
    emit({ stage: 'draft', detail: `已创建草稿《${title}》` });
  }

  const hint = (input.hint ?? '').trim();
  const sourceMd = input.sourceMd ?? '';
  let segments = 0;
  let complete = false;
  let detectedTitle: string | null = null;
  /** 模型累计输出的正文（未清理的原文）。 */
  let raw = partial;

  for (let index = 0; index < MAX_WRITE_SEGMENTS; index += 1) {
    const timeout = take(ai.timeoutMs);
    if (timeout < MIN_SEGMENT_BUDGET_MS) {
      notes.push('预算不足以再写一段，已保存当前内容，可以稍后继续');
      break;
    }
    const messages = buildContentMessages(ai, {
      title,
      hint,
      contentMd: sourceMd,
      partial: raw,
    });
    let live = '';
    const before = raw;
    let outcome;
    try {
      outcome = await aiChatStreamDetailed(env, messages, {
        timeoutMs: timeout,
        maxTokens: segments === 0 ? CONTENT_FIRST_SEGMENT_TOKENS : CONTENT_SEGMENT_TOKENS,
        onDelta: (delta) => {
          if (!delta.text) return;
          live += delta.text;
          emit({
            stage: 'draft',
            segment: segments + 1,
            text: before + live,
            detail: `正在写第 ${segments + 1} 段`,
          });
        },
      });
    } catch (err) {
      // 已写部分已在前几段 checkpoint 落库；本段失败就带着已有内容结束。
      if (segments > 0) {
        notes.push(`正文续写中断：${err instanceof Error ? err.message : '未知错误'}`);
        break;
      }
      throw err;
    }
    const merged = mergeArticleSegment(raw, outcome.text);
    if (!merged.piece.trim() && merged.full.trim() === before.trim()) {
      // 一个字都没多出来:再请求只会死循环。
      notes.push('模型没有继续输出内容，已停止续写');
      break;
    }
    raw = merged.full;
    segments += 1;

    // 第一段可能自带 `# 标题`，摘出来当草稿标题（续写已有草稿时不动原文）。
    if (index === 0 && !partial.trim()) {
      const heading = takeHeading(raw);
      if (heading.title) {
        detectedTitle = heading.title;
        raw = heading.body;
      }
    }

    const cleaned = stripImageFailureNotes(raw);
    const invalid = stripInvalidImageRefs(cleaned);
    if (invalid.removed.length > 0) {
      notes.push(`移除 ${invalid.removed.length} 个无效图片地址`);
    }
    raw = invalid.contentMd;

    // checkpoint：每段都落库，中断也不会丢掉已写内容。
    if (persist) await saveContent(env, postId as number, raw);
    emit({
      stage: 'draft',
      segment: segments,
      text: raw,
      detail: `第 ${segments} 段完成（${countWords(raw)} 字）`,
    });

    const assessment = assessArticleCompletion({
      total: raw,
      finish: outcome.finish,
      hint,
      hadContinuationMarker: merged.hadMarker,
    });
    if (assessment.complete) {
      complete = true;
      break;
    }
    // 只有明确的截断信号才续写，正常结尾不额外多打一次请求。
    const strongSignal =
      assessment.reason === 'finish_length' ||
      assessment.reason === 'continuation_marker' ||
      assessment.reason === 'unclosed_code_fence' ||
      assessment.reason === 'truncated_ending' ||
      assessment.reason === 'below_requested_length';
    if (!strongSignal) {
      complete = true;
      break;
    }
    if (index === MAX_WRITE_SEGMENTS - 1) {
      notes.push(`已写满 ${MAX_WRITE_SEGMENTS} 段，正文可能还没写完，可以再让它接着写`);
    }
  }

  if (!raw.trim()) throw AppError.upstream('AI 未返回正文，请稍后重试');
  if (detectedTitle) title = detectedTitle;

  // 正文定稿后才生成配图，保证画面来自成稿内容。
  const illustrationCount = clampIllustrationCount(input.illustrationCount);
  const imageUrls: string[] = [];
  if (illustrationCount > 0) {
    if (take(ai.imageTimeoutMs) < MIN_SEGMENT_BUDGET_MS) {
      notes.push('预算不足，已跳过配图');
    } else {
      emit({ stage: 'illustrate', detail: `正在按正文生成 ${illustrationCount} 张配图` });
      for (let index = 0; index < illustrationCount; index += 1) {
        try {
          const prompt = buildArticleIllustrationPrompt({
            title,
            contentMd: raw,
            kind: 'illustration',
            index,
            total: illustrationCount,
          });
          const image = await generateImageToMedia(env, prompt, {
            filename: 'article-illustration',
            timeoutMs: Math.max(MIN_SEGMENT_BUDGET_MS, take(ai.imageTimeoutMs)),
            retries: 1,
          });
          imageUrls.push(image.url);
          emit({
            stage: 'illustrate',
            imageUrls: [...imageUrls],
            detail: `配图 ${imageUrls.length}/${illustrationCount}`,
          });
        } catch (err) {
          notes.push(`配图生成失败：${err instanceof Error ? err.message : '未知错误'}`);
          break;
        }
      }
      if (imageUrls.length > 0) raw = ensureGeneratedImages(raw, imageUrls);
    }
  }

  // 封面同样基于最终正文；用户已指定封面时不覆盖。
  let coverUrl: string | null = input.coverUrl?.trim() || null;
  if (input.cover === true && !coverUrl) {
    if (take(ai.imageTimeoutMs) < MIN_SEGMENT_BUDGET_MS) {
      notes.push('预算不足，已跳过封面');
    } else {
      emit({ stage: 'cover', detail: '正在按正文生成封面' });
      try {
        const prompt = buildArticleIllustrationPrompt({
          title,
          contentMd: raw,
          kind: 'cover',
          index: 0,
          total: 1,
        });
        const image = await generateImageToMedia(env, prompt, {
          filename: 'article-cover',
          timeoutMs: Math.max(MIN_SEGMENT_BUDGET_MS, take(ai.imageTimeoutMs)),
          retries: 1,
        });
        coverUrl = image.url;
      } catch (err) {
        notes.push(`封面生成失败：${err instanceof Error ? err.message : '未知错误'}`);
      }
    }
  }

  const excerpt = input.excerpt?.trim() || deriveExcerpt(raw);
  if (persist) {
    await saveContent(env, postId as number, raw, {
      // 没有新封面时不动数据库里的 cover_url（续写已有草稿不能把它清掉）。
      ...(coverUrl ? { coverUrl } : {}),
      excerpt,
      ...(detectedTitle ? { title: detectedTitle } : {}),
    });
  }
  emit({
    stage: 'save',
    text: raw,
    ...(coverUrl ? { coverUrl } : {}),
    detail: persist ? '已保存到草稿' : '正文已生成',
  });

  return {
    text: raw,
    complete,
    segments,
    imageUrls,
    coverUrl,
    postId: persist ? postId : null,
    slug: persist ? slug : null,
    title,
    notes,
  };
}

