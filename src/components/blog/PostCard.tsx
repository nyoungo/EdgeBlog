import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { CardBlur, CardSize, CardStyle, PostSummary } from '@shared/types';
import { Badge } from '../ui/Badge';
import { Icon } from '../ui/icons';
import { cn } from '../../lib/utils';
import { formatDateShort, formatNumber } from '../../lib/format';
import { useSettings } from '../../providers/SettingsProvider';

const SIZE: Record<
  CardSize,
  { pad: string; title: string; excerpt: string; cover: string; thumb: string; meta: string }
> = {
  sm: {
    pad: 'p-3.5',
    title: 'text-sm',
    excerpt: 'line-clamp-2 text-xs',
    cover: 'aspect-[16/10]',
    thumb: 'h-12 w-16',
    meta: 'text-[11px]',
  },
  md: {
    pad: 'p-4 sm:p-5',
    title: 'text-lg',
    excerpt: 'line-clamp-3 text-sm',
    cover: 'aspect-[16/9]',
    thumb: 'h-16 w-24',
    meta: 'text-xs',
  },
  lg: {
    pad: 'p-5 sm:p-6',
    title: 'text-xl',
    excerpt: 'line-clamp-4 text-base',
    cover: 'aspect-[16/9]',
    thumb: 'h-20 w-28',
    meta: 'text-xs',
  },
};

const BLUR: Record<CardBlur, string> = {
  none: '',
  sm: 'bg-surface/80 backdrop-blur-md backdrop-saturate-150',
  md: 'bg-surface/75 backdrop-blur-lg backdrop-saturate-150',
  lg: 'bg-surface/70 backdrop-blur-xl backdrop-saturate-150',
};

/** Card surface: 白卡 + 柔和投影，浮层（blur）时改用半透明玻璃。 */
export function surfaceClass(blur: CardBlur): string {
  return cn(
    'border border-border/70 transition-shadow',
    blur === 'none'
      ? 'bg-surface shadow-card hover:shadow-lift'
      : cn(BLUR[blur], 'shadow-card hover:shadow-lift dark:bg-surface/[0.85]'),
  );
}

/** Responsive grid class for a list of cards; honours the card style + size. */
export function cardGridClass(style: CardStyle, size: CardSize): string {
  if (style === 'minimal' || style === 'compact') return 'grid gap-3';
  if (style === 'overlay') {
    if (size === 'sm') return 'grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';
    if (size === 'lg') return 'grid gap-6 sm:grid-cols-1 lg:grid-cols-2';
    return 'grid gap-5 sm:grid-cols-2 lg:grid-cols-3';
  }
  if (size === 'sm') return 'grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';
  if (size === 'lg') return 'grid gap-8 sm:grid-cols-1 lg:grid-cols-2';
  return 'grid gap-6 sm:grid-cols-2 lg:grid-cols-3';
}

function Cover({ url, title, className }: { url: string | null; title: string; className?: string }) {
  if (!url) {
    return (
      <div
        className={cn(
          'flex items-center justify-center bg-gradient-to-br from-surface-2 to-surface text-faint',
          className,
        )}
      >
        <Icon name="fileText" size={28} />
      </div>
    );
  }
  return (
    <img
      src={url}
      alt={title}
      loading="lazy"
      decoding="async"
      className={cn('object-cover', className)}
    />
  );
}

