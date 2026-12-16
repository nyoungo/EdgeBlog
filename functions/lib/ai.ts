/**
 * AI provider integration.
 *
 * Configuration lives in the `settings` table under an admin-only namespace so
 * the API key never appears in the public settings payload. All provider calls
 * happen server-side; the browser only ever sees generated text.
 *
 * Two transports are supported:
 *   * `cloudflare` — the Workers AI binding (`env.AI.run`), no key.
 *   * everything else — any OpenAI-compatible `/chat/completions` endpoint.
 *
 * Both transports speak the same OpenAI-style message/tool schema, which keeps
 * the agent loop in `ai-agent.ts` provider-agnostic.
 */
import type { AiSettings } from '@shared/types';
import { AI_DEFAULTS, AI_NAMESPACE } from '@shared/settings-defaults';
import type { Env } from './env';
import { AppError } from './errors';
import { isAbortError } from './deadline';

const PROVIDER_BASE: Record<AiSettings['provider'], string> = {
  cloudflare: '',
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  custom: '',
};

/**
 * 单次 AI 请求超时由后台「AI 设置」的 `timeoutMs` 控制（默认 5 分钟），
 * 这里只放取值范围的上下限：下限防止误填成几秒就把请求掐死，上限等于
 * Cron Trigger 的 15 分钟墙钟——再大的值在定时任务里也等不到。
 */
export const AI_TIMEOUT_MIN_MS = 10_000;
export const AI_TIMEOUT_MAX_MS = 900_000;

/** 生图比文本慢，但也不该无限等；范围比文本更收敛。 */
export const AI_IMAGE_TIMEOUT_MIN_MS = 10_000;
export const AI_IMAGE_TIMEOUT_MAX_MS = 600_000;

/** 模型目录这类元数据接口与生成无关，单独给短上限。 */
const MODELS_TIMEOUT_MS = 20_000;

/** 推理模型的 reasoning 也计入 max_tokens；预算耗尽时按此区间重试一次。 */
const REASONING_RETRY_MIN_TOKENS = 1024;
const REASONING_RETRY_MAX_TOKENS = 8192;

/**
 * Shown when `env.AI.models()` is unavailable (older runtimes / offline).
 * 首项是非推理的快速模型：推理模型会把预算花在 reasoning 上，正文更容易被截断。
 */
export const CLOUDFLARE_FALLBACK_MODELS = [
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/zai-org/glm-4.7-flash',
  '@cf/qwen/qwen3.8-27b',
  '@cf/openai/gpt-oss-120b',
];

/** Loopback hosts tolerated over plain http so local providers keep working. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Validate an outbound provider URL before the stored API key is attached to a
 * request. Only http(s) is allowed: `new URL()` alone happily accepts
 * `javascript:`, `file:` or `data:` payloads.
 */
export function normalizeAiBaseUrl(env: Env, raw: string): string {
  const value = raw.trim();
  if (!value) return '';

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw AppError.badRequest('AI 接口地址不是合法的 URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw AppError.badRequest('AI 接口地址必须以 https:// 或 http:// 开头');
  }
  if (url.username || url.password) {
    throw AppError.badRequest('AI 接口地址不能包含用户名或密码');
  }
  const isDev = (env.ENVIRONMENT ?? 'production') === 'development';
  if (url.protocol === 'http:' && !isDev && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw AppError.badRequest('生产环境的 AI 接口地址必须使用 https://');
  }
  return value;
}

