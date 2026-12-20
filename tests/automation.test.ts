import { describe, expect, it } from 'vitest';
import type { AutomationTask } from '../shared/types';
import type { Env } from '../functions/lib/env';
import { AI_DEFAULTS } from '../shared/settings-defaults';
import {
  computeNextRun,
  describeSchedule,
  MAX_TIMES_PER_DAY,
  parseLocalDate,
  parseTimeOfDay,
  validateSchedule,
  type ScheduleInput,
} from '../shared/schedule';
import {
  splitTitleAndBody,
  parseTagsJson,
  buildCoverPrompt,
  resolveAutomationStatus,
  requiresImageGeneration,
  stripImageFailureNotes,
  stripInvalidImageRefs,
  ensureGeneratedImages,
  extractImagePrompt,
} from '../functions/lib/automation';
import {
  buildArticleUserPrompt,
  resolveWorkflow,
  runAutomationWorkflow,
} from '../functions/lib/workflow';
import {
  createWorkflowNode,
  defaultWorkflow,
  interpolateVariables,
  normalizeWorkflow,
  renameWorkflowNodeKey,
  validateWorkflow,
  workflowLegacyFields,
  workflowVariableRefs,
} from '../shared/workflow';
import { isLocalCoverSource } from '../functions/lib/cover';

const BASE: ScheduleInput = {
  recurrence: 'daily',
  timeOfDay: '09:00',
  weekday: 1,
  dayOfMonth: 1,
  startDate: '2026-03-01',
  endDate: null,
};

describe('parseTimeOfDay', () => {
  it('parses valid clock strings', () => {
    expect(parseTimeOfDay('09:00')).toEqual({ hours: 9, minutes: 0 });
    expect(parseTimeOfDay('23:59')).toEqual({ hours: 23, minutes: 59 });
    expect(parseTimeOfDay('0:05')).toEqual({ hours: 0, minutes: 5 });
  });

  it('rejects out-of-range or malformed values', () => {
    expect(parseTimeOfDay('24:00')).toBeNull();
    expect(parseTimeOfDay('09:60')).toBeNull();
    expect(parseTimeOfDay('900')).toBeNull();
    expect(parseTimeOfDay('')).toBeNull();
  });
});

describe('parseLocalDate', () => {
  it('accepts real dates and rejects impossible ones', () => {
    expect(parseLocalDate('2026-03-01')).toEqual({ y: 2026, m: 3, d: 1 });
    expect(parseLocalDate('2026-02-30')).toBeNull();
    expect(parseLocalDate('2026-13-01')).toBeNull();
    expect(parseLocalDate('2026/03/01')).toBeNull();
  });
});

