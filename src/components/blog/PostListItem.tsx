import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { CardSize, PostSummary } from '@shared/types';
import { Icon } from '../ui/icons';
import { PostCard, cardGridClass, surfaceClass } from './PostCard';
import { cn } from '../../lib/utils';
import { formatDateShort, formatNumber } from '../../lib/format';
import { useSettings } from '../../providers/SettingsProvider';

/** 行卡片尺寸：只改内边距、标题字号与缩略图，不改变结构。 */
const ROW_SIZE: Record<CardSize, { gap: string; title: string; thumb: string }> = {
  sm: { gap: 'gap-x-3', title: 'text-base sm:text-lg', thumb: 'w-20' },
  md: { gap: 'gap-x-4 sm:gap-x-5', title: 'text-lg sm:text-xl', thumb: 'w-24' },
  lg: { gap: 'gap-x-4 sm:gap-x-5', title: 'text-xl sm:text-2xl', thumb: 'w-28' },
};

/** 头条卡片尺寸：跟随同一档设置，保证与行卡片节奏一致。 */
const LEAD_SIZE: Record<CardSize, { title: string }> = {
  sm: { title: 'text-2xl sm:text-3xl' },
  md: { title: 'text-2xl sm:text-4xl' },
  lg: { title: 'text-3xl sm:text-5xl' },
};

/** 搜索命中高亮；没有查询串时原样返回。 */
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
      <mark key={`${at}-${from}`} className="bg-brand/15 px-0.5 text-inherit">
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    from = at + needle.length;
    at = lower.indexOf(needle, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

function Meta({ post, className }: { post: PostSummary; className?: string }) {
  const { settings } = useSettings();
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint', className)}>
      <span>{formatDateShort(post.published_at ?? post.created_at)}</span>
      {settings.features.views && (
        <span className="inline-flex items-center gap-1">
          <Icon name="eye" size={12} />
          {formatNumber(post.views)}
        </span>
      )}
      {post.column && (
        // 整行卡片本身就是链接，这里只能用非交互的标识，避免嵌套 <a>。
        <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-medium text-brand">
          <Icon name="columns" size={11} />
          {post.column.name}
        </span>
      )}
      {post.tags.length > 0 && (
        <span className="truncate text-muted">{post.tags.slice(0, 2).map((tag) => tag.name).join(' / ')}</span>
      )}
    </div>
  );
}

/**
 * 首页头条：大号标题 + 摘要 + 封面。整块是一张柔和的卡片。
 */
export function LeadStory({ post }: { post: PostSummary }) {
  const { settings } = useSettings();
  const vt = settings.features.viewTransitions;
  const s = LEAD_SIZE[settings.layout.cardSize];
  const blur = settings.layout.cardBlur;

  return (
    <Link
      to={`/posts/${post.slug}`}
      viewTransition={vt}
      className={cn(
        'group grid overflow-hidden rounded-2xl p-4 no-underline transition-shadow hover:shadow-lift sm:p-6 md:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] md:items-center md:gap-8',
        surfaceClass(blur),
      )}
    >
      <div className="min-w-0">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-brand/10 px-2.5 py-1 text-[11px] font-medium text-brand">
          <Icon name="sparkles" size={11} />
          头条
        </span>
        <h2
          className={cn(
            'mt-3 font-heading leading-[1.14] tracking-tight text-fg transition-colors group-hover:text-brand',
            s.title,
          )}
        >
          {post.title}
        </h2>
        {post.excerpt && (
          <p className="mt-3 line-clamp-3 max-w-[46ch] text-[15px] leading-relaxed text-muted sm:mt-4">
            {post.excerpt}
          </p>
        )}
        <Meta post={post} className="mt-4 sm:mt-5" />
      </div>

      {post.cover_url && (
        <div className="overflow-hidden rounded-xl">
          <img
            src={post.cover_url}
            alt={post.title}
            loading="lazy"
            decoding="async"
            className="aspect-[4/3] w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
          />
        </div>
      )}
    </Link>
  );
}

/**
 * 行式条目：标题 + 摘要 + 右侧缩略图，放在同一张列表卡里。
 */
export function PostRow({ post, highlight }: { post: PostSummary; highlight?: string }) {
  const { settings } = useSettings();
  const vt = settings.features.viewTransitions;
  const s = ROW_SIZE[settings.layout.cardSize];

  return (
    <Link
      to={`/posts/${post.slug}`}
      viewTransition={vt}
      className={cn(
        'group flex rounded-xl px-3 py-4 no-underline transition-colors hover:bg-surface-2/70 sm:px-4 sm:py-5',
        s.gap,
      )}
    >
      <div className="min-w-0 flex-1">
        <h3
          className={cn(
            'font-heading leading-snug tracking-tight text-fg transition-colors group-hover:text-brand',
            s.title,
          )}
        >
          {mark(post.title, highlight)}
        </h3>
        {post.excerpt && (
          <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-muted">
            {mark(post.excerpt, highlight)}
          </p>
        )}
        <Meta post={post} className="mt-2.5" />
      </div>

      {post.cover_url && (
        <div className={cn('hidden shrink-0 overflow-hidden rounded-xl sm:block', s.thumb)}>
          <img
            src={post.cover_url}
            alt=""
            loading="lazy"
            decoding="async"
            className="aspect-[4/3] w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
          />
        </div>
      )}
    </Link>
  );
}

/**
 * 文章集合：把后台「文章卡片」的风格设置落到列表上。
 *
 * 杂志（默认）沿用「头条卡 + 列表卡」的版式；其余风格复用既有 PostCard
 * 的网格 / 浮层 / 极简 / 紧凑实现，尺寸与模糊设置对两者都生效。
 */
export function PostCollection({
  posts,
  lead = false,
  highlight,
}: {
  posts: PostSummary[];
  /** 杂志风格下是否把第一篇放大成头条。 */
  lead?: boolean;
  /** 搜索命中的高亮词。 */
  highlight?: string;
}) {
  const { settings } = useSettings();
  const { cardStyle, cardSize } = settings.layout;

  if (cardStyle === 'magazine') {
    const rest = lead ? posts.slice(1) : posts;
    return (
      <div>
        {lead && posts[0] && <LeadStory post={posts[0]} />}
        {rest.length > 0 && (
          <div
            className={cn(
              'mt-4 divide-y divide-border/60 overflow-hidden rounded-2xl p-1.5 sm:p-2',
              surfaceClass(settings.layout.cardBlur),
            )}
          >
            {rest.map((post) => (
              <PostRow key={post.id} post={post} highlight={highlight} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={cardGridClass(cardStyle, cardSize)}>
      {posts.map((post) => (
        <PostCard key={post.id} post={post} highlight={highlight} />
      ))}
    </div>
  );
}
