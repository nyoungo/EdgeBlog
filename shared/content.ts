/**
 * 正文格式判定：这篇正文是 HTML 还是 Markdown。
 *
 * 「原样转发」节点抓来的是公众号排版的 HTML（排版全部写在内联样式里），渲染时必须
 * 原样保留这些标签与样式；AI 生成 / 手写的正文则是 Markdown。前台渲染、公众号推送、
 * 字数与摘要统计都读这里，口径不一致会让同一篇文章在不同位置表现成两种样子
 * （例如站点上是一堆无层级的 div，公众号里却是正常卡片）。
 */

/**
 * 看起来像 HTML 正文的开头：明显的块级标签，或编辑器约定的 `wx-article` 容器。
 *
 * 阈值刻意保守：只认块级标签，避免把以 `<` 开头的普通 Markdown（一行引用、尖括号
 * 示例、`<img>` 开头的手写 Markdown）误判成 HTML。
 */
const HTML_BODY_START =
  /^<(?:!doctype|html|body|div|section|article|main|p|h[1-6]|table|ul|ol|blockquote|pre|figure|header|footer)\b/i;

/** 判断正文是不是 HTML。空串按 Markdown 处理。 */
export function looksLikeHtmlBody(text: string): boolean {
  const value = (text ?? '').trimStart();
  if (!value.startsWith('<')) return false;
  return HTML_BODY_START.test(value) || /\bid=["']wx-article["']/i.test(text ?? '');
}
