import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { CardBlur, CardSize, CardStyle, PostSummary } from '@shared/types';
import { Icon } from '../ui/icons';
import { cn } from '../../lib/utils';
import { formatDateShort, formatNumber } from '../../lib/format';
import { useSettings } from '../../providers/SettingsProvider';

/**
 * 卡片尺寸表。
 *
 * 只描述「同一个骨架换密度」，不在这里决定结构：内边距、标题字号、摘要行数、
 * 封面比例、缩略图尺寸与元信息字号由五档风格共用，避免每种风格各长一套。
 */
export const CARD_SIZE: Record<
  CardSize,
  {
    pad: string;
    gap: string;
    title: string;
    excerpt: string;
    cover: string;
    /** 浮层卡的最小高度：封面是绝对定位铺满，卡面高度靠它撑起来。 */
    overlayMin: string;
    thumb: string;
    meta: string;
  }
> = {
  sm: {
    pad: 'p-3.5',
    gap: 'gap-1.5',
    title: 'text-[15px] leading-snug',
    excerpt: 'line-clamp-2 text-xs',
    cover: 'aspect-[3/2]',
    overlayMin: 'min-h-[14rem]',
    thumb: 'h-12 w-16',
    meta: 'text-[11px]',
  },
  md: {
    pad: 'p-4',
    gap: 'gap-2',
    title: 'text-base leading-snug sm:text-[17px]',
    excerpt: 'line-clamp-2 text-[13px]',
    cover: 'aspect-[16/9]',
    overlayMin: 'min-h-[16rem]',
    thumb: 'h-14 w-20',
    meta: 'text-[11px] sm:text-xs',
  },
  lg: {
    pad: 'p-5',
    gap: 'gap-2.5',
    title: 'text-lg leading-snug sm:text-xl',
    excerpt: 'line-clamp-3 text-sm',
    cover: 'aspect-[16/9]',
    overlayMin: 'min-h-[18rem]',
    thumb: 'h-16 w-24',
    meta: 'text-xs',
  },
};

/**
 * 卡面材质。
 *
 * 静态卡片背后是页面底色（同色系），`backdrop-filter` 在这里既看不出效果又
 * 白耗一次模糊，所以「模糊」在静态卡上只表示**通透度**：卡面从实底到半透，
 * 露出一点页面背景的纹理/图片。真正的背景模糊只留给压在图片上的浮层卡
 * （`mediaBlurClass`），那时身后确实有照片可以糊。
 */
const STATIC_SURFACE: Record<CardBlur, string> = {
  none: 'bg-surface',
  sm: 'bg-surface/95',
  md: 'bg-surface/85',
  lg: 'bg-surface/75',
};

/** 压在图片/视频上的浮层卡：对身后的照片做真正的背景模糊。 */
const MEDIA_BLUR: Record<CardBlur, string> = {
  none: '',
  sm: 'backdrop-blur-sm',
  md: 'backdrop-blur-md',
  lg: 'backdrop-blur-lg',
};

/** Card surface: 实底/半透卡 + 柔和投影；`overMedia` 的卡面被封面盖住，始终实底。 */
export function surfaceClass(blur: CardBlur, overMedia = false): string {
  return cn(
    'border border-border/70 shadow-card',
    overMedia ? 'bg-surface' : STATIC_SURFACE[blur],
  );
}

/** 浮层卡文字块背后的照片模糊（`cardBlur = none` 时不糊）。 */
export function mediaBlurClass(blur: CardBlur): string {
  return MEDIA_BLUR[blur];
}

/** 图片统一加 1px 内描边：浅色底上照片边缘不会糊进卡面。 */
const COVER_EDGE = 'outline outline-1 -outline-offset-1 outline-black/[0.06] dark:outline-white/10';

/** hover 时封面缓慢推近；`prefers-reduced-motion` 由 Tailwind 的 motion-reduce 兜住。 */
const COVER_ZOOM = 'transition-transform duration-500 ease-out group-hover:scale-[1.04] motion-reduce:transform-none';

