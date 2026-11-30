import { describe, expect, it } from 'vitest';
import { countWords, deriveExcerpt, stripMarkdown } from '../functions/lib/sanitize';

/** 「图片提示词」类任务：正文主体就是一个围栏代码块。 */
const PROMPT_ARTICLE = [
  'AI提示词：浴缸少女半身像',
  '生成此图片的AI提示词如下：',
  '---',
  '```',
  '一位年轻女性半身像，坐在复古浴缸里，窗边柔和的自然光从左侧打进来，',
  '水面上漂着几片花瓣，背景是浅色瓷砖墙面，镜头略微俯视，浅景深，',
  '皮肤细节清晰，氛围安静温柔，整体色调偏冷，画面比例 3:4。',
  '```',
  '再次生成的效果如下：',
].join('\n');

/** 表格类正文：每行都是内容，不是格式噪音。 */
const TABLE_ARTICLE = [
  '本月推荐的三款相机：',
  '',
  '| 型号 | 优势 | 不足 |',
  '| --- | --- | --- |',
  '| 佳能 R6 | 对焦稳定 | 机身偏重 |',
  '| 索尼 A7M4 | 镜头群丰富 | 菜单复杂 |',
].join('\n');

describe('countWords', () => {
  it('counts CJK characters and latin runs in plain prose', () => {
    expect(countWords('你好 world')).toBe(3);
  });

  it('counts text inside fenced code blocks', () => {
    // 围栏外只有几十字，真正的内容在代码块里：旧口径会漏掉大部分正文。
    const outside = countWords(stripFenceBody(PROMPT_ARTICLE));
    expect(countWords(PROMPT_ARTICLE)).toBeGreaterThan(outside + 50);
  });

  it('counts text inside tables', () => {
    expect(countWords(TABLE_ARTICLE)).toBeGreaterThan(countWords('本月推荐的三款相机：') + 5);
  });
});

describe('stripMarkdown', () => {
  it('still drops code blocks and tables for excerpts', () => {
    expect(stripMarkdown(PROMPT_ARTICLE)).not.toContain('浴缸里');
    expect(stripMarkdown(TABLE_ARTICLE)).not.toContain('对焦稳定');
    expect(deriveExcerpt(PROMPT_ARTICLE)).not.toContain('浴缸里');
  });
});

/** 只保留围栏外的文字，用来证明「正文在代码块里」这件事。 */
function stripFenceBody(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, ' ');
}
