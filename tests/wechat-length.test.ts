import { describe, expect, it } from 'vitest';
import { buildWechatBody, measureWechatBody, WECHAT_IMAGE_URL_CHARS } from '../functions/lib/wechat-length';
import { renderWechatPlainText, validateNewspicContent } from '../functions/lib/wechat-render';

const COVER = 'https://images.example/cover.jpg';

describe('renderWechatPlainText（图片消息正文）', () => {
  it('剥掉全部 HTML 标签与内联样式，保留段落换行和图片地址清单', () => {
    const result = renderWechatPlainText(
      '# 标题\n\n正文 **加粗** 与 [链接](https://example.com)。\n\n![配图](https://images.example/a.jpg)\n\n- 第一项\n- 第二项',
    );

    expect(result.text).toContain('标题');
    expect(result.text).toContain('正文 加粗 与 链接。');
    expect(result.text).toContain('• 第一项');
    expect(result.text).not.toContain('<');
    expect(result.text).not.toContain('style=');
    expect(result.images).toEqual(['https://images.example/a.jpg']);
  });
});

describe('validateNewspicContent（图片消息正文 1000 字上限）', () => {
  it('1000 字以内通过，超过 1000 字报出当前字数与需删减字数', () => {
    expect(validateNewspicContent('字'.repeat(1000))).toBeNull();

    const error = validateNewspicContent('字'.repeat(1001));
    expect(error).toContain('图片消息正文 1001 字');
    expect(error).toContain('1000 字上限');
    expect(error).toContain('至少需删减 1 字');
    expect(error).toContain('图文消息');
  });

  it('代码块里的文字也计入正文，不能只统计围栏外的说明文字', () => {
    const rendered = renderWechatPlainText(`提示词：\n\n\`\`\`\n${'字'.repeat(1000)}\n\`\`\``);
    expect(validateNewspicContent(rendered.text)).not.toBeNull();
  });
});

describe('buildWechatBody', () => {
  it('正文没有封面图时,按 bodyCoverPosition 插入一张封面并标记复用封面字节', () => {
    const body = buildWechatBody({
      markdown: '第一段\n\n第二段\n\n第三段',
      coverUrl: COVER,
      bodyCoverPosition: 'top',
    });

    expect(body.images).toHaveLength(1);
    expect(body.images[0]?.url).toBe(COVER);
    expect(body.images[0]?.label).toBe('封面图');
    expect(body.images[0]?.shareCoverSource).toBe(true);
    expect(body.html.startsWith('<p style="margin:0 0 16px;"><img src="{{WXIMG:0}}"')).toBe(true);
  });

  it('正文已经嵌入同一封面(仅 fragment 不同)时,不重复插入图片', () => {
    const body = buildWechatBody({
      markdown: '正文\n\n![封面](https://images.example/cover.jpg#body)',
      coverUrl: COVER,
      bodyCoverPosition: 'top',
    });

    expect(body.images).toHaveLength(1);
    expect(body.images[0]?.label).toBe('封面图');
    expect(body.images[0]?.shareCoverSource).toBe(true);
    // 只保留正文里的那张,没有再额外插入
    expect((body.html.match(/<img /g) ?? []).length).toBe(1);
  });

  it('文末小程序卡片会追加到正文末尾,配图也计入图片清单', () => {
    const body = buildWechatBody({
      markdown: '正文',
      card: {
        appId: 'wx123',
        path: 'pages/index/index',
        title: '进入小程序',
        desc: '',
        image: 'https://images.example/card.jpg',
        button: '点击进入',
      },
    });

    expect(body.cardHtml).toContain('data-miniprogram-appid="wx123"');
    expect(body.images).toHaveLength(1);
    expect(body.images[0]?.url).toBe('https://images.example/card.jpg');
    expect(body.cardHtml).toContain('{{WXIMG:0}}');
  });
});