interface StoredRow {
  value_json: string;
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function provider(value: unknown): AiSettings['provider'] {
  return value === 'openai' || value === 'deepseek' || value === 'custom' || value === 'cloudflare'
    ? value
    : AI_DEFAULTS.provider;
}

function imageProvider(value: unknown): AiSettings['imageProvider'] {
  return value === 'openai' || value === 'custom' || value === 'cloudflare'
    ? value
    : AI_DEFAULTS.imageProvider;
}

/** Coerce a stored/patched object into a complete AiSettings record. */
function normalize(value: unknown): AiSettings {
  const src = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return {
    enabled: bool(src['enabled'], AI_DEFAULTS.enabled),
    provider: provider(src['provider']),
    baseUrl: str(src['baseUrl'], AI_DEFAULTS.baseUrl).trim(),
    apiKey: str(src['apiKey'], AI_DEFAULTS.apiKey).trim(),
    monidApiKey: str(src['monidApiKey'], AI_DEFAULTS.monidApiKey).trim(),
    model: str(src['model'], AI_DEFAULTS.model).trim(),
    visionModel: str(src['visionModel'], AI_DEFAULTS.visionModel).trim(),
    temperature: Math.min(2, Math.max(0, num(src['temperature'], AI_DEFAULTS.temperature))),
    maxTokens: Math.min(32_000, Math.max(64, Math.round(num(src['maxTokens'], AI_DEFAULTS.maxTokens)))),
    timeoutMs: Math.min(
      AI_TIMEOUT_MAX_MS,
      Math.max(AI_TIMEOUT_MIN_MS, Math.round(num(src['timeoutMs'], AI_DEFAULTS.timeoutMs))),
    ),
    excerptPrompt: str(src['excerptPrompt'], AI_DEFAULTS.excerptPrompt),
    contentPrompt: str(src['contentPrompt'], AI_DEFAULTS.contentPrompt),
    imageEnabled: bool(src['imageEnabled'], AI_DEFAULTS.imageEnabled),
    imageProvider: imageProvider(src['imageProvider']),
    imageBaseUrl: str(src['imageBaseUrl'], AI_DEFAULTS.imageBaseUrl).trim(),
    imageApiKey: str(src['imageApiKey'], AI_DEFAULTS.imageApiKey).trim(),
    imageModel: str(src['imageModel'], AI_DEFAULTS.imageModel).trim(),
    imageSize: str(src['imageSize'], AI_DEFAULTS.imageSize).trim(),
    imageTimeoutMs: Math.min(
      AI_IMAGE_TIMEOUT_MAX_MS,
      Math.max(
        AI_IMAGE_TIMEOUT_MIN_MS,
        Math.round(num(src['imageTimeoutMs'], AI_DEFAULTS.imageTimeoutMs)),
      ),
    ),
  };
}

export async function readAiSettings(env: Env): Promise<AiSettings> {
  const row = await env.DB.prepare('SELECT value_json FROM settings WHERE key = ?')
    .bind(AI_NAMESPACE)
    .first<StoredRow>();
  if (!row) return structuredClone(AI_DEFAULTS);
  try {
    return normalize(JSON.parse(row.value_json));
  } catch {
    return structuredClone(AI_DEFAULTS);
  }
}

export async function writeAiSettings(env: Env, patch: Partial<AiSettings>): Promise<AiSettings> {
  const row = await env.DB.prepare('SELECT value_json FROM settings WHERE key = ?')
    .bind(AI_NAMESPACE)
    .first<StoredRow>();
  let current: unknown = {};
  if (row) {
    try {
      current = JSON.parse(row.value_json);
    } catch {
      current = {};
    }
  }
  const next = normalize({ ...(typeof current === 'object' && current !== null ? current : {}), ...patch });
  next.baseUrl = normalizeAiBaseUrl(env, next.baseUrl);
  next.imageBaseUrl = normalizeAiBaseUrl(env, next.imageBaseUrl);
  await env.DB.prepare(
    `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = datetime('now')`,
  )
    .bind(AI_NAMESPACE, JSON.stringify(next))
    .run();
  return next;
}

/* --------------------------------------------------------------- readiness */

/** Whether this deployment exposes the Workers AI binding. */
export function aiBindingAvailable(env: Env): boolean {
  return Boolean(env.AI && typeof env.AI.run === 'function');
}

/** Feature enabled AND the selected transport is actually usable. */
export function aiProviderReady(env: Env, ai: AiSettings): boolean {
  if (!ai.enabled || !ai.model.trim()) return false;
  if (ai.provider === 'cloudflare') return aiBindingAvailable(env);
  return ai.apiKey.trim().length > 0;
}

/**
 * 生图是否可用：必须单独开启，并且对应通道已配置。
 *
 * 刻意不看 `ai.enabled`：生图是独立能力，定时任务的封面也可能用它，
 * 不该被「后台助手关闭」牵连。
 */
export function aiImageReady(env: Env, ai: AiSettings): boolean {
  if (!ai.imageEnabled || !ai.imageModel.trim()) return false;
  if (ai.imageProvider === 'cloudflare') return aiBindingAvailable(env);
  return ai.imageApiKey.trim().length > 0;
}

/* ---------------------------------------------------------------- messages */

/** OpenAI-style tool call normalised across transports. */
export interface AiToolCall {
  id: string;
  name: string;
  /** Always a JSON string, as required by the OpenAI message format. */
  arguments: string;
}

/** Assistant-message tool call, in the shape both transports expect back. */
export interface AiMessageToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

/** OpenAI-style tool definition (also accepted by the Workers AI binding). */
export interface AiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** 文本分片：与 OpenAI 的 content parts 一致。 */
export interface AiTextPart {
  type: 'text';
  text: string;
}

/**
 * 图片分片：`url` 可以是公网地址，也可以是 `data:image/...;base64,...`。
 *
 * Workers AI 的视觉模型（如 `@cf/qwen/qwen3.8-27b`）与 OpenAI 兼容接口都接受
 * 这个形态；llama-3.2-vision 顶层的 `image` 参数已标记为 deprecated，统一走
 * messages 分片即可。
 */
export interface AiImagePart {
  type: 'image_url';
  image_url: { url: string };
}

export type AiContentPart = AiTextPart | AiImagePart;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  /** 纯文本，或文本 + 图片分片（视觉模型用）。 */
  content: string | AiContentPart[];
  /** Tool result name (Workers AI + OpenAI both accept it). */
  name?: string;
  /** OpenAI tool round-trip id. */
  tool_call_id?: string;
  /** Assistant tool calls (OpenAI-style nested shape). */
  tool_calls?: AiMessageToolCall[];
}

export interface AiCompletion {
  text: string;
  toolCalls: AiToolCall[];
  /**
   * 非流式调用里模型给出的思考内容(reasoning)。
   * 只有确实存在且与正文不同时才带出,避免把兜底成正文的 reasoning 重复回传。
   */
  reasoning?: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * 把模型返回的 content 归一化成纯文本。
 *
 * 除了字符串，真实响应里还有几种形态必须兼容，否则会被误判成「未返回内容」：
 *   * `null` —— 推理模型（如 glm-4.7-flash）把正文前的思考放进了 reasoning 字段；
 *   * 数组分片 —— 部分模型/兼容层返回 `[{ type: 'text', text: '...' }]`；
 *   * 对象 —— `{ text: '...' }`。
 */
function textFromContent(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        const rec = asRecord(part);
        return typeof rec.text === 'string' ? rec.text : '';
      })
      .join('')
      .trim();
  }
  const rec = asRecord(value);
  return typeof rec.text === 'string' ? rec.text.trim() : '';
}

/** 读取 finish_reason（OpenAI 兼容层在 choices[0]，个别实现放顶层）。 */
function finishReasonOf(payload: unknown): string | undefined {
  const obj = asRecord(payload);
  const choice = asRecord(asArray(obj.choices)[0]);
  const reason = choice.finish_reason ?? obj.finish_reason;
  return typeof reason === 'string' ? reason : undefined;
}

/**
 * Extract generated text from the many shapes Workers AI models return.
 * Older models use `{ response }`; newer / OpenAI-compatible ones use
 * `{ choices: [{ message: { content } }] }`.
 */
export function extractAiText(payload: unknown): string {
  if (typeof payload === 'string') return payload.trim();
  if (payload === null || payload === undefined) return '';

  // 个别模型直接返回分片数组，先拼成字符串再判断。
  if (Array.isArray(payload)) return textFromContent(payload);

  const obj = asRecord(payload);
  const choice = asRecord(asArray(obj.choices)[0]);
  const message = asRecord(choice.message);

  for (const candidate of [
    message.content,
    choice.text,
    obj.response,
    obj.text,
    obj.output_text,
    obj.generated_text,
  ]) {
    const text = textFromContent(candidate);
    if (text) return text;
  }

  // Some bindings wrap the payload in `result`.
  if (obj.result !== undefined && obj.result !== payload) return extractAiText(obj.result);
  return '';
}

