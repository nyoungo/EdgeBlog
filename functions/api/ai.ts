import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  AiArticleImageResult,
  AiArticleWriteEvent,
  AiChatContext,
  AiChatMessage,
  AiChatStreamEvent,
  AiGenerateResult,
  AiGenerateStreamEvent,
  AiSettings,
  AiSettingsView,
} from '@shared/types';
import { requireAdmin } from '../lib/auth';
import {
  AI_TIMEOUT_MAX_MS,
  aiBindingAvailable,
  aiChatStreamDetailed,
  aiProviderReady,
  chatComplete,
  listAiModels,
  readAiSettings,
  resolveCloudflareModel,
  writeAiSettings,
  type ChatMessage,
} from '../lib/ai';
import { runAiAgent } from '../lib/ai-agent';
import {
  buildContentMessages,
  CONTENT_INPUT_LIMIT,
  CONTENT_SEGMENT_TOKENS,
  writeArticle,
} from '../lib/article-writer';
import {
  assessArticleCompletion,
  mergeArticleSegment,
} from '../lib/article-completion';
import { buildArticleIllustrationPrompt } from '../lib/article-text';
import type { AppEnv } from '../lib/env';
import { AppError } from '../lib/errors';
import { generateImageToMedia } from '../lib/image-gen';
import { hit } from '../lib/rate-limit';
import { ok } from '../lib/response';
import { parseJson } from '../lib/validate';

export const aiRoutes = new Hono<AppEnv>();

aiRoutes.use('*', requireAdmin);

/**
 * Throttle the routes that spend real money (upstream API calls / tokens).
 * Keyed per admin account so one runaway editor tab cannot drain the quota.
 */
async function limitUpstream(c: Context<AppEnv>, bucket: string, limit: number, windowSeconds: number): Promise<void> {
  const userId = c.get('user')?.id ?? 'anon';
  const result = await hit(c.env, `ai:${bucket}:${userId}`, limit, windowSeconds);
  if (!result.allowed) throw AppError.rateLimited('操作过于频繁，请稍后再试');
}

function view(env: AppEnv['Bindings'], settings: AiSettings): AiSettingsView {
  const { apiKey, monidApiKey, imageApiKey, ...rest } = settings;
  return {
    ...rest,
    hasApiKey: apiKey.length > 0,
    hasMonidApiKey: monidApiKey.length > 0,
    hasImageApiKey: imageApiKey.length > 0,
    bindingAvailable: aiBindingAvailable(env),
    ready: aiProviderReady(env, settings),
  };
}

/**
 * 早期版本把 Workers AI 目录里的 UUID 当模型名保存了下来。读取与保存时都换成
 * 可调用的名字，避免设置页显示一串看不懂的 id、调用时又必然失败。
 */
async function resolveStoredModel(env: AppEnv['Bindings'], settings: AiSettings): Promise<AiSettings> {
  if (settings.provider !== 'cloudflare' || !env.AI) return settings;
  const model = await resolveCloudflareModel(env.AI, settings.model);
  return model === settings.model ? settings : { ...settings, model };
}

const patchSchema = z
  .object({
    enabled: z.boolean(),
    provider: z.enum(['cloudflare', 'openai', 'deepseek', 'custom']),
    baseUrl: z.string().trim().max(300),
    apiKey: z.string().max(400),
    clearApiKey: z.boolean(),
    monidApiKey: z.string().max(400),
    clearMonidApiKey: z.boolean(),
    model: z.string().trim().max(120),
    visionModel: z.string().trim().max(160),
    temperature: z.number().min(0).max(2),
    maxTokens: z.number().int().min(64).max(32000),
    timeoutMs: z.number().int().min(10_000).max(900_000),
    excerptPrompt: z.string().max(4000),
    contentPrompt: z.string().max(8000),
    imageEnabled: z.boolean(),
    imageProvider: z.enum(['cloudflare', 'openai', 'custom']),
    imageBaseUrl: z.string().trim().max(300),
    imageApiKey: z.string().max(400),
    clearImageApiKey: z.boolean(),
    imageModel: z.string().trim().max(160),
    imageSize: z.string().trim().max(40),
    imageTimeoutMs: z.number().int().min(10_000).max(600_000),
  })
  .deepPartial();

/** Admin: current AI config (API key replaced by a `hasApiKey` flag). */
aiRoutes.get('/settings', async (c) => {
  c.header('Cache-Control', 'no-store');
  const settings = await resolveStoredModel(c.env, await readAiSettings(c.env));
  return ok(c, view(c.env, settings));
});