/** Responsive grid class for a list of cards; honours the card style + size. */
export function cardGridClass(style: CardStyle, size: CardSize): string {
  // 极简不画卡片，改用一条分隔线把条目串成列表。
  if (style === 'minimal') return 'divide-y divide-border/60';
  if (style === 'compact') {
    if (size === 'sm') return 'grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3';
    if (size === 'lg') return 'grid gap-3';
    return 'grid gap-3 lg:grid-cols-2';
  }
  if (style === 'overlay') {
    if (size === 'sm') return 'grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';
    if (size === 'lg') return 'grid gap-6 sm:grid-cols-1 lg:grid-cols-2';
    return 'grid gap-5 sm:grid-cols-2 lg:grid-cols-3';
  }
  // items-start：网格卡不再被行高拉齐——日期/阅读量已经压在封面底部，正文
  // 末尾就是卡片末尾，短标题的文章不会在卡片下方空出一大块。
  if (size === 'sm') return 'grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';
  if (size === 'lg') return 'grid items-start gap-7 sm:grid-cols-1 lg:grid-cols-2';
  return 'grid items-start gap-6 sm:grid-cols-2 lg:grid-cols-3';
}

/** 封面（或没有封面时的占位块）。 */
export function Cover({
  url,
  title,
  className,
  alt,
}: {
  url: string | null;
  title: string;
  className?: string;
  /** 装饰性缩略图传空串，避免读屏重复标题。 */
  alt?: string;
}) {
  if (!url) {
    return (
      <div
        className={cn(
          'flex items-center justify-center bg-surface-2 text-faint',
          COVER_EDGE,
          className,
        )}
      >
        <Icon name="fileText" size={22} />
      </div>
    );
  }
  return (
    // 外层负责尺寸/圆角/裁切（调用方传进来的 className 仍然按「封面盒子」用），
    // 图片绝对定位铺满，再盖一层暗色模式专属的压暗层——与 hero 的遮罩同一口径，
    // 否则暗色主题下大片 hero 被压暗、下方卡片却全亮，页面上会出现一条断层。
    <div className={cn('relative overflow-hidden', className)}>
      <img
        src={url}
        alt={alt ?? title}
        loading="lazy"
        decoding="async"
        className={cn('absolute inset-0 h-full w-full object-cover', COVER_EDGE)}
      />
      <span className="eb-cover-scrim pointer-events-none absolute inset-0" aria-hidden="true" />
    </div>
  );
}

