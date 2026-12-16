/**
 * 文章文本处理：标题拆分、配图补全与失败说明清理。
 *
 * 全部是纯函数，既被工作流引擎调用，也被测试直接引用；不依赖 Env，
 * 方便在 Worker、Node 测试与编辑器侧复用。
 */
import { requiresImageGeneration } from '@shared/workflow';
import { stripMarkdown } from './sanitize';

export { requiresImageGeneration };

export interface GeneratedArticle {
  title: string;
  contentMd: string;
}

/** 去掉模型爱加的 ``` 围栏。 */
function stripFences(text: string): string {
  const trimmed = text.trim();
  const match = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```$/.exec(trimmed);
  const inner = match?.[1];
  return inner ? inner.trim() : trimmed;
}

/**
 * 从模型输出拆出标题与正文。
 *
 * 约定让模型先输出 `# 标题`，但不同模型的格式习惯不一致，因此做多层兜底：
 * 一级标题 → 任意标题 → 首个非空行。
 */
export function splitTitleAndBody(raw: string, fallbackTitle: string): GeneratedArticle {
  const text = stripFences(raw);
  const lines = text.split('\n');
  let firstIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    if ((lines[i] ?? '').trim()) {
      firstIndex = i;
      break;
    }
  }
  if (firstIndex === -1) return { title: fallbackTitle, contentMd: '' };

  const firstLine = (lines[firstIndex] ?? '').trim();
  const heading = /^#{1,3}\s+(.+?)\s*#*$/.exec(firstLine);
  const headingTitle = heading?.[1];
  if (headingTitle) {
    const title = headingTitle.trim().slice(0, 200);
    const rest = [...lines.slice(0, firstIndex), ...lines.slice(firstIndex + 1)].join('\n').trim();
    return { title: title || fallbackTitle, contentMd: rest };
  }

  // 没有标题行：把首个非空行当标题，仅当其足够短且不像正文。
  const plain = firstLine.replace(/^#+\s*/, '').trim();
  if (plain.length > 0 && plain.length <= 60 && !/[。！？]$/.test(plain)) {
    const rest = [...lines.slice(0, firstIndex), ...lines.slice(firstIndex + 1)].join('\n').trim();
    if (rest) return { title: plain, contentMd: rest };
  }
  return { title: fallbackTitle, contentMd: text };
}

/** 模型把「图没生成出来」写进正文时的痕迹。 */
const IMAGE_FAILURE_MARKERS = [
  '稍后补入',
  '配图生成服务当前繁忙',
  '生图服务当前繁忙',
  '图片生成服务当前繁忙',
  '生图失败',
  '配图失败',
  '生成图片失败',
  '图片生成失败',
  '无法生成图片',
];

/**
 * 清掉正文里「图片稍后补入」这类失败说明。
 *
 * 模型在生图工具报错时会自己补一句解释，那属于失败痕迹而不是文章内容：
 * 短段落整段删除，长段落只删命中的那一句，避免误删正文。
 */
export function stripImageFailureNotes(contentMd: string): string {
  const hasMarker = (text: string) => IMAGE_FAILURE_MARKERS.some((marker) => text.includes(marker));
  const blocks = contentMd.split(/\n{2,}/);
  const kept: string[] = [];

  for (const block of blocks) {
    if (!hasMarker(block)) {
      kept.push(block);
      continue;
    }
    const sentences = block
      .split(/(?<=[。！？；])/)
      .filter((sentence) => !hasMarker(sentence))
      .join('')
      .trim();
    if (sentences) kept.push(sentences);
  }

  return kept.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 确保生成的图片出现在正文里。
 *
 * 模型经常拿到 URL 却忘了写进文章（或写到一半丢掉），这里按 URL 去重后把
 * 缺失的图片补到文末，不再依赖模型自觉。
 */
export function ensureGeneratedImages(contentMd: string, urls: string[]): string {
  const missing = [...new Set(urls.map((url) => url.trim()).filter(Boolean))].filter(
    (url) => !contentMd.includes(url),
  );
  if (missing.length === 0) return contentMd;
  const gallery = missing.map((url) => `![AI 生成配图](${url})`).join('\n\n');
  const body = contentMd.replace(/\s+$/, '');
  return body ? `${body}\n\n${gallery}\n` : `${gallery}\n`;
}

/** Markdown 图片语法；url 里不允许空白，标题可选。 */
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+"[^"]*")?\s*\)/g;

/**
 * 图片地址是否真的能取到：http(s) 绝对地址，或站内根路径（`/media/...`）。
 *
 * 模型偶尔会写出 `![配图](generated-image.png)` 这种只有文件名的占位地址，
 * 前台渲染出来就是 404，公众号推送更会直接失败（「媒体地址不是合法的 URL」）。
 */
export function isResolvableImageUrl(url: string): boolean {
  const value = url.trim();
  if (!value) return false;
  if (/^https?:\/\//i.test(value)) return true;
  return value.startsWith('/') && !value.startsWith('//');
}

/**
 * 移除正文里指向不存在资源的图片引用。
 *
 * 只处理围栏代码块之外的文本：讲解 Markdown 语法的文章里，代码块中的示例必须
 * 原样保留。删掉的是那种「本就不可能显示」的地址，返回值里的 `removed` 交给
 * 调用方写进运行记录，不做静默丢弃。
 */
export function stripInvalidImageRefs(contentMd: string): {
  contentMd: string;
  removed: string[];
} {
  const removed: string[] = [];
  // 按围栏代码块切开，奇数下标是代码块，原样保留。
  const parts = contentMd.split(/(```[\s\S]*?```)/g);
  const cleaned = parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return part.replace(MARKDOWN_IMAGE_RE, (match, alt: string, url: string) => {
        if (isResolvableImageUrl(url)) return match;
        removed.push(url.trim());
        return alt.trim();
      });
    })
    .join('');
  if (removed.length === 0) return { contentMd, removed };
  return {
    contentMd: cleaned.replace(/\n{3,}/g, '\n\n').trim(),
    removed,
  };
}