/**
 * 推理模型（glm-4.7-flash、gpt-oss 等）会把思维链放在 reasoning 字段里，
 * 而不是 content。单独取出这段文本，用于重试判断与兜底。
 */
export function extractReasoning(payload: unknown): string {
  if (payload === null || payload === undefined || Array.isArray(payload)) return '';

  const obj = asRecord(payload);
  const choice = asRecord(asArray(obj.choices)[0]);
  const message = asRecord(choice.message);

  for (const candidate of [
    message.reasoning_content,
    message.reasoning,
    obj.reasoning_content,
    obj.reasoning,
  ]) {
    const text = textFromContent(candidate);
    if (text) return text;
  }

  if (obj.result !== undefined && obj.result !== payload) return extractReasoning(obj.result);
  return '';
}

/** Normalise flat (Workers AI) and OpenAI-style tool calls into one shape. */
export function extractToolCalls(payload: unknown): AiToolCall[] {
  const obj = asRecord(payload);
  const choice = asRecord(asArray(obj.choices)[0]);
  const message = asRecord(choice.message);

  // Workers AI 与 OpenAI 兼容层可能同时给出扁平 tool_calls 与
  // choices[].message.tool_calls,内容一致;只取其中一份,避免合并成重复调用。
  const flat = asArray(obj.tool_calls);
  const nested = asArray(message.tool_calls);
  const raw: unknown[] =
    flat.length > 0
      ? flat
      : nested.length > 0
        ? nested
        : message.function_call
          ? [{ function: message.function_call }]
          : [];

  const calls: AiToolCall[] = [];
  const seen = new Set<string>();
  raw.forEach((entry, index) => {
    const rec = asRecord(entry);
    const fn = asRecord(rec.function);
    const name = typeof fn.name === 'string' ? fn.name : typeof rec.name === 'string' ? rec.name : '';
    if (!name) return;

    const args = fn.arguments !== undefined ? fn.arguments : rec.arguments;
    const serialised =
      typeof args === 'string'
        ? args
        : args === undefined || args === null
          ? '{}'
          : JSON.stringify(args);
    const key = `${name}\u0000${serialised}`;
    if (seen.has(key)) return;
    seen.add(key);
    const id =
      typeof rec.id === 'string' && rec.id
        ? rec.id
        : `call_${Date.now().toString(36)}_${index}`;
    calls.push({ id, name, arguments: serialised });
  });
  return calls;
}

/* -------------------------------------------------------------- transport */

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(AppError.upstream(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function endpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
}

interface ChatResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: unknown[];
      function_call?: { name?: string; arguments?: string };
    };
  }>;
  response?: unknown;
  tool_calls?: unknown[];
  error?: { message?: string };
}

function extractError(payload: unknown, status: number): string {
  const detail = asRecord(asRecord(payload).error).message;
  return typeof detail === 'string' && detail
    ? `AI 服务返回错误：${detail}`
    : `AI 服务请求失败（HTTP ${status}）`;
}

/**
 * 空正文的报错要能自解释：带上模型、结束原因和 token 用量，
 * 否则用户只能看到「未返回内容」，不知道是截断、模型不可用还是配置问题。
 */
function emptyCompletionMessage(model: string, payload: unknown): string {
  const reason = finishReasonOf(payload);
  const usage = asRecord(asRecord(payload).usage);
  const prompt = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : undefined;
  const completion = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined;
  const details = [
    reason ? `结束原因：${reason}` : '',
    prompt !== undefined || completion !== undefined
      ? `tokens：输入 ${prompt ?? '?'} / 输出 ${completion ?? '?'}`
      : '',
  ]
    .filter(Boolean)
    .join('，');
  const hint =
    reason === 'length'
      ? '模型把 token 预算耗在了推理内容上，请调大「最大 token」，或改用非推理模型（如 @cf/meta/llama-3.3-70b-instruct-fp8-fast）'
      : '请确认该模型支持文本生成，或改用其他模型';
  return `Workers AI（${model}）未返回正文${details ? `（${details}）` : ''}。${hint}`;
}

/**
 * Run one chat completion, optionally with tools.
 * Returns the text and any tool calls; the caller decides whether to loop.
 */
