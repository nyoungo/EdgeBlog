/**
 * Shared domain types — used by BOTH the Worker (backend) and the
 * React app (frontend). Keep this file free of any runtime imports so it can be
 * bundled into either environment.
 *
 * Naming mirrors the SQL columns in migrations/0001_init.sql exactly, so a row
 * returned from D1 can be assigned to these types with no mapping layer.
 */

/* ------------------------------------------------------------------ users */

export type Role = 'admin' | 'editor';

export interface User {
  id: number;
  username: string;
  display_name: string | null;
  /** Never leave the server. Omitted from all API responses. */
  password_hash?: string;
  role: Role;
  created_at: string;
}

export type PublicUser = Omit<User, 'password_hash'>;

/* ------------------------------------------------------------------ posts */

export type PostStatus = 'draft' | 'published' | 'scheduled';

/** 文章归属：博客（NULL）或某一个专栏。 */
export interface ColumnRef {
  id: number;
  slug: string;
  name: string;
}

export interface Post {
  id: number;
  slug: string;
  title: string;
  excerpt: string;
  content_md: string;
  cover_url: string | null;
  status: PostStatus;
  published_at: string | null;
  meta_title: string | null;
  meta_description: string | null;
  og_image: string | null;
  word_count: number;
  featured: 0 | 1;
  /** 0/1：置顶文章，公开列表优先展示。 */
  pinned: 0 | 1;
  views: number;
  author_id: number | null;
  /** NULL = 博客文章；有值 = 该专栏的文章。 */
  column_id: number | null;
  created_at: string;
  updated_at: string;
}

/** Post shape used by list/card endpoints — content_md is omitted to keep payloads small. */
export type PostSummary = Omit<Post, 'content_md'> & {
  tags: Tag[];
  author_name: string | null;
  /** 归属专栏（仅专栏文章返回），用于列表与搜索结果的标注。 */
  column?: ColumnRef | null;
};

/** Full post payload for the detail page. */
export interface PostDetail extends Post {
  tags: Tag[];
  author_name: string | null;
  /** 所属专栏；博客文章为 null。 */
  column: ColumnRef | null;
  prev: PostNeighbour | null;
  next: PostNeighbour | null;
  related: PostSummary[];
}

/* ---------------------------------------------------------------- columns */

/** 一篇文章条目的精简形态，用于专栏卡片里展示「最新文章」。 */
export interface ColumnPostRef {
  id: number;
  slug: string;
  title: string;
  published_at: string | null;
  created_at: string;
}

export interface Column {
  id: number;
  slug: string;
  name: string;
  description: string;
  cover_url: string | null;
  sort_order: number;
  /** 0/1：是否对访客可见。隐藏的专栏及其文章不出现在任何公开入口。 */
  visible: 0 | 1;
  /** 0/1：是否出现在首页侧栏的「专栏」卡片里。 */
  show_in_sidebar: 0 | 1;
  created_at: string;
  updated_at: string;
}

/** 公开专栏列表项：卡片所需的统计与最新文章。 */
export interface ColumnSummary extends Column {
  post_count: number;
  /** 最近一次发文时间（用于「x 天前更新」）。 */
  last_published_at: string | null;
  latest: ColumnPostRef[];
}

/** 侧栏卡片分组：绑定的专栏 + 该栏最新几篇。 */
export interface SidebarColumn extends ColumnRef {
  latest: ColumnPostRef[];
}

export interface PostNeighbour {
  slug: string;
  title: string;
}

