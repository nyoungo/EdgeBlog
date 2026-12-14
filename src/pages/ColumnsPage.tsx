import { Link } from 'react-router-dom';
import type { ColumnSummary } from '@shared/types';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/Feedback';
import { Icon } from '../components/ui/icons';
import { PageWithSidebar } from '../components/layout/PageWithSidebar';
import { PageIntro } from '../components/layout/PageIntro';
import { api } from '../lib/api';
import { formatDateShort } from '../lib/format';
import { useAsync, useDocumentTitle } from '../hooks';
import { useSettings } from '../providers/SettingsProvider';

/**
 * 专栏总览：每栏一张卡片，展示封面、简介与该栏最新 5 篇。
 * 首页正文不放专栏模块，这个页面是访客进入专栏内容的唯一入口（另加侧栏卡片）。
 */
export function ColumnsPage() {
  const { settings } = useSettings();
  const vt = settings.features.viewTransitions;
  useDocumentTitle('专栏', settings.site.name);

  const { data, error, loading, reload } = useAsync(
    () => api.get<ColumnSummary[]>('/columns').then((r) => r.data),
    [],
  );

  const columns = data ?? [];

  return (
    <PageWithSidebar>
      <PageIntro
        label="专题"
        title="专栏"
        meta={data ? `${columns.length} 个专栏` : '按主题长期更新的系列'}
      />

      {error ? (
        <ErrorState description={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="grid gap-5 sm:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-64 w-full rounded-2xl" />
          ))}
        </div>
      ) : columns.length === 0 ? (
        <EmptyState
          icon="columns"
          title="还没有专栏"
          description="在后台「专栏管理」里创建专栏后，这里会显示每个专栏的入口。"
        />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2">
          {columns.map((column) => (
            <article
              key={column.id}
              className="group flex flex-col overflow-hidden rounded-2xl border border-border/70 bg-surface shadow-card transition-colors hover:border-brand/40"
            >
              <Link
                to={`/columns/${column.slug}`}
                viewTransition={vt}
                className="block no-underline"
                aria-label={`进入专栏「${column.name}」`}
              >
                {column.cover_url ? (
                  <img
                    src={column.cover_url}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="aspect-[16/9] w-full object-cover transition-transform duration-500 group-hover:scale-[1.02]"
                  />
                ) : (
                  <div className="flex aspect-[16/9] w-full items-center justify-center bg-gradient-to-br from-surface-2 to-surface text-faint">
                    <Icon name="columns" size={30} />
                  </div>
                )}
                <div className="px-4 pt-3.5 sm:px-5 sm:pt-4">
                  <h2 className="font-heading text-xl leading-snug tracking-tight text-fg transition-colors group-hover:text-brand">
                    {column.name}
                  </h2>
                  {column.description && (
                    <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-muted">
                      {column.description}
                    </p>
                  )}
                </div>
              </Link>

              <div className="flex min-h-0 flex-1 flex-col px-4 pb-4 sm:px-5 sm:pb-5">
                <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-faint">
                  <span>{column.post_count} 篇</span>
                  {column.last_published_at && (
                    <span>更新于 {formatDateShort(column.last_published_at)}</span>
                  )}
                </p>

                {column.latest.length > 0 && (
                  <ol className="mt-3 space-y-0.5 border-t border-border pt-3">
                    {column.latest.map((post) => (
                      <li key={post.id} className="min-w-0">
                        {/* 这些是入口，不是说明文字：给行内 hover 与箭头，别只靠标题变色。 */}
                        <Link
                          to={`/posts/${post.slug}`}
                          viewTransition={vt}
                          className="group/post -mx-1.5 flex items-center gap-2 rounded-lg px-1.5 py-1 text-sm text-muted no-underline transition-colors hover:bg-surface-2 hover:text-brand"
                        >
                          <span className="min-w-0 flex-1 truncate">{post.title}</span>
                          <Icon
                            name="arrowRight"
                            size={12}
                            className="shrink-0 text-faint opacity-0 transition-opacity group-hover/post:opacity-100"
                          />
                        </Link>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </PageWithSidebar>
  );
}