export async function aiChatComplete(
  env: Env,
  messages: ChatMessage[],
  tools?: AiToolDefinition[],
  timeoutMs?: number,
  /** 覆盖设置里的主模型（读图时用独立的视觉模型）。 */
  modelOverride?: string,
  /** 覆盖设置里的最大 token（读图这类需要更长输出的场景）。 */
  maxTokensOverride?: number,
): Promise<AiCompletion> {
  const ai = await readAiSettings(env);
  if (!ai.enabled) throw AppError.badRequest('AI 功能尚未启用，请先在「AI 设置」中开启');
  const modelName = modelOverride?.trim() || ai.model;
  // 覆盖值只用于「这一次调用要写得更长」的场景，仍夹在同一上限内。
  const tokenBudget =
    maxTokensOverride && maxTokensOverride > 0
      ? Math.min(32_000, Math.max(64, Math.round(maxTokensOverride)))
      : ai.maxTokens;
  if (!modelName) throw AppError.badRequest('尚未配置 AI 模型名称');

  // 调用方只在需要更紧的上限时（如工具循环的剩余预算）才传超时，
  // 否则一律用「AI 设置」里的值。
  const callTimeout = timeoutMs ?? ai.timeoutMs;

  if (ai.provider === 'cloudflare') {
    if (!aiBindingAvailable(env) || !env.AI) {
      throw AppError.badRequest('未检测到 Workers AI 绑定，请检查 wrangler.jsonc 或控制台的 AI 绑定');
    }

    const aiBinding = env.AI;
    // 兼容早期版本误存进设置的 UUID 模型名。
    const model = await resolveCloudflareModel(aiBinding, modelName);

    const inputs: Record<string, unknown> = {
      // The binding requires a string content (it rejects null).
      messages: messages.map((message) => ({ ...message, content: message.content ?? '' })),
      temperature: ai.temperature,
      max_tokens: tokenBudget,
    };
    if (tools && tools.length > 0) {
      inputs.tools = tools;
      inputs.tool_choice = 'auto';
    }

    const run = async (maxTokens: number): Promise<unknown> => {
      try {
        return await withTimeout(
          aiBinding.run(model, { ...inputs, max_tokens: maxTokens }),
          callTimeout,
          'Workers AI 请求超时，请稍后重试',
        );
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw AppError.upstream(
          `Workers AI 请求失败：${err instanceof Error ? err.message : '未知错误'}`,
        );
      }
    };

    let payload = await run(tokenBudget);
    let text = extractAiText(payload);
    let toolCalls = extractToolCalls(payload);

    // 推理模型的 reasoning_content 与正文共享 max_tokens。预算被推理耗尽时
    // content 为 null 且 finish_reason 为 'length'，看起来就是「未返回内容」；
    // 这里扩大预算重试一次，而不是直接把失败抛给用户。
    if (!text && toolCalls.length === 0 && finishReasonOf(payload) === 'length') {
      const retryTokens = Math.min(
        REASONING_RETRY_MAX_TOKENS,
        Math.max(REASONING_RETRY_MIN_TOKENS, tokenBudget * 2),
      );
      if (retryTokens > tokenBudget) {
        payload = await run(retryTokens);
        text = extractAiText(payload);
        toolCalls = extractToolCalls(payload);
      }
    }

    if (!text && toolCalls.length === 0) {
      // 极少数推理模型只留下 reasoning。'length' 表示这段内容已被截断，
      // 不能冒充正文返回；其余结束原因说明思考已完整，可以兜底。
      if (finishReasonOf(payload) !== 'length') {
        const reasoning = extractReasoning(payload);
        if (reasoning) return { text: reasoning, toolCalls };
      }
      throw AppError.upstream(emptyCompletionMessage(model, payload));
    }
    const reasoning = extractReasoning(payload);
    return reasoning && reasoning !== text
      ? { text, toolCalls, reasoning }
      : { text, toolCalls };
  }

  if (!ai.apiKey) throw AppError.badRequest('尚未配置 AI API Key，请先在「AI 设置」中填写');

  const base = normalizeAiBaseUrl(env, ai.baseUrl || PROVIDER_BASE[ai.provider]);
  if (!base) throw AppError.badRequest('尚未配置 AI 接口地址（Base URL）');

  const body: Record<string, unknown> = {
    model: modelName,
    messages,
    temperature: ai.temperature,
    max_tokens: tokenBudget,
  };
  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), callTimeout);
  let response: Response;
  let payload: ChatResponse | null = null;
  let bodyError: 'unparsable' | 'timeout' | null = null;
  try {
    response = await fetch(endpoint(base), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${ai.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    // 读取响应体也在同一个超时窗口内：只包 fetch 时，对方发完响应头就不再
    // 发送 body 的话 `response.json()` 会一直挂着，界面表现为「请求卡死」。
    try {
      payload = (await response.json()) as ChatResponse;
    } catch (err) {
      bodyError = isAbortError(err) ? 'timeout' : 'unparsable';
    }
  } catch (err) {
    throw AppError.upstream(
      isAbortError(err) ? 'AI 请求超时，请稍后重试' : '无法连接 AI 服务，请检查接口地址',
    );
  } finally {
    clearTimeout(timer);
  }

  if (bodyError === 'timeout') throw AppError.upstream('AI 请求超时，请稍后重试');
  if (!payload) {
    throw AppError.upstream(`AI 服务返回了无法解析的响应（HTTP ${response.status}）`);
  }

  if (!response.ok) throw AppError.upstream(extractError(payload, response.status));

  const text = extractAiText(payload);
  const toolCalls = extractToolCalls(payload);
  if (!text && toolCalls.length === 0) {
    throw AppError.upstream('AI 服务未返回内容，请稍后重试');
  }
  const reasoning = extractReasoning(payload);
  return reasoning && reasoning !== text
    ? { text, toolCalls, reasoning }
    : { text, toolCalls };
}

/** Send a chat completion to the configured provider and return the text. */
export async function chatComplete(
  env: Env,
  messages: ChatMessage[],
  timeoutMs?: number,
): Promise<string> {
  const { text, toolCalls } = await aiChatComplete(env, messages, undefined, timeoutMs);
  if (!text.trim()) {
    throw AppError.upstream(
      toolCalls.length > 0 ? 'AI 服务只返回了工具调用，未返回文本内容' : 'AI 服务未返回内容，请稍后重试',
    );
  }
  return text.trim();
}

/* --------------------------------------------------------------- streaming */

/**
 * 流式响应的分片静默上限(毫秒),与整体超时是两个概念。
 *
 * 整体超时来自「AI 设置」的 `timeoutMs`(默认 5 分钟),管「一次请求最多等多久」;
 * 这里管「多久没收到任何分片就认为连接已死」。Workers AI 对单次**非流式**请求
 * 另有约 120s 硬上限(`3046 Request timeout`),流式只要分片持续到达就不受它限制,
 * 所以长文成文必须走流式,而不是靠调大整体超时。
 */
export const STREAM_IDLE_TIMEOUT_MS = 90_000;

/** 一个流式分片里的正文 / 思考增量。 */
export interface AiStreamDelta {
  text?: string;
  reasoning?: string;
}

export interface AiStreamOptions {
  /** 整体上限;省略用「AI 设置」里的 `timeoutMs`。 */
  timeoutMs?: number;
  /** 两个分片之间允许的最长静默;默认为 `STREAM_IDLE_TIMEOUT_MS`,且不超过整体上限。 */
  idleTimeoutMs?: number;
  /**
   * 每收到一个正文或思考分片就回调一次。
   * 后台助手用它把「思考过程 + 正文」实时推给前端;回调抛错不应影响上游读取。
   */
  onDelta?: (delta: AiStreamDelta) => void;
}

/** 分片里的文本不能 trim:拆 token 时首尾空格属于正文。 */
function chunkText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        const text = asRecord(part).text;
        return typeof text === 'string' ? text : '';
      })
      .join('');
  }
  const rec = asRecord(value);
  return typeof rec.text === 'string' ? rec.text : '';
}

interface StreamDelta {
  text: string;
  /** 推理模型的思考分片(reasoning_content / reasoning)。 */
  reasoning: string;
  finish?: string;
  error?: string;
  /** 这个分片用的是 `delta` 形态(而不是整段 `message`),用于判断后续该不该忽略 message。 */
  viaDelta: boolean;
}