/** Admin: patch the AI config. An empty `apiKey` keeps the stored one. */
aiRoutes.patch('/settings', async (c) => {
  const {
    clearApiKey,
    apiKey,
    clearMonidApiKey,
    monidApiKey,
    clearImageApiKey,
    imageApiKey,
    ...rest
  } = await parseJson(c, patchSchema);
  const patch: Partial<AiSettings> = { ...rest };
  if (clearApiKey) patch.apiKey = '';
  else if (apiKey !== undefined && apiKey.trim() !== '') patch.apiKey = apiKey.trim();
  if (clearMonidApiKey) patch.monidApiKey = '';
  else if (monidApiKey !== undefined && monidApiKey.trim() !== '') patch.monidApiKey = monidApiKey.trim();
  if (clearImageApiKey) patch.imageApiKey = '';
  else if (imageApiKey !== undefined && imageApiKey.trim() !== '') patch.imageApiKey = imageApiKey.trim();
  const saved = await writeAiSettings(c.env, patch);
  const resolved = await resolveStoredModel(c.env, saved);
  // 保存时纠正历史 UUID 值，避免坏数据一直留在设置里。
  if (resolved.model !== saved.model) await writeAiSettings(c.env, { model: resolved.model });
  return ok(c, view(c.env, resolved));
});

const modelsSchema = z.object({
  provider: z.enum(['cloudflare', 'openai', 'deepseek', 'custom']).optional(),
  baseUrl: z.string().trim().max(300).optional(),
});

/** Admin: list the models offered by the configured provider. */
aiRoutes.post('/models', async (c) => {
  await limitUpstream(c, 'models', 10, 60);
  const body = await parseJson(c, modelsSchema);
  return ok(c, { models: await listAiModels(c.env, body) });
});

const generateSchema = z.object({
  mode: z.enum(['excerpt', 'content']),
  title: z.string().trim().max(200).default(''),
  contentMd: z.string().max(200_000).default(''),
  hint: z.string().trim().max(2000).default(''),
  /** 正文分段接力:已写好的正文(上一次请求的 text 累计),从 0 开始逐段变长。 */
  partial: z.string().max(500_000).default(''),
  /** 当前段序号(仅用于回传,便于前端定位)。 */
  index: z.coerce.number().int().min(0).max(50).default(0),
});

/**
 * 生成一段正文。推理模型可能把本段预算都用在 reasoning 上(正文为空且
 * finish_reason=length),这时放大段预算重试一次,而不是把错误甩给用户。
 */
async function runContentSegment(
  c: Context<AppEnv>,
  messages: ChatMessage[],
  onDelta?: (delta: { text?: string; reasoning?: string }) => void,
) {
  let forwardReasoning = true;
  const guardedOnDelta = onDelta
    ? (delta: { text?: string; reasoning?: string }) => {
        // 第一次因预算耗尽被截断重试时,思考文本已经在上一轮推过一遍,别再重复。
        if (delta.reasoning && !forwardReasoning) return;
        onDelta(delta);
      }
    : undefined;
  const run = (maxTokens: number) =>
    aiChatStreamDetailed(c.env, messages, { maxTokens, onDelta: guardedOnDelta });
  try {
    return await run(CONTENT_SEGMENT_TOKENS);
  } catch (err) {
    if (err instanceof AppError && /被截断/.test(err.message)) {
      forwardReasoning = false;
      return await run(Math.min(32_000, CONTENT_SEGMENT_TOKENS * 4));
    }
    throw err;
  }
}

/**
 * 把一次分段生成的结果整理成对外载荷：清理续写注释、去掉与上一段重复的内容，
 * 再根据实际文本（而不是只信 finish_reason）判断整篇是否已经写完。
 */
function buildContentResult(
  partial: string,
  outcome: { text: string; finish: string },
  hint: string,
  index: number,
): AiGenerateResult {
  const merged = mergeArticleSegment(partial, outcome.text);
  const assessment = assessArticleCompletion({
    total: merged.full,
    finish: outcome.finish,
    hint,
    hadContinuationMarker: merged.hadMarker,
  });
  return {
    text: merged.piece,
    mode: 'content',
    complete: assessment.complete,
    index,
  };
}

/** 流式响应每 15 秒发一次注释心跳,避免长时间没有数据时被代理/边缘当成卡死断开。 */
const SSE_HEARTBEAT_MS = 15_000;