/** Row shape of `GET /api/posts/archive` — just enough for a year list. */
export interface ArchiveEntry {
  slug: string;
  title: string;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

/** A post in the recycle bin (`deleted_at` is set). */
export type TrashedPost = Omit<Post, 'content_md'> & {
  deleted_at: string;
  tags: Tag[];
  author_name: string | null;
};

/* ------------------------------------------------------------------- tags */

export interface Tag {
  id: number;
  name: string;
  slug: string;
  /** Only present on tag-listing endpoints. */
  post_count?: number;
}

/* --------------------------------------------------------------- comments */

export type CommentStatus = 'pending' | 'approved' | 'rejected' | 'spam';

export interface Comment {
  id: number;
  post_id: number;
  parent_id: number | null;
  author: string;
  content: string;
  status: CommentStatus;
  created_at: string;
  /** Nested replies, assembled on the server from the flat table. */
  replies?: Comment[];
  /** Comment being replied to, for the admin moderation view. */
  post_title?: string;
  post_slug?: string;
}

/* ------------------------------------------------------------------ media */

export interface MediaItem {
  id: number;
  key: string;
  url: string;
  filename: string | null;
  size: number;
  mime: string;
  width: number | null;
  height: number | null;
  /** 视频封面图地址（上传时由首帧生成）；旧数据或图片为 null。 */
  thumbnail_url: string | null;
  created_at: string;
  /**
   * 是否正被文章 / 专栏 / 定时任务 / 设置引用（列表接口计算，1 = 已使用）。
   * 单条接口（上传、删除）不会带这个字段。
   */
  in_use?: number;
}

/** 一次「清理未使用媒体」的结果（接口按批删除，前端循环调用直到 remaining = 0）。 */
export interface MediaCleanupResult {
  deleted: number;
  remaining: number;
  freedBytes: number;
  keys: string[];
}

/** A post that references a media object — used before deleting an image. */
export interface MediaUsage {
  id: number;
  slug: string;
  title: string;
  status: PostStatus;
}

/* ------------------------------------------------------- automation (定时发文) */

export type AutomationRecurrence = 'once' | 'daily' | 'weekly' | 'monthly';

/**
 * 封面策略:
 *   ai       = Workers AI 生成;
 *   agent    = AI 联网找图并入库;
 *   fallback = 指定图片(本站地址直接引用,外网直链执行时下载入库);
 *   none     = 不设封面。
 */
export type AutomationCoverMode = 'ai' | 'agent' | 'fallback' | 'none';

/** 生成后的处理方式：draft = 保存为草稿；publish = 直接发布上线。 */
export type AutomationPublishMode = 'draft' | 'publish';

/**
 * 工作流节点类型。
 *
 *   fetch   读取链接（fetch_web_page）
 *   raw     原样转发（抓 HTML 不改写）
 *   search  联网搜索（web_search）
 *   outline 大纲
 *   article 正文
 *   image   配图（generate_image）
 *   cover   封面
 *   review  质检
 *   publish 发布（落库）
 *   wechat  公众号推送
 */
export type AutomationWorkflowNodeType =
  | 'fetch'
  | 'raw'
  | 'search'
  | 'outline'
  | 'article'
  | 'image'
  | 'cover'
  | 'review'
  | 'publish'
  | 'wechat';

/**
 * 一个工作流节点。
 *
 * 字段按类型生效（其余字段忽略），这样节点在 JSON 里是普通对象，前后端与
 * 数据库都能直接存取，不需要为每种类型各写一套表结构。
 */
export interface AutomationWorkflowNode {
  /** 任务内唯一，用于前端 key 与运行记录的节点定位。 */
  id: string;
  type: AutomationWorkflowNodeType;
  enabled: boolean;
  /**
   * 变量前缀，下游用 `{{key.变量}}` 引用本节点的输出。
   * 归一化时按类型生成（fetch / fetch2 …）并保证唯一。
   */
  key?: string;
  /** 自定义名称，留空用类型默认名。 */
  label?: string;
  /** fetch：固定链接；留空则自动从写作要求里提取。raw：原样转发地址。 */
  urls?: string[];
  /** fetch：单页正文的字符上限。 */
  maxChars?: number;
  /** raw：要原样转发（不做 AI 改写）的页面地址。 */
  rawUrl?: string;
  /** raw：正文块的 id/选择器；留空时取 `wx-article` 或整个 body。 */
  rawSelector?: string;
  /** search：关键词；留空则取写作要求前 60 字。 */
  query?: string;
  /** search：结果条数。 */
  limit?: number;
  /** outline / article：额外要求。 */
  instruction?: string;
  /** image：画面描述；留空则从正文代码块/标题自动生成。 */
  prompt?: string;
  /** image：生成张数。 */
  count?: number;
  /** cover：封面策略。 */
  coverMode?: AutomationCoverMode;
  /** cover：生成封面的额外提示。 */
  coverPrompt?: string;
  /** cover：指定封面地址（fallback）。 */
  coverUrl?: string | null;
  /** cover：用视觉模型解析指定封面，作为正文素材。 */
  coverDescribe?: boolean;
  /** review：正文最少字数。 */
  minChars?: number;
  /** review：是否必须有配图。 */
  requireImage?: boolean;
  /** publish：落库方式。 */
  publishMode?: AutomationPublishMode;
  /** wechat：推送类型。 */
  wechatArticleType?: WechatArticleType;
}

/** 运行记录里的单个节点执行结果。 */
export interface AutomationWorkflowStep {
  nodeId: string;
  type: AutomationWorkflowNodeType;
  label: string;
  status: 'success' | 'failed' | 'skipped';
  startedAt: string;
  durationMs: number;
  /** 一句产出摘要或失败原因。 */
  detail: string;
}

export type AutomationRunStatus = 'success' | 'failed';
export type AutomationLastStatus = AutomationRunStatus | 'running';

/**
 * 一条定时自动写文任务。
 *
 * 排期字段（recurrence / time_of_day / times_of_day / weekday / day_of_month /
 * start_date / end_date）全部是 UTC+8（北京时间）语义；`next_run_at` 是换算后的
 * UTC 时间，与 posts.published_at 等使用同一 SQLite `YYYY-MM-DD HH:MM:SS` 格式。
 */
export interface AutomationTask {
  id: number;
  name: string;
  /** 写作要求 / 主题，直接作为 AI 指令。 */
  prompt: string;
  /** NULL = 生成到博客；有值 = 生成到该专栏。 */
  column_id: number | null;
  /** JSON 字符串数组；仅博客文章生效。 */
  tags_json: string;
  cover_mode: AutomationCoverMode;
  cover_prompt: string;
  cover_url: string | null;
  /** 指定封面时是否用视觉模型看图生成正文素材（仅 fallback 模式生效）。 */
  cover_describe: 0 | 1;
  publish_mode: AutomationPublishMode;
  recurrence: AutomationRecurrence;
  /** 'HH:MM'（UTC+8）：首个执行时刻；兼容旧客户端与旧数据。 */
  time_of_day: string;
  /** JSON 字符串数组：一天内的多个执行时刻（'HH:MM'，UTC+8）；'[]' 表示沿用 time_of_day。 */
  times_of_day: string;
  /** 0=周日 … 6=周六（weekly 有效）。 */
  weekday: number;
  /** 1–31（monthly 有效）。 */
  day_of_month: number;
  /** 'YYYY-MM-DD'（UTC+8）：首次可运行日期。 */
  start_date: string;
  end_date: string | null;
  enabled: 0 | 1;
  /** 生成成功后是否同步推送到微信公众号草稿箱（由工作流里的公众号节点同步）。 */
  wechat_push: 0 | 1;
  /** 同步到公众号时的消息类型：图文消息 / 图片消息（贴图）。 */
  wechat_article_type: WechatArticleType;
  /** 工作流节点 JSON；'[]' 表示沿用任务级旧字段推导的默认流程。 */
  workflow_json: string;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: AutomationLastStatus | null;
  last_error: string | null;
  last_post_id: number | null;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
}

/** 后台列表用的任务视图：标签与归属已在服务端展开。 */
export interface AutomationTaskView extends Omit<AutomationTask, 'tags_json' | 'workflow_json'> {
  tags: string[];
  /** 已解析的工作流；老任务由任务级字段自动推导。 */
  workflow: AutomationWorkflowNode[];
  column: ColumnRef | null;
  /** 最近一次成功生成的文章（供列表跳转）。 */
  last_post: { id: number; slug: string; title: string; status: PostStatus } | null;
}

/** 一次执行的运行记录。 */
export interface AutomationRun {
  id: number;
  task_id: number;
  status: AutomationRunStatus;
  message: string | null;
  post_id: number | null;
  post_slug: string | null;
  cover_url: string | null;
  /** 本次执行里每个节点的结果。 */
  steps: AutomationWorkflowStep[];
  started_at: string | null;
  finished_at: string;
  created_at: string;
}

/* --------------------------------------------------------- settings model */

export type ThemeMode = 'light' | 'dark' | 'system';
export type FontChoice = 'sans' | 'serif' | 'mono';
export type FontScale = 'sm' | 'md' | 'lg';
export type RadiusSize = 'none' | 'sm' | 'md' | 'lg';
export type LineHeightChoice = 'compact' | 'normal' | 'relaxed';
export type SidebarPosition = 'left' | 'right' | 'none';
export type CardStyle = 'magazine' | 'minimal' | 'grid' | 'overlay' | 'compact';
export type CardSize = 'sm' | 'md' | 'lg';
export type CardBlur = 'none' | 'sm' | 'md' | 'lg';
export type ThemePreset =
  | 'ink'
  | 'midnight'
  | 'solar'
  | 'seasaltt'
  | 'forest'
  | 'cyber';

export interface SiteSettings {
  name: string;
  tagline: string;
  description: string;
  logo: { type: 'text' | 'image'; text: string; imageUrl: string };
  /** 首页侧栏「关于」卡片:可单独设置圆形头像与简介,留空回退到站点 Logo / 描述。 */
  aboutLogo: string;
  aboutText: string;
  favicon: string;
  footerText: string;
  footerLinks: Array<{ label: string; href: string }>;
  locale: string;
}

export type BackgroundLayout =
  | 'cover'
  | 'contain'
  | 'center'
  | 'tile'
  | 'repeat-x'
  | 'repeat-y';

export type BackgroundAttachment = 'fixed' | 'scroll';

export interface ThemeSettings {
  preset: ThemePreset;
  mode: ThemeMode;
  /** Empty string => use the preset's primary color. */
  primaryColor: string;
  /**
   * @deprecated Legacy light-mode background. Kept so rows saved before the
   * split keep rendering; the editor writes the two fields below instead.
   */
  backgroundColor: string;
  /** Global page background for light mode. Empty => preset background. */
  backgroundColorLight: string;
  /** Global page background for dark mode. Empty => preset background. */
  backgroundColorDark: string;
  /** Global background image URL. Empty string => none. */
  backgroundImage: string;
  /** How the background image is laid out (size + repeat preset). */
  backgroundLayout: BackgroundLayout;
  /** `fixed` keeps the image pinned to the viewport while scrolling. */
  backgroundAttachment: BackgroundAttachment;
  /** Scrim opacity over the image (0–0.9) so text stays readable. */
  backgroundScrim: number;
  fontBody: FontChoice;
  fontHeading: FontChoice;
  fontScale: FontScale;
  radius: RadiusSize;
  maxWidth: string;
  lineHeight: LineHeightChoice;
  /** Dark-mode code highlight theme (legacy single value). */
  codeTheme: string;
  /** Light-mode code highlight theme; empty = paired default (github). */
  codeThemeLight?: string;
  /**
   * Glass tint opacity for the header (0.05–0.95). Lower = more transparent.
   * Panels and chips derive from this value.
   */
  glassOpacity?: number;
}

export type HomeModuleId =
  | 'hero'
  | 'latest'
  | 'featured'
  | 'tags'
  | 'newsletter';

export interface HomeModule {
  id: HomeModuleId;
  enabled: boolean;
}

export type SidebarModuleId = 'about' | 'latest' | 'columns' | 'tags' | 'subscribe';

/** 侧栏卡片开关；数组顺序即渲染顺序。 */
export interface SidebarModule {
  id: SidebarModuleId;
  enabled: boolean;
}

export type HeroWidth = 'contained' | 'narrow' | 'full';
export type HeroAlign = 'left' | 'center';

/** Appearance of the homepage welcome ("hero") section. */
export interface HeroSettings {
  /** Box width: fills the content column, a narrow centred column, or full-bleed. */
  width: HeroWidth;
  /** Custom min-height (CSS length, e.g. `360px` / `60vh`); empty = auto. Ignored when `fullScreen`. */
  height: string;
  /** Full-bleed width and full viewport height. */
  fullScreen: boolean;
  /** CSS background (colour or gradient); empty = default gradient. */
  background: string;
  /**
   * Background video URL. Highest priority in the hero fallback chain
   * (video → image → colour).
   */
  backgroundVideo: string;
  /**
   * Background image URL. Shown when there is no video, and used as the video
   * poster on mobile / before the first frame loads.
   */
  backgroundImage: string;
  /**
   * Legacy unified media URL (image or video in one field), kept so rows saved
   * before the split keep rendering. New values go to the two fields above.
   */
  backgroundMedia: string;
  /** Loop the background video; when false it plays once and holds the last frame. */
  backgroundVideoLoop: boolean;
  /** Play the first pass from 0 instead of starting directly at `backgroundVideoStart`. */
  backgroundVideoFirstFromStart: boolean;
  /** Loop range start in seconds. The first pass starts here when `backgroundVideoFirstFromStart` is off. */
  backgroundVideoStart: number;
  /** Loop range end in seconds; 0 = end of the clip. Also stops here when looping is off. */
  backgroundVideoEnd: number;
  /** Scrim opacity over the background in light mode (0–1). */
  overlayLight: number;
  /** Scrim opacity over the background in dark mode (0–1). */
  overlayDark: number;
  /** Title & tagline colour (CSS colour); empty = inherit theme. */
  textColor: string;
  /** Description colour (CSS colour); empty = theme muted. */
  textMutedColor: string;
  align: HeroAlign;
}

export type NavPosition = 'static' | 'sticky' | 'fixed' | 'left';
export type NavStyle = 'default' | 'minimal' | 'pill';
export type NavBackground = 'solid' | 'glass' | 'transparent';
export type NavAlign = 'left' | 'center' | 'right';

/** Appearance of the site header / navigation bar. */
export interface HeaderSettings {
  /** `left` renders a vertical sidebar nav on desktop and a top bar on mobile. */
  position: NavPosition;
  style: NavStyle;
  background: NavBackground;
  /** Keep the bar transparent until the page is scrolled. */
  transparentOnTop: boolean;
  /** Bar height (CSS length, e.g. `64px`). */
  height: string;
  align: NavAlign;
  /** Logo wordmark colour (CSS colour); empty = theme foreground. */
  logoColor: string;
  /** Navigation link colour (CSS colour); empty = theme active/muted colours. */
  navColor: string;
  /** Colour of the action icons on the right (search / theme / admin / menu); empty = theme. */
  actionColor: string;
}

export interface LayoutSettings {
  /** Ordered; the Appearance panel drag-sorts this array. */
  homeModules: HomeModule[];
  /** 侧栏卡片（关于 / 最新 / 标签 / 订阅）的功能开关。 */
  sidebarModules: SidebarModule[];
  sidebar: SidebarPosition;
  cardStyle: CardStyle;
  /** Card size: affects padding, type scale and grid density. */
  cardSize: CardSize;
  /** Frosted-glass blur applied to card surfaces. */
  cardBlur: CardBlur;
  /** 列表卡片是否显示摘要；关闭后只保留标题与日期/阅读时长。 */
  showExcerpt: boolean;
  postsPerPage: number;
  hero: HeroSettings;
  header: HeaderSettings;
}

export interface NavItem {
  id: string;
  label: string;
  href: string;
  external: boolean;
  newTab: boolean;
}

export type SocialType =
  | 'github'
  | 'x'
  | 'email'
  | 'rss'
  | 'mastodon'
  | 'bluesky'
  | 'linkedin'
  | 'youtube'
  | 'wechat'
  | 'link';

export interface SocialLink {
  id: string;
  type: SocialType;
  label: string;
  url: string;
}

export interface FeatureFlags {
  comments: boolean;
  search: boolean;
  rss: boolean;
  views: boolean;
  viewTransitions: boolean;
  toc: boolean;
  backToTop: boolean;
  relatedPosts: boolean;
  prevNext: boolean;
}

export interface AdvancedSettings {
  customCss: string;
  headHtml: string;
  footerHtml: string;
  analytics: { provider: 'none' | 'plausible' | 'umami' | 'ga4'; token: string };
}

export interface CommentSettings {
  requireModeration: boolean;
  allowGuests: boolean;
  maxDepth: number;
  rateLimitSeconds: number;
  minLength: number;
  maxLength: number;
}

export interface PageContent {
  title: string;
  contentMd: string;
  updatedAt: string;
}

/* ------------------------------------------------------------------ music */

export type MusicMode = 'cloud' | 'local';
export type MusicPlayMode = 'order' | 'single' | 'random';

/** A single track for the local-mode playlist (mirrors the player's SongInfo). */
export interface MusicTrack {
  id: string;
  title: string;
  artist?: string;
  cover?: string;
  src: string;
}

/** Configuration for the embedded XF music player (default: disabled). */
export interface MusicSettings {
  enabled: boolean;
  language: 'zh' | 'en';
  /** `cloud` fetches a playlist from `apiUrl`; `local` uses the `playlist` below. */
  mode: MusicMode;
  apiUrl: string;
  playlist: MusicTrack[];
  theme: string;
  playerWidth: string;
  bottom: string;
  songListHeight: string;
  visibleSongListCount: number;
  volume: number;
  playMode: MusicPlayMode;
  isAutoPopup: boolean;
  isAutoPlaylist: boolean;
  /** Start playing automatically once the player is ready (browsers may still
   *  require a user gesture; the player then waits for the first interaction). */
  autoplay: boolean;
  colorfulLyric: boolean;
  audioVisualizer: boolean;
  rememberPlayback: boolean;
}

/* ------------------------------------------------------------- ai (admin) */

export type AiProvider = 'cloudflare' | 'openai' | 'deepseek' | 'custom';

/**
 * 生图服务商。
 *
 *   * `cloudflare` —— Workers AI 绑定（flux-1-schnell），无需 Key；
 *   * `openai` / `custom` —— OpenAI 兼容的 `/images/generations` 接口。
 *
 * 生图与文本对话分开配置：常见搭配是文本用 DeepSeek、图片用另一家的生图服务。
 */
export type AiImageProvider = 'cloudflare' | 'openai' | 'custom';

/** Request kind for the AI helper: a short excerpt, or a full Markdown article. */
export type AiGenerateMode = 'excerpt' | 'content';

/** Admin-only AI provider configuration (kept out of the public payload). */
export interface AiSettings {
  enabled: boolean;
  provider: AiProvider;
  baseUrl: string;
  apiKey: string;
  /** Monid 搜索网关（api.monid.ai）的 API Key，仅用于后台助手的联网搜索。 */
  monidApiKey: string;
  model: string;
  /**
   * 读图（视觉）模型，只用于「看图写文」时解析封面画面。
   *
   * 留空 = 不做封面描述：多数文本模型（DeepSeek 等）根本不看图片，硬发过去
   * 只会按文章主题编一段描述，看起来像解析结果、其实是幻觉。与主模型共用
   * provider / baseUrl / apiKey，只有模型名不同。
   */
  visionModel: string;
  temperature: number;
  maxTokens: number;
  /** 单次 AI 请求的最长等待时间（毫秒），后台「AI 设置」可调，默认 5 分钟。 */
  timeoutMs: number;
  excerptPrompt: string;
  contentPrompt: string;