/**
 * 解析一个 SSE 分片。
 *
 * 兼容三种形态:OpenAI 的 `choices[].delta`、部分兼容层的 `choices[].message`、
 * 以及 Workers AI 老模型的顶层 `{ response }`(增量 token)。
 */
function readStreamDelta(payload: unknown, sawDelta: boolean): StreamDelta {
  const obj = asRecord(payload);
  const choice = asRecord(asArray(obj.choices)[0]);
  const delta = asRecord(choice.delta);
  const message = asRecord(choice.message);

  const fromDelta = chunkText(delta.content);
  let text = fromDelta;
  if (!text) text = chunkText(obj.response) || chunkText(choice.text);
  // 有的兼容层每个分片都重复整段 message.content,只在从未出现 delta 时才采信它。
  if (!text && !sawDelta) text = chunkText(message.content);
  // 思考内容:OpenAI/DeepSeek 用 delta.reasoning_content(部分兼容层叫 reasoning),
  // Workers AI 个别推理模型放在 message 或顶层。
  const deltaReasoning = chunkText(delta.reasoning_content) || chunkText(delta.reasoning);
  const reasoning =
    deltaReasoning ||
    chunkText(obj.reasoning_content) ||
    chunkText(obj.reasoning) ||
    chunkText(message.reasoning_content) ||
    chunkText(message.reasoning);

  const finishRaw = choice.finish_reason ?? obj.finish_reason;
  const errObj = asRecord(obj.error);
  const error =
    typeof obj.error === 'string'
      ? obj.error
      : typeof errObj.message === 'string'
        ? errObj.message
        : typeof obj.detail === 'string'
          ? obj.detail
          : '';

  return {
    text,
    reasoning,
    finish: typeof finishRaw === 'string' && finishRaw ? finishRaw : undefined,
    error: error || undefined,
    // 推理模型会先流 reasoning_content 再流正文;这些分片同样算「有内容」,
    // 否则会把它思考较久误判成卡死。
    viaDelta: Boolean(fromDelta || deltaReasoning),
  };
}

interface PartialToolCall {
  id: string;
  name: string;
  arguments: string;
}

/**
 * 把流式分片里的 tool_calls 增量拼成完整调用。
 *
 * OpenAI 兼容层按 `index` 逐步给参数片段;Workers AI 有些模型把同一片段同时放在
 * `choices[0].delta.tool_calls` 与顶层 `tool_calls`,两处都读会把参数拼成两份,
 * 所以优先 delta,缺失时才退回顶层。
 */
function collectStreamToolCalls(payload: unknown, calls: PartialToolCall[]): void {
  const obj = asRecord(payload);
  const choice = asRecord(asArray(obj.choices)[0]);
  const delta = asRecord(choice.delta);
  const message = asRecord(choice.message);
  const deltaList = asArray(delta.tool_calls);
  const messageList = asArray(message.tool_calls);
  const topList = asArray(obj.tool_calls);
  const fragments = deltaList.length > 0 ? deltaList : messageList.length > 0 ? messageList : topList;
  if (fragments.length === 0) return;

  for (const entry of fragments) {
    const rec = asRecord(entry);
    const fn = asRecord(rec.function);
    const name = typeof fn.name === 'string' ? fn.name : typeof rec.name === 'string' ? rec.name : '';
    const argsRaw = fn.arguments !== undefined ? fn.arguments : rec.arguments;
    const args =
      typeof argsRaw === 'string'
        ? argsRaw
        : argsRaw === undefined || argsRaw === null
          ? ''
          : JSON.stringify(argsRaw);
    const id = typeof rec.id === 'string' ? rec.id : '';
    const index =
      typeof rec.index === 'number' && Number.isInteger(rec.index) && rec.index >= 0
        ? rec.index
        : undefined;

    let target: PartialToolCall | undefined;
    if (index !== undefined) {
      while (calls.length <= index) calls.push({ id: '', name: '', arguments: '' });
      target = calls[index];
    } else if (id) {
      target = calls.find((call) => call.id === id);
    } else if (name) {
      target = calls.find((call) => call.name === name);
    }
    if (!target) {
      // 没有 index / id / name 的片段视为上一个调用的参数续写。
      if (index === undefined && !id && !name && calls.length > 0) {
        target = calls[calls.length - 1] ?? { id: '', name: '', arguments: '' };
      } else {
        target = { id: '', name: '', arguments: '' };
        calls.push(target);
      }
    }
    if (id && !target.id) target.id = id;
    if (name && !target.name) target.name = name;
    target.arguments += args;
  }
}

function isReadableStream(value: unknown): value is ReadableStream {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { getReader?: unknown }).getReader === 'function'
  );
}

interface StreamOutcome {
  text: string;
  finish: string;
  reasoning: string;
  toolCalls: AiToolCall[];
}

/**
 * 读完一整条 SSE 文本流并拼成字符串。
 *
 * `startedAt` 是**整个请求**的开始时刻,不是开始读流的时刻:`aiChatStream` 等待
 * 首个分片的时间也要计入同一个预算,否则「等 90s 才出字 + 再流 300s」会超过
 * 前端等待上限,用户只看到笼统的「请求超时」。
 *
 * `timeoutMs` 是整体上限,`idleMs` 是分片静默上限:推理模型在输出正文前会先流
 * reasoning 分片,那些分片同样会刷新静默计时,所以不会把「想得久」误判成卡死。
 */
