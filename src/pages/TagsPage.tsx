import { Link } from 'react-router-dom';
import { EmptyState, Skeleton } from '../components/ui/Feedback';
import { PageWithSidebar } from '../components/layout/PageWithSidebar';
import { PageIntro } from '../components/layout/PageIntro';
import { fetchTags } from '../lib/resource';
import { useAsync, useDocumentTitle } from '../hooks';
import { useSettings } from '../providers/SettingsProvider';

export function TagsPage() {
  const { settings } = useSettings();
  const { data, loading } = useAsync(() => fetchTags(), []);
  useDocumentTitle('标签', settings.site.name);

  return (
    <PageWithSidebar>
      <PageIntro
        label="分类"
        title="标签"
        meta={data ? `${data.length} 个标签` : '按主题浏览文章'}
      />

      {loading && !data ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full rounded-2xl" />
          ))}
        </div>
      ) : !data || data.length === 0 ? (
        <EmptyState icon="tag" title="还没有标签" description="为文章添加标签后，这里会显示标签索引。" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {data.map((tag) => (
            <Link
              key={tag.id}
              to={`/?tag=${encodeURIComponent(tag.slug)}#latest`}
              className="group flex items-center justify-between gap-4 rounded-xl border border-border/70 bg-surface px-4 py-3.5 no-underline shadow-card transition-shadow hover:shadow-lift sm:px-5 sm:py-4"
            >
              <span className="font-medium text-fg transition-colors group-hover:text-brand">
                {tag.name}
              </span>
              <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[11px] font-medium tabular-nums text-muted">
                {tag.post_count}
              </span>
            </Link>
          ))}
        </div>
      )}
    </PageWithSidebar>
  );
}