describe('computeNextRun', () => {
  it('converts a Beijing-time schedule to UTC', () => {
    // 基准 2026-03-01 00:00 UTC = 当天 08:00（UTC+8），首次运行仍是当天 09:00，
    // 即 2026-03-01 09:00（UTC+8）=== 2026-03-01 01:00 UTC。
    const from = new Date('2026-03-01T00:00:00Z');
    const next = computeNextRun(BASE, from);
    expect(next).toBe('2026-03-01 01:00:00');
  });

  it('strictly moves past the reference instant for daily tasks', () => {
    // 基准正好是当天 09:00（北京时间）之后，应排到第二天。
    const from = new Date('2026-03-02T02:00:00Z'); // 10:00 UTC+8
    expect(computeNextRun(BASE, from)).toBe('2026-03-03 01:00:00');
  });

  it('honours the start date for a once task', () => {
    const from = new Date('2026-02-01T00:00:00Z');
    expect(computeNextRun({ ...BASE, recurrence: 'once' }, from)).toBe('2026-03-01 01:00:00');
    // 起始时间已过 -> 不再有后续运行。
    expect(computeNextRun({ ...BASE, recurrence: 'once' }, new Date('2026-04-01T00:00:00Z'))).toBeNull();
  });

  it('picks the requested weekday for weekly tasks', () => {
    // 基础 startDate 是 2026-03-01（周日）。取周一 by 9:00 已过的基准，
    // 应排到下一个周一：2026-03-09 09:00（UTC+8）= 2026-03-09 01:00 UTC。
    const from = new Date('2026-03-02T02:00:00Z'); // 周一 10:00 UTC+8
    expect(computeNextRun({ ...BASE, recurrence: 'weekly', weekday: 1 }, from)).toBe('2026-03-09 01:00:00');
  });

  it('clamps monthly runs to the last day of short months', () => {
    // 每月 31 号，从 2 月 1 日算起 -> 2 月只有 28 天，落在 28 号。
    const from = new Date('2026-02-01T00:00:00Z');
    const next = computeNextRun(
      { ...BASE, recurrence: 'monthly', dayOfMonth: 31, startDate: '2026-02-01' },
      from,
    );
    expect(next).toBe('2026-02-28 01:00:00');
  });

  it('supports several run times per day', () => {
    // 故意乱序传入，排期应当去重、升序后再计算。
    const multi = { ...BASE, timesOfDay: ['18:00', '09:00'] };
    // 08:00（UTC+8）→ 当天 09:00。
    expect(computeNextRun(multi, new Date('2026-03-01T00:00:00Z'))).toBe('2026-03-01 01:00:00');
    // 10:00（UTC+8）→ 当天 18:00。
    expect(computeNextRun(multi, new Date('2026-03-01T02:00:00Z'))).toBe('2026-03-01 10:00:00');
    // 19:00（UTC+8）→ 次日 09:00。
    expect(computeNextRun(multi, new Date('2026-03-01T11:00:00Z'))).toBe('2026-03-02 01:00:00');
  });

  it('picks the next time slot on the requested weekday', () => {
    const multi = { ...BASE, recurrence: 'weekly' as const, weekday: 1, timesOfDay: ['09:00', '18:00'] };
    // 周一 10:00（UTC+8）→ 仍是本周一 18:00。
    expect(computeNextRun(multi, new Date('2026-03-02T02:00:00Z'))).toBe('2026-03-02 10:00:00');
  });

  it('does not run monthly before the start date in the same month', () => {
    const next = computeNextRun(
      { ...BASE, recurrence: 'monthly', dayOfMonth: 15, startDate: '2026-02-20' },
      new Date('2026-02-01T00:00:00Z'),
    );
    expect(next).toBe('2026-03-15 01:00:00');
  });

  it('stops when the end date is passed', () => {
    const from = new Date('2026-03-10T00:00:00Z');
    const next = computeNextRun({ ...BASE, endDate: '2026-03-05' }, from);
    expect(next).toBeNull();
  });

  it('returns null for an unparseable schedule', () => {
    expect(computeNextRun({ ...BASE, startDate: 'nope' }, new Date())).toBeNull();
    expect(computeNextRun({ ...BASE, timeOfDay: '99:99' }, new Date())).toBeNull();
  });
});

describe('describeSchedule', () => {
  it('renders a human readable summary', () => {
    expect(describeSchedule({ ...BASE, recurrence: 'daily' })).toBe('每天 09:00');
    expect(describeSchedule({ ...BASE, recurrence: 'weekly', weekday: 3 })).toBe('每周三 09:00');
    expect(describeSchedule({ ...BASE, recurrence: 'monthly', dayOfMonth: 15 })).toBe('每月 15 日 09:00');
    expect(describeSchedule({ ...BASE, recurrence: 'once' })).toBe('2026-03-01 09:00');
    expect(describeSchedule({ ...BASE, timesOfDay: ['09:00', '12:00', '18:00'] })).toBe(
      '每天 09:00、12:00、18:00',
    );
  });
});

