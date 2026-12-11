import { describe, expect, it } from 'vitest';
import { looksLikeHtmlBody } from '../shared/content';

describe('looksLikeHtmlBody', () => {
  it('recognises the bodies produced by the 「原样转发」 node', () => {
    expect(looksLikeHtmlBody('<section style="padding:20px;"><p>正文</p></section>')).toBe(true);
    expect(looksLikeHtmlBody('<div id="wx-article"><p>正文</p></div>')).toBe(true);
    expect(looksLikeHtmlBody('  \n<div style="margin:0">正文</div>')).toBe(true);
    expect(looksLikeHtmlBody('<p>第一段</p><p>第二段</p>')).toBe(true);
  });

  it('falls back to the wx-article marker when the fragment starts otherwise', () => {
    expect(looksLikeHtmlBody('<!-- 注释 --><div id="wx-article">正文</div>')).toBe(true);
  });

  it('treats Markdown and plain text as Markdown', () => {
    expect(looksLikeHtmlBody('# 标题\n\n正文')).toBe(false);
    expect(looksLikeHtmlBody('> 引用\n\n- 列表')).toBe(false);
    expect(looksLikeHtmlBody('正文里提到 <span>span</span> 和 <div>div</div>')).toBe(false);
    expect(looksLikeHtmlBody('')).toBe(false);
    expect(looksLikeHtmlBody('   ')).toBe(false);
  });
});
