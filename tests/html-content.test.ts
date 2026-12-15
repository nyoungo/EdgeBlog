import { describe, expect, it } from 'vitest';
import {
  HTML_BLOCK_BG_ALPHA,
  isBlockLevelTag,
  makeBackgroundTranslucent,
  sanitizeInlineStyle,
  splitStyleDeclarations,
} from '../src/lib/html-content';

describe('splitStyleDeclarations', () => {
  it('keeps semicolons that belong to url() / quoted values', () => {
    expect(splitStyleDeclarations('background:url(data:image/png;base64,AAA);color:red')).toEqual([
      'background:url(data:image/png;base64,AAA)',
      'color:red',
    ]);
    expect(splitStyleDeclarations('font-family:"A;B";color:red')).toEqual([
      'font-family:"A;B"',
      'color:red',
    ]);
  });

  it('ignores empty declarations', () => {
    expect(splitStyleDeclarations(' ; color:red; ; ')).toEqual(['color:red']);
  });
});

describe('sanitizeInlineStyle', () => {
  it('keeps the typography an article relies on', () => {
    const style =
      'margin:0 0 14px;font-size:16px;line-height:1.9;color:#3d3d3d;' +
      'background:#fffdf8;border-left:3px solid #d9541e;border-radius:10px;' +
      'font-weight:600;letter-spacing:3px;text-align:justify';
    expect(sanitizeInlineStyle(style)).toBe(style);
  });

  it('drops declarations that can take over the page or run script', () => {
    const style =
      'position:fixed;z-index:9999;top:0;left:0;inset:0;color:red;' +
      'width:expression(alert(1));behavior:url(x.htc);content:"x"';
    expect(sanitizeInlineStyle(style)).toBe('color:red');
  });

  it('only allows http(s), site-relative and image data urls', () => {
    expect(sanitizeInlineStyle('background-image:url(https://cdn.test/a.png)')).toBe(
      'background-image:url(https://cdn.test/a.png)',
    );
    expect(sanitizeInlineStyle('background-image:url(/media/a.png)')).toBe(
      'background-image:url(/media/a.png)',
    );
    expect(sanitizeInlineStyle('background-image:url(data:image/png;base64,AAA)')).toBe(
      'background-image:url(data:image/png;base64,AAA)',
    );
    expect(sanitizeInlineStyle('background-image:url(javascript:alert(1))')).toBe('');
    expect(sanitizeInlineStyle('background:url(//evil.test/a.png);color:red')).toBe('color:red');
  });

  it('returns an empty string when nothing survives', () => {
    expect(sanitizeInlineStyle('')).toBe('');
    expect(sanitizeInlineStyle('position:absolute')).toBe('');
  });
});

describe('makeBackgroundTranslucent', () => {
  it('turns opaque single-colour backgrounds translucent', () => {
    expect(makeBackgroundTranslucent('background:#fffdf8;color:#3d3d3d')).toBe(
      `background:rgba(255, 253, 248, ${HTML_BLOCK_BG_ALPHA});color:#3d3d3d`,
    );
    expect(makeBackgroundTranslucent('background-color:#16181d')).toBe(
      `background-color:rgba(22, 24, 29, ${HTML_BLOCK_BG_ALPHA})`,
    );
    expect(makeBackgroundTranslucent('background:#fc0')).toBe(
      `background:rgba(255, 204, 0, ${HTML_BLOCK_BG_ALPHA})`,
    );
    expect(makeBackgroundTranslucent('background:rgb(247, 249, 251)')).toBe(
      `background:rgba(247, 249, 251, ${HTML_BLOCK_BG_ALPHA})`,
    );
  });

  it('leaves gradients, images, named colours and existing alpha alone', () => {
    const untouched = [
      'background:linear-gradient(#fff,#000)',
      'background:url(/media/a.png) no-repeat',
      'background:white',
      'background:rgba(0,0,0,0.4)',
      'background-image:url(/media/a.png)',
    ];
    for (const style of untouched) expect(makeBackgroundTranslucent(style)).toBe(style);
  });

  it('only rewrites the background declaration in a longer style', () => {
    expect(
      makeBackgroundTranslucent('padding:16px;background:#fff;border-radius:12px'),
    ).toBe(`padding:16px;background:rgba(255, 255, 255, ${HTML_BLOCK_BG_ALPHA});border-radius:12px`);
  });

  it('marks only block-level tags for the treatment', () => {
    expect(isBlockLevelTag('SECTION')).toBe(true);
    expect(isBlockLevelTag('div')).toBe(true);
    expect(isBlockLevelTag('span')).toBe(false);
    expect(isBlockLevelTag('a')).toBe(false);
  });
});
