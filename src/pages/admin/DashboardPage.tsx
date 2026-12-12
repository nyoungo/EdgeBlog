import { Link } from 'react-router-dom';
import { Card, Centered, ErrorState, Spinner } from '../../components/ui/Feedback';
import { Section } from '../../components/ui/Section';
import { PageHeader } from '../../components/admin/PageChrome';
import { StatusBadge } from '../../components/ui/Badge';
import { buttonStyles } from '../../components/ui/Button';
import { Icon, type IconName } from '../../components/ui/icons';
import { api } from '../../lib/api';
import { formatDateTime, formatNumber } from '../../lib/format';
import { useAsync, useDocumentTitle } from '../../hooks';
import { useSettings } from '../../providers/SettingsProvider';

interface Stats {
  posts: { total: number; published: number; draft: number; scheduled: number };
  views: number;
  comments: { total: number; pending: number; approved: number; rejected: number; spam: number };
  recentComments: Array<{
    id: number;
    author: string;
    content: string;
    status: string;
    created_at: string;
    post_title: string;
    post_slug: string;
  }>;
  recentPosts: Array<{ id: number; slug: string; title: string; status: string; views: number; updated_at: string }>;
}

function StatCard({ label, value, icon, hint }: { label: string; value: string | number; icon: IconName; hint?: string }) {
  return (
    <Card variant="section" className="overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-5 pt-4">
        <span className="text-xs font-medium text-muted">{label}</span>
        <Icon name={icon} size={15} className="mt-0.5 shrink-0 text-faint" />
      </div>
      <p className="eb-num px-5 pb-4 pt-2 text-[1.75rem] font-semibold leading-none tracking-tight text-fg">
        {value}
      </p>
      {hint && (
        <p className="border-t border-border/60 px-5 py-2 text-[11px] leading-relaxed text-faint">{hint}</p>
      )}
    </Card>
  );
}

export function DashboardPage() {
  const { settings } = useSettings();
  const { data, loading, error, reload } = useAsync(() => api.get<Stats>('/stats').then((r) => r.data), []);
  useDocumentTitle('概览', settings.site.name);

  if (loading && !data) {
    return (
      <Centered>
        <Spinner />
      </Centered>
    );
  }
  if (error && !data) {
    return <ErrorState title="概览加载失败" description={error} onRetry={reload} />;
  }
  if (!data) return null;

  return (
    <div className="w-full">
      <PageHeader
        title="概览"
        description="站点运行状态与最近动态。"
        icon="dashboard"
        actions={
          <>
            <Link to="/admin/posts/new" className={buttonStyles({ className: 'flex-1 sm:flex-none' })}>
              <Icon name="plus" size={16} />
              写文章
            </Link>
            <a
              href="/api/export"
              download
              className={buttonStyles({ variant: 'outline', className: 'flex-1 sm:flex-none' })}
              title="导出文章 / 标签 / 媒体清单 / 设置为 JSON"
            >
              <Icon name="save" size={15} />
              导出数据
            </a>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="文章总数"
          value={data.posts.total}
          icon="fileText"
          hint={`${data.posts.published} 已发布 · ${data.posts.draft} 草稿 · ${data.posts.scheduled} 定时`}
        />
        <StatCard label="总浏览量" value={formatNumber(data.views)} icon="eye" hint="全部已发布文章" />
        <StatCard
          label="评论总数"
          value={data.comments.total}
          icon="message"
          hint={`${data.comments.approved} 已通过 · ${data.comments.pending} 待审核`}
        />
        <StatCard
          label="垃圾评论"
          value={data.comments.spam}
          icon="alert"
          hint={`${data.comments.rejected} 已拒绝`}
        />
      </div>

      <div className="mt-6 grid gap-5 lg:grid-cols-2">
        <Section
          title="最近文章"
          description="按最后修改时间排序"
          bodyClassName="p-0"
          actions={
            <Link to="/admin/posts" className="text-xs text-muted transition-colors hover:text-brand">
              全部
            </Link>
          }
        >
          <ul className="divide-y divide-border/60">
            {data.recentPosts.length === 0 && (
              <li className="px-4 py-8 text-center text-sm text-faint sm:px-5">暂无文章</li>
            )}
            {data.recentPosts.map((post) => (
              <li key={post.id} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-surface-2/40 sm:px-5">
                <Link to={`/admin/posts/${post.slug}`} className="min-w-0 flex-1 no-underline">
                  <p className="truncate text-[13px] font-medium text-fg hover:text-brand">{post.title}</p>
                  <p className="mt-0.5 text-[11px] text-faint">
                    {formatDateTime(post.updated_at)} · {formatNumber(post.views)} 次浏览
                  </p>
                </Link>
                <StatusBadge status={post.status} />
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title="最新评论"
          description="等待审核与新到的读者反馈"
          bodyClassName="p-0"
          actions={
            <Link to="/admin/comments" className="text-xs text-muted transition-colors hover:text-brand">
              全部
            </Link>
          }
        >
          <ul className="divide-y divide-border/60">
            {data.recentComments.length === 0 && (
              <li className="px-4 py-8 text-center text-sm text-faint sm:px-5">暂无评论</li>
            )}
            {data.recentComments.map((comment) => (
              <li key={comment.id} className="px-4 py-3 transition-colors hover:bg-surface-2/40 sm:px-5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[13px] font-medium text-fg">{comment.author}</span>
                  <StatusBadge status={comment.status} />
                </div>
                <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">{comment.content}</p>
                <p className="mt-1 truncate text-[11px] text-faint">于《{comment.post_title}》</p>
              </li>
            ))}
          </ul>
        </Section>
      </div>
    </div>
  );
}
