import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Post, WechatSettings } from '../shared/types';
import type { Env } from '../functions/lib/env';

const mocks = vi.hoisted(() => ({
  all: vi.fn(),
  first: vi.fn(),
  run: vi.fn(),
  loadImageSource: vi.fn(),
  prepareImageForUpload: vi.fn(),
  addDraft: vi.fn(),
  updateDraft: vi.fn(),
  uploadContentImage: vi.fn(),
  uploadCoverMaterial: vi.fn(),
  submitPublish: vi.fn(),
}));

vi.mock('../functions/lib/db', () => ({
  all: mocks.all,
  first: mocks.first,
  run: mocks.run,
}));

vi.mock('../functions/lib/media-ingest', () => ({
  loadImageSource: mocks.loadImageSource,
}));

// 真正的压缩在 Worker 里由 wasm 完成（Node 下无法解码），这里只模拟「压缩完成」的结果，
// 用来验证编排顺序：先压缩、再把压缩结果上传。
vi.mock('../functions/lib/image-codec', () => ({
  prepareImageForUpload: mocks.prepareImageForUpload,
}));

vi.mock('../functions/lib/wechat', () => ({
  addDraft: mocks.addDraft,
  updateDraft: mocks.updateDraft,
  uploadContentImage: mocks.uploadContentImage,
  uploadCoverMaterial: mocks.uploadCoverMaterial,
  submitPublish: mocks.submitPublish,
}));

import { pushPostToWechatDraft } from '../functions/lib/wechat-draft';

const SETTINGS: WechatSettings = {
  enabled: true,
  appId: 'wx-test',
  appSecret: 'test-secret',
  author: '',
  openComment: false,
  onlyFansCanComment: false,
  bodyCoverPosition: 'top',
  repairPushFailures: true,
  serverImageProcessing: true,
  imageCompressUrl: '',
  imageCompressToken: '',
  miniprogramEnabled: false,
  miniprogramAppId: '',
  miniprogramPath: '',
  miniprogramTitle: '',
  miniprogramDesc: '',
  miniprogramImage: '',
  miniprogramButton: '',
};

const COVER_URL = 'https://images.example/random.jpg?token=abc';
const COVER_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0x01]);
const COVER_SOURCE = { bytes: COVER_BYTES, mime: 'image/jpeg', filename: 'random.jpg' };

function post(contentMd: string): Post {
  return {
    id: 7,
    slug: 'test-post',
    title: '测试文章',
    excerpt: '',
    content_md: contentMd,
    cover_url: COVER_URL,
    status: 'draft',
    published_at: null,
    meta_title: null,
    meta_description: null,
    og_image: null,
    word_count: 0,
    featured: 0,
    pinned: 0,
    views: 0,
    author_id: null,
    column_id: null,
    created_at: '',
    updated_at: '',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.first.mockResolvedValue(null);
  mocks.run.mockResolvedValue({ meta: { changes: 1, last_row_id: 1 } });
  mocks.loadImageSource.mockResolvedValue(COVER_SOURCE);
  // 默认「原图已合规」：原样返回，字节不变。
  mocks.prepareImageForUpload.mockImplementation(async (bytes: Uint8Array, mime: string) => ({
    bytes,
    mime,
    width: 100,
    height: 100,
    attempts: 0,
    sourceWidth: 100,
    sourceHeight: 100,
    sourceBytes: bytes.byteLength,
    reencoded: false,
  }));
  mocks.uploadContentImage.mockResolvedValue('https://mmbiz.example/body-image.jpg');
  mocks.uploadCoverMaterial.mockResolvedValue('permanent-cover-id');
  mocks.addDraft.mockResolvedValue('draft-media-id');
});

describe('公众号封面复用同一次图片读取', () => {
  it('正文已经嵌入封面 URL（fragment 不同）时，只下载一次并复用同一份字节', async () => {
    const postWithEmbeddedCover = post(
      `正文图片：\n\n![封面](https://images.example/random.jpg?token=abc#body)`,
    );

    await pushPostToWechatDraft({} as Env, SETTINGS, postWithEmbeddedCover);

    expect(mocks.loadImageSource).toHaveBeenCalledTimes(1);
    expect(mocks.loadImageSource).toHaveBeenCalledWith(
      expect.anything(),
      COVER_URL,
      expect.objectContaining({ maxSize: 10 * 1024 * 1024 }),
    );
    expect(mocks.uploadContentImage).toHaveBeenCalledTimes(1);
    expect(mocks.uploadCoverMaterial).toHaveBeenCalledTimes(1);
    expect(mocks.uploadContentImage.mock.calls[0]?.[2]).toBe(COVER_BYTES);
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[2]).toBe(COVER_BYTES);
  });

  it('正文没有封面 URL 时，插入正文封面和 thumb_media_id 也共用一次读取', async () => {
    await pushPostToWechatDraft({} as Env, SETTINGS, post('只有普通文字的正文'));

    expect(mocks.loadImageSource).toHaveBeenCalledTimes(1);
    expect(mocks.uploadContentImage).toHaveBeenCalledTimes(1);
    expect(mocks.uploadCoverMaterial).toHaveBeenCalledTimes(1);
    expect(mocks.uploadContentImage.mock.calls[0]?.[2]).toBe(COVER_BYTES);
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[2]).toBe(COVER_BYTES);
  });
});