/** 贴顶标识：压在有封面的卡片左上角，没有封面时退化成一枚行内徽标。 */
function PinnedBadge({ overlay = false }: { overlay?: boolean }) {
  if (overlay) {
    return (
      <span className="absolute left-2.5 top-2.5 z-10 inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
        <Icon name="pin" size={11} />
        置顶
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-warning">
      <Icon name="pin" size={11} />
      置顶
    </span>
  );
}

/**
 * 卡片顶部的标签行：专栏在前、标签在后。
 * 小卡只留一个，避免一行三枚胶囊把标题挤走。
 *
 * `fit` 打开时用于网格卡的封底行：不换行，放不下或文字被截断的胶囊
 * **整枚隐藏**（而不是换行或露出半个）。用 ResizeObserver 跟随宽度变化重算。
 */
function CardLabels({
  post,
  size,
  onMedia = false,
  showPinned = true,
  fit = false,
  plain = false,
  className,
}: {
  post: PostSummary;
  size: CardSize;
  onMedia?: boolean;
  /** 有封面的网格/浮层卡已经把置顶标识压在图上，这里不要再重复一枚。 */
  showPinned?: boolean;
  /** 单行、放不下的标签整枚隐藏，不换行也不裁一半。 */
  fit?: boolean;
  /** 去掉胶囊，渲染成和日期一致的纯文字（用于网格卡封底那一行）。 */
  plain?: boolean;
  className?: string;
}) {
  const rowRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!fit) return;
    const el = rowRef.current;
    if (!el) return;

    const apply = () => {
      const kids = Array.from(el.children) as HTMLElement[];
      kids.forEach((k) => (k.style.display = ''));

      // 胶囊有两种裁切方式：标签文字直接挂在胶囊上（胶囊自身 overflow），
      // 专栏则是「胶囊 > 内层 truncate」。只看胶囊的 scrollWidth 会漏掉内层
      // 被截断的情况（内层 clientWidth 变小、外层始终等于自身宽度），
      // 所以要连同后代一起查。
      const isClipped = (k: HTMLElement) => {
        const check = (n: HTMLElement) => n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 1;
        if (check(k)) return true;
        return Array.from(k.querySelectorAll('*')).some((d) => check(d as HTMLElement));
      };

      const avail = el.clientWidth;
      const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
      let used = 0;
      let shown = 0;
      for (const k of kids) {
        const width = k.getBoundingClientRect().width;
        // 文字被 ellipsis 截断，或这一枚加进来会溢出 → 整枚隐藏。
        const next = used + (shown > 0 ? gap : 0) + width;
        if (isClipped(k) || (shown > 0 && next > avail + 0.5)) {
          k.style.display = 'none';
        } else {
          used = next;
          shown += 1;
        }
      }
    };

    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit, post, size]);

  // fit 模式要「能放几枚放几枚」，不能用条数上限提前裁掉本可以显示的标签。
  const maxTags = fit ? post.tags.length : size === 'sm' ? 1 : 2;
  const tags = post.tags.slice(0, maxTags);
  if (!post.column && tags.length === 0 && !(showPinned && post.pinned)) return null;

  // 封底那一行（plain）去掉胶囊，字号/颜色与旁边的日期完全一致；
  // 其余位置继续用胶囊，避免正文区的标签散成一句话。
  const bare = cn('inline-flex max-w-full shrink-0 items-center truncate', CARD_SIZE[size].meta, 'text-white/75');
  const columnClass = plain
    ? cn(bare, 'gap-1')
    : cn(
        'inline-flex max-w-full shrink-0 items-center gap-1 truncate rounded-full px-2 py-0.5 text-[11px] font-medium',
        onMedia
          ? 'bg-white/15 text-white backdrop-blur-sm'
          : 'border border-border/70 text-muted',
      );
  const tagClass = plain
    ? bare
    : cn(
        'inline-flex max-w-full shrink-0 items-center truncate rounded-full px-2 py-0.5 text-[11px] font-medium',
        onMedia ? 'bg-white/15 text-white backdrop-blur-sm' : 'bg-brand/[0.08] text-brand',
      );

  return (
    <div
      ref={rowRef}
      className={cn(
        'flex items-center',
        plain ? 'gap-x-3' : 'gap-1.5',
        fit ? 'flex-nowrap overflow-hidden' : 'flex-wrap',
        className,
      )}
    >
      {showPinned && post.pinned === 1 && <PinnedBadge />}
      {post.column && (
        <span className={columnClass}>
          <Icon name="columns" size={11} />
          <span className="truncate">{post.column.name}</span>
        </span>
      )}
      {tags.map((tag) => (
        <span key={tag.id} className={tagClass}>
          {tag.name}
        </span>
      ))}
    </div>
  );
}

/**
 * 只渲染日期 / 只渲染浏览量。
 *
 * 封底那一行需要把「浏览量靠左、日期靠右」分开放，所以拆成两个小件；
 * `PostMeta` 仍把它们用「·」串起来给正文底部使用。
 */
function MetaDate({ post, className }: { post: PostSummary; className?: string }) {
  return (
    <time
      className={cn('tabular-nums', className)}
      dateTime={post.published_at ?? post.created_at ?? undefined}
    >
      {formatDateShort(post.published_at ?? post.created_at)}
    </time>
  );
}

function MetaViews({ post, className }: { post: PostSummary; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 tabular-nums', className)}>
      <Icon name="eye" size={12} />
      {formatNumber(post.views)}
    </span>
  );
}

/**
 * 卡片元信息：日期 ·（可选）浏览量。
 *
 * 阅读时长已按需求移除，只保留日期；浏览量跟随后台开关。
 * 专栏与标签已经上移到标题上方，这里不再重复。
 */
export function PostMeta({
  post,
  className,
  onMedia = false,
}: {
  post: PostSummary;
  className?: string;
  /** 压在图片上时换成浅色文字。 */
  onMedia?: boolean;
}) {
  const { settings } = useSettings();
  const dot = <span aria-hidden="true" className={onMedia ? 'text-white/35' : 'text-border'}>·</span>;

  return (
    <div
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 tabular-nums',
        onMedia ? 'text-white/75' : 'text-faint',
        className,
      )}
    >
      <MetaDate post={post} />
      {settings.features.views && (
        <>
          {dot}
          <MetaViews post={post} />
        </>
      )}
    </div>
  );
}

