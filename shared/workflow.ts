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

export const WORKFLOW_NODE_META: Record<AutomationWorkflowNodeType, WorkflowNodeMeta> = {
  fetch: {
    label: '读取链接',
    summary: '抓取写作要求里的链接正文，作为写作素材',
    hint: '链接留空时自动提取「写作要求」中的 http(s) 链接；全部读取失败会让本次执行失败，避免凭空编内容。',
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
  return nodes;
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
  return nodes;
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
  if (!enabled.some((node) => node.type === 'article')) return '工作流缺少启用的「正文」节点';
  if (!enabled.some((node) => node.type === 'publish')) return '工作流缺少启用的「发布」节点';
  return null;
}