async function readTextStream(
  stream: ReadableStream,
  options: {
    startedAt: number;
    timeoutMs: number;
    idleMs: number;
    label: string;
    onDelta?: (delta: AiStreamDelta) => void;
  },
): Promise<StreamOutcome> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const deadline = options.startedAt + options.timeoutMs;
  const timeoutMessage = (): string => {
    const seconds = Math.round(options.timeoutMs / 1000);
    return `${options.label} 流式输出超时（已等待 ${seconds}s），请稍后重试`;
  };
  /** 本次 read 最多等多久,以及到点时该报「整体超时」还是「分片静默」。 */
  const waitBudget = (): { wait: number; message: string } => {
    const left = deadline - Date.now();
    if (left <= 0) {
      throw AppError.upstream(timeoutMessage());
    }
    if (left <= options.idleMs) {
      // 剩余预算比静默上限还短:等一下必然撞整体上限,直接按整体超时报。
      return { wait: left, message: timeoutMessage() };
    }
    return {
      wait: options.idleMs,
      message: `${options.label} 流式输出中断（${Math.round(options.idleMs / 1000)}s 没有新内容），请稍后重试`,
    };
  };

  let buffer = '';
  let rawResponse = '';
  let text = '';
  let reasoning = '';
  let finish = '';
  let sawDelta = false;
  let sawDone = false;
  const partialToolCalls: PartialToolCall[] = [];

  /** 把分片转给调用方;下游写流失败不应该打断上游读取。 */
  const emitDelta = (delta: AiStreamDelta): void => {
    try {
      options.onDelta?.(delta);
    } catch {
      // 忽略:推送失败只影响前端实时显示,最终结果仍会完整返回。
    }
  };

  /** 兼容流式接口实际返回完整 JSON completion 的情况。 */
  const completeJsonText = (): string => {
    try {
      const payload: unknown = JSON.parse(rawResponse.trim());
      if (asArray(asRecord(payload).choices).length === 0) return '';
      const reason = finishReasonOf(payload);
      if (reason !== 'stop' && !sawDone) return '';
      return extractAiText(payload);
    } catch {
      return '';
    }
  };

  const handleLine = (rawLine: string): void => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':') || line.startsWith('event:')) return;
    const data = line.startsWith('data:') ? line.slice(5).trim() : line;
    if (data === '[DONE]') {
      sawDone = true;
      return;
    }
    if (!data) return;
    // 心跳、注释或分片边界处的半截 JSON 直接忽略,不当作错误。
    let payload: unknown;
    try {
      payload = JSON.parse(data);
    } catch {
      return;
    }
    const delta = readStreamDelta(payload, sawDelta);
    if (delta.error) {
      throw AppError.upstream(`AI 服务返回错误：${delta.error}`);
    }
    collectStreamToolCalls(payload, partialToolCalls);
    if (delta.viaDelta) sawDelta = true;
    if (delta.reasoning) {
      reasoning += delta.reasoning;
      emitDelta({ reasoning: delta.reasoning });
    }
    if (delta.text) {
      text += delta.text;
      emitDelta({ text: delta.text });
    }
    if (delta.finish) finish = delta.finish;
  };

  try {
    for (;;) {
      const { wait, message } = waitBudget();
      let chunk: { done: boolean; value?: Uint8Array };
      try {
        chunk = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(AppError.upstream(message)), wait);
          reader.read().then(
            (value) => {
              clearTimeout(timer);
              resolve(value as { done: boolean; value?: Uint8Array });
            },
            (err: unknown) => {
              clearTimeout(timer);
              reject(err);
            },
          );
        });
      } catch (err) {
        // 有些兼容接口先完整送达 JSON 正文,随后才因连接关闭报错。
        // 刷出解码器内部缓冲后,只有 JSON 可完整解析且包含正文时才采纳。
        const trailing = decoder.decode();
        buffer += trailing;
        rawResponse += trailing;
        const recovered = completeJsonText();
        if (recovered) {
          text = recovered;
          finish = 'stop';
          break;
        }
        if (err instanceof AppError) throw err;
        // 上游连接被整体超时 abort 时,read 抛的是 AbortError:按超时报,
        // 不要显示成「流式输出失败」这种没法行动的错误。
        if (isAbortError(err)) throw AppError.upstream(timeoutMessage());
        throw AppError.upstream(
          `${options.label} 流式输出失败：${err instanceof Error ? err.message : '未知错误'}`,
        );
      }

      if (chunk.done) break;
      if (chunk.value) {
        const decoded = decoder.decode(chunk.value, { stream: true });
        buffer += decoded;
        rawResponse += decoded;
      }

      for (;;) {
        const index = buffer.indexOf('\n');
        if (index < 0) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        handleLine(line);
      }
    }
    const trailing = decoder.decode();
    buffer += trailing;
    rawResponse += trailing;
    if (buffer.trim()) handleLine(buffer);
    // 兼容声明 stream=true 但实际返回完整 JSON 的接口。
    const recovered = completeJsonText();
    if (recovered) {
      text = recovered;
      finish = finish || 'stop';
    }
  } catch (err) {
    // 单方面取消上游读取,避免连接悬挂到 Workers AI 自己的超时。
    try {
      await reader.cancel();
    } catch {
      // 已经关闭时 cancel 会抛错,忽略。
    }
    throw err;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // 已 cancel 的流不能再 releaseLock,忽略。
    }
  }

  const toolCalls: AiToolCall[] = partialToolCalls
    .filter((call) => call.name)
    .map((call, index) => ({
      id: call.id || `call_${Date.now().toString(36)}_${index}`,
      name: call.name,
      arguments: call.arguments || '{}',
    }));

  // 不 trim:分段接力生成时,上一段结尾的换行属于正文,不能丢。
  return { text, finish, reasoning, toolCalls };
}

/** 流式结果:除正文外还带回结束原因,调用方据此判断「写完了」还是「被 token 截断」。 */
export interface AiStreamResult {
  /** 原始拼接文本(未 trim)。 */
  text: string;
  /** 上游返回的 finish_reason(`stop` / `length` / ...),拿不到时为空串。 */
  finish: string;
  /** 推理模型的思考内容(拼接后的完整文本);非推理模型为空串。 */
  reasoning: string;
  /** 模型在流式输出里发起的工具调用(拼接完整后的结果)。 */
  toolCalls: AiToolCall[];
}

export interface AiChatStreamOptions extends AiStreamOptions {
  /** 覆盖设置里的 max_tokens;分段生成用较小的输出上限把一次请求限制在可预期时长内。 */
  maxTokens?: number;
  /** 允许模型在流式响应里调用工具(后台助手的取数轮用它,避免非流式 120s 上限)。 */
  tools?: AiToolDefinition[];
}

/**
 * 流式生成一段正文,同时返回结束原因。
 *
 * 分段写作靠它区分「自然收尾」与「撞到本段 token 上限」:后者说明文章还没写完,
 * 前端接着发下一次请求即可,不需要盲猜字数。
 */
