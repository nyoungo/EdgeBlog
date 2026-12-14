import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import type { ApiMeta, HeaderSettings, HeroSettings, PostSummary } from '@shared/types';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/Feedback';
import { Icon } from '../components/ui/icons';
import { Pagination } from '../components/ui/Pagination';
import { PostCollection } from '../components/blog/PostListItem';
import { HeroBackgroundVideo } from '../components/blog/HeroBackgroundVideo';
import { PageWithSidebar } from '../components/layout/PageWithSidebar';
import { api, qs } from '../lib/api';
import { hexToRgb, relativeLuminance } from '../lib/color';
import { resolveHeroMedia } from '../lib/hero-media';
import { fetchTags } from '../lib/resource';
import { cn } from '../lib/utils';
import { useAsync, useDocumentTitle, useMediaQuery, useScrolled } from '../hooks';
import { useSettings } from '../providers/SettingsProvider';

type HeroStyle = CSSProperties & Record<`--${string}`, string>;

/**
 * 素材上的目标压暗强度。实测：7 秒循环视频里最亮帧的标题区域中位对比度
 * 2.5:1、最亮 10% 区域 1.3:1；叠到 0.36 左右后中位可到 ~5.5:1、最亮区域
 * ~3.3:1（够大字 AA）。overlay 自己已经到这个值时不叠加。
 */
const VEIL_TARGET = 0.36;

/** 章节标题：品牌色圆点 + 标题，右侧“全部”胶囊链接。 */
function SectionHeading({
  title,
  href,
  linkLabel = '全部',
  right,
}: {
  title: string;
  href?: string;
  linkLabel?: string;
  right?: ReactNode;
}) {
  return (
    <div className="mb-5 flex items-end justify-between gap-4 sm:mb-7">
      <div className="flex items-center gap-2.5">
        <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
        <h2 className="font-heading text-xl leading-none tracking-tight text-fg sm:text-2xl">
          {title}
        </h2>
      </div>
      {right ??
        (href && (
          <Link
            to={href}
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium text-muted no-underline transition-colors hover:bg-surface-2 hover:text-brand"
          >
            {linkLabel}
            <Icon name="arrowRight" size={13} />
          </Link>
        ))}
    </div>
  );
}

/**
 * 首页英雄区。
 *
 * 三档高度由既有字段推导，不新增设置：
 *   fullScreen            -> 全屏
 *   height 非空            -> 固定高度（默认 480px，移动 320px）
 *   两者都空               -> 自适应内容高度
 */
