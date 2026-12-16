import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendArticleImages, generateArticleInSegments } from '../src/lib/ai-article';

interface ReqBody {
  partial?: string;
  index?: number;
  contentMd?: string;
}

/** 构造一条 SSE 响应:每个事件写成 `data: <JSON>\n\n`,可按 chunks 拆开推送。 */
function sseResponse(events: unknown[], split = false): Response {
  const encoder = new TextEncoder();
  const payloads = events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
  if (!split) payloads.push('data: [DONE]\n\n');
  const pieces = split ? payloads.join('').match(/[\s\S]{1,17}/g) ?? [] : payloads;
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

function segmentReply(
  reply: { text: string; complete: boolean },
  index: number,
  thinking = '',
): unknown[] {
  const events: unknown[] = [];
  if (thinking) events.push({ type: 'thinking', text: thinking });
  if (reply.text) events.push({ type: 'content', text: reply.text });
  events.push({
    type: 'done',
    result: { text: reply.text, mode: 'content', complete: reply.complete, index },
  });
  return events;
}

describe('generateArticleInSegments', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('按段接力请求,把已写内容作为 partial,直到 complete', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const bodies: ReqBody[] = [];
    const urls: string[] = [];
    const replies = [
      { text: '第一段\n', complete: false },
      { text: '\n第二段\n', complete: false },
      { text: '\n收尾。', complete: true },
    ];
    let call = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      urls.push(url);
      bodies.push(JSON.parse(String(init?.body)) as ReqBody);
      const reply = replies[call] ?? { text: '', complete: true };
      const events = segmentReply(reply, call, call === 0 ? '先列提纲' : '');
      call += 1;
      // 分片切碎推入,验证跨 chunk 的 SSE 事件解析。
      return sseResponse(events, call === 1);
    });

    const progress: Array<{ text: string; segment: number }> = [];
    const deltas: Array<{ text: string; segment: number }> = [];
    const thoughts: Array<{ delta: string; segment: number }> = [];
    const result = await generateArticleInSegments({
      title: '测试标题',
      contentMd: '参考资料',
      onProgress: (text, segment) => progress.push({ text, segment }),
      onDelta: (text, segment) => deltas.push({ text, segment }),
      onThinking: (delta, segment) => thoughts.push({ delta, segment }),
    });

    expect(urls.every((url) => url === '/api/ai/generate/stream')).toBe(true);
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
    expect(deltas[0]).toEqual({ text: '第一段\n', segment: 1 });
    expect(thoughts).toEqual([{ delta: '先列提纲', segment: 1 }]);
  });

  it('本段没有产出时停止,避免无限请求', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    let call = 0;
    vi.stubGlobal('fetch', async () => {
      const index = call;
      call += 1;
      return sseResponse(segmentReply({ text: '   ', complete: false }, index));
    });

    const result = await generateArticleInSegments({ title: '空回复' });
    expect(call).toBe(1);
    expect(result.complete).toBe(false);
    expect(result.segments).toBe(1);
  });

  it('到达分段上限后停止并标记未完成', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    vi.stubGlobal('fetch', async () =>
      sseResponse(segmentReply({ text: '一段', complete: false }, 0)),
    );

    const result = await generateArticleInSegments({ title: '上限', maxSegments: 2 });
    expect(result.segments).toBe(2);
    expect(result.complete).toBe(false);
    expect(result.text).toBe('一段一段');
  });

  it('续写段整段重复已有正文时停止，不死循环', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const prior = '这是一段已经写好的、长度超过二十个字的正文内容，用来验证重复检测。';
    let call = 0;
    vi.stubGlobal('fetch', async () => {
      call += 1;
      const text = call === 1 ? prior : `${prior}。`;
      return sseResponse(segmentReply({ text, complete: false }, call - 1));
    });

    const result = await generateArticleInSegments({ title: '重复' });
    expect(call).toBe(2);
    expect(result.text).toBe(prior);
    expect(result.complete).toBe(false);
  });
});

describe('appendArticleImages', () => {
  it('把配图按 URL 去重后追加到正文末尾，已引用的不重复追加', () => {
    const url = '/media/uploads/2026/12/a.png';
    const appended = appendArticleImages('正文内容。', [url, url]);
    expect(appended).toBe(`正文内容。\n\n![文章配图](${url})\n`);
    expect(appendArticleImages(`正文。\n\n![配图](${url})`, [url])).toBe(
      `正文。\n\n![配图](${url})`,
    );
  });
});