describe('推送前压缩图片', () => {
  it('正文图与封面都先压缩，上传的是压缩后的字节与格式', async () => {
    const compressed = new Uint8Array([1, 2, 3, 4, 5]);
    mocks.prepareImageForUpload.mockResolvedValue({
      bytes: compressed,
      mime: 'image/jpeg',
      width: 1440,
      height: 1080,
      attempts: 2,
      sourceWidth: 4032,
      sourceHeight: 3024,
      sourceBytes: 5_000_000,
      reencoded: true,
    });
    // 正文图是 webp，封面是 jpg：压缩后两者都变成 jpeg。
    mocks.loadImageSource.mockImplementation(async (_env: unknown, url: string) =>
      url.includes('photo.webp')
        ? { bytes: new Uint8Array([9, 9]), mime: 'image/webp', filename: 'photo.webp' }
        : COVER_SOURCE,
    );

    await pushPostToWechatDraft(
      {} as Env,
      SETTINGS,
      post('![配图](https://images.example/photo.webp)'),
    );

    // 正文图 + 封面各压一次（正文里没有封面 URL，插入的正文封面复用封面字节）。
    expect(mocks.prepareImageForUpload).toHaveBeenCalledTimes(2);
    // 压缩目标与微信正文图限制一致。
    expect(mocks.prepareImageForUpload).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      'image/webp',
      expect.objectContaining({ maxBytes: 900_000, maxWidth: 1440 }),
    );

    // 先压缩，再上传：上传拿到的必须是压缩结果，而不是原图。
    expect(mocks.prepareImageForUpload.mock.invocationCallOrder[1]).toBeLessThan(
      mocks.uploadContentImage.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mocks.uploadContentImage).toHaveBeenCalledTimes(2);
    for (const call of mocks.uploadContentImage.mock.calls) {
      expect(call[2]).toBe(compressed);
      expect(call[3]).toBe('image/jpeg');
    }
    // 格式从 webp 转成 jpeg 后，文件名后缀要跟着换。
    expect(mocks.uploadContentImage.mock.calls[0]?.[4]).toBe('photo.jpg');
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[2]).toBe(compressed);
  });
});

describe('免费版：服务端不做图片解码', () => {
  const NO_PROCESS: WechatSettings = { ...SETTINGS, serverImageProcessing: false };

  it('webp 封面不做 wasm 压缩，指名报错并提示在浏览器侧转换', async () => {
    mocks.loadImageSource.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      mime: 'image/webp',
      filename: 'cover.webp',
    });

    await expect(
      pushPostToWechatDraft({} as Env, NO_PROCESS, post('只有普通文字的正文')),
    ).rejects.toThrow(/封面图.*webp.*jpg\/png/);

    // 关键：一次 wasm 都不该调用（免费版 10ms CPU 会直接 1102）。
    expect(mocks.prepareImageForUpload).not.toHaveBeenCalled();
    expect(mocks.uploadCoverMaterial).not.toHaveBeenCalled();
    expect(mocks.addDraft).not.toHaveBeenCalled();
  });

  it('合规的 jpg 封面即使尺寸很大也原样上传，不为了 1440px 重编码', async () => {
    const cover = new Uint8Array(200_000).fill(0xff);
    mocks.loadImageSource.mockResolvedValue({
      bytes: cover,
      mime: 'image/jpeg',
      filename: 'cover.jpg',
    });

    await pushPostToWechatDraft({} as Env, NO_PROCESS, post('只有普通文字的正文'));

    expect(mocks.prepareImageForUpload).not.toHaveBeenCalled();
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[2]).toBe(cover);
  });

  it('正文里的 webp 图片指名报错，说明是哪一张', async () => {
    mocks.loadImageSource.mockImplementation(async (_env: unknown, url: string) =>
      url.includes('photo.webp')
        ? { bytes: new Uint8Array([9]), mime: 'image/webp', filename: 'photo.webp' }
        : COVER_SOURCE,
    );

    await expect(
      pushPostToWechatDraft({} as Env, NO_PROCESS, post('![配图](https://images.example/photo.webp)')),
    ).rejects.toThrow(/第 1 张正文图片\(https:\/\/images\.example\/photo\.webp\)是 image\/webp/);

    expect(mocks.prepareImageForUpload).not.toHaveBeenCalled();
  });
});