function HomeHero({
  hero,
  header,
  name,
  tagline,
  description,
  full,
}: {
  hero: HeroSettings;
  header: HeaderSettings;
  name: string;
  tagline: string;
  description: string;
  full: boolean;
}) {
  const media = resolveHeroMedia(hero);
  // 手机 / 平板不加载视频：直接显示封面图，省流量也避开自动播放限制。
  const compact = useMediaQuery('(max-width: 767px), (hover: none) and (pointer: coarse)');
  // 向下箭头只在页面还停在最顶部时出现，一旦开始滚动就淡出。
  const atTop = !useScrolled(0);

  const mode: 'full' | 'fixed' | 'auto' = hero.fullScreen
    ? 'full'
    : hero.height.trim()
      ? 'fixed'
      : 'auto';

  const fixedHeight = hero.height.trim() || '480px';
  const onMedia = Boolean(media.image || media.video);
  /**
   * 压在图片/视频上的文字是否需要兜底压暗。
   *
   * 后台的 overlay 只是「额外」压暗层，默认可以设成 0；但浅色文字直接落在
   * 素材上时，亮帧/亮区的对比度会掉到 2.5:1 左右（实测 7 秒循环视频最亮
   * 10% 区域只有 1.3:1）。所以只要有素材、文字又是浅色，就固定叠一层渐变。
   */
  const heroText = hero.textColor?.trim() ? hexToRgb(hero.textColor) : null;
  const lightText = !heroText || relativeLuminance(heroText) > 0.35;
  const needsVeil =
    onMedia &&
    lightText &&
    (hero.overlayLight < VEIL_TARGET || hero.overlayDark < VEIL_TARGET);

  const style: HeroStyle = {
    '--eb-hero-h': fixedHeight,
    // 默认 480px 在手机上缩到 320px；自定义高度仍按原值生效。
    '--eb-hero-h-sm': fixedHeight === '480px' ? '320px' : fixedHeight,
    '--eb-hero-ol-light': String(hero.overlayLight),
    '--eb-hero-ol-dark': String(hero.overlayDark),
    // 素材可读性渐变只补差：overlay 已经够暗时是 0，不会叠成死黑。
    '--eb-veil-light': String(needsVeil ? Math.max(0, VEIL_TARGET - hero.overlayLight).toFixed(2) : 0),
    '--eb-veil-dark': String(needsVeil ? Math.max(0, VEIL_TARGET - hero.overlayDark).toFixed(2) : 0),
  };

  if (media.image) {
    if (hero.background) style.background = hero.background;
    style.backgroundImage = `url("${media.image}")`;
    style.backgroundSize = 'cover';
    style.backgroundPosition = 'center';
    style.backgroundRepeat = 'no-repeat';
  } else if (hero.background) {
    style.background = hero.background;
  }

  // 全屏时压在顶栏下面；左侧导航在桌面端脱离文档流，不参与上提。
  const pullClass =
    mode === 'full'
      ? header.position === 'left'
        ? 'eb-hero-pull-left'
        : 'eb-hero-pull'
      : '';

  const centered = hero.align === 'center';
  const titleStyle = {
    color: hero.textColor || undefined,
    textShadow: onMedia ? 'var(--eb-hero-text-shadow)' : undefined,
  };
  const descStyle = {
    color: hero.textMutedColor || undefined,
    textShadow: onMedia ? 'var(--eb-hero-text-shadow)' : undefined,
  };

  return (
    <section
      data-hero=""
      className={cn(
        'relative isolate flex flex-col overflow-hidden',
        full ? 'w-full' : 'w-full rounded-2xl border border-border/50 shadow-card',
        !full && hero.width === 'narrow' && 'mx-auto max-w-3xl',
        mode === 'full' && 'eb-hero-full',
        mode === 'fixed' && 'eb-hero-fixed',
        pullClass,
        onMedia && 'eb-on-media',
        media.video ? 'bg-fg' : onMedia ? 'bg-surface' : 'eb-hero-paper bg-surface',
      )}
      style={style}
    >
      {media.video && !compact && (
        <HeroBackgroundVideo
          src={media.video}
          poster={media.poster || undefined}
          loop={hero.backgroundVideoLoop}
          start={hero.backgroundVideoStart}
          end={hero.backgroundVideoEnd}
          firstFromStart={hero.backgroundVideoFirstFromStart}
        />
      )}

      {/* overlay 由后台设置决定；素材上还有一层与设置无关的可读性渐变（见 needsVeil）。 */}
      {(needsVeil || hero.overlayLight > 0 || hero.overlayDark > 0) && (
        <div
          className={cn(
            'eb-hero-scrim pointer-events-none absolute inset-0',
            needsVeil && 'eb-hero-scrim-veil',
          )}
          aria-hidden="true"
        />
      )}

      <div
        className={cn(
          'relative z-10 flex flex-1 flex-col justify-center',
          full ? 'container-page' : 'px-5 sm:px-10',
          mode === 'full'
            ? 'pb-6 pt-[calc(var(--eb-header-h,64px)+clamp(2.5rem,10vh,7rem))]'
            : 'py-10 sm:py-20',
        )}
      >
        <div className={cn('max-w-3xl', centered && 'mx-auto text-center')}>
          <div className={cn('mb-5 flex sm:mb-6', centered && 'justify-center')}>
            <span
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium',
                onMedia
                  ? 'border-white/30 bg-black/30 text-white backdrop-blur-md'
                  : 'border-border/80 bg-surface/80 text-muted backdrop-blur-md',
              )}
            >
              <span className={cn('size-1.5 rounded-full bg-brand', onMedia && 'bg-white')} aria-hidden="true" />
              {tagline || '索引'}
            </span>
          </div>

          <h1
            className={cn(
              'eb-display text-[clamp(2.5rem,7vw,4.5rem)] text-balance',
              !hero.textColor && (onMedia ? 'text-white' : 'text-fg'),
            )}
            style={titleStyle}
          >
            {name}
          </h1>

          {description && (
            <p
              className={cn(
                'mt-5 max-w-[52ch] text-[15px] leading-relaxed sm:text-lg',
                !hero.textMutedColor && (onMedia ? 'text-white/95' : 'text-muted'),
                centered && 'mx-auto',
              )}
              style={descStyle}
            >
              {description}
            </p>
          )}
        </div>
      </div>

      {mode === 'full' && (
        <div
          className={cn(
            'relative z-20 mt-auto flex justify-center transition-all duration-300',
            full ? 'container-page pb-6 pt-8' : 'px-6 pb-5 sm:px-10',
            !atTop && 'pointer-events-none translate-y-2 opacity-0',
          )}
        >
          <a
            href="#latest"
            aria-label="向下浏览"
            aria-hidden={!atTop}
            tabIndex={atTop ? undefined : -1}
            className={cn(
              'eb-scroll-cue inline-flex items-center justify-center p-1.5 no-underline',
              onMedia ? 'text-white/80 hover:text-white' : 'text-muted hover:text-fg',
            )}
          >
            <Icon name="arrowDown" size={18} />
          </a>
        </div>
      )}
    </section>
  );
}

