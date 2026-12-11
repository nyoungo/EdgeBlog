/**
 * 定时发文工作流：节点模型、默认流程与归一化。
 *
 * 工作流把「写一篇文章」拆成固定节点，每个节点有确定的输入与输出：
 *
 *   读取链接 / 联网搜索 → 大纲 → 正文 → 配图 → 封面 → 质检 → 发布 → 公众号推送
 *
 * 与旧的「让模型自己决定调什么工具」相比，节点顺序、取数与落库都由代码控制，
 * 模型只负责大纲与正文两处写作，失败时能精确停在某个节点。
 *
 * 本文件同时被前端与 Worker 引用，必须保持纯函数、不依赖运行时环境。
 */
import type {
  AutomationCoverMode,
  AutomationPublishMode,
  AutomationWorkflowNode,
  AutomationWorkflowNodeType,
  WechatArticleType,
} from './types';

export const WORKFLOW_NODE_TYPES: AutomationWorkflowNodeType[] = [
  'fetch',
  'raw',
  'search',
  'outline',
  'article',
  'image',
  'cover',
  'review',
  'publish',
  'wechat',
];

export interface WorkflowNodeMeta {
  label: string;
  /** 节点列表里的一句话作用说明。 */
  summary: string;
  /** 编辑面板里的补充提示。 */
  hint: string;
  icon: 'link' | 'search' | 'list' | 'pencil' | 'image' | 'check' | 'upload' | 'message';
}

/** 一个节点对外暴露的变量（下游用 `{{节点前缀.变量名}}` 引用）。 */
export interface WorkflowOutputMeta {
  name: string;
  label: string;
}

/**
 * 各类型节点执行完会写出的变量。
 *
 * 只列真正产出的字段：下游引用不存在的字段会在保存时直接报错，避免拼错后
 * 静默拿到空字符串。新增输出时记得同步 `functions/lib/workflow.ts` 的 setNodeVars。
 */
export const WORKFLOW_NODE_OUTPUTS: Record<AutomationWorkflowNodeType, WorkflowOutputMeta[]> = {
  fetch: [
    { name: 'text', label: '页面正文（拼接）' },
    { name: 'urls', label: '实际读取的链接' },
    { name: 'count', label: '成功页面数' },
  ],
  raw: [
    { name: 'title', label: '文章标题' },
    { name: 'content', label: '正文 Markdown' },
    { name: 'excerpt', label: '纯文本摘要' },
  ],
  search: [
    { name: 'text', label: '搜索结果摘要' },
    { name: 'urls', label: '结果链接' },
    { name: 'count', label: '结果条数' },
  ],
  outline: [{ name: 'text', label: '大纲 Markdown' }],
  article: [
    { name: 'title', label: '文章标题' },
    { name: 'content', label: '正文 Markdown' },
    { name: 'excerpt', label: '自动摘要' },
  ],
  image: [
    { name: 'urls', label: '图片地址（换行分隔）' },
    { name: 'first', label: '第一张图片地址' },
    { name: 'count', label: '图片张数' },
  ],
  cover: [
    { name: 'url', label: '封面地址' },
    { name: 'description', label: '封面画面描述' },
  ],
  review: [
    { name: 'content', label: '清理后的正文' },
    { name: 'words', label: '正文字数' },
  ],
  publish: [
    { name: 'url', label: '文章链接' },
    { name: 'slug', label: '文章 slug' },
    { name: 'id', label: '文章 ID' },
  ],
  wechat: [{ name: 'detail', label: '推送结果' }],
};

