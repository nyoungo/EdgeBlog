/**
 * 生图服务：把「后台 AI 设置 → 生图 API」翻译成一次真实的图片生成调用。
 *
 * 支持两种通道：
 *   * `cloudflare` —— Workers AI 绑定（默认 flux-1-schnell），无需 Key；
 *   * `openai` / `custom` —— OpenAI 兼容的 `/images/generations` 接口。
 *
 * 生成的图片统一按文件魔数判定格式，再写入 R2 与 `media` 表，与手动上传
 * 的图片同等对待，可直接用于文章封面或正文配图。
 */
import type { AiImageProvider, AiSettings } from '@shared/types';
import type { Env } from './env';
import { aiImageReady, normalizeAiBaseUrl, readAiSettings } from './ai';
import { AppError } from './errors';
import { isAbortError, withTimeout } from './deadline';
import { IMAGE_MAX_SIZE, sniffImageMime } from './media-file';
import { downloadRemote, storeImageInMedia, type IngestedImage } from './media-ingest';
import { readImageSize } from './image-size';

/** 兼容接口的默认地址；自定义服务必须自己填。 */
const OPENAI_IMAGE_BASE = 'https://api.openai.com/v1';
const IMAGES_PATH = '/images/generations';

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** `data:image/png;base64,...` 只取分号后的正文。 */
function stripDataUrl(value: string): string {
  const index = value.indexOf('base64,');
  return index >= 0 ? value.slice(index + 'base64,'.length) : value;
}

/**
 * 把各家返回的图片载荷归一化成 `{ base64 }` 或 `{ url }`。
 *
 * 兼容形态：
 *   * OpenAI —— `{ data: [{ b64_json | url, revised_prompt }] }`
 *   * Cloudflare —— `{ image: '<base64>' }`，也兼容直接返回字符串
 *   * 一些兼容层 —— `{ images: [...] }` / `{ output: [...] }` / 顶层 `{ url }`
 */
export interface ParsedImageResponse {
  base64?: string;
  url?: string;
  revisedPrompt?: string;
}

export function parseImageResponse(payload: unknown): ParsedImageResponse {
  if (typeof payload === 'string') {
    const value = payload.trim();
    if (!value) return {};
    return /^https?:\/\//i.test(value) ? { url: value } : { base64: stripDataUrl(value) };
  }
  if (Array.isArray(payload)) {
    for (const entry of payload) {
      const parsed = parseImageResponse(entry);
      if (parsed.base64 || parsed.url) return parsed;
    }
    return {};
  }

  const obj = asRecord(payload);
  const revised =
    asText(obj.revised_prompt) || asText(asRecord(asArray(obj.data)[0]).revised_prompt);

  const entry = (value: unknown): ParsedImageResponse | null => {
    if (typeof value === 'string') {
      const parsed = parseImageResponse(value);
      if (parsed.base64 || parsed.url) return { ...parsed, revisedPrompt: revised || undefined };
      return null;
    }
    const rec = asRecord(value);
    const b64 = asText(rec.b64_json) || asText(rec.base64) || asText(rec.image);
    if (b64) return { base64: stripDataUrl(b64), revisedPrompt: revised || undefined };
    const url = asText(rec.url);
    if (url) return { url, revisedPrompt: revised || undefined };
    return null;
  };

  for (const candidate of [obj.data, obj.images, obj.output]) {
    for (const item of asArray(candidate)) {
      const parsed = entry(item);
      if (parsed) return parsed;
    }
  }

  const direct = entry(obj);
  if (direct) return direct;

  // Workers AI 偶尔把结果包一层 result。
  if (obj.result !== undefined && obj.result !== payload) return parseImageResponse(obj.result);
  return {};
}

