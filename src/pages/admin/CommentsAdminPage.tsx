import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ApiMeta, Comment } from '@shared/types';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { EmptyState, Skeleton } from '../../components/ui/Feedback';
import { Section } from '../../components/ui/Section';
import { PageHeader, TabBar } from '../../components/admin/PageChrome';
import { StatusBadge } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/icons';
import { Pagination } from '../../components/ui/Pagination';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { cn } from '../../lib/utils';
import { api, qs } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useAsync, useDebounced, useDocumentTitle } from '../../hooks';
import { useSettings } from '../../providers/SettingsProvider';
import { useToast } from '../../providers/ToastProvider';

type AdminComment = Comment & { post_title: string; post_slug: string };

const TABS = [
  { value: '', label: '全部' },
  { value: 'pending', label: '待审核' },
  { value: 'approved', label: '已通过' },
  { value: 'spam', label: '垃圾' },
  { value: 'rejected', label: '已拒绝' },
];

export function CommentsAdminPage() {
  const { settings } = useSettings();
  const { success, error } = useToast();
  const [params, setParams] = useSearchParams();
  const [pendingDelete, setPendingDelete] = useState<AdminComment | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);

  const page = Number(params.get('page') ?? 1) || 1;
  const status = params.get('status') ?? '';
  const q = params.get('q') ?? '';

  // Debounce the search box: typing used to fire one request per keystroke.
  const [searchInput, setSearchInput] = useState(q);
  const debouncedSearch = useDebounced(searchInput, 350);

  useDocumentTitle('评论管理', settings.site.name);

  const { data, loading, reload } = useAsync(
    () => api.get<AdminComment[]>(`/comments${qs({ page, perPage: 20, status: status || undefined, q: q || undefined })}`),
    [page, status, q],
  );

  const comments = data?.data ?? [];
  const meta: ApiMeta = data?.meta ?? {};
  const allSelected = comments.length > 0 && comments.every((c) => selected.has(c.id));

  const update = (patch: Record<string, string | number | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === '') next.delete(key);
      else next.set(key, String(value));
    }
    if (!('page' in patch)) next.delete('page');
    setParams(next, { replace: true });
    setSelected(new Set());
  };

  useEffect(() => {
    if (debouncedSearch !== q) update({ q: debouncedSearch || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(comments.map((c) => c.id)));
  };
  const toggleOne = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const setStatus = async (comment: AdminComment, next: string) => {
    setBusyId(comment.id);
    try {
      await api.patch(`/comments/${comment.id}`, { status: next });
      success('评论状态已更新');
      reload();
    } catch (err) {
      error(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  const runBatch = async (action: 'approved' | 'rejected' | 'spam' | 'delete') => {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBatchBusy(true);
    try {
      const { data: result } = await api.post<{ updated: number; action: string }>('/comments/batch', { ids, action });
      success(`已处理 ${result.updated} 条评论`);
      setSelected(new Set());
      reload();
    } catch (err) {
      error(err instanceof Error ? err.message : '批量操作失败');
    } finally {
      setBatchBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await api.del(`/comments/${pendingDelete.id}`);
      success('评论已删除');
      setPendingDelete(null);
      reload();
    } catch (err) {
      error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="w-full">
      <PageHeader
        title="评论管理"
        icon="message"
        description={meta.total != null ? `共 ${meta.total} 条评论` : '审核与管理评论'}
      />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <TabBar
          items={TABS.map((tab) => ({ value: tab.value, label: tab.label }))}
          value={status}
          onChange={(value) => update({ status: value })}
          ariaLabel="评论状态"
        />
        <Input
          type="search"
          placeholder="搜索作者或内容..."
          value={searchInput}
          wrapperClassName="w-full sm:w-56"
          onChange={(e) => setSearchInput(e.target.value)}
        />
      </div>

      {selected.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm">
          <span className="text-muted">已选择 {selected.size} 条</span>
          <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
            <Button size="sm" variant="secondary" loading={batchBusy} onClick={() => void runBatch('approved')}>
              通过
            </Button>
            <Button size="sm" variant="secondary" loading={batchBusy} onClick={() => void runBatch('rejected')}>
              拒绝
            </Button>
            <Button size="sm" variant="secondary" loading={batchBusy} onClick={() => void runBatch('spam')}>
              标记垃圾
            </Button>
            <Button size="sm" variant="danger" loading={batchBusy} onClick={() => void runBatch('delete')}>
              删除
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              取消
            </Button>
          </div>
        </div>
      )}

      {loading && !data ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : comments.length === 0 ? (
        <EmptyState icon="message" title="没有评论" description="这个筛选条件下没有找到评论。" />
      ) : (
        <Section
          title="评论列表"
          description="按最新提交排序；通过后才会显示在文章页。"
          icon="message"
          bodyClassName="p-0"
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[340px] text-sm sm:min-w-[720px]">
              <thead>
                <tr className="border-b border-border text-left text-xs text-faint">
                  <th className="w-10 px-3 py-2.5 sm:py-3">
                    <input
                      type="checkbox"
                      aria-label="全选"
                      checked={allSelected}
                      onChange={toggleAll}
                      className="h-4 w-4 accent-[rgb(var(--c-brand))]"
                    />
                  </th>
                  <th className="px-3 py-2.5 font-medium sm:px-4 sm:py-3">评论</th>
                  {/* 手机屏宽放不下这些列：状态、文章与时间在窄屏隐藏，信息并到评论单元格里。 */}
                  <th className="hidden px-3 py-2.5 font-medium sm:table-cell sm:px-4 sm:py-3">状态</th>
                  <th className="hidden px-3 py-2.5 font-medium sm:table-cell sm:px-4 sm:py-3">文章</th>
                  <th className="hidden px-4 py-3 font-medium sm:table-cell">时间</th>
                  <th className="px-3 py-2.5 text-right font-medium sm:px-4 sm:py-3">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {comments.map((comment) => (
                  <tr
                    key={comment.id}
                    className={cn(
                      'transition-colors hover:bg-surface-2/50',
                      selected.has(comment.id) && 'bg-brand/5',
                    )}
                  >
                    <td className="px-3 py-3 align-top">
                      <input
                        type="checkbox"
                        aria-label={`选择 ${comment.author} 的评论`}
                        checked={selected.has(comment.id)}
                        onChange={() => toggleOne(comment.id)}
                        className="h-4 w-4 accent-[rgb(var(--c-brand))]"
                      />
                    </td>
                    <td className="px-3 py-2.5 sm:min-w-[18rem] sm:px-4 sm:py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-fg">{comment.author}</span>
                        <span className="text-xs text-faint sm:hidden">
                          {formatDateTime(comment.created_at)}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-3 max-w-[46rem] whitespace-pre-wrap break-words text-sm text-muted sm:line-clamp-2">
                        {comment.content}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 sm:hidden">
                        <StatusBadge status={comment.status} />
                        <a
                          href={`/posts/${comment.post_slug}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs text-muted hover:text-brand"
                        >
                          《{comment.post_title}》
                        </a>
                      </div>
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-2.5 sm:table-cell sm:px-4 sm:py-3">
                      <StatusBadge status={comment.status} />
                    </td>
                    <td className="hidden px-3 py-2.5 sm:table-cell sm:px-4 sm:py-3">
                      <a
                        href={`/posts/${comment.post_slug}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-muted hover:text-brand"
                      >
                        《{comment.post_title}》
                      </a>
                    </td>
                    <td className="hidden whitespace-nowrap px-4 py-3 text-muted sm:table-cell">
                      {formatDateTime(comment.created_at)}
                    </td>
                    <td className="px-3 py-2.5 align-top sm:px-4 sm:py-3">
                      {/* 窄屏上四个图标竖排成一列会挤掉评论正文，这里收进 72px 宽的两列。 */}
                      <div className="flex flex-nowrap justify-end gap-1 max-sm:w-[4.5rem] max-sm:flex-wrap">
                        {comment.status !== 'approved' && (
                          <button
                            type="button"
                            disabled={busyId === comment.id}
                            onClick={() => void setStatus(comment, 'approved')}
                            className="flex h-8 w-8 items-center justify-center rounded-md text-success transition-colors hover:bg-success/10 disabled:opacity-50"
                            title="通过"
                            aria-label={`通过 ${comment.author} 的评论`}
                          >
                            <Icon name="check" size={16} />
                          </button>
                        )}
                        {comment.status !== 'rejected' && (
                          <button
                            type="button"
                            disabled={busyId === comment.id}
                            onClick={() => void setStatus(comment, 'rejected')}
                            className="flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-50"
                            title="拒绝"
                            aria-label={`拒绝 ${comment.author} 的评论`}
                          >
                            <Icon name="close" size={16} />
                          </button>
                        )}
                        {comment.status !== 'spam' && (
                          <button
                            type="button"
                            disabled={busyId === comment.id}
                            onClick={() => void setStatus(comment, 'spam')}
                            className="flex h-8 w-8 items-center justify-center rounded-md text-warning transition-colors hover:bg-warning/10 disabled:opacity-50"
                            title="标记垃圾"
                            aria-label={`把 ${comment.author} 的评论标记为垃圾`}
                          >
                            <Icon name="alert" size={16} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPendingDelete(comment)}
                          className="flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                          title="删除"
                          aria-label={`删除 ${comment.author} 的评论`}
                        >
                          <Icon name="trash" size={16} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      <Pagination
        className="mt-6"
        page={meta.page ?? 1}
        totalPages={meta.totalPages ?? 1}
        onChange={(p) => update({ page: p })}
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="删除评论"
        description="删除后无法恢复,且会一并删除其下所有回复。"
        confirmLabel="删除"
        danger
        loading={deleting}
        onConfirm={confirmDelete}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}