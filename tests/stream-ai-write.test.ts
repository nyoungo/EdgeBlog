import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_WRITE_TIMEOUT_MS, streamAiWrite } from '../src/lib/ai-chat';
import type { AiArticleWritingProgress, AiArticleWriteResult } from '../shared/types';

const RESULT: AiArticleWriteResult = {
  text: '正文内容。',
  complete: true,
  segments: 2,
  imageUrls: ['/media/a.png'],
  coverUrl: null,
  postId: 9,
  slug: 'draft-slug',
  title: '标题',
  notes: [],
};

function sseResponse(events: unknown[], split = false): Response {
  const encoder = new TextEncoder();
  const payloads = events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
  const pieces = split ? payloads.join('').match(/[\s\S]{1,19}/g) ?? [] : payloads;
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= pieces.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(pieces[index]));
      index += 1;
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('streamAiWrite', () => {
  it('把 writing 进度逐条回调给前端，并在 done 时返回结果', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const progress: AiArticleWritingProgress[] = [
      { stage: 'draft', segment: 1, text: '第一段', detail: '正在写第 1 段' },
      { stage: 'illustrate', imageUrls: ['/media/a.png'], detail: '配图 1/1' },
    ];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      expect(url).toBe('/api/ai/write/stream');
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseResponse(
        [
          ...progress.map((item) => ({ type: 'writing', progress: item })),
          { type: 'done', result: RESULT },
        ],
        true,
      );
    });

    const seen: AiArticleWritingProgress[] = [];
    const result = await streamAiWrite({
      title: '标题',
      sourceMd: '参考资料',
      illustrationCount: 2,
      persist: false,
      onProgress: (item) => seen.push(item),
    });

    expect(result).toEqual(RESULT);
    expect(seen).toEqual(progress);
    expect(bodies[0]).toMatchObject({
      title: '标题',
      sourceMd: '参考资料',
      illustrationCount: 2,
      persist: false,
    });
  });

  it('服务端报错事件会抛错', async () => {
    vi.stubGlobal('fetch', async () =>
      sseResponse([{ type: 'error', message: 'AI 调用失败' }]),
    );

    await expect(streamAiWrite({ title: '标题' })).rejects.toThrow('AI 调用失败');
  });

  it('没有收到 done 就结束视为连接中断', async () => {
    vi.stubGlobal('fetch', async () =>
      sseResponse([{ type: 'writing', progress: { stage: 'draft', text: '写了一半' } }]),
    );

    await expect(streamAiWrite({ title: '标题' })).rejects.toThrow('AI 连接中断');
  });

  it('前端等待上限比服务端 12 分钟预算更长', () => {
    expect(AI_WRITE_TIMEOUT_MS).toBeGreaterThan(720_000);
  });
});