describe('远程图片压缩接口', () => {
  const REMOTE: WechatSettings = {
    ...SETTINGS,
    serverImageProcessing: false,
    imageCompressUrl: 'https://compress.example/api/v1/image/compress?format=jpeg&level=1',
    imageCompressToken: 'secret-key',
    imageCompressField: 'file',
    imageCompressParams: '',
  };
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('webp 封面交给远程接口转成 jpeg 后再上传', async () => {
    mocks.loadImageSource.mockResolvedValue({
      bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]),
      mime: 'image/webp',
      filename: 'cover.webp',
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await pushPostToWechatDraft({} as Env, REMOTE, post('只有普通文字的正文'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // 查询参数完全来自配置，代码不再自动追加。
    expect(url).toBe(REMOTE.imageCompressUrl);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret-key');
    // 上传的是远程返回的 jpeg，不是原 webp（Response 会复制字节，比较内容）。
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[2]).toStrictEqual(JPEG);
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[3]).toBe('image/jpeg');
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[4]).toBe('cover.jpg');
    // 免费版路径下绝不该碰 wasm。
    expect(mocks.prepareImageForUpload).not.toHaveBeenCalled();
  });

  it('远程接口 524 时报出图名与 HTTP 状态', async () => {
    mocks.loadImageSource.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      mime: 'image/webp',
      filename: 'cover.webp',
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('timeout', { status: 524 })));

    await expect(pushPostToWechatDraft({} as Env, REMOTE, post('普通正文'))).rejects.toThrow(
      /封面图 远程压缩失败（HTTP 524/,
    );
    expect(mocks.uploadCoverMaterial).not.toHaveBeenCalled();
    expect(mocks.addDraft).not.toHaveBeenCalled();
  });

  it('远程接口返回的仍是 webp 时拒绝上传，不静默放行', async () => {
    mocks.loadImageSource.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      mime: 'image/webp',
      filename: 'cover.webp',
    });
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 8, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(webp, { status: 200, headers: { 'content-type': 'image/webp' } }),
      ),
    );

    await expect(pushPostToWechatDraft({} as Env, REMOTE, post('普通正文'))).rejects.toThrow(
      /远程压缩返回了 image\/webp/,
    );
  });

  it('兼容 scdn 风格：字段名 image、表单参数与 JSON(base64) 响应', async () => {
    const settings: WechatSettings = {
      ...REMOTE,
      imageCompressUrl: 'https://compress.example/api/compress.php',
      imageCompressField: 'image',
      imageCompressParams: 'quality=75&outputFormat=jpeg&response=binary',
    };
    mocks.loadImageSource.mockResolvedValue({
      bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]),
      mime: 'image/webp',
      filename: 'cover.webp',
    });
    const json = JSON.stringify({
      success: true,
      data: btoa(String.fromCharCode(...JPEG)),
      format: 'image/jpeg',
      originalSize: 12,
      compressedSize: JPEG.byteLength,
      compressionRatio: 50,
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(json, { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await pushPostToWechatDraft({} as Env, settings, post('只有普通文字的正文'));

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(settings.imageCompressUrl);
    const body = init.body as FormData;
    expect((body.get('image') as File).name).toBe('cover.webp');
    expect(body.get('file')).toBeNull();
    expect(body.get('quality')).toBe('75');
    expect(body.get('outputFormat')).toBe('jpeg');
    expect(body.get('response')).toBe('binary');

    // JSON 里的 base64 被解码后上传。
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[2]).toStrictEqual(JPEG);
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[3]).toBe('image/jpeg');
  });

  it('JSON 返回 success=false 时带出对方的 message', async () => {
    mocks.loadImageSource.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      mime: 'image/webp',
      filename: 'cover.webp',
    });
    const json = JSON.stringify({ success: false, message: '文件格式不受支持' });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(json, { status: 200, headers: { 'content-type': 'application/json' } }),
      ),
    );

    await expect(pushPostToWechatDraft({} as Env, REMOTE, post('普通正文'))).rejects.toThrow(
      /远程压缩失败：文件格式不受支持/,
    );
  });

  it('已经合规的 jpg 封面不调用远程接口，省额度', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await pushPostToWechatDraft({} as Env, REMOTE, post('只有普通文字的正文'));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[2]).toBe(COVER_BYTES);
    expect(mocks.prepareImageForUpload).not.toHaveBeenCalled();
  });
});