export const WORKFLOW_NODE_META: Record<AutomationWorkflowNodeType, WorkflowNodeMeta> = {
  fetch: {
    label: '读取链接',
    summary: '抓取写作要求里的链接正文，作为写作素材',
    hint: '链接留空时自动提取「写作要求」中的 http(s) 链接；全部读取失败会让本次执行失败，避免凭空编内容。',
    icon: 'link',
  },
  raw: {
    label: '原样转发',
    summary: '抓取页面正文，转成 Markdown 后直接发布，不做 AI 改写',
    hint: '不调用 AI：默认取 <div id="wx-article"> 的内容，也可填写别的 id/选择器；HTML 会转成 Markdown（保留标题、列表、引用、代码块与表格），内嵌 base64 图片转存到媒体库，文章封面取正文第一张图。',
    icon: 'link',
  },
  search: {
    label: '联网搜索',
    summary: '按关键词搜索，把摘要作为写作素材',
    hint: '适合没有固定链接、需要补充最新资料的选题。关键词留空时取写作要求的前 60 字。',
    icon: 'search',
  },
  outline: {
    label: '大纲',
    summary: '让 AI 先列一份文章大纲',
    hint: '大纲会作为「正文」节点的写作依据；不需要提纲时可以删除这个节点。',
    icon: 'list',
  },
  article: {
    label: '正文',
    summary: '按写作要求与素材流式生成文章',
    hint: '输出第一行是 # 标题，其余是 Markdown 正文。工作流必须有且至少启用一个正文节点。',
    icon: 'pencil',
  },
  image: {
    label: '配图',
    summary: '调用生图 API 生成图片并插入正文',
    hint: '画面描述留空时，优先取正文里最长的围栏代码块，再用文章标题兜底。生成失败会让本次执行失败，不会带着占位说明发布。',
    icon: 'image',
  },
  cover: {
    label: '封面',
    summary: '按策略生成、联网找图或使用指定图片',
    hint: '封面是可选产物：生成或下载失败只记警告，文章照常落库。',
    icon: 'image',
  },
  review: {
    label: '质检',
    summary: '检查正文长度、配图，并清理失败说明',
    hint: '不通过会直接让本次执行失败。留空下限时按 200 字检查。',
    icon: 'check',
  },
  publish: {
    label: '发布',
    summary: '保存为草稿或直接发布上线',
    hint: '工作流必须有且至少启用一个发布节点；公众号推送节点在其后执行。',
    icon: 'upload',
  },
  wechat: {
    label: '公众号推送',
    summary: '把文章同步到微信公众号草稿箱',
    hint: '需要先在「公众号设置」中启用并配置凭据；推送失败只记警告，不影响文章已发布的事实。',
    icon: 'message',
  },
};

/** 正文配图的判定：只认「点名」的写法，避免早报类任务被泛词误触发。 */
const IMAGE_REQUIRED_RE = /generate_image|生图|生成图片|图片生成工具/i;

export function requiresImageGeneration(prompt: string): boolean {
  return IMAGE_REQUIRED_RE.test(prompt);
}

/** 从文本里提取 http(s) 链接，去掉尾部标点并去重。 */
export function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"'`）)\]，。；、]+/gi) ?? [];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const raw of matches) {
    const url = raw.replace(/[.,;:!?]+$/, '');
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

/* --------------------------------------------------------------- 变量系统 */

/** `{{article.title}}` 这种引用；只认「节点前缀.字段」两段。 */
const VARIABLE_REF_RE = /\{\{\s*([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)\s*\}\}/gi;
const NODE_KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;

/** 把任意输入洗成合法的变量前缀；不合法时退回节点类型名。 */
export function sanitizeNodeKey(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const cleaned = raw.replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  if (!cleaned || !NODE_KEY_RE.test(cleaned)) return fallback;
  return cleaned;
}

function uniqueNodeKey(base: string, used: Set<string>): string {
  if (!used.has(base)) return base;
  let seq = 2;
  while (used.has(`${base}${seq}`)) seq += 1;
  return `${base}${seq}`;
}

/** 节点在变量引用里的前缀：显式 key 优先，否则退回类型名。 */
export function nodeVariableKey(node: AutomationWorkflowNode): string {
  return sanitizeNodeKey(node.key, node.type);
}

/** 为新节点挑一个当前工作流里未被占用的变量前缀，如 `image2`。 */
export function nextNodeKey(
  nodes: AutomationWorkflowNode[],
  type: AutomationWorkflowNodeType,
): string {
  const used = new Set(nodes.map(nodeVariableKey));
  return uniqueNodeKey(type, used);
}

/** 给所有缺少 key 的节点补上前缀，并解决重复（fetch / fetch2 …）。 */
export function withNodeKeys(nodes: AutomationWorkflowNode[]): AutomationWorkflowNode[] {
  const used = new Set<string>();
  return nodes.map((node) => {
    const key = uniqueNodeKey(sanitizeNodeKey(node.key, node.type), used);
    used.add(key);
    return { ...node, key };
  });
}

/** 依次取出文本里出现的变量引用（小写、去重）。 */
export function extractVariableRefs(text: string): string[] {
  const refs = new Set<string>();
  for (const match of text.matchAll(VARIABLE_REF_RE)) {
    const ref = match[1];
    if (ref) refs.add(ref.toLowerCase());
  }
  return [...refs];
}

export interface InterpolateResult {
  text: string;
  /** 找不到的引用；调用方负责提示，而不是让整次执行失败。 */
  missing: string[];
}

/** 用 `节点前缀.字段` → 值 的映射替换 `{{…}}`；未知引用替换为空串。 */
export function interpolateVariables(
  text: string,
  vars: Record<string, string>,
): InterpolateResult {
  if (!text.includes('{{')) return { text, missing: [] };
  const missing = new Set<string>();
  const out = text.replace(VARIABLE_REF_RE, (_match, rawRef: string) => {
    const ref = rawRef.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(vars, ref)) return vars[ref] ?? '';
    missing.add(ref);
    return '';
  });
  return { text: out, missing: [...missing] };
}