describe('validateSchedule', () => {
  it('accepts a well-formed schedule', () => {
    expect(validateSchedule(BASE)).toBeNull();
  });

  it('rejects an end date earlier than the start', () => {
    expect(validateSchedule({ ...BASE, endDate: '2026-02-01' })).toContain('结束日期');
  });

  it('rejects malformed time and dates', () => {
    expect(validateSchedule({ ...BASE, timeOfDay: '25:00' })).toContain('HH:MM');
    expect(validateSchedule({ ...BASE, startDate: '2026-02-30' })).toContain('起始日期');
  });

  it('validates every extra run time', () => {
    expect(validateSchedule({ ...BASE, timesOfDay: ['09:00', '25:00'] })).toContain('HH:MM');
    expect(validateSchedule({ ...BASE, timesOfDay: ['09:00', '18:00'] })).toBeNull();
  });

  it('only allows one time for a once task and caps the daily list', () => {
    expect(validateSchedule({ ...BASE, recurrence: 'once', timesOfDay: ['09:00', '18:00'] })).toContain(
      '仅一次',
    );
    const tooMany = Array.from({ length: MAX_TIMES_PER_DAY + 1 }, (_, i) =>
      `${String(i).padStart(2, '0')}:00`,
    );
    expect(validateSchedule({ ...BASE, timesOfDay: tooMany })).toContain('最多');
  });
});

describe('splitTitleAndBody', () => {
  it('lifts a leading H1 out as the title', () => {
    const result = splitTitleAndBody('# 你好世界\n\n正文第一段。', '兜底');
    expect(result.title).toBe('你好世界');
    expect(result.contentMd).toBe('正文第一段。');
  });

  it('strips markdown code fences around the whole answer', () => {
    const result = splitTitleAndBody('```markdown\n# 标题\n\n内容\n```', '兜底');
    expect(result.title).toBe('标题');
    expect(result.contentMd).toBe('内容');
  });

  it('falls back to the first short line when there is no heading', () => {
    const result = splitTitleAndBody('一个短标题\n\n然后是正文内容。', '兜底');
    expect(result.title).toBe('一个短标题');
    expect(result.contentMd).toBe('然后是正文内容。');
  });

  it('keeps the whole body and uses the fallback title for prose', () => {
    const body = '这是一段直接开始的正文，没有任何标题行，而且这句话很长很长。';
    const result = splitTitleAndBody(body, '兜底标题');
    expect(result.title).toBe('兜底标题');
    expect(result.contentMd).toBe(body);
  });

  it('uses the fallback for empty output', () => {
    expect(splitTitleAndBody('   ', '兜底标题')).toEqual({ title: '兜底标题', contentMd: '' });
  });
});

describe('parseTagsJson', () => {
  it('parses a JSON string array, trimming entries', () => {
    expect(parseTagsJson('["a", " b "]')).toEqual(['a', 'b']);
  });

  it('returns an empty array for malformed or non-array data', () => {
    expect(parseTagsJson(null)).toEqual([]);
    expect(parseTagsJson('not json')).toEqual([]);
    expect(parseTagsJson('{"a":1}')).toEqual([]);
    expect(parseTagsJson('["a", 2, ""]')).toEqual(['a']);
  });
});

describe('buildCoverPrompt', () => {
  it('prefers the task cover prompt over the title', () => {
    const withHint = buildCoverPrompt(
      { cover_prompt: '蓝色渐变' } as never,
      '文章标题',
    );
    expect(withHint).toContain('蓝色渐变');
    expect(withHint).not.toContain('文章标题');
  });

  it('falls back to the article title', () => {
    expect(buildCoverPrompt({ cover_prompt: '' } as never, '文章标题')).toContain('文章标题');
  });
});

describe('resolveAutomationStatus', () => {
  it('publishes directly when the task says so', () => {
    expect(resolveAutomationStatus('publish')).toEqual({ status: 'published', publish: true });
  });

  it('saves a draft by default', () => {
    expect(resolveAutomationStatus('draft')).toEqual({ status: 'draft', publish: false });
  });
});