/** 行式列表的加载骨架：保持版式节奏，不用卡片。 */
function RowSkeleton({ count = 5 }: { count?: number }) {
  return (
    <div className="space-y-0">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex gap-4 border-b border-border/60 py-6">
          <Skeleton className="mt-1 h-3 w-5 shrink-0" />
          <div className="w-full space-y-2.5">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3 w-24" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * 首页「最新」文章的分页数据源。
 *
 * 不再自动追加：页码由 URL 的 `?page=` 决定，点分页按钮才换页；`?tag=` 承接
 * 原 `/posts?tag=` 的标签筛选入口。
 */
function useLatestFeed(enabled: boolean, perPage: number, page: number, tag: string) {
  const [posts, setPosts] = useState<PostSummary[]>([]);
  const [meta, setMeta] = useState<ApiMeta>({});
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setPosts([]);
      setMeta({});
      setLoading(false);
      return;
    }
    let cancelled = false;
    // 翻页时保留上一页内容，避免分页按钮随骨架屏一起消失再出现造成跳动。
    setLoading(true);
    setError(null);
    api
      .get<PostSummary[]>(`/posts${qs({ page, perPage, tag: tag || undefined, sort: 'newest' })}`)
      .then((res) => {
        if (cancelled) return;
        setPosts(res.data);
        setMeta(res.meta ?? {});
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, page, perPage, tag, nonce]);

  return { posts, meta, loading, error, reload: () => setNonce((n) => n + 1) };
}

export function HomePage() {
  const { settings } = useSettings();
  const { site, layout } = settings;
  const perPage = layout.postsPerPage;

  const [params, setParams] = useSearchParams();
  const { hash } = useLocation();
  const rawPage = Number(params.get('page') ?? 1);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1;
  const activeTag = params.get('tag') ?? '';

  const modules = layout.homeModules.filter((m) => m.enabled);
  // 只请求已启用模块真正需要的数据；标签筛选需要标签名做标题，也一并加载。
  const wantsLatest = modules.some((m) => m.id === 'latest');
  const wantsFeatured = modules.some((m) => m.id === 'featured');
  const wantsTags = modules.some((m) => m.id === 'tags') || Boolean(activeTag);

  const latest = useLatestFeed(wantsLatest, perPage, page, activeTag);
  const featured = useAsync(
    () =>
      wantsFeatured
        ? api.get<PostSummary[]>(`/posts${qs({ featured: 1, perPage: 3 })}`).then((r) => r.data)
        : Promise.resolve([]),
    [wantsFeatured],
  );
  const tags = useAsync(() => (wantsTags ? fetchTags() : Promise.resolve([])), [wantsTags]);

  const tagInfo = tags.data?.find((t) => t.slug === activeTag);

  // Match the server-rendered title for `/`; without this the article title
  // from the previous route sticks around after navigating back home.
  useDocumentTitle(
    tagInfo
      ? `标签：${tagInfo.name}`
      : site.tagline
        ? `${site.name} — ${site.tagline}`
        : site.name,
    tagInfo ? site.name : undefined,
  );

  // 从标签页 / 侧栏跳进来时带 `#latest`；SPA 切换不会自动滚到锚点，这里补一次。
  useEffect(() => {
    if (hash !== '#latest') return;
    const timer = window.setTimeout(() => {
      document.getElementById('latest')?.scrollIntoView({ block: 'start' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [hash, activeTag, page]);

  const goToPage = (target: number) => {
    const next = new URLSearchParams(params);
    if (target <= 1) next.delete('page');
    else next.set('page', String(target));
    setParams(next, { replace: true });
    document.getElementById('latest')?.scrollIntoView({ block: 'start' });
  };

  const bleed = layout.hero.fullScreen || layout.hero.width === 'full';
  const heroOutside = bleed && modules.some((m) => m.id === 'hero');
  const heroProps = {
    hero: layout.hero,
    header: layout.header,
    name: site.name,
    tagline: site.tagline,
    description: site.description,
    full: heroOutside,
  };

  return (
    <>
      {heroOutside && <HomeHero {...heroProps} />}
      <PageWithSidebar afterHero={heroOutside}>
        {modules.map((module) => {
          switch (module.id) {
            case 'hero':
              return heroOutside ? null : (
                <div key="hero" className="mb-14 sm:mb-16">
                  <HomeHero {...heroProps} />
                </div>
              );

            case 'latest': {
              const posts = latest.posts;
              return (
                <section
                  key="latest"
                  id="latest"
                  className="mb-12 scroll-mt-[calc(var(--eb-header-h,64px)+2.5rem)] sm:mb-16"
                >
                  <SectionHeading
                    title={tagInfo ? `#${tagInfo.name}` : '最新'}
                    right={
                      activeTag ? (
                        <Link
                          to="/#latest"
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-muted no-underline transition-colors hover:bg-surface-2 hover:text-brand"
                        >
                          <Icon name="close" size={12} />
                          清除筛选
                        </Link>
                      ) : undefined
                    }
                  />
                  {latest.error && posts.length === 0 ? (
                    <ErrorState description={latest.error} onRetry={latest.reload} />
                  ) : latest.loading && posts.length === 0 ? (
                    <RowSkeleton count={Math.min(perPage, 5)} />
                  ) : posts.length > 0 ? (
                    <>
                      <div
                        className={cn(
                          'transition-opacity duration-200',
                          latest.loading && 'opacity-60',
                        )}
                      >
                        <PostCollection posts={posts} lead={page === 1} />
                      </div>
                      {latest.error && (
                        <p className="mt-4 text-sm text-danger" role="status">
                          {latest.error}
                          <button
                            type="button"
                            onClick={latest.reload}
                            className="ml-2 font-medium underline underline-offset-2"
                          >
                            重试
                          </button>
                        </p>
                      )}
                      <Pagination
                        className="mt-8 sm:mt-10"
                        page={latest.meta.page ?? page}
                        totalPages={latest.meta.totalPages ?? 1}
                        onChange={goToPage}
                      />
                    </>
                  ) : (
                    <EmptyState
                      icon="fileText"
                      title={activeTag ? '没有匹配的文章' : '还没有文章'}
                      description={
                        activeTag
                          ? `没有找到带有「${tagInfo?.name ?? activeTag}」标签的文章。`
                          : '发布第一篇文章后，它会出现在这里。'
                      }
                    />
                  )}
                </section>
              );
            }

            case 'featured':
              if (!featured.data || featured.data.length === 0) return null;
              return (
                <section key="featured" className="mb-12 sm:mb-16">
                  <SectionHeading title="精选" />
                  <PostCollection posts={featured.data} />
                </section>
              );

            case 'tags':
              if (!tags.data || tags.data.length === 0) return null;
              return (
                <section key="tags" className="mb-12 sm:mb-16">
                  <SectionHeading title="标签" href="/tags" />
                  <div className="flex flex-wrap gap-2.5">
                    {tags.data.map((tag) => (
                      <Link
                        key={tag.id}
                        to={`/?tag=${encodeURIComponent(tag.slug)}#latest`}
                        className="group inline-flex items-baseline gap-2 rounded-full border border-border/70 bg-surface px-4 py-2 text-sm no-underline transition-colors hover:border-brand/40 hover:bg-surface-2/60"
                      >
                        <span className="font-medium text-fg transition-colors group-hover:text-brand">
                          #{tag.name}
                        </span>
                        <span className="text-xs text-faint">{tag.post_count}</span>
                      </Link>
                    ))}
                  </div>
                </section>
              );

            case 'newsletter':
              return (
                <section key="newsletter" className="mb-12 rounded-2xl border border-border/70 bg-surface p-5 shadow-card sm:mb-16 sm:p-8">
                  <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <span className="inline-flex items-center gap-2 text-xs font-medium text-brand">
                        <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                        订阅
                      </span>
                      <h2 className="mt-3 font-heading text-2xl tracking-tight text-fg">订阅更新</h2>
                      <p className="mt-2 max-w-[52ch] text-sm leading-relaxed text-muted">
                        用任意 RSS 阅读器订阅（如 Feedly、Inoreader），新文章会自动送达，无需邮箱。
                      </p>
                    </div>
                    <a
                      href="/rss.xml"
                      className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-brand-fg no-underline transition-colors hover:bg-brand-hover"
                    >
                      <Icon name="rss" size={16} />
                      <span>订阅 RSS</span>
                      <Icon name="arrowRight" size={14} />
                    </a>
                  </div>
                </section>
              );

            default:
              return null;
          }
        })}
      </PageWithSidebar>
    </>
  );
}