/**
 * 某个可写变量的字段集合：只有这些字段会做 `{{}}` 替换。
 *
 * 数字字段（字数、张数）刻意不支持变量，避免把字符串塞进 number 配置后
 * 产生难以发现的类型问题。
 */
function mapNodeTextFields(
  node: AutomationWorkflowNode,
  fn: (text: string) => string,
): AutomationWorkflowNode {
  switch (node.type) {
    case 'fetch':
      return { ...node, urls: (node.urls ?? []).map(fn) };
    case 'raw':
      return { ...node, rawUrl: fn(node.rawUrl ?? '') };
    case 'search':
      return { ...node, query: fn(node.query ?? '') };
    case 'outline':
    case 'article':
      return { ...node, instruction: fn(node.instruction ?? '') };
    case 'image':
      return { ...node, prompt: fn(node.prompt ?? '') };
    case 'cover':
      return {
        ...node,
        coverPrompt: fn(node.coverPrompt ?? ''),
        coverUrl: node.coverUrl ? fn(node.coverUrl) : node.coverUrl,
      };
    default:
      return node;
  }
}

function nodeTemplateTexts(node: AutomationWorkflowNode): string[] {
  switch (node.type) {
    case 'fetch':
      return node.urls ?? [];
    case 'raw':
      return node.rawUrl ? [node.rawUrl] : [];
    case 'search':
      return node.query ? [node.query] : [];
    case 'outline':
    case 'article':
      return node.instruction ? [node.instruction] : [];
    case 'image':
      return node.prompt ? [node.prompt] : [];
    case 'cover':
      return [node.coverPrompt ?? '', node.coverUrl ?? ''].filter(Boolean);
    default:
      return [];
  }
}

/** 下游可引用的变量清单；`beforeIndex` 之前（不含）已出现的节点。 */
export interface WorkflowVariableRef {
  /** 完整引用，如 `article.title`。 */
  ref: string;
  /** 节点变量前缀。 */
  key: string;
  /** 节点展示名（禁用时带说明）。 */
  nodeLabel: string;
  name: string;
  label: string;
}

export function workflowVariableRefs(
  nodes: AutomationWorkflowNode[],
  beforeIndex: number,
): WorkflowVariableRef[] {
  const refs: WorkflowVariableRef[] = [];
  const limit = Math.max(0, Math.min(beforeIndex, nodes.length));
  for (let index = 0; index < limit; index++) {
    const node = nodes[index];
    if (!node) continue;
    const key = nodeVariableKey(node);
    const nodeLabel = `${workflowNodeLabel(node)}${node.enabled ? '' : '（已禁用）'}`;
    for (const output of WORKFLOW_NODE_OUTPUTS[node.type]) {
      refs.push({
        ref: `${key}.${output.name}`,
        key,
        nodeLabel,
        name: output.name,
        label: output.label,
      });
    }
  }
  return refs;
}