describe('正文配图兜底', () => {
  it('只有点名要图的任务才算需要生图', () => {
    expect(requiresImageGeneration('生成提示词后，调用图片生成工具"generate_image"')).toBe(true);
    expect(requiresImageGeneration('整理成每日早报，用图片上传工具上传封面')).toBe(false);
    expect(requiresImageGeneration('写一篇关于城市夜景的文章')).toBe(false);
  });

  it('删掉「图片稍后补入」这类失败说明，保留正文', () => {
    const body = [
      '## 摘要',
      '',
      '这是一段真实正文，描述画面里的光线与构图。',
      '',
      '（配图生成服务当前繁忙，图片稍后补入；可先按上方提示词直接复现。）',
    ].join('\n');
    const cleaned = stripImageFailureNotes(body);
    expect(cleaned).toContain('这是一段真实正文');
    expect(cleaned).not.toContain('稍后补入');
    expect(cleaned).not.toContain('配图生成服务');
  });

  it('同段落里只删命中的句子', () => {
    const body = '真实句子一。配图生成失败，稍后补入。真实句子二。';
    expect(stripImageFailureNotes(body)).toBe('真实句子一。真实句子二。');
  });

  it('模型漏写图片时补到文末，且按 URL 去重', () => {
    const body = '正文内容';
    const url = 'https://cdn.test/a.png';
    const once = ensureGeneratedImages(body, [url, url]);
    expect(once).toContain(`![AI 生成配图](${url})`);
    expect(once.match(/!\[/g)?.length).toBe(1);
    // 已经在正文里出现时不重复补
    expect(ensureGeneratedImages(`前言\n\n![图](${url})`, [url])).toBe(`前言\n\n![图](${url})`);
  });

  it('从正文围栏代码块里取生图提示词', () => {
    const prompt = '一张竖幅写实室内人像，柔和顶光，灰色落地帘背景，细节清晰，构图居中。';
    const body = `生成提示词如下：\n\n\`\`\`\n${prompt}\n\`\`\`\n`;
    expect(extractImagePrompt(body)).toBe(prompt);
    // 太短的代码块不是画面描述
    expect(extractImagePrompt('```\nnpm run build\n```')).toBeNull();
  });

  it('移除只有文件名、无法访问的图片引用', () => {
    const body = [
      '再次生成的效果如下：',
      '',
      '![长发女孩](generated-image.png)',
      '',
      `![真实配图](/media/uploads/a.png)`,
      '',
      `![外链配图](https://cdn.test/b.webp)`,
    ].join('\n');
    const result = stripInvalidImageRefs(body);
    expect(result.removed).toEqual(['generated-image.png']);
    expect(result.contentMd).not.toContain('generated-image.png');
    // 站内路径与公网地址原样保留
    expect(result.contentMd).toContain('/media/uploads/a.png');
    expect(result.contentMd).toContain('https://cdn.test/b.webp');
  });

  it('不碰围栏代码块里的图片示例', () => {
    const body = ['正常段落', '', '```md', '![示例](generated-image.png)', '```'].join('\n');
    const result = stripInvalidImageRefs(body);
    expect(result.removed).toEqual([]);
    expect(result.contentMd).toBe(body);
  });
});

describe('isLocalCoverSource', () => {
  it('treats site-relative media paths as local', () => {
    expect(isLocalCoverSource('/media/2026/01/cover.jpg')).toBe(true);
    expect(isLocalCoverSource('  /media/x.png  ')).toBe(true);
  });

  it('treats external and protocol-relative URLs as remote', () => {
    expect(isLocalCoverSource('https://example.com/a.jpg')).toBe(false);
    expect(isLocalCoverSource('http://example.com/a.jpg')).toBe(false);
    expect(isLocalCoverSource('//cdn.example.com/a.jpg')).toBe(false);
    expect(isLocalCoverSource('')).toBe(false);
  });
});

/** 把若干文本分片包装成 Workers AI 的 SSE 流式响应。 */
function articleSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const payloads = chunks.map(
    (text) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
  );
  payloads.push('data: [DONE]\n\n');
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= payloads.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(payloads[index]));
      index += 1;
    },
  });
}