/**
 * Wrap query hits in <mark> so a search result shows *where* it matched.
 * Case-insensitive, and a no-op when there is no query.
 */
function mark(text: string, query?: string) {
  const q = query?.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  let at = lower.indexOf(needle);
  if (at === -1) return text;
  while (at !== -1) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(
      <mark key={`${at}-${from}`} className="rounded bg-brand/20 px-0.5 text-inherit">
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    from = at + needle.length;
    at = lower.indexOf(needle, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/** 摘要是否显示：旧设置里没有该字段时按「显示」处理。 */
function useExcerpt(post: PostSummary, enabled = true): string {
  return enabled ? (post.excerpt?.trim() ?? '') : '';
}

/**
 * 一张文章卡片。
 *
 * 五种风格共用同一套解剖：封面 → 标签 → 标题 → 摘要（可关）→ 元信息。
 * hover 不做整体阴影上浮（六张卡同时发光很吵），改用边框转主色 + 封面推近
 * 来表达可点；整张卡是一个链接，任何位置都能点开。网格卡把标签压在封面
 * 左下角，不再占用正文标题上方的一行。
 */
export function PostCard({
  post,
  style,
  highlight,
}: {
  post: PostSummary;
  style?: CardStyle;
  /** Search query to highlight in the title/excerpt. */
  highlight?: string;
}) {
  const { settings } = useSettings();
  const vt = settings.features.viewTransitions;
  const cardStyle = style ?? settings.layout.cardStyle;
  const s = CARD_SIZE[settings.layout.cardSize];
  const blur = settings.layout.cardBlur;
  const showExcerpt = settings.layout.showExcerpt !== false;
  const excerpt = useExcerpt(post, showExcerpt);

  const href = `/posts/${post.slug}`;

  if (cardStyle === 'minimal') {
    return (
      <Link
        to={href}
        viewTransition={vt}
        className="group grid grid-cols-1 gap-x-6 gap-y-1.5 px-1 py-5 no-underline sm:grid-cols-[7.5rem_minmax(0,1fr)] first:pt-1 last:pb-1"
      >
        <div className="flex items-center gap-2 text-faint sm:block sm:pt-0.5">
          <time
            dateTime={post.published_at ?? post.created_at ?? undefined}
            className="text-[11px] font-medium uppercase tracking-wide tabular-nums"
          >
            {formatDateShort(post.published_at ?? post.created_at)}
          </time>
        </div>
        <div className="min-w-0">
          <h3
            className={cn(
              'min-w-0 text-wrap font-heading tracking-tight text-fg transition-colors group-hover:text-brand',
              s.title,
            )}
          >
            {mark(post.title, highlight)}
          </h3>
          {excerpt && (
            <p className={cn('mt-1.5 leading-relaxed text-muted', s.excerpt)}>
              {mark(excerpt, highlight)}
            </p>
          )}
          <CardLabels post={post} size={settings.layout.cardSize} className="mt-2" />
        </div>
      </Link>
    );
  }

  if (cardStyle === 'compact') {
    return (
      <Link
        to={href}
        viewTransition={vt}
        className={cn(
          'group flex items-center gap-3.5 rounded-2xl no-underline transition-colors hover:border-brand/40',
          surfaceClass(blur),
          s.pad,
        )}
      >
        <Cover
          url={post.cover_url}
          title={post.title}
          alt=""
          className={cn('shrink-0 rounded-xl', s.thumb)}
        />
        <div className="min-w-0 flex-1">
          <h3
            className={cn(
              'line-clamp-2 text-wrap font-heading tracking-tight text-fg transition-colors group-hover:text-brand',
              s.title,
            )}
          >
            {mark(post.title, highlight)}
          </h3>
          {excerpt && (
            <p className="mt-1 line-clamp-1 text-xs leading-relaxed text-muted">
              {mark(excerpt, highlight)}
            </p>
          )}
          <PostMeta post={post} className={cn('mt-1.5', s.meta)} />
        </div>
      </Link>
    );
  }

  if (cardStyle === 'overlay') {
    return (
      <Link
        to={href}
        viewTransition={vt}
        className={cn(
          'group relative flex h-full flex-col overflow-hidden rounded-2xl no-underline transition-colors hover:border-brand/40',
          s.overlayMin,
          surfaceClass(blur, true),
        )}
      >
        {/* 封面绝对定位铺满整张卡：同排卡片被撑高时，文字背后仍然是照片而不是空条。 */}
        <Cover
          url={post.cover_url}
          title={post.title}
          alt=""
          className={cn('absolute inset-0 h-full w-full', COVER_ZOOM)}
        />
        {post.pinned === 1 && <PinnedBadge overlay />}
        {/*
          渐变从第一行文字开始（不额外留过渡区），透明度从 0% 递增到 30%：
          图片上方与文字之外完全不加压暗，是最轻的一档兜底。
          `mediaBlurClass` 让文字背后的照片按「模糊」设置真正虚化——这是
          描述里「只有压在图片/视频上的卡片才真的做背景模糊」的落点。
        */}
        <div
          className={cn(
            s.pad,
            'relative mt-auto w-full bg-gradient-to-b from-transparent to-black/30',
            mediaBlurClass(blur),
          )}
        >
          <CardLabels post={post} size={settings.layout.cardSize} onMedia showPinned={false} />
          <h3
            className={cn(
              'mt-1.5 text-wrap font-heading tracking-tight text-white',
              s.title,
            )}
          >
            {mark(post.title, highlight)}
          </h3>
          {excerpt && (
            <p className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-white/80">
              {mark(excerpt, highlight)}
            </p>
          )}
          <PostMeta post={post} onMedia className={cn('mt-2', s.meta)} />
        </div>
      </Link>
    );
  }

  // grid (default)
  const hasCover = Boolean(post.cover_url);
  const hasLabels = Boolean(post.column) || post.tags.length > 0;
  const showViews = settings.features.views;
  return (
    <Link
      to={href}
      viewTransition={vt}
      className={cn(
        'group flex flex-col overflow-hidden rounded-2xl no-underline transition-colors hover:border-brand/40',
        surfaceClass(blur),
      )}
    >
      <div className="relative overflow-hidden">
        <Cover
          url={post.cover_url}
          title={post.title}
          alt=""
          className={cn('w-full', s.cover, COVER_ZOOM)}
        />
        {post.cover_url && post.pinned === 1 && <PinnedBadge overlay />}
        {/*
          封底一行：左侧放标签（有专栏/标签时）或浏览量（没有标签但浏览量
          开关打开时），右侧永远放日期。三者都用无胶囊的浅色文字、同一字号，
          只在底部铺一条短渐变保证可读。日期挪到这里以后正文不再有 footer，
          卡片靠 `items-start` 收在身上（不再被行高拉齐），所以正文下方
          不会空出一大块。
        */}
        {hasCover && (
          <div className="absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-4 bg-gradient-to-t from-black/55 via-black/20 to-transparent px-2.5 pb-2 pt-8">
            <div className="min-w-0 flex-1">
              {hasLabels ? (
                <CardLabels
                  post={post}
                  size={settings.layout.cardSize}
                  onMedia
                  showPinned={false}
                  fit
                  plain
                />
              ) : (
                showViews && (
                  <MetaViews post={post} className={cn('truncate text-white/75', s.meta)} />
                )
              )}
            </div>
            <MetaDate post={post} className={cn('shrink-0 text-white/75', s.meta)} />
          </div>
        )}
      </div>
      <div className={cn('flex flex-1 flex-col', s.pad, s.gap)}>
        {!post.cover_url && (
          <CardLabels post={post} size={settings.layout.cardSize} showPinned />
        )}
        <h3
          className={cn(
            'text-wrap font-heading tracking-tight text-fg transition-colors group-hover:text-brand',
            // 标题至少占两行：一行的标题和两行的标题不会让卡片高度差出一行。
            // `leading-snug` = 1.375，两行就是 2.75em（随字号自适应）。
            'min-h-[2.75em]',
            s.title,
          )}
        >
          {mark(post.title, highlight)}
        </h3>
        {excerpt && (
          <p className={cn('leading-relaxed text-muted', s.excerpt)}>
            {mark(excerpt, highlight)}
          </p>
        )}
        {!hasCover && (
          <footer className="mt-auto border-t border-border/60 pt-2.5">
            <PostMeta post={post} className={s.meta} />
          </footer>
        )}
      </div>
    </Link>
  );
}

/**
 * 杂志头条：封面与文字左右分栏，文字侧用更大的字号。
 * 只是网格列数不同，解剖与 `PostCard` 一致。
 */
export function LeadCard({ post }: { post: PostSummary }) {
  const { settings } = useSettings();
  const vt = settings.features.viewTransitions;
  const showExcerpt = settings.layout.showExcerpt !== false;
  const excerpt = useExcerpt(post, showExcerpt);

  return (
    <Link
      to={`/posts/${post.slug}`}
      viewTransition={vt}
      className={cn(
        'group grid gap-5 overflow-hidden rounded-2xl p-4 no-underline transition-colors hover:border-brand/40 sm:p-6 md:grid-cols-[minmax(0,1.02fr)_minmax(0,0.98fr)] md:items-center md:gap-8',
        surfaceClass(settings.layout.cardBlur),
      )}
    >
      <div className="order-2 min-w-0 md:order-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-medium text-brand">
            <Icon name="sparkles" size={11} />
            头条
          </span>
          {post.pinned === 1 && <PinnedBadge />}
          {post.column && (
            <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full border border-border/70 px-2 py-0.5 text-[11px] font-medium text-muted">
              <Icon name="columns" size={11} />
              <span className="truncate">{post.column.name}</span>
            </span>
          )}
        </div>
        <h2 className="mt-3 text-wrap font-heading text-2xl leading-[1.16] tracking-tight text-fg transition-colors group-hover:text-brand sm:text-3xl md:text-[2rem]">
          {post.title}
        </h2>
        {excerpt && (
          <p className="mt-3 line-clamp-3 max-w-[46ch] text-sm leading-relaxed text-muted">
            {excerpt}
          </p>
        )}
        <div className="mt-4 border-t border-border/60 pt-3">
          <PostMeta post={post} />
        </div>
      </div>

      {post.cover_url && (
        <div className="order-1 overflow-hidden rounded-xl md:order-2">
          <Cover
            url={post.cover_url}
            title={post.title}
            alt=""
            className={cn('aspect-[4/3] w-full', COVER_ZOOM)}
          />
        </div>
      )}
    </Link>
  );
}

/** 杂志风格的次级条目：单行标题 + 摘要 + 右侧缩略图。 */
export function RowCard({ post, highlight }: { post: PostSummary; highlight?: string }) {
  const { settings } = useSettings();
  const vt = settings.features.viewTransitions;
  const s = CARD_SIZE[settings.layout.cardSize];
  const showExcerpt = settings.layout.showExcerpt !== false;
  const excerpt = useExcerpt(post, showExcerpt);

  return (
    <Link
      to={`/posts/${post.slug}`}
      viewTransition={vt}
      className="group flex items-start gap-4 rounded-xl px-2 py-4 no-underline transition-colors hover:bg-surface-2/60 sm:gap-5 sm:px-3"
    >
      <div className="min-w-0 flex-1">
        <h3
          className={cn(
            'text-wrap font-heading tracking-tight text-fg transition-colors group-hover:text-brand',
            s.title,
          )}
        >
          {mark(post.title, highlight)}
        </h3>
        {excerpt && (
          <p className={cn('mt-1.5 leading-relaxed text-muted', s.excerpt)}>
            {mark(excerpt, highlight)}
          </p>
        )}
        <PostMeta post={post} className="mt-2" />
      </div>

      {post.cover_url && (
        <div className={cn('hidden shrink-0 overflow-hidden rounded-xl sm:block', s.thumb)}>
          <Cover
            url={post.cover_url}
            title={post.title}
            alt=""
            className="h-full w-full transition-transform duration-500 group-hover:scale-[1.04] motion-reduce:transform-none"
          />
        </div>
      )}
    </Link>
  );
}
