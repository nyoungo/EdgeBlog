import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../functions/lib/env';
import type { AiChatStreamEvent } from '../shared/types';
import { AI_DEFAULTS } from '../shared/settings-defaults';

const mocks = vi.hoisted(() => ({
  writeArticle: vi.fn(),
}));

vi.mock('../functions/lib/article-writer', () => ({
  writeArticle: mocks.writeArticle,
}));

import { runAiAgent, runToolAgent } from '../functions/lib/ai-agent';

function fakeEnv(run: (model: string, inputs: Record<string, unknown>) => Promise<unknown>): Env {
  const stored = { ...AI_DEFAULTS, enabled: true, provider: 'cloudflare' };
  return {
    DB: {
      prepare: () => ({
        bind: () => ({
          first: async () => ({ value_json: JSON.stringify(stored) }),
        }),
      }),
    },
    AI: { run, models: async () => [] },
  } as unknown as Env;
}

function toolCallReply(name: string, args: Record<string, unknown>): unknown {
  return {
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          content: '',
          tool_calls: [{ id: 'call_1', function: { name, arguments: JSON.stringify(args) } }],
        },
      },
    ],
  };
}

function stopReply(content: string): unknown {
  return { choices: [{ finish_reason: 'stop', message: { content } }] };
}

describe('write_article 工具', () => {
  it('把写作任务交给服务端，并把草稿挂到结果上', async () => {
    mocks.writeArticle.mockResolvedValue({
      text: '正文内容完整。',
      complete: true,
      segments: 2,
      imageUrls: ['/media/a.png'],
      coverUrl: '/media/cover.png',
      postId: 12,
      slug: 'hello',
      title: '真实标题',
      notes: [],
    });

    let round = 0;
    const env = fakeEnv(async () => {
      round += 1;
      if (round === 1) {
        return toolCallReply('write_article', {
          title: '标题',
          hint: '写 2000 字',
          illustrationCount: 1,
          cover: true,
        });
      }
      return stopReply('已写完');
    });

    const result = await runToolAgent(env, { id: 1, username: 'admin' } as never, 'sys', '写文章', {
      maxRounds: 2,
      tools: ['write_article'],
    });

    const args = mocks.writeArticle.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(args).toMatchObject({ title: '标题', hint: '写 2000 字', illustrationCount: 1, cover: true });
    expect(result.actions[0]?.tool).toBe('write_article');
    expect(result.actions[0]?.ok).toBe(true);
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0]).toMatchObject({ postId: 12, slug: 'hello', title: '真实标题', images: 1 });
  });

  it('写作进度以 writing 事件推给前端', async () => {
    mocks.writeArticle.mockImplementation(async (_ctx, _input, options) => {
      options?.onProgress?.({ stage: 'draft', segment: 1, text: '正在写的正文', detail: '第 1 段' });
      return {
        text: '正在写的正文。',
        complete: true,
        segments: 1,
        imageUrls: [],
        coverUrl: null,
        postId: 3,
        slug: 'draft',
        title: '草稿',
        notes: [],
      };
    });

    let round = 0;
    const env = fakeEnv(async () => {
      round += 1;
      if (round === 1) return toolCallReply('write_article', { title: '草稿' });
      return stopReply('好了');
    });

    const events: AiChatStreamEvent[] = [];
    const result = await runAiAgent(
      env,
      { id: 1, username: 'admin' } as never,
      [{ role: 'user', content: '写一篇草稿' }],
      undefined,
      { onEvent: (event) => events.push(event) },
    );

    const writing = events.filter(
      (event): event is Extract<AiChatStreamEvent, { type: 'writing' }> => event.type === 'writing',
    );
    expect(writing).toHaveLength(1);
    expect(writing[0]?.progress.text).toBe('正在写的正文');
    expect(result.drafts?.[0]?.postId).toBe(3);
  });
});
