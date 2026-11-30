import { describe, expect, it } from 'vitest';
import type { Env } from '../functions/lib/env';
import { aiImageReady } from '../functions/lib/ai';
import {
  isRetryableImageError,
  parseImageResponse,
  resolveImageEndpoint,
} from '../functions/lib/image-gen';
import { AppError } from '../functions/lib/errors';
import { AI_DEFAULTS } from '../shared/settings-defaults';

function fakeEnv(overrides: Partial<Env> = {}): Env {
  return { ENVIRONMENT: 'production', ...overrides } as unknown as Env;
}

describe('parseImageResponse', () => {
  it('读取 OpenAI 的 b64_json', () => {
    expect(parseImageResponse({ data: [{ b64_json: 'AAA', revised_prompt: '猫' }] })).toEqual({
      base64: 'AAA',
      revisedPrompt: '猫',
    });
  });

  it('读取 OpenAI 的 URL 形态', () => {
    expect(parseImageResponse({ data: [{ url: 'https://x.test/a.png' }] })).toEqual({
      url: 'https://x.test/a.png',
    });
  });

  it('读取 Workers AI 的 image 字段', () => {
    expect(parseImageResponse({ image: 'data:image/png;base64,QUJD' })).toEqual({
      base64: 'QUJD',
    });
  });

  it('兼容 images / output 数组与嵌套 result', () => {
    expect(parseImageResponse({ images: ['https://x.test/b.png'] })).toEqual({
      url: 'https://x.test/b.png',
    });
    expect(parseImageResponse({ result: { output: [{ b64_json: 'ZZZ' }] } })).toEqual({
      base64: 'ZZZ',
    });
  });

  it('没有图片时返回空对象', () => {
    expect(parseImageResponse({ ok: true })).toEqual({});
    expect(parseImageResponse(null)).toEqual({});
  });
});

describe('aiImageReady', () => {
  it('未开启生图时不可用', () => {
    expect(aiImageReady(fakeEnv(), { ...AI_DEFAULTS })).toBe(false);
  });

  it('Cloudflare 通道要求有 AI 绑定', () => {
    const settings = {
      ...AI_DEFAULTS,
      imageEnabled: true,
      imageProvider: 'cloudflare' as const,
    };
    expect(aiImageReady(fakeEnv(), settings)).toBe(false);
    expect(
      aiImageReady(fakeEnv({ AI: { run: async () => ({}) } as unknown as Env['AI'] }), settings),
    ).toBe(true);
  });

  it('OpenAI 兼容通道要求填了 Key', () => {
    const base = { ...AI_DEFAULTS, imageEnabled: true, imageProvider: 'openai' as const };
    expect(aiImageReady(fakeEnv(), base)).toBe(false);
    expect(aiImageReady(fakeEnv(), { ...base, imageApiKey: 'sk-test' })).toBe(true);
  });
});

describe('isRetryableImageError', () => {
  it('网关/限流类上游错误可以重试', () => {
    expect(isRetryableImageError(AppError.upstream('生图服务返回错误：HTTP 502'))).toBe(true);
    expect(isRetryableImageError(new AppError('RATE_LIMITED', '请求过于频繁'))).toBe(true);
  });

  it('超时已经等满预算，不再重试', () => {
    expect(isRetryableImageError(AppError.upstream('生图请求超时，请稍后重试'))).toBe(false);
  });

  it('参数/体积/格式类错误重试也没用', () => {
    expect(isRetryableImageError(AppError.badRequest('尚未配置生图接口地址'))).toBe(false);
    expect(isRetryableImageError(AppError.payloadTooLarge('生图结果超过 8MB 限制'))).toBe(false);
    expect(isRetryableImageError(new Error('boom'))).toBe(false);
  });
});

describe('resolveImageEndpoint', () => {
  it('为 OpenAI 自动拼接 /images/generations', () => {
    const endpoint = resolveImageEndpoint(fakeEnv(), {
      ...AI_DEFAULTS,
      imageProvider: 'openai',
      imageBaseUrl: 'https://api.example.com/v1',
    });
    expect(endpoint).toBe('https://api.example.com/v1/images/generations');
  });

  it('已经写到 /images/generations 时不重复拼接', () => {
    const endpoint = resolveImageEndpoint(fakeEnv(), {
      ...AI_DEFAULTS,
      imageProvider: 'custom',
      imageBaseUrl: 'https://api.example.com/v1/images/generations',
    });
    expect(endpoint).toBe('https://api.example.com/v1/images/generations');
  });
});