/**
 * 从正文里取图片提示词。
 *
 * 「看图写提示词」这类任务的提示词就放在围栏代码块里，取最长的那个；
 * 太短的内容（几行配置、一行命令）不是画面描述，直接放弃。
 */
export function extractImagePrompt(contentMd: string): string | null {
  const blocks = [...contentMd.matchAll(/```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)```/g)]
    .map((match) => (match[1] ?? '').trim())
    .filter((block) => block.length >= 20)
    .sort((a, b) => b.length - a.length);
  return blocks[0]?.slice(0, 2000) ?? null;
}

export interface ArticleIllustrationPromptInput {
  title?: string;
  /** 文章的最终正文；配图提示词必须从这里取材，而不是凭标题猜。 */
  contentMd?: string;
  extraHint?: string;
  kind?: 'illustration' | 'cover';
  index?: number;
  total?: number;
}

/**
 * 根据最终文章正文构造配图提示词。
 *
 * 配图与正文脱节的根源是「在正文写出来之前凭标题/模型猜测生图」；这里统一用
 * 最终标题 + 正文纯文本 + 小节标题构造提示词，保证画面主题来自成稿内容。
 */
export function buildArticleIllustrationPrompt(input: ArticleIllustrationPromptInput): string {
  const title = (input.title ?? '').trim();
  const contentMd = input.contentMd ?? '';
  const plain = stripMarkdown(contentMd).replace(/\s+/g, ' ').trim();
  const summary = plain.slice(0, 280);
  const headings = [...contentMd.matchAll(/^#{2,4}\s+(.+?)\s*#*$/gm)]
    .map((match) => (match[1] ?? '').replace(/[*`]/g, '').trim())
    .filter(Boolean)
    .slice(0, 5);

  const kindLabel = input.kind === 'cover' ? '文章封面图（头图）' : '文章正文插图';
  const parts = [`为文章${title ? `《${title}》` : ''}绘制一张与正文内容直接相关的${kindLabel}。`];
  if (summary) parts.push(`正文核心内容：${summary}`);
  if (headings.length > 0) parts.push(`文章涉及的小节：${headings.join('；')}`);
  const extraHint = (input.extraHint ?? '').trim();
  if (extraHint) parts.push(`额外画面要求：${extraHint.slice(0, 400)}`);
  const total = Math.max(1, input.total ?? 1);
  if (total > 1) {
    const index = Math.min(total - 1, Math.max(0, input.index ?? 0));
    parts.push(`这是同主题的第 ${index + 1}/${total} 张图，画面视角或构图要与其他几张不同。`);
  }
  parts.push(
    '要求：画面必须直接表现正文讲到的核心场景、对象或概念，不要偏离文章主题；不要出现大段文字、水印、网页截图或 UI 界面；构图干净、现代、有质感，横版构图。',
  );
  return parts.join('\n').slice(0, 2000);
}

/** 安全解析 tags_json，坏数据按空数组处理。 */
export function parseTagsJson(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}