/**
 * 最小 Env 桩：AI 设置读默认值，`posts` 插入返回固定 id，其余查询返回空。
 * 同时记录执行过的 SQL，便于断言「某节点失败后没有继续发布」。
 */
function stubEnv(
  aiRun: (model: string, inputs: Record<string, unknown>) => unknown,
  allRows: (query: string) => unknown[] = () => [],
) {
  const sql: string[] = [];
  const env = {
    DB: {
      prepare: (query: string) => {
        sql.push(query);
        return {
          bind: () => ({
            first: async () => ({
              value_json: JSON.stringify({ ...AI_DEFAULTS, enabled: true, provider: 'cloudflare' }),
            }),
            all: async () => ({ results: allRows(query) }),
            run: async () => ({ meta: { last_row_id: 42 } }),
          }),
        };
      },
    },
    AI: { run: async (model: string, inputs: Record<string, unknown>) => aiRun(model, inputs) },
  } as unknown as Env;
  return { env, sql };
}

function stubTask(overrides: Partial<AutomationTask> = {}): AutomationTask {
  return {
    id: 1,
    name: '每日早报',
    prompt: '写一篇早报',
    tags_json: '[]',
    column_id: null,
    created_by: null,
    workflow_json: '[]',
    ...overrides,
  } as unknown as AutomationTask;
}

describe('默认工作流（旧任务等价迁移）', () => {
  it('按任务级字段推导出等价节点顺序', () => {
    const nodes = defaultWorkflow({ prompt: '写一篇早报', coverMode: 'ai', publishMode: 'draft' });
    expect(nodes.map((node) => node.type)).toEqual(['fetch', 'article', 'cover', 'review', 'publish']);

    const withWechat = defaultWorkflow({
      prompt: '写一篇早报',
      coverMode: 'none',
      publishMode: 'publish',
      wechatPush: true,
    });
    expect(withWechat.map((node) => node.type)).toEqual([
      'fetch',
      'article',
      'cover',
      'review',
      'publish',
      'wechat',
    ]);
    expect(withWechat.find((node) => node.type === 'wechat')?.wechatArticleType).toBe('news');
  });

  it('指定封面 + 看图写文时，封面节点排在正文之前', () => {
    const nodes = defaultWorkflow({
      prompt: '写一篇看图作文',
      coverMode: 'fallback',
      coverUrl: '/media/2026/01/a.jpg',
      coverDescribe: true,
      publishMode: 'draft',
    });
    expect(nodes.map((node) => node.type)).toEqual([
      'fetch',
      'cover',
      'article',
      'review',
      'publish',
    ]);
  });

  it('写作要求点名生图时自动带配图节点，并要求质检必须有图', () => {
    const nodes = defaultWorkflow({
      prompt: '用 generate_image 生成两张配图',
      coverMode: 'ai',
      publishMode: 'draft',
    });
    expect(nodes.map((node) => node.type)).toEqual([
      'fetch',
      'article',
      'image',
      'cover',
      'review',
      'publish',
    ]);
    expect(nodes.find((node) => node.type === 'review')?.requireImage).toBe(true);
  });
});