function Meta({ post, className }: { post: PostSummary; className?: string }) {
  const { settings } = useSettings();
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)}>
      <span className="inline-flex items-center gap-1">
        <Icon name="calendar" size={13} />
        {formatDateShort(post.published_at ?? post.created_at)}
      </span>
      {settings.features.views && (
        <span className="inline-flex items-center gap-1">
          <Icon name="eye" size={13} />
          {formatNumber(post.views)}
        </span>
      )}
      {/* 卡片整体是链接，专栏标识只能用 span（嵌套 a 不合法）。 */}
      {post.column && (
        <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-medium text-brand">
          <Icon name="columns" size={11} />
          {post.column.name}
        </span>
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

/**
 * A post card. The whole card is a single link so every area (cover, text,
 * padding) opens the article; `group` drives the hover states.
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
  const s = SIZE[settings.layout.cardSize];
  const blur = settings.layout.cardBlur;

  const href = `/posts/${post.slug}`;
  const tags = post.tags.slice(0, 3);

  if (cardStyle === 'minimal') {
    return (
      <Link
        to={href}
        viewTransition={vt}
        className="group block rounded-lg px-3 py-5 no-underline transition-colors hover:bg-surface-2 first:pt-0"
      >
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h3
              className={cn(
                'font-semibold leading-snug text-fg transition-colors group-hover:text-brand',
                s.title,
              )}
            >
              {mark(post.title, highlight)}
            </h3>
            <p className={cn('mt-1.5 text-muted', s.excerpt)}>{mark(post.excerpt, highlight)}</p>
            <div className="mt-2.5">
              <Meta post={post} className="text-faint" />
            </div>
          </div>
          {post.cover_url && (
            <Cover
              url={post.cover_url}
              title={post.title}
              className={cn('hidden shrink-0 rounded-lg sm:block', s.thumb)}
            />
          )}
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
          'group flex items-center gap-3 rounded-lg no-underline transition-colors hover:bg-surface-2',
          surfaceClass(blur),
          s.pad,
        )}
      >
        <Cover url={post.cover_url} title={post.title} className={cn('shrink-0 rounded-md', s.thumb)} />
        <div className="min-w-0 flex-1">
          <h3
            className={cn(
              'truncate font-semibold text-fg transition-colors group-hover:text-brand',
              s.title,
            )}
          >
            {mark(post.title, highlight)}
          </h3>
          <Meta post={post} className={cn('mt-1 text-faint', s.meta)} />
        </div>
      </Link>
    );
  }

  if (cardStyle === 'overlay') {
    return (
      <Link
        to={href}
        viewTransition={vt}
        className={cn('group relative flex h-full flex-col overflow-hidden rounded-xl no-underline', surfaceClass(blur))}
      >
        <Cover
          url={post.cover_url}
          title={post.title}
          className={cn('w-full transition-transform duration-500 group-hover:scale-[1.03]', s.cover)}
        />
        <div
          className={cn(
            'absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent eb-on-media',
            s.pad,
          )}
        >
          {tags.length > 0 && (
            <div className="mb-1.5 flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span
                  key={tag.id}
                  className="rounded-full bg-black/40 px-2 py-0.5 text-[11px] font-medium text-white ring-1 ring-white/25 backdrop-blur-sm"
                >
                  {tag.name}
                </span>
              ))}
            </div>
          )}
          <h3 className={cn('font-semibold leading-snug text-white', s.title)}>{mark(post.title, highlight)}</h3>
          <div className="mt-2">
            <Meta post={post} className="text-white/85" />
          </div>
        </div>
      </Link>
    );
  }

  if (cardStyle === 'grid') {
    return (
      <Link
        to={href}
        viewTransition={vt}
        className={cn(
          'group flex h-full flex-col overflow-hidden rounded-xl no-underline transition-colors',
          surfaceClass(blur),
        )}
      >
        <Cover url={post.cover_url} title={post.title} className={cn('w-full transition-transform duration-500 group-hover:scale-[1.02]', s.cover)} />
        <div className={cn('flex flex-1 flex-col gap-2', s.pad)}>
          <h3
            className={cn(
              'font-semibold leading-snug text-fg transition-colors group-hover:text-brand',
              s.title,
            )}
          >
            {mark(post.title, highlight)}
          </h3>
          <p className={cn('flex-1 text-muted', s.excerpt)}>{mark(post.excerpt, highlight)}</p>
          <Meta post={post} className="text-faint" />
        </div>
      </Link>
    );
  }

  // magazine (default): large cover, tags, richer meta
  return (
    <Link
      to={href}
      viewTransition={vt}
      className={cn(
        'group flex h-full flex-col overflow-hidden rounded-xl no-underline transition-colors',
        surfaceClass(blur),
      )}
    >
      <Cover
        url={post.cover_url}
        title={post.title}
        className={cn('w-full transition-transform duration-500 group-hover:scale-[1.02]', s.cover)}
      />
      <div className={cn('flex flex-1 flex-col gap-2.5', s.pad)}>
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <Badge key={tag.id} tone="brand">
                {tag.name}
              </Badge>
            ))}
          </div>
        )}
        <h3 className={cn('font-semibold leading-snug text-fg transition-colors group-hover:text-brand', s.title)}>
          {mark(post.title, highlight)}
        </h3>
        <p className={cn('flex-1 text-muted', s.excerpt)}>{mark(post.excerpt, highlight)}</p>
        <div className="pt-1">
          <Meta post={post} className="text-faint" />
        </div>
      </div>
    </Link>
  );
}