describe('按 URL 转码兜底（定时任务没有 Canvas）', () => {
  const TRANSFORM: WechatSettings = {
    ...SETTINGS,
    serverImageProcessing: false,
    imageCompressUrl: 'https://compress.example/api/compress.php',
    imageCompressField: 'image',
    imageCompressParams: '',
    imageTransformUrl: 'https://proxy.example/?output=jpg&w=1440&url=',
  };
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43]);
  const BIG_JPEG = { bytes: new Uint8Array(1_100_000).fill(0xff), mime: 'image/jpeg', filename: 'big.jpg' };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('上传式接口被 JS 反爬拦成 456 时，改用 GET 代理转码', async () => {
    mocks.loadImageSource.mockResolvedValue(BIG_JPEG);
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith('https://compress.example')
        ? new Response('<script src="/_guard/html.js?js=p456"></script>', { status: 456 })
        : new Response(JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await pushPostToWechatDraft({} as Env, TRANSFORM, post('只有普通文字的正文'));

    // 代理只追加原图地址，参数完全来自配置。
    const proxyCall = fetchMock.mock.calls.find(([u]) => String(u).startsWith('https://proxy.example'));
    expect(proxyCall?.[0]).toBe(
      `https://proxy.example/?output=jpg&w=1440&url=${encodeURIComponent(COVER_URL)}`,
    );
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[2]).toStrictEqual(JPEG);
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[3]).toBe('image/jpeg');
  });

  it('两条路都失败时，报错同时带上两个原因', async () => {
    mocks.loadImageSource.mockResolvedValue(BIG_JPEG);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 502 })),
    );

    await expect(pushPostToWechatDraft({} as Env, TRANSFORM, post('普通正文'))).rejects.toThrow(
      /远程压缩失败（HTTP 502[\s\S]*图片转码失败（HTTP 502/,
    );
    expect(mocks.uploadCoverMaterial).not.toHaveBeenCalled();
  });

  it('站内 /media 图片没配 SITE_URL 时不动用代理，并说明不是公网地址', async () => {
    mocks.loadImageSource.mockResolvedValue({
      bytes: new Uint8Array(200_000),
      mime: 'image/webp',
      filename: 'cover.webp',
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const localPost = { ...post('只有普通文字的正文'), cover_url: '/media/uploads/cover.webp' };

    await expect(
      pushPostToWechatDraft({} as Env, { ...TRANSFORM, imageCompressUrl: '' }, localPost),
    ).rejects.toThrow(/不是公网地址/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('配置了 SITE_URL 时把站内地址拼成绝对地址再交给代理', async () => {
    mocks.loadImageSource.mockResolvedValue({
      bytes: new Uint8Array(200_000),
      mime: 'image/webp',
      filename: 'cover.webp',
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    vi.stubGlobal('fetch', fetchMock);
    const localPost = { ...post('只有普通文字的正文'), cover_url: '/media/uploads/cover.webp' };

    const env = { SITE_URL: 'https://blog.example' } as Env;
    await pushPostToWechatDraft(
      env,
      { ...TRANSFORM, imageCompressUrl: '' },
      localPost,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://proxy.example/?output=jpg&w=1440&url=${encodeURIComponent(
        'https://blog.example/media/uploads/cover.webp',
      )}`,
    );
    expect(init.method).toBe('GET');
    expect(mocks.uploadCoverMaterial.mock.calls[0]?.[3]).toBe('image/jpeg');
  });
});

describe('图片消息（贴图 newspic）', () => {
  it('封面与正文图都走永久素材接口，并按 newspic 结构写草稿', async () => {
    mocks.uploadCoverMaterial
      .mockResolvedValueOnce('permanent-cover-id')
      .mockResolvedValueOnce('permanent-body-id');

    const result = await pushPostToWechatDraft(
      {} as Env,
      SETTINGS,
      post('正文\n\n![配图](https://images.example/photo.jpg)'),
      { articleType: 'newspic' },
    );

    // 图片消息不能用 uploadimg（它只回 URL，拿不到 image_media_id）。
    expect(mocks.uploadContentImage).not.toHaveBeenCalled();
    expect(mocks.uploadCoverMaterial).toHaveBeenCalledTimes(2);
    const article = mocks.addDraft.mock.calls[0]?.[2] as {
      articleType: string;
      imageMediaIds: string[];
      thumbMediaId: string | null;
    };
    expect(article.articleType).toBe('newspic');
    expect(article.imageMediaIds).toEqual(['permanent-cover-id', 'permanent-body-id']);
    expect(article.thumbMediaId).toBeNull();
    expect(result.articleType).toBe('newspic');
    expect(result.imageCount).toBe(2);
  });

  it('重复推送时复用缓存里的永久素材 id，只上传新图片并走 draft/update', async () => {
    mocks.first.mockResolvedValue({
      id: 1,
      post_id: 7,
      media_id: 'existing-draft',
      thumb_media_id: 'permanent-cover-id',
      article_type: 'newspic',
      images_json: JSON.stringify([{ url: COVER_URL, mediaId: 'permanent-cover-id' }]),
      pushed_at: '2026-01-01 00:00:00',
    });

    await pushPostToWechatDraft(
      {} as Env,
      SETTINGS,
      post('正文\n\n![配图](https://images.example/photo.jpg)'),
      { articleType: 'newspic' },
    );

    // 封面命中缓存 → 只下载/上传正文那张。
    expect(mocks.loadImageSource).toHaveBeenCalledTimes(1);
    expect(mocks.uploadCoverMaterial).toHaveBeenCalledTimes(1);
    expect(mocks.addDraft).not.toHaveBeenCalled();
    expect(mocks.updateDraft).toHaveBeenCalled();
    const article = mocks.updateDraft.mock.calls[0]?.[3] as { imageMediaIds: string[] };
    expect(article.imageMediaIds[0]).toBe('permanent-cover-id');
  });

  it('没有封面也没有正文图时直接报错，不发起微信调用', async () => {
    const p = { ...post('只有文字，没有图片。'), cover_url: null };

    await expect(
      pushPostToWechatDraft({} as Env, SETTINGS, p, { articleType: 'newspic' }),
    ).rejects.toThrow(/至少需要一张图片/);
    expect(mocks.loadImageSource).not.toHaveBeenCalled();
    expect(mocks.addDraft).not.toHaveBeenCalled();
  });

  it('正文超过 1000 字时直接报错，不下载/上传图片，也不调微信', async () => {
    // 代码块里的提示词也算正文（图片消息的 content 是纯文本），这正是线上
    // 「AI 提示词」类贴图超过 1000 字、被微信回 45166 的场景。
    const longPrompt = `生成此图片的AI提示词如下：\n\n\`\`\`\n${'字'.repeat(1001)}\n\`\`\``;

    await expect(
      pushPostToWechatDraft({} as Env, SETTINGS, post(longPrompt), { articleType: 'newspic' }),
    ).rejects.toThrow(/图片消息正文 \d+ 字，超过微信 1000 字上限/);
    expect(mocks.loadImageSource).not.toHaveBeenCalled();
    expect(mocks.uploadCoverMaterial).not.toHaveBeenCalled();
    expect(mocks.addDraft).not.toHaveBeenCalled();
  });

  it('正文刚好 1000 字时正常推送', async () => {
    await pushPostToWechatDraft({} as Env, SETTINGS, post('字'.repeat(1000)), {
      articleType: 'newspic',
    });

    expect(mocks.addDraft).toHaveBeenCalled();
  });
});

describe('推送整体超时', () => {
  it('单张图片的下载超时按剩余预算收窄，不会各自等满 30 秒', async () => {
    await pushPostToWechatDraft({} as Env, SETTINGS, post('只有普通文字的正文'), {
      budgetMs: 5_000,
    });

    expect(mocks.loadImageSource).toHaveBeenCalledTimes(1);
    const options = mocks.loadImageSource.mock.calls[0]?.[2] as { timeoutMs?: number };
    expect(options.timeoutMs).toBeGreaterThan(0);
    expect(options.timeoutMs).toBeLessThanOrEqual(5_000);
  });

  it('预算耗尽后不再发起后续微信接口调用，并报出卡在哪一步', async () => {
    let clock = 0;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    // 第一张图上传耗掉全部预算（模拟上传接口很慢）。
    mocks.uploadContentImage.mockImplementation(async () => {
      clock += 10_000;
      return 'https://mmbiz.example/body-image.jpg';
    });

    try {
      await expect(
        pushPostToWechatDraft({} as Env, SETTINGS, post('只有普通文字的正文'), {
          budgetMs: 5_000,
        }),
      ).rejects.toThrow(/推送超时/);
      // 预算耗尽后封面素材与草稿接口都不该被调用。
      expect(mocks.uploadCoverMaterial).not.toHaveBeenCalled();
      expect(mocks.addDraft).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });
});
