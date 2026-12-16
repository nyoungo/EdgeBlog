import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiSettings } from '../shared/types';
import type { Env } from '../functions/lib/env';

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  first: vi.fn(),
  all: vi.fn(),
  readAiSettings: vi.fn(),
  aiChatStreamDetailed: vi.fn(),
  generateImageToMedia: vi.fn(),
  getPostById: vi.fn(),
  uniqueSlug: vi.fn(),
  resolveTagIds: vi.fn(),
  setPostTags: vi.fn(),
  resolvePublishedAt: vi.fn(),
}));

vi.mock('../functions/lib/db', () => ({
  run: mocks.run,
  first: mocks.first,
  all: mocks.all,
  batch: vi.fn(),
  placeholders: (count: number) => new Array(count).fill('?').join(', '),
}));

vi.mock('../functions/lib/ai', () => ({
  readAiSettings: mocks.readAiSettings,
  aiChatStreamDetailed: mocks.aiChatStreamDetailed,
}));

vi.mock('../functions/lib/image-gen', () => ({
  generateImageToMedia: mocks.generateImageToMedia,
}));

vi.mock('../functions/lib/posts-repo', () => ({
  getPostById: mocks.getPostById,
}));

vi.mock('../functions/lib/posts-write', () => ({
  uniqueSlug: mocks.uniqueSlug,
  resolveTagIds: mocks.resolveTagIds,
  setPostTags: mocks.setPostTags,
  resolvePublishedAt: mocks.resolvePublishedAt,
}));

import {
  MAX_WRITE_SEGMENTS,
  buildContentMessages,
  clampIllustrationCount,
  takeHeading,
  writeArticle,
} from '../functions/lib/article-writer';

const SETTINGS = {
  enabled: true,
  provider: 'cloudflare',
  model: 'test-model',
  contentPrompt: '你是博客作者。',
  timeoutMs: 60_000,
  imageTimeoutMs: 60_000,
  maxTokens: 2048,
} as unknown as AiSettings;

const USER = { id: 1, username: 'admin' } as never;

/** 一段正文的分段回复；`finish` 决定是否被判定为截断。 */
function segment(text: string, finish = 'stop') {
  return { text, finish, reasoning: undefined, toolCalls: [] };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readAiSettings.mockResolvedValue(SETTINGS);
  mocks.run.mockResolvedValue({ meta: { changes: 1, last_row_id: 42 } });
  mocks.uniqueSlug.mockResolvedValue('test-slug');
  mocks.resolveTagIds.mockResolvedValue([]);
  mocks.resolvePublishedAt.mockReturnValue(null);
  mocks.getPostById.mockResolvedValue(null);
  mocks.generateImageToMedia.mockResolvedValue({ url: '/media/uploads/2026/12/a.png' });
});

describe('buildContentMessages', () => {
  it('首段带标题、要求与参考资料，后续段只带已写内容的末尾', () => {
    const first = buildContentMessages(SETTINGS, {
      title: '标题',
      hint: '写 800 字',
      contentMd: '参考资料正文',
      partial: '',
    });
    expect(first[0]?.content).toContain('你是博客作者。');
    expect(first[1]?.content).toContain('标题：标题');
    expect(first[1]?.content).toContain('参考内容：');
    expect(first[1]?.content).toContain('请开始写作。');

    const next = buildContentMessages(SETTINGS, {
      title: '标题',
      hint: '',
      contentMd: '参考资料正文',
      partial: '已经写好的正文',
    });
    // 参考资料只在第一段带，续写靠 partial。
    expect(next[1]?.content).not.toContain('参考资料正文');
    expect(next[1]?.content).toContain('已经写好的正文');
    expect(next[1]?.content).toContain('紧接着上面的结尾继续写');
  });

  it('续写时按字数要求提醒还差多少字', () => {
    const messages = buildContentMessages(SETTINGS, {
      title: '标题',
      hint: '写一篇 2000 字左右的文章',
      contentMd: '',
      partial: '已经写了一点点。',
    });
    expect(messages[1]?.content).toContain('还差');
  });
});

