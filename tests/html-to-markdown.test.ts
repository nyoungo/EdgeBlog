import { describe, expect, it } from 'vitest';
import { htmlToMarkdown } from '../functions/lib/html-to-markdown';

describe('htmlToMarkdown', () => {
  it('renders headings, paragraphs and inline emphasis', () => {
    const md = htmlToMarkdown(
      '<h2>标题</h2><p>正文 <strong>加粗</strong> 与 <em>斜体</em> 以及 <del>删除</del>。</p>',
    );
    expect(md).toBe('## 标题\n\n正文 **加粗** 与 *斜体* 以及 ~~删除~~。');
  });

  it('keeps list structure, including nesting and ordered lists', () => {
    const md = htmlToMarkdown(
      '<ul><li>一</li><li>二<ul><li>二点一</li></ul></li></ul>' +
        '<ol start="3"><li>三</li><li>四</li></ol>',
    );
    expect(md).toContain('- 一');
    expect(md).toContain('- 二');
    expect(md).toContain('  - 二点一');
    expect(md).toContain('3. 三');
    expect(md).toContain('4. 四');
  });

  it('converts links, images and entities', () => {
    const md = htmlToMarkdown(
      '<p><a href="https://example.com/a?b=1&amp;c=2" title="示例">站点</a> ' +
        '<img src="/media/x.png" alt="配图"></p><p>5 &lt; 6 &amp;&amp; 7 &gt; 6&nbsp;✓</p>',
    );
    expect(md).toBe(
      '[站点](https://example.com/a?b=1&c=2 "示例") ![配图](/media/x.png)\n\n5 \\< 6 && 7 \\> 6 ✓',
    );
  });

  it('drops script/style and unsafe links', () => {
    const md = htmlToMarkdown(
      '<script>alert(1)</script><style>p{color:red}</style>' +
        '<p>安全 <a href="javascript:alert(1)">链接</a></p>',
    );
    expect(md).toBe('安全 链接');
  });

  it('fences code blocks with their language and keeps inline code', () => {
    const md = htmlToMarkdown(
      '<p>使用 <code>npm run build</code>。</p>' +
        '<pre><code class="language-ts">const a = 1;\nif (a) { console.log(a); }</code></pre>',
    );
    expect(md).toContain('使用 `npm run build`。');
    expect(md).toContain('```ts');
    expect(md).toContain('const a = 1;');
  });

  it('renders GFM tables', () => {
    const md = htmlToMarkdown(
      '<table><thead><tr><th>名称</th><th>数量</th></tr></thead>' +
        '<tbody><tr><td>苹果</td><td>3</td></tr></tbody></table>',
    );
    expect(md).toBe('| 名称 | 数量 |\n| --- | --- |\n| 苹果 | 3 |');
  });

  it('maps WeChat inline styles to Markdown and turns callout boxes into quotes', () => {
    const md = htmlToMarkdown(
      '<p style="font-weight:600;">本期速览</p>' +
        '<p><span style="display:inline-block;font-weight:600;">01</span>' +
        '<span style="display:inline-block;margin-left:9px;font-weight:600;">安全</span></p>' +
        '<div style="border-left:3px solid #d9541e;"><p><span style="font-weight:600;margin-right:7px;">点评</span>值得关注。</p></div>',
    );
    expect(md).toBe(
      '**本期速览**\n\n**01 安全**\n\n> **点评** 值得关注。',
    );
  });

  it('keeps <br> as a hard line break inside a paragraph', () => {
    expect(htmlToMarkdown('<p>第一行<br>第二行</p>')).toBe('第一行  \n第二行');
  });

  it('escapes Markdown punctuation in text', () => {
    expect(htmlToMarkdown('<p>2*3*4 _not_ [x]</p>')).toBe('2\\*3\\*4 \\_not\\_ \\[x\\]');
  });

  it('returns empty output for empty or invisible input', () => {
    expect(htmlToMarkdown('')).toBe('');
    expect(htmlToMarkdown('<script>alert(1)</script>')).toBe('');
  });
});
