import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateArticleInSegments } from '../src/lib/ai-article';

interface ReqBody {
  partial?: string;
  index?: number;
  contentMd?: string;
}

function okResponse(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('generateArticleInSegments', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('按段接力请求,把已写内容作为 partial,直到 complete', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const bodies: ReqBody[] = [];
    const replies = [
      { text: '第一段\n', complete: false },
      { text: '\n第二段\n', complete: false },
      { text: '\n收尾。', complete: true },
    ];
    let call = 0;
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as ReqBody);
      const reply = replies[call] ?? { text: '', complete: true };
      call += 1;
      return okResponse({ ...reply, mode: 'content', index: call - 1 });
    });

    const progress: Array<{ text: string; segment: number }> = [];
    const result = await generateArticleInSegments({
      title: '测试标题',
      contentMd: '参考资料',
      onProgress: (text, segment) => progress.push({ text, segment }),
    });

    expect(result).toEqual({
      text: '第一段\n\n第二段\n\n收尾。',
      complete: true,
      segments: 3,
    });
    expect(bodies.map((body) => body.partial)).toEqual(['', '第一段\n', '第一段\n\n第二段\n']);
    expect(bodies.map((body) => body.index)).toEqual([0, 1, 2]);
    // 参考资料只在第一段带;后面靠 partial 续写。
    expect(bodies[0]?.contentMd).toBe('参考资料');
    expect(progress).toHaveLength(3);
    expect(progress[2]).toEqual({ text: '第一段\n\n第二段\n\n收尾。', segment: 3 });
  });

  it('本段没有产出时停止,避免无限请求', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    let call = 0;
    vi.stubGlobal('fetch', async () => {
      call += 1;
      return okResponse({ text: '   ', complete: false, mode: 'content', index: call - 1 });
    });

    const result = await generateArticleInSegments({ title: '空回复' });
    expect(call).toBe(1);
    expect(result.complete).toBe(false);
    expect(result.segments).toBe(1);
  });

  it('到达分段上限后停止并标记未完成', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    vi.stubGlobal('fetch', async () =>
      okResponse({ text: '一段', complete: false, mode: 'content', index: 0 }),
    );

    const result = await generateArticleInSegments({ title: '上限', maxSegments: 2 });
    expect(result.segments).toBe(2);
    expect(result.complete).toBe(false);
    expect(result.text).toBe('一段一段');
  });
});
