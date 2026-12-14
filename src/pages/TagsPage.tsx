import { Link } from 'react-router-dom';
import { EmptyState, Skeleton } from '../components/ui/Feedback';
import { Icon } from '../components/ui/icons';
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
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 9 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-2xl" />
          ))}
        </div>
      ) : !data || data.length === 0 ? (
        <EmptyState icon="tag" title="还没有标签" description="为文章添加标签后，这里会显示标签索引。" />
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {data.map((tag) => (
            <Link
              key={tag.id}
              to={`/?tag=${encodeURIComponent(tag.slug)}#latest`}
              className="group flex items-center gap-2.5 rounded-2xl border border-border/70 bg-surface px-4 py-3 no-underline shadow-card transition-shadow hover:shadow-lift"
            >
              <span className="truncate font-medium text-fg transition-colors group-hover:text-brand">
                {tag.name}
              </span>
              {/* 计数紧贴名称：靠右推会让中间空出半个卡片宽，看起来像表单。 */}
              <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted">
                {tag.post_count}
              </span>
              <Icon
                name="arrowRight"
                size={14}
                className="ml-auto shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
              />
            </Link>
          ))}
        </div>
      )}
    </PageWithSidebar>
  );
}