/**
 * 通用的 SSE 响应:立即返回响应头,把任务里发出的每个事件写成一行 `data: <JSON>`,
 * 每 15 秒补一条 `: ping` 心跳。任务抛错时补一条 `{type:'error'}` 再关闭流。
 */
function sseResponse<T extends { type: string }>(
  c: Context<AppEnv>,
  run: (send: (event: T) => void) => Promise<void>,
): Response {
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  let closed = false;

  const write = (chunk: string): void => {
    if (closed) return;
    writer.write(encoder.encode(chunk)).catch(() => {
      closed = true;
    });
  };
  const send = (event: T): void => {
    write(`data: ${JSON.stringify(event)}\n\n`);
  };

  const heartbeat = setInterval(() => write(': ping\n\n'), SSE_HEARTBEAT_MS);

  const task = (async () => {
    try {
      await run(send);
    } catch (err) {
      send({
        type: 'error',
        message: err instanceof Error ? err.message : '生成失败，请稍后重试',
      } as unknown as T);
    } finally {
      clearInterval(heartbeat);
      closed = true;
      try {
        await writer.close();
      } catch {
        // 客户端已断开时流可能已经关闭,忽略。
      }
    }
  })();

  try {
    c.executionCtx.waitUntil(task);
  } catch {
    // 某些本地/测试环境没有 executionCtx;任务本身仍会在后台继续运行并写流。
  }

  return new Response(readable, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}

/** Admin: generate an excerpt, or one segment of a full article (multi-request relay). */
aiRoutes.post('/generate', async (c) => {
  // 分段接力会让一次「生成正文」变成多次请求(约 2–8 次),额度按请求次数算,
  // 不能沿用摘要时代的 20 次/5 分钟。
  await limitUpstream(c, 'generate', 60, 300);
  const body = await parseJson(c, generateSchema);
  const settings = await readAiSettings(c.env);

  const source = body.contentMd.slice(0, CONTENT_INPUT_LIMIT);
  if (body.mode === 'excerpt' && !source.trim() && !body.title) {
    throw AppError.badRequest('请先填写标题或正文，再生成摘要');
  }
  if (body.mode === 'content' && !body.title && !body.hint) {
    throw AppError.badRequest('请先填写标题或写作要求，再生成正文');
  }

  if (body.mode === 'excerpt') {
    const parts: string[] = [];
    if (body.title) parts.push(`标题：${body.title}`);
    if (body.hint) parts.push(`要求：${body.hint}`);
    if (source.trim()) parts.push(`参考内容：\n${source}`);
    const messages: ChatMessage[] = [
      { role: 'system', content: settings.excerptPrompt },
      { role: 'user', content: parts.join('\n\n') },
    ];
    const text = await chatComplete(c.env, messages);
    return ok(c, { text, mode: 'excerpt', complete: true, index: 0 });
  }

  const messages = buildContentMessages(settings, {
    title: body.title,
    hint: body.hint,
    contentMd: body.contentMd,
    partial: body.partial,
  });
  const outcome = await runContentSegment(c, messages);
  return ok(c, buildContentResult(body.partial, outcome, body.hint, body.index));
});

/**
 * Admin: stream one segment of an article (thinking + content deltas).
 *
 * 与 /generate 的 content 模式等价,只是改走 SSE:响应头立刻返回,长段生成不会
 * 撞上代理读超时;推理模型的思考过程也能接到前端气泡里实时显示。
 */
aiRoutes.post('/generate/stream', async (c) => {
  await limitUpstream(c, 'generate', 60, 300);
  const body = await parseJson(c, generateSchema);
  if (body.mode !== 'content') {
    throw AppError.badRequest('只有正文生成支持流式输出');
  }
  if (!body.title && !body.hint) {
    throw AppError.badRequest('请先填写标题或写作要求，再生成正文');
  }
  const settings = await readAiSettings(c.env);
  const messages = buildContentMessages(settings, {
    title: body.title,
    hint: body.hint,
    contentMd: body.contentMd,
    partial: body.partial,
  });

  return sseResponse<AiGenerateStreamEvent>(c, async (send) => {
    const outcome = await runContentSegment(c, messages, (delta) => {
      if (delta.reasoning) send({ type: 'thinking', text: delta.reasoning });
      if (delta.text) send({ type: 'content', text: delta.text });
    });
    const result = buildContentResult(body.partial, outcome, body.hint, body.index);
    send({ type: 'done', result });
  });
});

/* ------------------------------------------------------------- 文章配图 */

const articleImageSchema = z.object({
  title: z.string().trim().max(200).default(''),
  contentMd: z.string().max(200_000).default(''),
  hint: z.string().trim().max(1000).default(''),
  kind: z.enum(['illustration', 'cover']).default('illustration'),
  count: z.coerce.number().int().min(1).max(3).default(1),
});

/**
 * Admin: 根据最终文章正文生成配图 / 封面。
 *
 * 提示词必须由服务端从最终正文构造：前端（AI 助手正文写完后）等正文完整落定再
 * 调用它，避免「文章还没写就凭标题猜图」造成配图与正文脱节。
 */
aiRoutes.post('/article-image', async (c) => {
  await limitUpstream(c, 'article-image', 20, 300);
  const body = await parseJson(c, articleImageSchema);
  if (!body.title && !body.contentMd.trim()) {
    throw AppError.badRequest('请提供文章标题或正文，再生成配图');
  }

  const started = Date.now();
  const images: AiArticleImageResult['images'] = [];
  for (let index = 0; index < body.count; index += 1) {
    const prompt = buildArticleIllustrationPrompt({
      title: body.title,
      contentMd: body.contentMd,
      extraHint: body.hint,
      kind: body.kind,
      index,
      total: body.count,
    });
    const image = await generateImageToMedia(c.env, prompt, {
      filename: body.kind === 'cover' ? 'article-cover' : 'article-illustration',
      retries: 1,
    });
    images.push({
      id: image.id,
      url: image.url,
      width: image.width,
      height: image.height,
    });
  }

  const result: AiArticleImageResult = { images, durationMs: Date.now() - started };
  return ok(c, result);
});

/* ------------------------------------------------------------- 写作任务 */

const writeSchema = z.object({
  title: z.string().trim().max(200).default(''),
  hint: z.string().trim().max(2000).default(''),
  sourceMd: z.string().max(200_000).default(''),
  /** 在已有草稿的正文后面接着写；省略则新建草稿。 */
  postId: z.coerce.number().int().positive().optional(),
  excerpt: z.string().trim().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
  illustrationCount: z.coerce.number().int().min(0).max(3).default(0),
  cover: z.boolean().default(false),
  coverUrl: z.string().trim().max(1000).optional(),
  /** false 表示只生成正文、不新建/不改动草稿（编辑器「AI 生成正文」用）。 */
  persist: z.boolean().default(true),
});

/**
 * Admin: 服务端写作任务（非流式）。
 *
 * 与 AI 助手的 `write_article` 工具共用 `writeArticle()`：正文分段、配图、封面
 * 全部在服务端完成。流式版本见 `/write/stream`，编辑器「AI 生成正文」用它。
 */
aiRoutes.post('/write', async (c) => {
  await limitUpstream(c, 'write', 30, 300);
  const user = c.get('user');
  if (!user) throw AppError.unauthorized();
  const body = await parseJson(c, writeSchema);
  const result = await writeArticle(
    { env: c.env, user },
    {
      title: body.title,
      hint: body.hint,
      sourceMd: body.sourceMd,
      postId: body.postId ?? null,
      excerpt: body.excerpt,
      tags: body.tags,
      illustrationCount: body.illustrationCount,
      cover: body.cover,
      coverUrl: body.coverUrl,
      persist: body.persist,
    },
  );
  return ok(c, result);
});

/**
 * Admin: 服务端写作任务（SSE）。
 *
 * 一次请求里跑完「分段写正文 → 按最终正文配图 → 封面 → 落库」，每段完成就把
 * 已写内容写进草稿，断连/超时不会丢稿。SSE 立即返回响应头，长任务不会撞边缘
 * 的代理读超时。
 */
aiRoutes.post('/write/stream', async (c) => {
  await limitUpstream(c, 'write', 30, 300);
  const user = c.get('user');
  if (!user) throw AppError.unauthorized();
  const body = await parseJson(c, writeSchema);
  if (!body.postId && !body.title && !body.hint && !body.sourceMd.trim()) {
    throw AppError.badRequest('请先填写标题或写作要求');
  }

  return sseResponse<AiArticleWriteEvent>(c, async (send) => {
    const result = await writeArticle(
      { env: c.env, user },
      {
        title: body.title,
        hint: body.hint,
        sourceMd: body.sourceMd,
        postId: body.postId ?? null,
        excerpt: body.excerpt,
        tags: body.tags,
        illustrationCount: body.illustrationCount,
        cover: body.cover,
        coverUrl: body.coverUrl,
        persist: body.persist,
      },
      { onProgress: (progress) => send({ type: 'writing', progress }) },
    );
    send({ type: 'done', result });
  });
});

/* ------------------------------------------------------------- 生图测试 */

const testImageSchema = z.object({
  /** 留空用内置的固定画面，便于对比不同服务商的表现。 */
  prompt: z.string().trim().max(500).optional(),
  /** 覆盖输出尺寸；留空用「生图 API」里配置的值。 */
  size: z.string().trim().max(32).optional(),
});

/**
 * 验证「生图 API」配置：按已保存的设置真实生成一张图。
 *
 * 走 `generateImageToMedia()` 的完整链路（含格式与体积校验），这样测通了就代表
 * 定时任务真能用；产出的图存进媒体库并标记为未使用，可在媒体库批量清理。
 *
 * 为什么不直接回传 base64：免费版每个请求只有 10ms CPU，把 1MB 图片编码成
 * data URL 很容易顶穿并返回 Error 1102，测试反而看起来像「配置坏了」。
 */
aiRoutes.post('/test-image', async (c) => {
  await limitUpstream(c, 'test-image', 10, 300);
  const body = await parseJson(c, testImageSchema);

  const started = Date.now();
  // 测试不重试：失败要立刻暴露真实原因，而不是再等一轮超时。
  const image = await generateImageToMedia(
    c.env,
    body.prompt || '一只橘猫趴在窗台上晒太阳，午后暖光，写实摄影风格',
    { size: body.size, filename: 'image-api-test', retries: 0 },
  );

  return ok(c, {
    url: image.url,
    provider: image.provider,
    model: image.model,
    width: image.width,
    height: image.height,
    size: image.size,
    durationMs: Date.now() - started,
  });
});

/* ------------------------------------------------------------- chat agent */

const chatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(8000),
      }),
    )
    .min(1)
    .max(30),
  context: z
    .object({
      path: z.string().trim().max(300).optional(),
      postId: z.coerce.number().int().positive().optional(),
      postSlug: z.string().trim().max(200).optional(),
    })
    .optional(),
});