describe('takeHeading / clampIllustrationCount', () => {
  it('摘出正文开头的一级标题，没有标题时原样返回', () => {
    expect(takeHeading('# 我的标题\n\n正文')).toEqual({ title: '我的标题', body: '正文' });
    expect(takeHeading('\n\n## 二级\n\n正文')).toEqual({ title: '二级', body: '正文' });
    expect(takeHeading('正文没有标题。')).toEqual({ title: null, body: '正文没有标题。' });
  });

  it('配图数量夹取到 0–3', () => {
    expect(clampIllustrationCount(undefined)).toBe(0);
    expect(clampIllustrationCount('2')).toBe(2);
    expect(clampIllustrationCount(-5)).toBe(0);
    expect(clampIllustrationCount(99)).toBe(3);
    expect(clampIllustrationCount('abc')).toBe(0);
  });
});

describe('writeArticle 分段写作', () => {
  it('截断时自动续写，直到模型自然收尾', async () => {
    mocks.aiChatStreamDetailed
      .mockResolvedValueOnce(segment('第一段写到一半，', 'length'))
      .mockResolvedValueOnce(segment('第二段继续写完了。', 'stop'));

    const result = await writeArticle(
      { env: {} as Env, user: USER },
      { title: '标题', persist: false },
    );

    expect(mocks.aiChatStreamDetailed).toHaveBeenCalledTimes(2);
    expect(result.segments).toBe(2);
    expect(result.complete).toBe(true);
    expect(result.text).toContain('第一段写到一半');
    expect(result.text).toContain('第二段继续写完了。');
    // persist:false 时不写库、不建草稿。
    expect(mocks.run).not.toHaveBeenCalled();
    expect(result.postId).toBeNull();
    expect(result.slug).toBeNull();
  });

  it('第一段自带标题时摘出来当文章标题', async () => {
    mocks.aiChatStreamDetailed.mockResolvedValueOnce(segment('# 真实标题\n\n正文内容完整。'));

    const result = await writeArticle(
      { env: {} as Env, user: USER },
      { title: '占位标题', persist: false },
    );

    expect(result.title).toBe('真实标题');
    expect(result.text.startsWith('# 真实标题')).toBe(false);
    expect(result.text).toContain('正文内容完整。');
  });

  it('分段上限封顶，避免无限请求', async () => {
    mocks.aiChatStreamDetailed.mockImplementation(async () => segment('还没写完，', 'length'));

    const result = await writeArticle(
      { env: {} as Env, user: USER },
      { title: '上限', persist: false },
    );

    expect(mocks.aiChatStreamDetailed).toHaveBeenCalledTimes(MAX_WRITE_SEGMENTS);
    expect(result.complete).toBe(false);
    expect(result.notes.length).toBeGreaterThan(0);
  });

  it('每段都落库（checkpoint），中断也不会丢已写内容', async () => {
    mocks.aiChatStreamDetailed
      .mockResolvedValueOnce(segment('第一段完整。', 'length'))
      .mockRejectedValueOnce(new Error('上游超时'));

    const result = await writeArticle(
      { env: {} as Env, user: USER },
      { title: '断线', persist: true },
    );

    // 新建草稿 1 次 + 第 1 段 checkpoint 1 次 + 最终落库 1 次。
    const inserts = mocks.run.mock.calls.filter((call) => String(call[1]).includes('INSERT INTO posts'));
    const updates = mocks.run.mock.calls.filter((call) => String(call[1]).includes('UPDATE posts SET'));
    expect(inserts).toHaveLength(1);
    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(result.postId).toBe(42);
    expect(result.complete).toBe(false);
    expect(result.text).toContain('第一段完整。');
    expect(result.notes.join('')).toContain('续写中断');
  });

  it('只有已有正文/要点（没有标题）时也能继续写', async () => {
    mocks.aiChatStreamDetailed.mockResolvedValueOnce(segment('接着正文继续写完了。'));

    const result = await writeArticle(
      { env: {} as Env, user: USER },
      { sourceMd: '已有正文。', persist: false },
    );

    expect(result.text).toContain('接着正文继续写完了。');
    expect(mocks.aiChatStreamDetailed).toHaveBeenCalledTimes(1);
  });

  it('续写已有草稿且没有新封面时，不覆盖数据库里的 cover_url', async () => {
    mocks.getPostById.mockResolvedValue({
      id: 7,
      slug: 'old-slug',
      title: '旧标题',
      content_md: '已有的开头。',
      cover_url: '/media/old-cover.png',
    });
    mocks.aiChatStreamDetailed.mockResolvedValueOnce(segment('接着写完了。'));

    await writeArticle({ env: {} as Env, user: USER }, { postId: 7, persist: true });

    const finalUpdate = mocks.run.mock.calls
      .filter((call) => String(call[1]).includes('UPDATE posts SET'))
      .at(-1);
    expect(String(finalUpdate?.[1])).not.toContain('cover_url');
  });

  it('续写已有草稿时接着它的正文写，不新建文章', async () => {
    mocks.getPostById.mockResolvedValue({
      id: 7,
      slug: 'old-slug',
      title: '旧标题',
      content_md: '已有的开头。',
    });
    mocks.aiChatStreamDetailed.mockResolvedValueOnce(segment('接着写完了。'));

    const result = await writeArticle(
      { env: {} as Env, user: USER },
      { postId: 7, persist: true },
    );

    const inserts = mocks.run.mock.calls.filter((call) => String(call[1]).includes('INSERT INTO posts'));
    expect(inserts).toHaveLength(0);
    expect(result.postId).toBe(7);
    expect(result.slug).toBe('old-slug');
    expect(result.title).toBe('旧标题');
    expect(result.text).toBe('已有的开头。接着写完了。');
  });
});

