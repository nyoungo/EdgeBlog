import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { PostDetail } from '@shared/types';
import { ApiError, api } from '../lib/api';
import { formatDate, formatNumber, readingMinutes } from '../lib/format';
import { useAsync, useDocumentTitle, useMetaDescription } from '../hooks';
import { useSettings } from '../providers/SettingsProvider';
import { buttonStyles } from '../components/ui/Button';
import { Centered, ErrorState, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/icons';
import { PostCollection } from '../components/blog/PostListItem';
import { TableOfContents } from '../components/blog/TableOfContents';
import { ShareButtons } from '../components/blog/ShareButtons';
import { CommentSection } from '../components/blog/CommentSection';
import { Prose, useContentToc } from '../components/blog/Prose';
import { LabelPill, pillClass } from '../components/layout/PageIntro';
import { cn } from '../lib/utils';

/** Thin bar at the very top showing how far through the article you are. */
function ReadingProgress() {
  const [pct, setPct] = useState(0);

  useEffect(() => {
    const onScroll = () => {
      const el = document.documentElement;
      const max = el.scrollHeight - el.clientHeight;
      setPct(max > 0 ? Math.min(100, Math.max(0, (el.scrollTop / max) * 100)) : 0);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  return (
    <div className="fixed inset-x-0 top-0 z-50 h-0.5" aria-hidden="true">
      <div className="h-full bg-brand transition-[width] duration-150 ease-out" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function PostDetailPage() {
  const { slug = '' } = useParams();
  const { settings } = useSettings();
  const { features } = settings;

  const post = useAsync(async () => {
    try {
      return await api.get<PostDetail>(`/posts/${slug}`).then((r) => r.data);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  }, [slug]);

  const detail = post.data;

  // Read the body + headings once (memoised inside the component below).
  const { html, toc } = useContentToc(detail?.content_md ?? '');

  useDocumentTitle(detail?.meta_title || detail?.title, settings.site.name);
  useMetaDescription(detail?.meta_description || detail?.excerpt);

  // Count a view once per browser session.
  // 「浏览量」开关只影响展示，计数始终上报。
  useEffect(() => {
    if (!detail) return;
    const key = `eb:view:${detail.slug}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    void api.post(`/posts/${detail.slug}/view`).catch(() => undefined);
  }, [detail]);

  // A failed request is not a missing article — say so and offer a retry.
  if (post.error) {
    return (
      <div className="container-page py-24">
        <ErrorState
          className="mx-auto max-w-lg"
          title="文章加载失败"
          description={post.error}
          onRetry={post.reload}
        />
      </div>
    );
  }

  if (post.loading && !detail) {
    return (
      <Centered className="py-32">
        <Spinner />
      </Centered>
    );
  }

  if (!detail) {
    return (
      <div className="container-page flex flex-col items-center py-32 text-center">
        <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-surface-2 text-faint">
          <Icon name="fileText" size={26} />
        </span>
        <h1 className="text-2xl font-bold text-fg">文章不存在</h1>
        <p className="mt-2 text-sm text-muted">它可能已被删除，或从未发布。</p>
        <Link to="/" className={buttonStyles({ className: 'mt-6' })}>
          返回首页
        </Link>
      </div>
    );
  }

  const showToc = features.toc && toc.length >= 2;
  const published = detail.published_at ?? detail.created_at;
  const minutes = readingMinutes(detail.word_count);

  // 单栏阅读版式：面包屑、头部、正文、标签、评论全部共用同一列宽，
  // 目录只在足够宽的屏幕上作为右侧栏出现，其余尺寸收进顶部折叠面板。
  const articleContent = (
    <>
      <nav className="mb-5 flex min-w-0 items-center gap-1.5 text-xs text-faint sm:mb-6">
        <Link to="/" className="no-underline transition-colors hover:text-fg">
          首页
        </Link>
        <Icon name="chevronRight" size={12} />
        {detail.column ? (
          <>
            <Link to="/columns" className="no-underline transition-colors hover:text-fg">
              专栏
            </Link>
            <Icon name="chevronRight" size={12} />
            <Link
              to={`/columns/${detail.column.slug}`}
              className="min-w-0 truncate no-underline transition-colors hover:text-fg"
            >
              {detail.column.name}
            </Link>
          </>
        ) : (
          <span className="text-fg">文章</span>
        )}
      </nav>

      {/* 文章头部：标题 + 导语 + 元信息。封面不再置顶，留给社交卡片（og:image）使用。 */}
      <header className="pb-7 sm:pb-9">
        {detail.column ? (
          <Link
            to={`/columns/${detail.column.slug}`}
            className={cn(pillClass, 'no-underline transition-colors hover:border-brand/40 hover:text-brand')}
          >
            <Icon name="columns" size={12} />
            专栏 · {detail.column.name}
          </Link>
        ) : (
          <LabelPill>文章</LabelPill>
        )}
        <h1 className="eb-display mt-4 break-words text-[1.875rem] text-fg sm:text-[2.375rem] lg:text-[2.75rem]">
          {detail.title}
        </h1>

        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3 text-xs text-faint sm:mt-7">
          {detail.author_name && (
            <span className="inline-flex items-center gap-2 text-muted">
              <span className="flex size-7 items-center justify-center rounded-full bg-brand text-[11px] font-semibold text-brand-fg">
                {detail.author_name.slice(0, 1).toUpperCase()}
              </span>
              {detail.author_name}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <Icon name="calendar" size={13} />
            {formatDate(published, settings.site.locale)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Icon name="clock" size={13} />
            约 {minutes} 分钟
          </span>
          {features.views && (
            <span className="inline-flex items-center gap-1.5">
              <Icon name="eye" size={13} />
              {formatNumber(detail.views)}
            </span>
          )}
          <div className="ml-auto">
            <ShareButtons title={detail.title} slug={detail.slug} />
          </div>
        </div>
      </header>

      {showToc && (
        // 长文在窄屏/中屏上没有侧栏，用折叠面板保留导航。
        // 卡面与正文块（引用/代码块）同一透明度，底图能透出来；实底会让它像一块贴片。
        <details className="mt-6 rounded-xl border border-border/70 bg-surface/75 p-3.5 sm:mt-8 sm:p-4 lg:hidden">
          <summary className="cursor-pointer list-none text-sm font-semibold text-fg">
            <span className="inline-flex items-center gap-1.5">
              <Icon name="list" size={15} />
              目录（{toc.length}）
            </span>
          </summary>
          <div className="mt-3">
            <TableOfContents entries={toc} />
          </div>
        </details>
      )}

      <div className="mt-8 sm:mt-10">
        <Prose markdown={detail.content_md ?? ''} html={html} />

        {detail.tags.length > 0 && (
          <div className="mt-10 flex flex-wrap items-center gap-2 border-t border-border/70 pt-6">
            {detail.tags.map((tag) => (
              <Link
                key={tag.id}
                to={`/?tag=${encodeURIComponent(tag.slug)}#latest`}
                className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-surface px-3 py-1 text-xs font-medium text-muted no-underline transition-colors hover:border-brand/40 hover:text-brand"
              >
                <Icon name="tag" size={12} />
                {tag.name}
              </Link>
            ))}
          </div>
        )}

        {features.prevNext && (detail.prev || detail.next) && (
          <nav
            className={
              detail.prev && detail.next
                ? 'mt-8 grid gap-4 sm:mt-10 sm:grid-cols-2'
                : 'mt-8 sm:mt-10'
            }
          >
            {detail.prev && (
              <Link
                to={`/posts/${detail.prev.slug}`}
                className="group flex flex-col gap-2 rounded-xl border border-border/70 bg-surface p-4 no-underline shadow-card transition-shadow hover:shadow-lift"
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
                  <Icon name="arrowLeft" size={12} />
                  上一篇
                </span>
                <p className="line-clamp-2 font-heading text-base text-fg transition-colors group-hover:text-brand">
                  {detail.prev.title}
                </p>
              </Link>
            )}
            {detail.next && (
              <Link
                to={`/posts/${detail.next.slug}`}
                className="group flex flex-col gap-2 rounded-xl border border-border/70 bg-surface p-4 text-right no-underline shadow-card transition-shadow hover:shadow-lift"
              >
                <span className="inline-flex items-center gap-1.5 self-end text-xs font-medium text-muted">
                  下一篇
                  <Icon name="arrowRight" size={12} />
                </span>
                <p className="line-clamp-2 font-heading text-base text-fg transition-colors group-hover:text-brand">
                  {detail.next.title}
                </p>
              </Link>
            )}
          </nav>
        )}

        {features.comments && <CommentSection postSlug={detail.slug} />}
      </div>

      {features.relatedPosts && detail.related.length > 0 && (
        <section className="mt-14 border-t border-border/60 pt-10 sm:mt-20 sm:pt-12">
          <h2 className="mb-5 flex items-center gap-2.5 font-heading text-xl tracking-tight text-fg sm:text-2xl">
            <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
            相关文章
          </h2>
          <PostCollection posts={detail.related} />
        </section>
      )}
    </>
  );

  return (
    <article className="container-page py-8 sm:py-12">
      <ReadingProgress />
      {showToc ? (
        <div className="article-layout grid w-full gap-10 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-12">
          <aside className="hidden lg:block">
            {/* 目录比视口高时必须在卡片内部滚动，否则末尾几条永远看不到。
                卡面同样走半透明：与正文块一致，不打断阅读区的通透层次。 */}
            <div className="rail-sticky max-h-[calc(100dvh-7rem)] overflow-y-auto overscroll-contain rounded-2xl border border-border/70 bg-surface/75 p-4">
              <TableOfContents entries={toc} />
            </div>
          </aside>
          <div className="mx-auto w-full min-w-0 max-w-reading">{articleContent}</div>
        </div>
      ) : (
        <div className="mx-auto w-full max-w-reading">{articleContent}</div>
      )}
    </article>
  );
}