/**
 * Admin: one turn of the floating assistant.
 * The agent may call tools (create/edit posts, media, comments) on the admin's
 * behalf, so this route shares the same admin-only guard as the rest of the file.
 */
aiRoutes.post('/chat', async (c) => {
  await limitUpstream(c, 'chat', 30, 300);
  const user = c.get('user');
  if (!user) throw AppError.unauthorized();

  const body = await parseJson(c, chatSchema);
  const messages: AiChatMessage[] = body.messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));
  const context: AiChatContext | undefined = body.context;
  // 整个聊天的总预算按「AI 设置 → 请求超时」算,而不是每个工具轮各等一次:
  // 否则 6 轮 × 5 分钟会远超前端的等待上限。
  const settings = await readAiSettings(c.env);
  const result = await runAiAgent(c.env, user, messages, context, { budgetMs: settings.timeoutMs });
  return ok(c, result);
});

/**
 * Admin: one turn of the floating assistant, streamed as SSE.
 *
 * 非流式 /chat 要等整轮工具循环跑完才返回:推理模型思考久或工具耗时一叠加,
 * 很容易顶到 Cloudflare 代理读超时(524),界面上也全程只有「正在思考…」。
 * 这里立即返回响应头,把阶段提示、思考分片、正文分片与工具结果逐条推给前端,
 * 最终再发一条 done 事件与 /chat 的返回结构保持一致。
 */
aiRoutes.post('/chat/stream', async (c) => {
  await limitUpstream(c, 'chat', 30, 300);
  const user = c.get('user');
  if (!user) throw AppError.unauthorized();

  const body = await parseJson(c, chatSchema);
  const messages: AiChatMessage[] = body.messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));
  const context: AiChatContext | undefined = body.context;
  const settings = await readAiSettings(c.env);
  // 「请求超时」是单次模型调用的上限;一轮助手对话可能有取数轮 + 成文轮。
  // 流式响应不受代理读超时限制,总预算给单次上限的 2 倍(仍封顶 15 分钟)。
  const budgetMs = Math.min(AI_TIMEOUT_MAX_MS, settings.timeoutMs * 2);

  return sseResponse<AiChatStreamEvent>(c, async (send) => {
    const result = await runAiAgent(c.env, user, messages, context, {
      budgetMs,
      onEvent: (event) => send(event),
    });
    send({ type: 'done', result });
  });
});
