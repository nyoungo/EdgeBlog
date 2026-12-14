import { useEffect, useRef, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import type { PostSummary } from '@shared/types';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/Feedback';
import { Icon } from '../components/ui/icons';
import { Pagination } from '../components/ui/Pagination';
import { PostCollection } from '../components/blog/PostListItem';
import { PageWithSidebar } from '../components/layout/PageWithSidebar';
import { PageIntro } from '../components/layout/PageIntro';
import { api, qs } from '../lib/api';
import { fetchTags } from '../lib/resource';
import { useAsync, useDebounced, useDocumentTitle } from '../hooks';
import { useSettings } from '../providers/SettingsProvider';

const RECENT_KEY = 'eb:recent-searches';
const PER_PAGE = 12;

function readRecent(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string').slice(0, 6) : [];
  } catch {
    return [];
  }
}

function SearchSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-0">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex gap-4 border-b border-border/60 py-6 last:border-b-0">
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

export function SearchPage() {
  const { settings } = useSettings();
  const [params, setParams] = useSearchParams();
  const [input, setInput] = useState(params.get('q') ?? '');
  const query = useDebounced(input.trim(), 350);
  const inputRef = useRef<HTMLInputElement>(null);
  const [recent, setRecent] = useState<string[]>(readRecent);
  const page = Number(params.get('page') ?? 1) || 1;

  // ⌘K / Ctrl+K 或 `/` 聚焦搜索框。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null;
      const typing = Boolean(el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
      const isPalette = e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey);
      if (isPalette || (e.key === '/' && !typing)) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 记住最近搜索，空结果时不是死路。
  useEffect(() => {
    if (!query || query.length < 2) return;
    const next = [query, ...readRecent().filter((r) => r !== query)].slice(0, 6);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      /* private mode / quota — recent searches are a bonus, not a requirement */
    }
    setRecent(next);
  }, [query]);

  useDocumentTitle('搜索', settings.site.name);

  // ?q 同步：新查询回到第 1 页，带 page 的深链首屏保留页码。
  const prevQuery = useRef(query);
  useEffect(() => {
    const next = new URLSearchParams(params);
    if (query) next.set('q', query);
    else next.delete('q');
    if (prevQuery.current !== query) next.delete('page');
    prevQuery.current = query;
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const result = useAsync(async () => {
    if (!query) return { data: [] as PostSummary[], meta: undefined };
    return api.get<PostSummary[]>(`/search${qs({ q: query, page, perPage: PER_PAGE })}`);
  }, [query, page]);

  const posts = result.data?.data ?? [];
  const total = result.data?.meta?.total ?? 0;
  const totalPages = result.data?.meta?.totalPages ?? 1;
  const noResults = Boolean(query) && !result.loading && !result.error && posts.length === 0;

  // 空结果时给几篇热门文章，避免只剩一行灰字。
  const recommend = useAsync(async () => {
    if (!noResults) return [] as PostSummary[];
    const { data } = await api.get<PostSummary[]>(`/posts${qs({ perPage: 3, sort: 'popular' })}`);
    return data;
  }, [noResults]);

  /*
   * 首次进入（没有关键词、也没有搜索历史）时不能只留一个空输入框：
   * 用「热门标签 + 最新文章」把这一屏填起来，和空结果页的处理保持一致。
   */
  const idle = !query && recent.length === 0;
  const explore = useAsync(async () => {
    if (!idle) return null;
    const [tagList, postsRes] = await Promise.all([
      fetchTags(),
      api.get<PostSummary[]>(`/posts${qs({ perPage: 4, sort: 'newest' })}`),
    ]);
    return { tags: tagList.slice(0, 14), posts: postsRes.data };
  }, [idle]);

  const goPage = (p: number) => {
    const next = new URLSearchParams(params);
    if (p <= 1) next.delete('page');
    else next.set('page', String(p));
    setParams(next, { replace: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <PageWithSidebar>
      <PageIntro label="检索" title="搜索" className="mb-6 sm:mb-6" />

      <div className="mb-8 max-w-xl">
        <div className="relative">
          <Icon
            name="search"
            size={18}
            className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-faint"
          />
          <input
            ref={inputRef}
            type="search"
            autoFocus
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="输入关键词…"
            aria-label="搜索关键词"
            className="w-full rounded-xl border border-border bg-surface py-3 pl-11 pr-4 text-base text-fg shadow-card transition-[border-color,box-shadow] placeholder:text-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25"
          />
        </div>
        <p className="mt-3 text-xs text-faint">
          {query
            ? result.loading && !result.data
              ? '搜索中…'
              : `${total} 条结果`
            : '支持中英文关键词'}
        </p>
      </div>

      {!query ? (
        <div>
          {recent.length > 0 ? (
            <>
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-fg">
                <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                最近搜索
              </h2>
              <div className="flex flex-wrap gap-2">
                {recent.map((term) => (
                  <button
                    key={term}
                    type="button"
                    onClick={() => setInput(term)}
                    className="rounded-full border border-border/70 bg-surface px-3.5 py-1.5 text-sm text-muted transition-colors hover:border-brand/40 hover:text-fg"
                  >
                    {term}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="space-y-10">
              {explore.data && explore.data.tags.length > 0 && (
                <section>
                  <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-fg">
                    <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                    热门标签
                  </h2>
                  <div className="flex flex-wrap gap-2">
                    {explore.data.tags.map((tag) => (
                      <Link
                        key={tag.id}
                        to={`/?tag=${encodeURIComponent(tag.slug)}#latest`}
                        className="rounded-full border border-border/70 bg-surface px-3.5 py-1.5 text-sm text-muted no-underline transition-colors hover:border-brand/40 hover:text-fg"
                      >
                        {tag.name}
                        <span className="ml-1.5 text-[11px] tabular-nums text-faint">{tag.post_count}</span>
                      </Link>
                    ))}
                  </div>
                </section>
              )}
              {explore.data && explore.data.posts.length > 0 && (
                <section>
                  <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-fg">
                    <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                    最新文章
                  </h2>
                  <PostCollection posts={explore.data.posts} />
                </section>
              )}
            </div>
          )}
        </div>
      ) : result.error ? (
        <ErrorState title="搜索失败" description={result.error} onRetry={result.reload} />
      ) : result.loading && !result.data ? (
        <SearchSkeleton />
      ) : posts.length === 0 ? (
        <div>
          <EmptyState
            icon="search"
            title="没有匹配的结果"
            description={`没有找到与「${query}」相关的文章，试试其他关键词。`}
          />
          {(recommend.data?.length ?? 0) > 0 && (
            <div className="mt-12">
              <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold text-fg">
                <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                热门文章
              </h2>
              <PostCollection posts={recommend.data ?? []} />
            </div>
          )}
        </div>
      ) : (
        <>
          <PostCollection
            posts={posts}
            highlight={query}
          />
          <Pagination className="mt-10" page={page} totalPages={totalPages} onChange={goPage} />
        </>
      )}
    </PageWithSidebar>
  );
}
