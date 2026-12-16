import { describe, expect, it } from 'vitest';
import {
  assessArticleCompletion,
  cleanArticleSegment,
  describeRequestedLength,
  looksTruncatedEnding,
  mergeArticleSegment,
  requestedWordRequirement,
} from '../functions/lib/article-completion';
import { buildArticleIllustrationPrompt } from '../functions/lib/article-text';

describe('cleanArticleSegment', () => {
  it('去掉末尾的「后续接续」HTML 注释并标记未写完', () => {
    const raw = '正文写到一半，胡同里的秋<!-- 后续接续：胡同与市井的秋天、吃食、声音与气味、尾声 -->';
    const cleaned = cleanArticleSegment(raw);
    expect(cleaned.hadMarker).toBe(true);
    expect(cleaned.text).toBe('正文写到一半，胡同里的秋');
    expect(cleaned.text).not.toContain('后续接续');
  });

  it('去掉括号与整行的未完待续提示', () => {
    expect(cleanArticleSegment('故事讲到这里。（未完待续）')).toEqual({
      text: '故事讲到这里。',
      hadMarker: true,
    });
    expect(cleanArticleSegment('正文收尾。\n\n后续接续：下一节讲吃食')).toEqual({
      text: '正文收尾。',
      hadMarker: true,
    });
  });

  it('去掉续写段开头的过渡语，但不碰正常正文', () => {
    const cleaned = cleanArticleSegment('好的，以下是续写内容：\n\n## 下一节\n\n正文。');
    expect(cleaned.hadMarker).toBe(false);
    expect(cleaned.text.startsWith('## 下一节')).toBe(true);
    expect(cleaned.text).not.toContain('以下是续写');
    expect(cleanArticleSegment('接下来，我们看看模型的表现。').text).toBe(
      '接下来，我们看看模型的表现。',
    );
  });
});

describe('mergeArticleSegment', () => {
  it('去掉续写段与已写内容末尾重叠的部分', () => {
    const partial = '第一段写完了。第二段的开头是共同句';
    const raw = '第二段的开头是共同句，接下来继续写。';
    const merged = mergeArticleSegment(partial, raw);
    expect(merged.piece).toBe('，接下来继续写。');
    expect(merged.full).toBe('第一段写完了。第二段的开头是共同句，接下来继续写。');
  });

  it('续写段以空行开头再重复上一段末尾时也能去掉重叠', () => {
    const partial = '前面写好了。最后一句是共同句';
    const raw = '\n\n最后一句是共同句，然后继续。';
    const merged = mergeArticleSegment(partial, raw);
    expect(merged.piece).toBe('，然后继续。');
    expect(merged.full).toBe('前面写好了。最后一句是共同句，然后继续。');
  });
});

describe('looksTruncatedEnding', () => {
  it('句末没有标点、停在汉字或逗号上视为没写完', () => {
    expect(looksTruncatedEnding('文章写到胡同里的秋')).toBe(true);
    expect(looksTruncatedEnding('文章写到一半，')).toBe(true);
    expect(looksTruncatedEnding('文章写到一半：')).toBe(true);
  });

  it('完整句末标点、闭合代码块、图片与表格结尾视为写完', () => {
    expect(looksTruncatedEnding('文章完整收尾。')).toBe(false);
    expect(looksTruncatedEnding('英文结尾 with a period.')).toBe(false);
    expect(looksTruncatedEnding('```js\nconsole.log(1)\n```')).toBe(false);
    expect(looksTruncatedEnding('正文。\n\n![配图](/media/a.png)')).toBe(false);
    expect(looksTruncatedEnding('| a | b |\n| --- | --- |\n| 1 | 2 |')).toBe(false);
    expect(looksTruncatedEnding('到这里就结束了（完）')).toBe(false);
    // 列表项与引用行不以句号收尾也是正常结尾。
    expect(looksTruncatedEnding('- 第一点\\n- 第二点')).toBe(false);
    expect(looksTruncatedEnding('> 引用一句话')).toBe(false);
  });

  it('停在标题、未闭合代码块或列表符上视为没写完', () => {
    expect(looksTruncatedEnding('## 下一节')).toBe(true);
    expect(looksTruncatedEnding('- ')).toBe(true);
    expect(assessArticleCompletion({ total: '正文。\n\n```js\nconst a = 1;', finish: 'stop' })).toEqual({
      complete: false,
      reason: 'unclosed_code_fence',
    });
  });
});

describe('requestedWordRequirement / assessArticleCompletion', () => {
  it('解析「3000 字左右」「不少于 2000 字」等字数要求', () => {
    const approx = requestedWordRequirement('写一篇 3000 字左右的文章');
    expect(approx?.target).toBe(3000);
    expect(approx?.min).toBe(2400);
    const strict = requestedWordRequirement('不少于 2000 字');
    expect(strict?.target).toBe(2000);
    expect(strict?.min).toBe(1900);
    // 上限描述不算最低字数要求
    expect(requestedWordRequirement('不超过 3000 字')).toBeNull();
  });

  it('finish_reason 是 stop 但带续写注释或停在半句，仍然判定未写完', () => {
    expect(
      assessArticleCompletion({
        total: '正文写了一半。',
        finish: 'stop',
        hadContinuationMarker: true,
      }),
    ).toEqual({ complete: false, reason: 'continuation_marker' });
    expect(
      assessArticleCompletion({ total: '文章写到胡同里的秋', finish: 'stop' }),
    ).toEqual({ complete: false, reason: 'truncated_ending' });
  });

  it('撞上 token 上限或明显低于要求字数时不算写完', () => {
    expect(
      assessArticleCompletion({ total: '完整句子。', finish: 'length' }),
    ).toEqual({ complete: false, reason: 'finish_length' });
    expect(
      assessArticleCompletion({
        total: '这是一篇只有两百来字、虽然句号收尾但远没达到要求的文章。'.repeat(4),
        finish: 'stop',
        hint: '写一篇 3000 字左右的文章',
      }),
    ).toEqual({ complete: false, reason: 'below_requested_length' });
  });

  it('自然收尾且字数达标时判定写完', () => {
    expect(
      assessArticleCompletion({
        total: '文章内容足够完整。'.repeat(200),
        finish: 'stop',
        hint: '写一篇 1000 字左右的文章',
      }),
    ).toEqual({ complete: true });
  });

  it('续写提示里会告诉模型还差多少字', () => {
    const reminder = describeRequestedLength('写一篇 2000 字左右的文章', '已经写了一千字左右。');
    expect(reminder).toContain('2000');
    expect(reminder).toContain('还差');
  });
});

describe('buildArticleIllustrationPrompt', () => {
  it('从最终标题与正文摘要、小节标题构造配图提示词', () => {
    const content = [
      '## 一、胡同里的秋天',
      '',
      '北京的胡同在秋天落满银杏叶，老人坐在门口晒太阳，自行车铃从巷口传来。',
      '',
      '## 二、市井声音',
      '',
      '清晨的早点摊冒着热气，收音机里放着京剧。',
    ].join('\n');
    const prompt = buildArticleIllustrationPrompt({
      title: '胡同的秋天',
      contentMd: content,
      kind: 'illustration',
    });
    expect(prompt).toContain('《胡同的秋天》');
    expect(prompt).toContain('银杏叶');
    expect(prompt).toContain('一、胡同里的秋天');
    expect(prompt).toContain('不要偏离文章主题');
  });
});