describe('writeArticle 配图与封面', () => {
  it('正文写完后才生成配图，并确定性补进正文', async () => {
    mocks.aiChatStreamDetailed.mockResolvedValueOnce(segment('文章正文写完了。'));
    mocks.generateImageToMedia.mockResolvedValueOnce({ url: '/media/a.png' });

    const result = await writeArticle(
      { env: {} as Env, user: USER },
      { title: '配图', illustrationCount: 1, persist: false },
    );

    expect(result.imageUrls).toEqual(['/media/a.png']);
    expect(result.text).toContain('![AI 生成配图](/media/a.png)');
    // 配图提示词取材于成稿正文，而不是标题。
    const prompt = String(mocks.generateImageToMedia.mock.calls[0]?.[1] ?? '');
    expect(prompt).toContain('文章正文写完了');
  });

  it('配图失败只记 notes，正文照常返回', async () => {
    mocks.aiChatStreamDetailed.mockResolvedValueOnce(segment('文章正文写完了。'));
    mocks.generateImageToMedia.mockRejectedValueOnce(new Error('生图服务繁忙'));

    const result = await writeArticle(
      { env: {} as Env, user: USER },
      { title: '配图失败', illustrationCount: 2, persist: false },
    );

    expect(result.imageUrls).toEqual([]);
    expect(result.notes.join('')).toContain('配图生成失败');
    expect(result.text).toBe('文章正文写完了。');
  });

  it('封面在正文之后生成；已有封面时不覆盖', async () => {
    mocks.aiChatStreamDetailed.mockResolvedValueOnce(segment('文章正文写完了。'));
    mocks.generateImageToMedia.mockResolvedValueOnce({ url: '/media/cover.png' });

    const generated = await writeArticle(
      { env: {} as Env, user: USER },
      { title: '封面', cover: true, persist: false },
    );
    expect(generated.coverUrl).toBe('/media/cover.png');

    mocks.generateImageToMedia.mockClear();
    const kept = await writeArticle(
      { env: {} as Env, user: USER },
      { title: '封面', cover: true, coverUrl: '/media/existing.png', persist: false },
    );
    expect(kept.coverUrl).toBe('/media/existing.png');
    expect(mocks.generateImageToMedia).not.toHaveBeenCalled();
  });

  it('正文里模型自带的无效图片地址会被清掉', async () => {
    mocks.aiChatStreamDetailed.mockResolvedValueOnce(
      segment('正文。\n\n![配图](generated-image.png)\n\n更多正文。'),
    );

    const result = await writeArticle(
      { env: {} as Env, user: USER },
      { title: '假图', persist: false },
    );

    expect(result.text).not.toContain('generated-image.png');
    expect(result.notes.join('')).toContain('无效图片地址');
  });

  it('模型没有返回正文时直接报错', async () => {
    mocks.aiChatStreamDetailed.mockResolvedValueOnce(segment('   '));

    await expect(
      writeArticle({ env: {} as Env, user: USER }, { title: '空', persist: false }),
    ).rejects.toThrow('AI 未返回正文');
  });
});