export async function aiChatStreamDetailed(
  env: Env,
  messages: ChatMessage[],
  options: AiChatStreamOptions = {},
): Promise<AiStreamResult> {
  const ai = await readAiSettings(env);
  if (!ai.enabled) throw AppError.badRequest('AI 功能尚未启用，请先在「AI 设置」中开启');
  if (!ai.model) throw AppError.badRequest('尚未配置 AI 模型名称');

  const timeoutMs = options.timeoutMs ?? ai.timeoutMs;
  const maxTokens =
    options.maxTokens && options.maxTokens > 0
      ? Math.min(32_000, Math.max(64, Math.round(options.maxTokens)))
      : ai.maxTokens;
  // 静默上限不能超过整体上限,否则整体超时永远先到,静默判断形同虚设。
  const idleMs = options.idleTimeoutMs ?? Math.min(STREAM_IDLE_TIMEOUT_MS, timeoutMs);
  // 整体预算从**进入函数**开始算:等首个分片、读流、解析都在同一个窗口里。
  // 之前只给 readTextStream 计时,「等 90s 才出字 + 再流 300s」会拖到 390s,
  // 前端先按 330s 掐断,用户只能看到一句笼统的「请求超时」。
  const startedAt = Date.now();
  const remainingMs = (): number => Math.max(0, timeoutMs - (Date.now() - startedAt));
  const budgetMessage = (): string => {
    const seconds = Math.round(timeoutMs / 1000);
    return `AI 输出超过 ${seconds} 秒仍未完成，请稍后重试；持续超时可在「AI 设置」里调大请求超时、换用更快的模型或调小「最大 token」`;
  };
  const safeMessages = messages.map((message) => ({ ...message, content: message.content ?? '' }));

  if (ai.provider === 'cloudflare') {
    if (!aiBindingAvailable(env) || !env.AI) {
      throw AppError.badRequest('未检测到 Workers AI 绑定，请检查 wrangler.jsonc 或控制台的 AI 绑定');
    }

    const aiBinding = env.AI;
    const model = await resolveCloudflareModel(aiBinding, ai.model);
    const runModel = aiBinding.run.bind(aiBinding) as unknown as (
      name: string,
      inputs: Record<string, unknown>,
    ) => Promise<unknown>;

    let stream: unknown;
    try {
      // 等首个分片的时间也要算进整体预算:预算比静默上限还短时,直接按超时报。
      const left = remainingMs();
      if (left <= 0) throw AppError.upstream(budgetMessage());
      const firstWait = Math.min(idleMs, left);
      const budgetBound = left <= idleMs;
      const streamInputs: Record<string, unknown> = {
        messages: safeMessages,
        temperature: ai.temperature,
        max_tokens: maxTokens,
        stream: true,
      };
      if (options.tools && options.tools.length > 0) {
        streamInputs.tools = options.tools;
        streamInputs.tool_choice = 'auto';
      }
      stream = await withTimeout(
        runModel(model, streamInputs),
        firstWait,
        budgetBound ? budgetMessage() : 'Workers AI 长时间未开始输出，请稍后重试',
      );
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw AppError.upstream(
        `Workers AI 请求失败：${err instanceof Error ? err.message : '未知错误'}`,
      );
    }

    // 个别模型不支持流式,会直接返回完整对象:退化成一次普通解析。
    if (!isReadableStream(stream)) {
      const text = extractAiText(stream);
      const toolCalls = extractToolCalls(stream);
      if (!text.trim() && toolCalls.length === 0) {
        throw AppError.upstream(emptyCompletionMessage(model, stream));
      }
      const reasoning = extractReasoning(stream);
      try {
        if (text.trim()) options.onDelta?.({ text: text.trim() });
      } catch {
        // 忽略:推送失败不影响最终返回。
      }
      return {
        text: text.trim(),
        finish: finishReasonOf(stream) || 'stop',
        reasoning,
        toolCalls,
      };
    }

    const outcome = await readTextStream(stream, {
      startedAt,
      timeoutMs,
      idleMs,
      label: `Workers AI（${model}）`,
      onDelta: options.onDelta,
    });
    if (outcome.text.trim() || outcome.toolCalls.length > 0) return outcome;
    throw AppError.upstream(
      outcome.finish === 'length'
        ? `Workers AI（${model}）流式输出被截断：token 预算用尽但没有正文，请调大「最大 token」或改用非推理模型`
        : `Workers AI（${model}）流式输出没有正文，请稍后重试或更换模型`,
    );
  }

  if (!ai.apiKey) throw AppError.badRequest('尚未配置 AI API Key，请先在「AI 设置」中填写');

  const base = normalizeAiBaseUrl(env, ai.baseUrl || PROVIDER_BASE[ai.provider]);
  if (!base) throw AppError.badRequest('尚未配置 AI 接口地址（Base URL）');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remainingMs());
  try {
    let response: Response;
    try {
      const body: Record<string, unknown> = {
        model: ai.model,
        messages: safeMessages,
        temperature: ai.temperature,
        max_tokens: maxTokens,
        stream: true,
      };
      if (options.tools && options.tools.length > 0) {
        body.tools = options.tools;
        body.tool_choice = 'auto';
      }
      response = await fetch(endpoint(base), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${ai.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      throw AppError.upstream(
        err instanceof Error && err.name === 'AbortError'
          ? budgetMessage()
          : '无法连接 AI 服务，请检查接口地址',
      );
    }

    if (!response.ok) {
      const raw = await response.text().catch(() => '');
      let payload: unknown = {};
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = { error: { message: raw.slice(0, 200) } };
      }
      throw AppError.upstream(extractError(payload, response.status));
    }
    if (!response.body) throw AppError.upstream('AI 服务未返回可读的流式内容');

    const outcome = await readTextStream(response.body, {
      startedAt,
      timeoutMs,
      idleMs,
      label: ai.model || 'AI 服务',
      onDelta: options.onDelta,
    });
    if (outcome.text.trim() || outcome.toolCalls.length > 0) return outcome;
    throw AppError.upstream(
      outcome.finish === 'length'
        ? 'AI 服务流式输出被截断：token 预算用尽但没有正文，请调大「最大 token」或改用非推理模型'
        : 'AI 服务未返回内容，请稍后重试',
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 流式生成一段正文(不带工具调用),聚合后一次性返回。
 *
 * 用途:长文写作。工具循环里的取数轮仍走 `aiChatComplete`(需要结构化的
 * tool_calls),最后一轮成文改用这里,绕开 Workers AI 非流式请求约 120s 的
 * `3046 Request timeout`。需要知道「是否写完」时用 `aiChatStreamDetailed`。
 */
export async function aiChatStream(
  env: Env,
  messages: ChatMessage[],
  options: AiChatStreamOptions = {},
): Promise<string> {
  const result = await aiChatStreamDetailed(env, messages, options);
  return result.text.trim();
}

interface ModelsResponse {
  data?: Array<{ id?: string }>;
  error?: { message?: string };
}

/** A pickable model: `id` is the callable value, `label` is what users see. */
export interface AiModelOption {
  id: string;
  label: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Workers AI 模型目录里 `id` 是内部 UUID（`fd81c856-07a9-…`），真正可调用的名字是
 * `name`（`@cf/meta/llama-3.3-…`）。误把 UUID 当模型名保存下来，调用时必然失败，
 * 所以这里统一取可调用的名字：`id` 是 UUID 时用 `name`，否则优先用 `id`。
 */
export function cloudflareModelId(entry: { id?: unknown; name?: unknown }): string {
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  if (UUID_RE.test(id)) return name || id;
  return id || name;
}

/**
 * 早期版本把目录里的 UUID 存进了 `settings.ai.model`，这类值无法直接调用。
 * 保存的模型名是 UUID 时，回查目录换成可调用的名字；查不到就原样返回，
 * 让后续调用按原值报错，而不是悄悄换成别的模型。
 */
export async function resolveCloudflareModel(ai: Ai, model: string): Promise<string> {
  const value = model.trim();
  if (!UUID_RE.test(value)) return value;
  try {
    const list = await withTimeout(
      ai.models({ task: 'Text Generation' }),
      MODELS_TIMEOUT_MS,
      '获取模型列表超时，请稍后重试',
    );
    for (const entry of list) {
      if (typeof entry.id === 'string' && entry.id === value) return cloudflareModelId(entry);
    }
  } catch {
    // 目录不可用时保留原值，让调用侧给出真实报错。
  }
  return value;
}

/**
 * 模型的可读名称。
 *
 * 传进来的 `id` 已经过 `cloudflareModelId()` 归一化为可调用的模型名；
 * `name` 若已是短名就直接展示，否则从 id 去掉 `@cf/` 前缀。
 */
export function modelLabel(id: string, name?: string): string {
  const short = name?.trim();
  if (short && !short.startsWith('@') && short !== id) return short;
  return id.replace(/^@cf\//, '');
}

/** Fetch the provider's model catalogue. Workers AI uses the binding. */
export async function listAiModels(
  env: Env,
  override?: { provider?: AiSettings['provider']; baseUrl?: string },
): Promise<AiModelOption[]> {
  const ai = await readAiSettings(env);
  const provider = override?.provider ?? ai.provider;

  if (provider === 'cloudflare') {
    if (!aiBindingAvailable(env) || !env.AI) {
      throw AppError.badRequest('未检测到 Workers AI 绑定,请检查 wrangler.jsonc 或控制台的 AI 绑定');
    }
    try {
      const list = await withTimeout(
        env.AI.models({ task: 'Text Generation' }),
        MODELS_TIMEOUT_MS,
        '获取模型列表超时,请稍后重试',
      );
      const byId = new Map<string, AiModelOption>();
      for (const entry of list) {
        // 目录里的 id 是内部 UUID，可调用的模型名在 name 上。
        const id = cloudflareModelId(entry);
        if (!id || byId.has(id)) continue;
        byId.set(id, { id, label: modelLabel(id, entry.name) });
      }
      const options = [...byId.values()].sort((a, b) => a.label.localeCompare(b.label));
      if (options.length > 0) return options;
    } catch {
      // Fall through to the curated list so the settings page stays usable.
    }
    return CLOUDFLARE_FALLBACK_MODELS.map((id) => ({ id, label: modelLabel(id) }));
  }

  if (!ai.apiKey) throw AppError.badRequest('请先填写并保存 API Key，再获取模型列表');

  const base = normalizeAiBaseUrl(
    env,
    (override?.baseUrl ?? '').trim() || ai.baseUrl || PROVIDER_BASE[provider],
  );
  if (!base) throw AppError.badRequest('尚未配置接口地址（Base URL）');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODELS_TIMEOUT_MS);
  let response: Response;
  let payload: ModelsResponse | null = null;
  let bodyTimeout = false;
  try {
    response = await fetch(`${base.replace(/\/+$/, '')}/models`, {
      headers: { authorization: `Bearer ${ai.apiKey}` },
      signal: controller.signal,
    });
    try {
      // 读取 body 同样受这次超时约束。
      payload = (await response.json()) as ModelsResponse;
    } catch (err) {
      bodyTimeout = isAbortError(err);
    }
  } catch (err) {
    throw AppError.upstream(
      isAbortError(err) ? '获取模型列表超时，请稍后重试' : '无法连接 AI 服务，请检查接口地址',
    );
  } finally {
    clearTimeout(timer);
  }

  if (bodyTimeout) throw AppError.upstream('获取模型列表超时，请稍后重试');
  if (!payload) {
    throw AppError.upstream(`AI 服务返回了无法解析的响应（HTTP ${response.status}）`);
  }
  if (!response.ok) {
    const detail = asRecord(asRecord(payload).error).message;
    throw AppError.upstream(
      `获取模型列表失败：${typeof detail === 'string' && detail ? detail : `HTTP ${response.status}`}`,
    );
  }

  const ids = Array.from(
    new Set(
      asArray(asRecord(payload).data)
        .map((entry) => asRecord(entry).id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ).sort((a, b) => a.localeCompare(b));
  if (ids.length === 0) throw AppError.upstream('AI 服务未返回任何可用模型');
  // OpenAI 兼容接口只给出 id,直接用 id 作为展示名。
  return ids.map((id) => ({ id, label: id }));
}