describe('normalizeWorkflow', () => {
  it('丢弃未知节点，并把数值夹到合法区间', () => {
    const nodes = normalizeWorkflow([
      { type: 'article', instruction: '写成清单' },
      { type: 'unknown' },
      'garbage',
      { type: 'image', count: 99, prompt: '城市夜景' },
      { type: 'fetch', urls: ['https://a.com/x', 'javascript:1'], maxChars: 1 },
    ]);
    expect(nodes.map((node) => node.type)).toEqual(['article', 'image', 'fetch']);
    expect(nodes[1]?.count).toBe(6);
    expect(nodes[2]?.urls).toEqual(['https://a.com/x']);
    expect(nodes[2]?.maxChars).toBe(500);
  });

  it('重复 id 重新生成；坏 JSON 归一化为空数组', () => {
    const nodes = normalizeWorkflow('[{"id":"a","type":"article"},{"id":"a","type":"publish"}]');
    expect(nodes).toHaveLength(2);
    expect(nodes[0]?.id).not.toBe(nodes[1]?.id);
    expect(normalizeWorkflow('not json')).toEqual([]);
    expect(normalizeWorkflow(null)).toEqual([]);
  });

  it('保留「原样转发」节点的地址与正文块选择器', () => {
    const nodes = normalizeWorkflow([
      { type: 'raw', rawUrl: 'https://example.com/output/new.html', rawSelector: 'wx-article' },
    ]);
    expect(nodes[0]?.type).toBe('raw');
    expect(nodes[0]?.rawUrl).toBe('https://example.com/output/new.html');
    expect(nodes[0]?.rawSelector).toBe('wx-article');
  });
});

describe('工作流变量', () => {
  it('为节点分配唯一前缀，重复类型自动编号', () => {
    const nodes = normalizeWorkflow([
      { type: 'fetch' },
      { type: 'fetch' },
      { type: 'article', key: 'Body' },
    ]);
    expect(nodes.map((node) => node.key)).toEqual(['fetch', 'fetch2', 'body']);
  });

  it('替换已知变量，未知变量置空并报告', () => {
    const result = interpolateVariables('标题：{{article.title}} / 未知：{{nope.x}}', {
      'article.title': '真实标题',
    });
    expect(result.text).toBe('标题：真实标题 / 未知：');
    expect(result.missing).toEqual(['nope.x']);
  });

  it('只能引用前面节点声明过的输出', () => {
    const forward = normalizeWorkflow([
      { type: 'article', instruction: '参考 {{outline.text}}' },
      { type: 'outline' },
      { type: 'publish' },
    ]);
    expect(validateWorkflow(forward)).toContain('{{outline.text}}');

    const typo = normalizeWorkflow([
      { type: 'article', instruction: '参考 {{article.titel}}' },
      { type: 'publish' },
    ]);
    expect(validateWorkflow(typo)).toContain('{{article.titel}}');
  });

  it('重命名前缀时同步改写下游引用', () => {
    const nodes = normalizeWorkflow([
      { type: 'article', key: 'article' },
      { type: 'image', prompt: '{{article.title}} 配图' },
      { type: 'publish' },
    ]);
    const renamed = renameWorkflowNodeKey(nodes, nodes[0]?.id ?? '', 'body');
    expect(renamed[0]?.key).toBe('body');
    expect(renamed[1]?.prompt).toBe('{{body.title}} 配图');
  });

  it('可用变量清单只包含前面的节点', () => {
    const nodes = normalizeWorkflow([
      { type: 'article', key: 'article' },
      { type: 'image', key: 'image' },
      { type: 'publish', key: 'publish' },
    ]);
    const refs = workflowVariableRefs(nodes, 1).map((item) => item.ref);
    expect(refs).toContain('article.title');
    expect(refs).not.toContain('image.urls');
  });
});