describe('旧版原样转发的 HTML 正文', () => {
  it('保留内联样式，并把 <img> 换成可回填的占位符', () => {
    const html =
      '<div id="wx-article"><section style="background:#16181d"><p style="color:#fbf8f2">你好</p></section><img src="/media/a.png" style="width:100%"></div>';
    const body = buildWechatBody({ markdown: html });

    expect(body.html).toContain('background:#16181d');
    expect(body.html).toContain('color:#fbf8f2');
    expect(body.html).toContain('{{WXIMG:0}}');
    expect(body.images).toHaveLength(1);
    expect(body.images[0]?.url).toBe('/media/a.png');
    expect(measureWechatBody(body, html).ok).toBe(true);
  });

  it('清掉 script / style / 事件属性，正文不受影响', () => {
    const html =
      '<div id="wx-article"><script>alert(1)</script><style>.x{color:red}</style><p onclick="evil()" style="color:red">正文</p></div>';
    const body = buildWechatBody({ markdown: html });

    expect(body.html).not.toContain('<script');
    expect(body.html).not.toContain('<style');
    expect(body.html).not.toContain('onclick');
    expect(body.html).toContain('正文');
    expect(body.html).toContain('style="color:red"');
  });
});

describe('measureWechatBody', () => {
  it('字符数按渲染后的 HTML 计算,并随图片地址估算增加', () => {
    const markdown = '# 标题\n\n一段正文,带 ![图](https://images.example/a.png) 图片。';
    const body = buildWechatBody({ markdown });
    const report = measureWechatBody(body, markdown);

    expect(report.imageCount).toBe(1);
    // 占位符 {{WXIMG:0}} 是 11 字符,替换成估算地址后应精确增加这么多
    expect(report.chars - report.charsMin).toBe(WECHAT_IMAGE_URL_CHARS - '{{WXIMG:0}}'.length);
    // 渲染后的 HTML 一定比 Markdown 长,且可见文字少于总字符
    expect(report.chars).toBeGreaterThan(report.markdownChars);
    expect(report.visibleChars).toBeLessThan(report.chars);
    expect(report.styleChars).toBeGreaterThan(0);
    expect(report.limitChars).toBe(20_000);
    expect(report.ok).toBe(true);
    expect(report.error).toBeNull();
  });

  it('超过 2 万字符时报错,并给出至少需要删减的字数', () => {
    // 大量长段落:Markdown 不到 2 万字符,渲染后的标签会把总数顶过上限
    const markdown = Array.from({ length: 400 }, (_, index) => `第 ${index} 段的正文内容。`).join('\n\n');
    const body = buildWechatBody({ markdown });
    const report = measureWechatBody(body, markdown);

    expect(report.ok).toBe(false);
    expect(report.chars).toBeGreaterThanOrEqual(20_000);
    expect(report.overChars).toBeGreaterThan(0);
    expect(report.error).toContain('2 万字符');
    // 报错里同时点明 Markdown 口径,避免误以为正文真有两万多字
    expect(report.error).toContain(`原文 Markdown ${report.markdownChars} 字符`);
  });

  it('计入文末小程序卡片的开销', () => {
    const markdown = '正文';
    const withoutCard = measureWechatBody(buildWechatBody({ markdown }), markdown);
    const withCard = measureWechatBody(
      buildWechatBody({
        markdown,
        card: { appId: 'wx123', path: 'pages/index/index', title: '进入小程序', button: '点击进入' },
      }),
      markdown,
    );

    expect(withCard.cardChars).toBeGreaterThan(0);
    expect(withCard.chars - withoutCard.chars).toBe(withCard.cardChars);
  });

  it('空正文仍然有字数时，能拆出「正文 / 小程序卡片」两部分', () => {
    const card = {
      appId: 'wx123',
      path: 'pages/index/index',
      title: '获取最新版软件下载地址',
      desc: '最新绿色软件下载，影视，美图，小说软件应有尽有',
      image: 'https://images.example/card.jpg',
      button: '立即打开',
    };
    const emptyWithCard = measureWechatBody(buildWechatBody({ markdown: '', card }), '');
    expect(emptyWithCard.bodyChars).toBe(0);
    expect(emptyWithCard.cardChars).toBeGreaterThan(1000);
    expect(emptyWithCard.chars).toBe(emptyWithCard.bodyChars + emptyWithCard.cardChars);

    const emptyWithCoverAndCard = measureWechatBody(
      buildWechatBody({
        markdown: '',
        coverUrl: COVER,
        bodyCoverPosition: 'top',
        card,
      }),
      '',
    );
    // 空文章 + 封面 + 卡片：正文只剩封面块，卡片仍是主要开销
    expect(emptyWithCoverAndCard.bodyChars).toBeGreaterThan(0);
    expect(emptyWithCoverAndCard.cardChars).toBe(emptyWithCard.cardChars);
    expect(emptyWithCoverAndCard.chars).toBe(
      emptyWithCoverAndCard.bodyChars + emptyWithCoverAndCard.cardChars,
    );
  });
});