function decodeBase64(base64: string): Uint8Array {
  const clean = stripDataUrl(base64).replace(/\s+/g, '');
  if (!clean) throw AppError.upstream('生图服务返回了空的图片数据');
  // 先按 base64 长度估算体积（约 4/3），避免为一个超大图分配缓冲区。
  if (clean.length > Math.ceil((IMAGE_MAX_SIZE * 4) / 3) + 4) {
    throw AppError.payloadTooLarge('生图结果超过 8MB 限制，请调小尺寸后重试');
  }
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** 从 `1024x1024` 这类值里取宽高；不合法就交给接口自己决定。 */
function parseSize(size: string): { width: number; height: number } | null {
  const match = /^(\d{2,5})\s*[x×*]\s*(\d{2,5})$/i.exec(size.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!width || !height) return null;
  return { width, height };
}

/** 生图接口地址：允许直接填到 `/images/generations`，否则自动拼接。 */
export function resolveImageEndpoint(env: Env, ai: AiSettings): string {
  const configured = ai.imageBaseUrl.trim();
  const fallback = ai.imageProvider === 'openai' ? OPENAI_IMAGE_BASE : '';
  const base = normalizeAiBaseUrl(env, configured || fallback);
  if (!base) throw AppError.badRequest('尚未配置生图接口地址（Base URL）');
  const trimmed = base.replace(/\/+$/, '');
  if (trimmed.endsWith(IMAGES_PATH)) return trimmed;
  return `${trimmed}${IMAGES_PATH}`;
}

function assertImageReady(env: Env, ai: AiSettings): void {
  if (!ai.imageEnabled) {
    throw AppError.badRequest('生图功能尚未启用，请先在「AI 设置 → 生图 API」中开启');
  }
  if (!ai.imageModel.trim()) {
    throw AppError.badRequest('尚未配置生图模型名称');
  }
  if (!aiImageReady(env, ai)) {
    throw AppError.badRequest(
      ai.imageProvider === 'cloudflare'
        ? '未检测到 Workers AI 绑定，无法使用 Cloudflare 生图'
        : '尚未配置生图 API Key，请先在「AI 设置 → 生图 API」中填写',
    );
  }
}

export interface GeneratedImage {
  bytes: Uint8Array;
  mime: string;
  width: number | null;
  height: number | null;
  provider: AiImageProvider;
  model: string;
  revisedPrompt?: string;
}

export interface GenerateImageOptions {
  /** 覆盖设置里的 `imageSize`，形如 `1024x1024`。 */
  size?: string;
  /** 覆盖设置里的 `imageTimeoutMs`。 */
  timeoutMs?: number;
  /**
   * 失败重试次数（不含首次），上限 3。
   *
   * 只对「快速失败」的上游错误（网关 5xx、限流、下载中断）重试；超时本身已经
   * 等满了预算，再重试一次就可能顶穿定时任务的 Cron 墙钟，所以不重试。
   */
  retries?: number;
}

/** 生成过程中的短暂停，给上游一次恢复机会。 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 是否值得重试。
 *
 * 上游错误与限流通常是瞬时的；参数错误、图片超大、格式不支持重试也没用。
 * 超时文案要排除——那一次已经把「单次请求最多等多久」耗光了。
 */
export function isRetryableImageError(err: unknown): boolean {
  if (!(err instanceof AppError)) return false;
  if (err.code !== 'UPSTREAM_ERROR' && err.code !== 'RATE_LIMITED') return false;
  return !/超时/.test(err.message);
}

/** 用 Workers AI 绑定生成图片。 */
async function generateViaCloudflare(
  env: Env,
  ai: AiSettings,
  prompt: string,
  size: string,
  timeoutMs: number,
): Promise<GeneratedImage> {
  if (!env.AI || typeof env.AI.run !== 'function') {
    throw AppError.badRequest('未检测到 Workers AI 绑定，无法使用 Cloudflare 生图');
  }
  const model = ai.imageModel.trim();
  const dimensions = parseSize(size);
  const inputs: Record<string, unknown> = { prompt };
  if (dimensions) {
    inputs.width = dimensions.width;
    inputs.height = dimensions.height;
  }
  // flux 系列要求 steps 在 1–8；其它模型不传，交给服务端默认值。
  if (model.includes('flux')) inputs.steps = 4;

  let payload: unknown;
  try {
    payload = await withTimeout(
      async () => (await env.AI!.run(model, inputs)) as unknown,
      timeoutMs,
      '生图请求超时，请稍后重试',
    );
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw AppError.upstream(
      `生图请求失败：${err instanceof Error ? err.message : '未知错误'}`,
    );
  }

  const parsed = parseImageResponse(payload);
  if (!parsed.base64 && !parsed.url) {
    throw AppError.upstream(`生图模型（${model}）没有返回图片，请确认模型支持文生图`);
  }

  const bytes = parsed.base64
    ? decodeBase64(parsed.base64)
    : (await downloadRemote(parsed.url!, { imageOnly: true, maxSize: IMAGE_MAX_SIZE })).bytes;
  return finishImage(bytes, ai.imageProvider, model, parsed.revisedPrompt);
}

/** 用 OpenAI 兼容的 `/images/generations` 生成图片。 */
async function generateViaOpenAiCompatible(
  env: Env,
  ai: AiSettings,
  prompt: string,
  size: string,
  timeoutMs: number,
): Promise<GeneratedImage> {
  const endpoint = resolveImageEndpoint(env, ai);
  const model = ai.imageModel.trim();
  const body: Record<string, unknown> = { model, prompt, n: 1 };
  if (size.trim()) body.size = size.trim();

  const { response, payload } = await withTimeout(
    async (signal) => {
      let res: Response;
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          signal,
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${ai.imageApiKey.trim()}`,
          },
          body: JSON.stringify(body),
        });
      } catch (err) {
        if (isAbortError(err)) throw err;
        throw AppError.upstream('无法连接生图服务，请检查接口地址');
      }

      let data: unknown = null;
      try {
        // 读取 body 同样计入超时：只包 fetch 时对方发完响应头就可能一直挂着。
        data = (await res.json()) as unknown;
      } catch (err) {
        if (isAbortError(err)) throw err;
        data = null;
      }
      return { response: res, payload: data };
    },
    timeoutMs,
    '生图请求超时，请稍后重试',
  );

  if (!response.ok) {
    const detail = asRecord(asRecord(payload).error).message;
    throw AppError.upstream(
      `生图服务返回错误：${typeof detail === 'string' && detail ? detail : `HTTP ${response.status}`}`,
    );
  }
  if (!payload) throw AppError.upstream('生图服务返回了无法解析的响应');

  const parsed = parseImageResponse(payload);
  if (!parsed.base64 && !parsed.url) {
    throw AppError.upstream(`生图模型（${model}）没有返回图片，请确认模型名称与服务商支持文生图`);
  }

  const bytes = parsed.base64
    ? decodeBase64(parsed.base64)
    : (
        await downloadRemote(parsed.url!, {
          imageOnly: true,
          maxSize: IMAGE_MAX_SIZE,
          maxSizeMessage: '生图结果超过 8MB 限制',
        })
      ).bytes;
  return finishImage(bytes, ai.imageProvider, model, parsed.revisedPrompt);
}

function finishImage(
  bytes: Uint8Array,
  provider: AiImageProvider,
  model: string,
  revisedPrompt?: string,
): GeneratedImage {
  if (bytes.byteLength === 0) throw AppError.upstream('生图服务返回了空图片');
  if (bytes.byteLength > IMAGE_MAX_SIZE) {
    throw AppError.payloadTooLarge('生图结果超过 8MB 限制，请调小尺寸后重试');
  }
  // 不信任服务端声明的格式，按文件魔数判定。
  const mime = sniffImageMime(bytes);
  if (!mime) {
    throw AppError.unsupportedMedia('生图结果不是可识别的图片格式（支持 JPG / PNG / WebP / GIF）');
  }
  const size = readImageSize(bytes);
  return {
    bytes,
    mime,
    width: size?.width ?? null,
    height: size?.height ?? null,
    provider,
    model,
    revisedPrompt,
  };
}

/** 按当前「生图 API」设置生成一张图片（不落库）。 */
export async function generateImage(
  env: Env,
  prompt: string,
  options: GenerateImageOptions = {},
): Promise<GeneratedImage> {
  const ai = await readAiSettings(env);
  assertImageReady(env, ai);

  const clean = prompt.trim().slice(0, 2000);
  if (!clean) throw AppError.badRequest('请提供画面描述');
  const size = (options.size ?? ai.imageSize).trim();
  const timeoutMs = options.timeoutMs ?? ai.imageTimeoutMs;
  const attempts = Math.max(1, Math.min(4, (options.retries ?? 1) + 1));

  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return ai.imageProvider === 'cloudflare'
        ? await generateViaCloudflare(env, ai, clean, size, timeoutMs)
        : await generateViaOpenAiCompatible(env, ai, clean, size, timeoutMs);
    } catch (err) {
      lastError = err;
      if (attempt === attempts - 1 || !isRetryableImageError(err)) throw err;
      await sleep(1_000 * (attempt + 1));
    }
  }
  // 循环只会在每次都被 throw 时走到这里。
  throw lastError instanceof Error ? lastError : AppError.upstream('生图失败，请稍后重试');
}

export interface StoredGeneratedImage extends IngestedImage {
  width: number | null;
  height: number | null;
  provider: AiImageProvider;
  model: string;
  revisedPrompt?: string;
}

/** 生成图片并存入媒体库，返回可直接使用的地址与尺寸。 */
export async function generateImageToMedia(
  env: Env,
  prompt: string,
  options: GenerateImageOptions & { filename?: string } = {},
): Promise<StoredGeneratedImage> {
  const image = await generateImage(env, prompt, options);
  const filename = options.filename?.trim() || 'generated-image';
  const stored = await storeImageInMedia(env, image.bytes, image.mime, filename);
  return {
    ...stored,
    width: image.width,
    height: image.height,
    provider: image.provider,
    model: image.model,
    revisedPrompt: image.revisedPrompt,
  };
}
