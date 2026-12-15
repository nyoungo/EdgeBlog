import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AiChatContext, AiChatMessage, AiSettings, AiSettingsView } from '@shared/types';
import { requireAdmin } from '../lib/auth';
import {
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

const CONTENT_INPUT_LIMIT = 12_000;
/** 每段正文的输出上限:把单次请求压在可预期的时长内,写完由前端接着请求下一段。 */
const CONTENT_SEGMENT_TOKENS = 900;
/** 接力时只带已写内容的末尾这些字,上下文不随文章变长无限膨胀。 */
const CONTENT_PARTIAL_TAIL_CHARS = 6000;
const CONTENT_SEGMENT_DIRECTIVE = [
  '这篇文章会分多次请求接力写完:每次请求只输出接下来的内容。',
  '请紧接着「已写好的正文」的最后一个字继续写,不要重复已有内容,不要重新开头,不要加开场白,不要总结全文,不要写「未完待续」之类的提示。',
  '用 Markdown 写作;整篇文章自然写完时直接收尾即可。',
].join('\n');

function tailChars(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : chars.slice(-maxChars).join('');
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

  const partial = body.partial;
  const hasPartial = partial.trim().length > 0;
  const parts: string[] = [];
  if (body.title) parts.push(`标题：${body.title}`);
  if (body.hint) parts.push(`要求：${body.hint}`);
  if (hasPartial) {
    parts.push(
      `已写好的正文（只附上末尾 ${CONTENT_PARTIAL_TAIL_CHARS} 字以内，前面的内容已经写好）：\n\n${tailChars(partial, CONTENT_PARTIAL_TAIL_CHARS)}\n\n请紧接着上面的结尾继续写，不要重复已有内容。`,
    );
  } else {
    // 参考内容只在这一篇的第一段带上:后面几段只保留标题/要求/已写部分,
    // 否则每段都要重读一遍参考资料,请求既慢又费 token。
    if (source.trim()) parts.push(`参考内容：\n${source}`);
    parts.push('请开始写作。');
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: `${settings.contentPrompt}\n\n${CONTENT_SEGMENT_DIRECTIVE}` },
    { role: 'user', content: parts.join('\n\n') },
  ];

  // 推理模型可能把本段预算都用在 reasoning 上(正文为空且 finish_reason=length),
  // 这时放大小段预算重试一次,而不是把错误甩给用户。
  let outcome;
  try {
    outcome = await aiChatStreamDetailed(c.env, messages, { maxTokens: CONTENT_SEGMENT_TOKENS });
  } catch (err) {
    if (err instanceof AppError && /被截断/.test(err.message)) {
      outcome = await aiChatStreamDetailed(c.env, messages, {
        maxTokens: Math.min(32_000, CONTENT_SEGMENT_TOKENS * 4),
      });
    } else {
      throw err;
    }
  }
  return ok(c, {
    text: outcome.text,
    mode: 'content',
    // 只有撞到本段 token 上限才需要前端接着请求下一段;自然收尾就是整篇写完了。
    complete: outcome.finish !== 'length',
    index: body.index,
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