/**
 * 保存前校验变量引用：只能引用前面已经出现的节点的**已声明输出**。
 *
 * 这里不检查节点是否启用：启用/禁用是可随时切换的开关，不该因为临时关掉一个
 * 节点就拒绝保存。运行到该节点时若确实没有产出，会替换为空串并在步骤详情里
 * 提示「未找到变量」。
 */
export function validateWorkflowVariables(nodes: AutomationWorkflowNode[]): string | null {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!node) continue;
    const allowed = new Set(workflowVariableRefs(nodes, index).map((item) => item.ref));
    for (const text of nodeTemplateTexts(node)) {
      for (const ref of extractVariableRefs(text)) {
        if (allowed.has(ref)) continue;
        const where = `「${workflowNodeLabel(node)}」`;
        // 引用的是后面节点的字段时，给出更具体的提示。
        const later = nodes
          .slice(index + 1)
          .find((item) => item && nodeVariableKey(item) === ref.split('.')[0]);
        return later
          ? `${where}引用了后面节点才会产出的变量 {{${ref}}}，请把变量所在的节点移到它前面`
          : `${where}引用了不存在或未声明的变量 {{${ref}}}`;
      }
    }
  }
  return null;
}

/** 把文本里对某个前缀的引用整体改写（节点重命名时用）。 */
function rewriteVariablePrefix(text: string, from: string, to: string): string {
  if (!text.includes('{{')) return text;
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`\\{\\{\\s*${escaped}\\.`, 'gi'), `{{${to}.`);
}

/**
 * 重命名节点变量前缀，并同步改写所有节点里对旧前缀的引用。
 *
 * 用 key 做引用比用节点 id 可读得多，代价是重命名会让下游引用失效；因此这里
 * 一次性改完，避免用户还要手动搜索替换。
 */
export function renameWorkflowNodeKey(
  nodes: AutomationWorkflowNode[],
  id: string,
  rawKey: string,
): AutomationWorkflowNode[] {
  const target = nodes.find((node) => node.id === id);
  if (!target) return nodes;
  const oldKey = nodeVariableKey(target);
  const used = new Set(
    nodes.filter((node) => node.id !== id).map((node) => nodeVariableKey(node)),
  );
  const nextKey = uniqueNodeKey(sanitizeNodeKey(rawKey, target.type), used);
  if (nextKey === oldKey && target.key === nextKey) return nodes;
  return nodes.map((node) => {
    const renamed = node.id === id ? { ...node, key: nextKey } : node;
    return mapNodeTextFields(renamed, (text) => rewriteVariablePrefix(text, oldKey, nextKey));
  });
}

let nodeSeq = 0;