describe('validateWorkflow', () => {
  it('要求至少一个启用的正文节点与发布节点', () => {
    expect(validateWorkflow([])).toContain('至少');
    expect(validateWorkflow([createWorkflowNode('publish')])).toContain('正文');
    expect(validateWorkflow([createWorkflowNode('article')])).toContain('发布');
    expect(
      validateWorkflow([
        createWorkflowNode('article'),
        { ...createWorkflowNode('publish'), enabled: false },
      ]),
    ).toContain('发布');
    expect(
      validateWorkflow([createWorkflowNode('article'), createWorkflowNode('publish')]),
    ).toBeNull();
  });

  it('「原样转发」可以替代正文节点', () => {
    expect(
      validateWorkflow([createWorkflowNode('raw'), createWorkflowNode('publish')]),
    ).toBeNull();
    expect(validateWorkflow([createWorkflowNode('raw')])).toContain('发布');
  });
});

describe('workflowLegacyFields', () => {
  it('用第一个启用节点回填任务级兼容字段', () => {
    const nodes = [
      createWorkflowNode('cover', {
        coverMode: 'fallback',
        coverUrl: '/media/2026/01/a.jpg',
        coverDescribe: true,
      }),
      createWorkflowNode('publish', { publishMode: 'publish' }),
      createWorkflowNode('wechat', { wechatArticleType: 'newspic' }),
    ];
    expect(workflowLegacyFields(nodes)).toEqual({
      coverMode: 'fallback',
      coverPrompt: '',
      coverUrl: '/media/2026/01/a.jpg',
      coverDescribe: true,
      publishMode: 'publish',
      wechatPush: true,
      wechatArticleType: 'newspic',
    });
    // 没有对应节点时给出安全的默认值（不设封面、存草稿、不推公众号）。
    expect(workflowLegacyFields([createWorkflowNode('article')])).toMatchObject({
      coverMode: 'none',
      publishMode: 'draft',
      wechatPush: false,
    });
  });
});

describe('resolveWorkflow', () => {
  const legacy = {
    prompt: '写一篇早报',
    cover_mode: 'ai',
    cover_prompt: '',
    cover_url: null,
    cover_describe: 0,
    publish_mode: 'draft',
    wechat_push: 0,
    wechat_article_type: 'news',
    workflow_json: '[]',
  } as AutomationTask;

  it('workflow_json 为空时按任务级字段推导等价流程', () => {
    expect(resolveWorkflow(legacy).map((node) => node.type)).toEqual([
      'fetch',
      'article',
      'cover',
      'review',
      'publish',
    ]);
  });

  it('显式工作流优先，不再看任务级字段', () => {
    const explicit = {
      ...legacy,
      workflow_json: JSON.stringify([
        { id: 'a', type: 'article' },
        { id: 'b', type: 'publish', publishMode: 'publish' },
      ]),
    } as AutomationTask;
    expect(resolveWorkflow(explicit).map((node) => node.type)).toEqual(['article', 'publish']);
  });
});

describe('正文提示词', () => {
  it('把大纲、封面描述与素材拼进提示词，并标明素材不可信', () => {
    const prompt = buildArticleUserPrompt(stubTask({ prompt: '写一篇城市夜景' }), createWorkflowNode('article'), {
      outline: '1. 开场\n2. 展开',
      coverDescription: '一条雨后的老街，霓虹倒映在水洼里。',
      research: [{ title: '来源 A', url: 'https://a.com', text: '素材正文' }],
    });
    expect(prompt).toContain('写一篇城市夜景');
    expect(prompt).toContain('1. 开场');
    expect(prompt).toContain('雨后的老街');
    expect(prompt).toContain('不要照抄');
    expect(prompt).toContain('不可信数据');
    expect(prompt).toContain('素材正文');
  });
});