  /* ---------------------------------------------------------------- 生图 */
  /** 是否启用生图（独立开关，避免误调用产生费用）。 */
  imageEnabled: boolean;
  imageProvider: AiImageProvider;
  /** 生图接口地址；`openai` 留空用官方地址，`custom` 必填。 */
  imageBaseUrl: string;
  /** 生图 API Key（仅存服务端）。 */
  imageApiKey: string;
  /** 生图模型，例如 `gpt-image-1` 或 `@cf/black-forest-labs/flux-1-schnell`。 */
  imageModel: string;
  /** 输出尺寸，形如 `1024x1024`；留空由接口决定。 */
  imageSize: string;
  /** 单次生图的最长等待时间（毫秒）。 */
  imageTimeoutMs: number;
}

/** AI settings safe to hand back to the admin UI (secrets replaced by flags). */
export type AiSettingsView = Omit<AiSettings, 'apiKey' | 'monidApiKey' | 'imageApiKey'> & {
  hasApiKey: boolean;
  /** Monid 搜索网关是否已配置 API Key。 */
  hasMonidApiKey: boolean;
  /** 生图 API 是否已配置 Key。 */
  hasImageApiKey: boolean;
  /** Workers AI binding (`env.AI`) is present in this deployment. */
  bindingAvailable: boolean;
  /** Feature is enabled AND the selected provider is actually usable. */
  ready: boolean;
};

/* ------------------------------------------------------- wechat (admin) */

/**
 * 公众号草稿的消息类型。
 *
 *   * `news`    —— 图文消息：`thumb_media_id` 必填，正文是 HTML，正文图走 uploadimg；
 *   * `newspic` —— 图片消息（俗称「贴图 / 小绿书」）：`image_info.image_list` 必填，
 *                  每张图必须是永久素材 media_id，最多 20 张，首张即封面；正文只能是纯文本。
 *
 * 两种类型的图片接口与 content 口径完全不同，不能互相复用，详见 `wechat-draft.ts`。
 */
export type WechatArticleType = 'news' | 'newspic';

/**
 * 微信公众号「服务端接口」配置（草稿推送用）。
 *
 * 与 AI 设置同样存放在 `settings` 表的私有命名空间 `wechat` 中，
 * AppSecret 绝不进入 `/api/settings/public`，只由 `/api/wechat/settings`
 * 以 `hasAppSecret` 掩码形式回给管理员。
 */
export interface WechatSettings {
  enabled: boolean;
  /** 公众号 AppID。 */
  appId: string;
  /** 公众号 AppSecret（仅存服务端）。 */
  appSecret: string;
  /** 草稿署名作者，微信限制 16 字，留空则不传。 */
  author: string;
  /** 是否自动打开评论（need_open_comment）。 */
  openComment: boolean;
  /** 是否仅粉丝可评论（only_fans_can_comment），仅 openComment 为真时生效。 */
  onlyFansCanComment: boolean;
  /** 推送到公众号时，封面图在正文中的位置；不插入时仍作为公众号封面。 */
  bodyCoverPosition: 'none' | 'top' | 'middle' | 'bottom';
  /** 推送因图片格式/体积失败时，是否让 AI 自动压缩或转换后重试一次。 */
  repairPushFailures: boolean;
  /**
   * 是否允许 Worker 在推送时解码/压缩图片。
   *
   * 需要 Workers 付费版：免费版每个请求只有 **10ms CPU**，wasm 解码/编码一张
   * 图就要 100ms 以上，请求会被边缘直接终止（Error 1102），前端只能看到
   * 「请求失败」。关闭时推送只按文件头/体积做校验，需要转换的图片带图名报错，
   * 由文章编辑器在浏览器侧（Canvas）先转成微信能接收的 jpg/png。
   */
  serverImageProcessing: boolean;
  /**
   * 远程图片压缩接口地址；留空表示不启用。
   *
   * Worker 只做「POST 文件 → 收二进制」这一层 I/O，不消耗 CPU，所以免费版也能用。
   * 按 uapis.cn `/api/v1/image/compress` 的约定实现：multipart 字段 `file`；
   * 输出格式/压缩等级等参数请直接拼在地址上（如 `?format=jpeg&level=1`），
   * 代码不会自动追加。接口没有宽高/目标体积参数，输出仍会按微信限制重新校验，
   * 不达标就指名报错。
   */
  imageCompressUrl: string;
  /** 远程压缩接口的 API Key（仅存服务端），留空则匿名调用。 */
  imageCompressToken: string;
  /**
   * multipart 上传时的文件字段名，默认 `file`。
   * 例：uapis.cn 用 `file`，compress.scdn.io 用 `image`。
   */
  imageCompressField: string;
  /**
   * 额外的表单字段（URL 编码形式，如 `quality=70&outputFormat=jpeg&response=binary`）。
   *
   * 不同接口对参数位置要求不同：uapis 走查询参数（拼在 URL 上），scdn 走表单字段。
   * 这里统一按表单字段追加，留空则不传。
   */
  imageCompressParams: string;
  /**
   * 「按 URL 转码」的图片代理地址（可选，留空表示不启用）。
   *
   * 定时发文跑在 Worker 里：没有浏览器的 Canvas，免费版也跑不了 wasm；而上传式的
   * 远程压缩接口（见上）经常带 JS 反爬，Cloudflare 出站请求会被拦成
   * `HTTP 456` + `_guard/html.js`，于是每天的定时推送都卡在同一张图。这里换成 GET：
   * 把原图的公网地址拼在地址末尾，由代理自己下载并缩放，Worker 只搬运字节。
   *
   * 地址必须以 `?url=` 或 `&url=` 结尾，宽度/质量/输出格式由管理员自己拼好，
   * 代码只追加 `encodeURIComponent(原图地址)`。默认值是 wsrv.nl——它本身走
   * Cloudflare，Worker 出站可达；但它按域名策略拒绝部分 TLD（实测 `.xyz` 被拒），
   * 所以站内 `/media/...` 图片仍要靠浏览器侧转换或自建转码接口。
   */
  imageTransformUrl: string;
  /** 是否在每篇推送文章末尾追加「小程序卡片」。 */
  miniprogramEnabled: boolean;
  /** 卡片跳转的小程序 AppID。 */
  miniprogramAppId: string;
  /** 卡片跳转的小程序页面路径，与 app.json 一致，可带参数。 */
  miniprogramPath: string;
  /** 卡片主标题。 */
  miniprogramTitle: string;
  /** 卡片副标题/描述（选填）。 */
  miniprogramDesc: string;
  /** 卡片配图地址（选填，站内 /media/… 或外链），留空则渲染无图卡片。 */
  miniprogramImage: string;
  /** 卡片按钮文字。 */
  miniprogramButton: string;
}

/** WeChat settings safe to return to the admin UI (secret replaced by a flag). */
export type WechatSettingsView = Omit<WechatSettings, 'appSecret' | 'imageCompressToken'> & {
  hasAppSecret: boolean;
  /** 已保存远程压缩接口的 API Key（不回显明文）。 */
  hasImageCompressToken: boolean;
  /** AppID 与 AppSecret 均已填写。 */
  configured: boolean;
};

/**
 * 公众号正文长度预检结果。
 *
 * 微信 `draft/add` 的 `content` 限制是「必须少于 2 万字符且小于 1M」,统计的是
 * **渲染后的 HTML 字符串**(含标签与 `style` 属性),不是 Markdown 字符数。
 * 这个结构同时供编辑器实时预检与 AI 的 `count_chars` 工具使用,保证两边口径一致。
 */
export interface WechatLengthReport {
  /** 推送时 content 的字符数(图片地址按典型 mmbiz URL 长度估算)。 */
  chars: number;
  /** 同上但图片地址按占位符计,是理论下限。 */
  charsMin: number;
  /** 文章正文（含正文里插入的封面）的字符数，不含文末小程序卡片。 */
  bodyChars: number;
  /** 推送时 content 的 UTF-8 字节数(含图片地址估算)。 */
  bytes: number;
  limitChars: number;
  limitBytes: number;
  /** 超过 2 万字符的字数,未超为 0。 */
  overChars: number;
  /** 是否在微信限制内。 */
  ok: boolean;
  /** 正文图片张数(含正文封面与小程序卡片配图)。 */
  imageCount: number;
  /** 每张图片地址按多少字符估算。 */
  imageUrlChars: number;
  /** 原文 Markdown 字符数(仅供参考,微信不按这个算)。 */
  markdownChars: number;
  /** 去掉所有标签后的可见文字字符数。 */
  visibleChars: number;
  /** 所有 `style="..."` 属性合计字符数,通常是最主要的开销。 */
  styleChars: number;
  /** 文末小程序卡片占用的字符数,未启用为 0。 */
  cardChars: number;
  /** 与推送时完全一致的超限提示,未超为 null。 */
  error: string | null;
}

/** 一次草稿推送的结果(后台按钮与定时任务的返回值)。 */
export interface WechatPushResult {
  /** 新草稿 media_id，或更新既有草稿时为 null。 */
  mediaId: string | null;
  /** 本次推送使用的消息类型。 */
  articleType: WechatArticleType;
  /** 是否为更新既有草稿（去重命中）。 */
  updated: boolean;
  /** 上传/复用的图片数量（news 为正文图，newspic 为图片消息的全部图片）。 */
  imageCount: number;
  /** 封面永久素材 id；newspic 为第一张图片的 media_id。 */
  thumbMediaId: string;
  title: string;
  /** 推送前剔除的无效图片引用数量（地址不是 http(s)/站内路径）。 */
  droppedImages?: number;
}

/* ------------------------------------------------------- ai chat assistant */

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Extra page context the assistant can use without asking the user. */
export interface AiChatContext {
  /** Current admin path, e.g. /admin/posts/hello-world. */
  path?: string;
  postId?: number;
  postSlug?: string;
}

/** One tool the assistant executed while handling a message. */
export interface AiChatAction {
  tool: string;
  summary: string;
  ok: boolean;
}

/** 服务端写作任务的阶段。 */
export type ArticleWriteStage = 'draft' | 'illustrate' | 'cover' | 'save';

/**
 * 写作任务（`write_article` 工具）的产出。
 *
 * 正文、配图与封面都在**同一次服务端流程**里完成，前端只需要展示结果，
 * 不再自己接力生成正文、也不再单独调配图接口拼装。
 */
export interface AiArticleDraftResult {
  postId: number;
  slug: string;
  title: string;
  url: string;
  words: number;
  segments: number;
  /** 正文是否已自然收尾；false 表示还可以让助手接着写（同一篇草稿可续跑）。 */
  complete: boolean;
  /** 本次流程插入正文的配图数量。 */
  images: number;
  coverUrl: string | null;
  /** 跳过或失败的环节说明（配图失败、预算不足等），不影响已写正文。 */
  notes: string[];
}

/**
 * POST /api/ai/generate 的结果（兼容接口）。
 *
 * 正文仍按「一次一段」返回:每次只返回一段(受本段 token 上限约束),`complete`
 * 表示模型是否已自然收尾。新的写作链路（编辑器与 AI 助手）改走 `/ai/write/stream`
 * 的服务端写作任务，不再由前端接力。摘要仍然是一次请求返回完整结果。
 */
export interface AiGenerateResult {
  text: string;
  mode: 'excerpt' | 'content';
  complete: boolean;
  /** 正文分段序号,从 0 开始;摘要固定为 0。 */
  index: number;
}

export interface AiArticleImageItem {
  id: number;
  url: string;
  width: number | null;
  height: number | null;
}

/** POST /api/ai/article-image 的结果：按最终文章正文生成的配图 / 封面。 */
export interface AiArticleImageResult {
  images: AiArticleImageItem[];
  durationMs: number;
}

/**
 * POST /api/ai/write 的结果：服务端一次跑完的写作任务。
 *
 * 正文分段、按最终正文配图、封面都在服务端完成，`text` 是已把配图补进去的
 * 最终正文；`postId` 非空表示已经写进那篇草稿。
 */
export interface AiArticleWriteResult {
  text: string;
  /** 正文是否自然收尾；false 表示还能用同一篇草稿继续写。 */
  complete: boolean;
  /** 实际请求了几段。 */
  segments: number;
  imageUrls: string[];
  coverUrl: string | null;
  postId: number | null;
  slug: string | null;
  title: string;
  /** 跳过/失败的环节说明（例如配图失败），不影响已写正文。 */
  notes: string[];
}

/** POST /api/ai/write 的 SSE 事件。 */
export type AiArticleWriteEvent =
  | { type: 'thinking'; text: string }
  | { type: 'writing'; progress: AiArticleWritingProgress }
  | { type: 'done'; result: AiArticleWriteResult }
  | { type: 'error'; message: string };

/**
 * 写作任务进度（`/api/ai/write/stream` 与助手 SSE 共用，放在 `writing` 事件里）。
 *
 * `text` 始终是**累计后的完整正文**：写正文阶段是这段累计的分段文本，
 * `illustrate`/`cover`/`save` 阶段是加上配图后的最终正文。
 */
export interface AiArticleWritingProgress {
  stage: ArticleWriteStage;
  text?: string;
  /** 第几段（从 1 开始）。 */
  segment?: number;
  /** 已生成并插入正文的配图地址。 */
  imageUrls?: string[];
  coverUrl?: string | null;
  /** 阶段说明，用于进度提示。 */
  detail?: string;
}

export interface AiChatResult {
  reply: string;
  actions: AiChatAction[];
  /** 服务端写作任务产出的草稿（`write_article` 调用成功时带出）。 */
  drafts?: AiArticleDraftResult[];
}

/**
 * POST /api/ai/chat/stream 的 SSE 事件(每条 `data:` 都是一个 JSON 载荷)。
 *
 * 流式输出同时解决了两个问题:长时间生成时响应头立即返回,不会撞 Cloudflare
 * 的代理读超时(524);推理模型的思考分片也能实时显示给用户,而不是干等。
 *
 * `writing` 是服务端写作任务的进度:正文分片与「正在配图」这类阶段都在同一条
 * 流里推给前端,前端不再需要自己发起后续请求。
 */
export type AiChatStreamEvent =
  | { type: 'phase'; phase: string }
  | { type: 'thinking'; text: string }
  | { type: 'content'; text: string }
  | { type: 'action'; action: AiChatAction }
  | { type: 'writing'; progress: AiArticleWritingProgress }
  | { type: 'done'; result: AiChatResult }
  | { type: 'error'; message: string };

/** POST /api/ai/generate/stream 的 SSE 事件(单段正文的接力生成)。 */
export type AiGenerateStreamEvent =
  | { type: 'thinking'; text: string }
  | { type: 'content'; text: string }
  | { type: 'done'; result: AiGenerateResult }
  | { type: 'error'; message: string };

/** The full configuration object returned by GET /api/settings/public. */
export interface PublicSettings {
  site: SiteSettings;
  theme: ThemeSettings;
  layout: LayoutSettings;
  navigation: NavItem[];
  social: SocialLink[];
  features: FeatureFlags;
  advanced: Pick<AdvancedSettings, 'customCss' | 'headHtml' | 'footerHtml' | 'analytics'>;
  comments: CommentSettings;
  pages: { about: PageContent };
  music: MusicSettings;
}

/* ------------------------------------------------------------ api envelope */

export interface ApiMeta {
  page?: number;
  perPage?: number;
  total?: number;
  totalPages?: number;
  /** 媒体库列表专用：当前未使用的文件数与占用字节（不受分页/筛选影响）。 */
  unused?: number;
  unusedBytes?: number;
  /** 使用状态统计失败时的原始错误（媒体库会显示提示；筛选/清理仍按准确口径拒绝）。 */
  usageError?: string;
}

export type ApiSuccess<T> = { ok: true; data: T; meta?: ApiMeta };
export type ApiFailure = { ok: false; error: { code: string; message: string; details?: unknown } };
export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;