/** 生成一个只在单个任务内唯一的节点 id。 */
function newNodeId(type: AutomationWorkflowNodeType): string {
  nodeSeq += 1;
  return `${type}-${Date.now().toString(36)}-${nodeSeq}-${Math.random().toString(36).slice(2, 6)}`;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

function cleanString(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** 按类型创建节点，带上该类型的默认配置。 */
export function createWorkflowNode(
  type: AutomationWorkflowNodeType,
  overrides: Partial<AutomationWorkflowNode> = {},
): AutomationWorkflowNode {
  const base: AutomationWorkflowNode = {
    id: newNodeId(type),
    type,
    enabled: true,
  };
  const defaults: AutomationWorkflowNode =
    type === 'fetch'
      ? { ...base, urls: [], maxChars: 3000 }
      : type === 'raw'
        ? { ...base, rawUrl: '', rawSelector: 'wx-article' }
        : type === 'search'
          ? { ...base, query: '', limit: 5 }
          : type === 'outline'
            ? { ...base, instruction: '' }
            : type === 'article'
              ? { ...base, instruction: '' }
              : type === 'image'
                ? { ...base, prompt: '', count: 1 }
                : type === 'cover'
                  ? { ...base, coverMode: 'ai', coverPrompt: '', coverUrl: null, coverDescribe: false }
                  : type === 'review'
                    ? { ...base, minChars: 200, requireImage: false }
                    : type === 'publish'
                      ? { ...base, publishMode: 'draft' }
                      : { ...base, wechatArticleType: 'news' };
  return { ...defaults, ...overrides, id: overrides.id ?? defaults.id, type };
}

export interface WorkflowSeed {
  prompt: string;
  coverMode: AutomationCoverMode;
  coverPrompt?: string;
  coverUrl?: string | null;
  coverDescribe?: boolean;
  publishMode: AutomationPublishMode;
  wechatPush?: boolean;
  wechatArticleType?: WechatArticleType;
}

/**
 * 旧任务（只有 prompt / cover_mode / publish_mode / wechat_push）的等价工作流。
 *
 * 读取时按需推导，不要求数据迁移：任务一旦在工作流编辑器里保存，就会写入
 * 显式的 workflow_json。`fetch` 节点默认不带固定链接，执行时自动从写作要求里
 * 提取，这样改了 prompt 不需要同步改节点。
 */
export function defaultWorkflow(seed: WorkflowSeed): AutomationWorkflowNode[] {
  const needsImage = requiresImageGeneration(seed.prompt);
  const coverNode = createWorkflowNode('cover', {
    coverMode: seed.coverMode,
    coverPrompt: seed.coverPrompt ?? '',
    coverUrl: seed.coverUrl ?? null,
    coverDescribe: seed.coverDescribe === true,
  });
  // 「看图写文」必须先解析封面再写作，所以这种封面节点要排在正文之前；
  // 其余模式（AI 生成 / 联网找图）依赖正文标题，只能排在正文之后。
  const describeFirst = seed.coverMode === 'fallback' && seed.coverDescribe === true;

  const nodes: AutomationWorkflowNode[] = [createWorkflowNode('fetch')];
  if (describeFirst) nodes.push(coverNode);
  nodes.push(createWorkflowNode('article'));
  if (needsImage) nodes.push(createWorkflowNode('image'));
  if (!describeFirst) nodes.push(coverNode);
  nodes.push(createWorkflowNode('review', { requireImage: needsImage }));
  nodes.push(createWorkflowNode('publish', { publishMode: seed.publishMode }));
  if (seed.wechatPush) {
    nodes.push(
      createWorkflowNode('wechat', { wechatArticleType: seed.wechatArticleType ?? 'news' }),
    );
  }
  return withNodeKeys(nodes);
}

/**
 * 把任意来源（数据库 JSON、请求体、编辑器状态）归一化成安全的节点数组。
 *
 * 规则刻意宽松：未知类型、坏字段直接丢弃或夹到合法区间，而不是整份工作流报错。
 * 节点 id 重复时重新生成，避免前端 React key 冲突。
 */
export function normalizeWorkflow(input: unknown): AutomationWorkflowNode[] {
  let raw: unknown = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];

  const nodes: AutomationWorkflowNode[] = [];
  const seenIds = new Set<string>();
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue;
    const source = item as Record<string, unknown>;
    const type = source.type;
    if (typeof type !== 'string' || !WORKFLOW_NODE_TYPES.includes(type as AutomationWorkflowNodeType)) {
      continue;
    }
    const nodeType = type as AutomationWorkflowNodeType;
    const node: AutomationWorkflowNode = {
      id: typeof source.id === 'string' && source.id.trim() ? source.id.trim().slice(0, 80) : newNodeId(nodeType),
      type: nodeType,
      enabled: source.enabled !== false,
    };
    if (seenIds.has(node.id)) node.id = newNodeId(nodeType);
    seenIds.add(node.id);

    const label = cleanString(source.label, 40);
    if (label) node.label = label;
    const key = cleanString(source.key, 32).toLowerCase();
    if (key) node.key = key;

    switch (nodeType) {
      case 'fetch': {
        const urls = Array.isArray(source.urls)
          ? source.urls
              .map((url) => cleanString(url, 1000))
              .filter((url) => /^https?:\/\//i.test(url))
              .slice(0, 10)
          : [];
        node.urls = urls;
        node.maxChars = clampInt(source.maxChars, 500, 10_000, 3000);
        break;
      }
      case 'raw':
        // 允许 {{变量}}：运行到该节点时才做插值，保存阶段只做长度限制。
        node.rawUrl = cleanString(source.rawUrl, 1000);
        node.rawSelector = cleanString(source.rawSelector, 200);
        break;
      case 'search':
        node.query = cleanString(source.query, 200);
        node.limit = clampInt(source.limit, 1, 10, 5);
        break;
      case 'outline':
      case 'article':
        node.instruction = cleanString(source.instruction, 4000);
        break;
      case 'image':
        node.prompt = cleanString(source.prompt, 2000);
        node.count = clampInt(source.count, 1, 6, 1);
        break;
      case 'cover': {
        const mode = source.coverMode;
        node.coverMode =
          mode === 'agent' || mode === 'fallback' || mode === 'none' ? mode : 'ai';
        node.coverPrompt = cleanString(source.coverPrompt, 2000);
        node.coverUrl = cleanString(source.coverUrl, 1000) || null;
        node.coverDescribe = source.coverDescribe === true;
        break;
      }
      case 'review':
        node.minChars = clampInt(source.minChars, 0, 20_000, 200);
        node.requireImage = source.requireImage === true;
        break;
      case 'publish':
        node.publishMode = source.publishMode === 'publish' ? 'publish' : 'draft';
        break;
      case 'wechat':
        node.wechatArticleType = source.wechatArticleType === 'newspic' ? 'newspic' : 'news';
        break;
    }
    nodes.push(node);
  }
  return withNodeKeys(nodes);
}

/** 节点在界面上的名称：自定义名优先，否则用类型默认名。 */
export function workflowNodeLabel(node: AutomationWorkflowNode): string {
  return node.label?.trim() || WORKFLOW_NODE_META[node.type].label;
}

/** 列表里展示的流程摘要，例如「读取链接 → 正文 → 发布」。 */
export function describeWorkflow(nodes: AutomationWorkflowNode[]): string {
  return nodes
    .filter((node) => node.enabled)
    .map((node) => workflowNodeLabel(node))
    .join(' → ');
}

export interface WorkflowLegacyFields {
  coverMode: AutomationCoverMode;
  coverPrompt: string;
  coverUrl: string | null;
  coverDescribe: boolean;
  publishMode: AutomationPublishMode;
  wechatPush: boolean;
  wechatArticleType: WechatArticleType;
}

/**
 * 从工作流反推任务级兼容字段。
 *
 * `automation_tasks.cover_mode / publish_mode / wechat_push` 仍然被列表徽标和
 * 旧客户端读取，所以保存工作流时同步一份；多个同类节点以第一个启用节点为准。
 */
export function workflowLegacyFields(nodes: AutomationWorkflowNode[]): WorkflowLegacyFields {
  const enabled = nodes.filter((node) => node.enabled);
  const cover = enabled.find((node) => node.type === 'cover');
  const publish = enabled.find((node) => node.type === 'publish');
  const wechat = enabled.find((node) => node.type === 'wechat');
  return {
    coverMode: cover?.coverMode ?? 'none',
    coverPrompt: cover?.coverPrompt ?? '',
    coverUrl: cover?.coverUrl ?? null,
    coverDescribe: cover?.coverMode === 'fallback' && cover?.coverDescribe === true,
    publishMode: publish?.publishMode ?? 'draft',
    wechatPush: Boolean(wechat),
    wechatArticleType: wechat?.wechatArticleType ?? 'news',
  };
}

/** 工作流至少要有一个启用的正文节点与一个启用的发布节点，否则执行必然失败。 */
export function validateWorkflow(nodes: AutomationWorkflowNode[]): string | null {
  if (nodes.length === 0) return '工作流至少需要一个节点';
  const enabled = nodes.filter((node) => node.enabled);
  // 「正文」与「原样转发」都能产出 content_md，二者取其一即可。
  if (!enabled.some((node) => node.type === 'article' || node.type === 'raw')) {
    return '工作流缺少启用的「正文」或「原样转发」节点';
  }
  if (!enabled.some((node) => node.type === 'publish')) return '工作流缺少启用的「发布」节点';
  return validateWorkflowVariables(nodes);
}