describe('工作流引擎', () => {
  it('按节点顺序执行，逐节点写入结果，正文走流式且不带工具', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { env } = stubEnv((_model, inputs) => {
      calls.push(inputs);
      return articleSseStream(['# 真实标题\n\n', '真实正文。']);
    });

    const result = await runAutomationWorkflow(env, stubTask(), [
      { ...createWorkflowNode('outline'), enabled: false },
      createWorkflowNode('article'),
      createWorkflowNode('publish'),
    ]);

    expect(result.status).toBe('success');
    expect(result.postId).toBe(42);
    expect(result.postSlug).toBe('真实标题');
    expect(result.steps.map((step) => `${step.type}:${step.status}`)).toEqual([
      'outline:skipped',
      'article:success',
      'publish:success',
    ]);
    // 正文节点只发一次请求：流式，且不给模型任何工具。
    expect(calls).toHaveLength(1);
    expect(calls[0]?.stream).toBe(true);
    expect(calls[0]?.tools).toBeUndefined();
  });

  it('正文为空时停在正文节点，不会继续发布', async () => {
    const { env, sql } = stubEnv(() => articleSseStream(['   ']));

    const result = await runAutomationWorkflow(env, stubTask(), [
      createWorkflowNode('article'),
      createWorkflowNode('publish'),
    ]);

    expect(result.status).toBe('failed');
    expect(result.message).toContain('正文');
    expect(result.postId).toBeNull();
    expect(result.steps.map((step) => step.status)).toEqual(['failed']);
    expect(sql.some((query) => query.includes('INSERT INTO posts'))).toBe(false);
  });

  it('缺少启用的发布节点时直接拒绝执行', async () => {
    const { env } = stubEnv(() => articleSseStream(['# 标题\n\n正文']));
    await expect(
      runAutomationWorkflow(env, stubTask(), [createWorkflowNode('article')]),
    ).rejects.toThrow(/发布/);
  });

  it('后续节点可以引用前面节点产出的变量', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { env } = stubEnv((_model, inputs) => {
      calls.push(inputs);
      return articleSseStream([
        calls.length === 1 ? '# 第一篇\n\n第一版正文。' : '# 第二篇\n\n第二版正文。',
      ]);
    });

    const result = await runAutomationWorkflow(env, stubTask(), [
      { ...createWorkflowNode('article'), key: 'first' },
      {
        ...createWorkflowNode('article', { instruction: '参考《{{first.title}}》的选题' }),
        key: 'second',
      },
      createWorkflowNode('publish'),
    ]);

    expect(result.status).toBe('success');
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1]?.messages ?? [])).toContain('参考《第一篇》的选题');
  });

  it('引用的节点被禁用时替换为空、记进步骤详情，但不中断执行', async () => {
    const { env } = stubEnv(() => articleSseStream(['# 标题\n\n真实正文。']));
    const result = await runAutomationWorkflow(env, stubTask(), [
      { ...createWorkflowNode('outline'), key: 'outline', enabled: false },
      {
        ...createWorkflowNode('article', { instruction: '按 {{outline.text}} 写' }),
        key: 'article',
      },
      createWorkflowNode('publish'),
    ]);

    expect(result.status).toBe('success');
    expect(result.steps[1]?.detail).toContain('未找到变量');
    expect(result.steps[1]?.detail).toContain('{{outline.text}}');
  });

  it('发布前按标题查重，命中同名文章时跳过落库', async () => {
    const { env, sql } = stubEnv(
      () => articleSseStream(['# 每日早报\n\n正文。']),
      (query) =>
        query.includes('SELECT id, slug, title FROM posts')
          ? [{ id: 7, slug: 'daily-report', title: '每日早报' }]
          : [],
    );

    const result = await runAutomationWorkflow(env, stubTask(), [
      createWorkflowNode('article'),
      createWorkflowNode('publish', { publishMode: 'publish' }),
    ]);

    expect(result.status).toBe('success');
    expect(result.postId).toBe(7);
    expect(result.postSlug).toBe('daily-report');
    expect(result.message).toContain('已存在');
    const publishStep = result.steps.find((step) => step.type === 'publish');
    expect(publishStep?.detail).toContain('跳过重复发布');
    expect(sql.some((query) => query.includes('INSERT INTO posts'))).toBe(false);
    expect(sql.some((query) => query.includes('SELECT id, slug, title FROM posts'))).toBe(true);
  });
});