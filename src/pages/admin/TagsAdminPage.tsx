import { useState, type FormEvent } from 'react';
import type { Tag } from '@shared/types';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { EmptyState, Skeleton } from '../../components/ui/Feedback';
import { Section } from '../../components/ui/Section';
import { PageHeader } from '../../components/admin/PageChrome';
import { Icon } from '../../components/ui/icons';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { cn } from '../../lib/utils';
import { api } from '../../lib/api';
import { useAsync, useDocumentTitle } from '../../hooks';
import { useSettings } from '../../providers/SettingsProvider';
import { useToast } from '../../providers/ToastProvider';

type TagRow = Tag & { post_count: number };

export function TagsAdminPage() {
  const { settings } = useSettings();
  const { success, error } = useToast();
  const [filter, setFilter] = useState('');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editSlug, setEditSlug] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<TagRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  useDocumentTitle('标签管理', settings.site.name);

  const { data, loading, reload } = useAsync(
    () => api.get<TagRow[]>('/tags?all=1').then((r) => r.data),
    [],
  );

  const rows = data ?? [];
  const needle = filter.trim().toLowerCase();
  const visible = needle
    ? rows.filter((t) => t.name.toLowerCase().includes(needle) || t.slug.toLowerCase().includes(needle))
    : rows;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      await api.post('/tags', { name: name.trim(), slug: slug.trim() || undefined });
      success('标签已创建');
      setName('');
      setSlug('');
      reload();
    } catch (err) {
      error(err instanceof Error ? err.message : '创建失败');
    } finally {
      setCreating(false);
    }
  };

  const beginEdit = (tag: TagRow) => {
    setEditingId(tag.id);
    setEditName(tag.name);
    setEditSlug(tag.slug);
  };

  const saveEdit = async (id: number) => {
    if (!editName.trim()) return;
    setSavingEdit(true);
    try {
      await api.put(`/tags/${id}`, { name: editName.trim(), slug: editSlug.trim() || undefined });
      success('标签已更新');
      setEditingId(null);
      reload();
    } catch (err) {
      error(err instanceof Error ? err.message : '更新失败');
    } finally {
      setSavingEdit(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await api.del(`/tags/${pendingDelete.id}`);
      success('标签已删除');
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
        title="标签管理"
        icon="tag"
        description={rows.length > 0 ? `共 ${rows.length} 个标签` : '管理文章标签'}
      />

      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <form onSubmit={create} className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="新标签名称"
            aria-label="新标签名称"
            wrapperClassName="w-full sm:w-52"
            maxLength={50}
            required
          />
          <Input
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="Slug（选填）"
            aria-label="新标签 slug"
            wrapperClassName="w-full sm:w-44"
            maxLength={60}
          />
          <Button type="submit" loading={creating}>
            <Icon name="plus" size={16} />
            添加标签
          </Button>
        </form>
        <Input
          type="search"
          placeholder="搜索标签..."
          value={filter}
          wrapperClassName="w-full sm:ml-auto sm:w-60"
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>

      {loading && !data ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          icon="tag"
          title={needle ? '没有匹配的标签' : '还没有标签'}
          description={needle ? `没有找到与「${filter}」相关的标签。` : '在上方输入名称创建第一个标签。'}
        />
      ) : (
        <Section
          title="标签列表"
          description={`共 ${visible.length} 个标签；标签用于聚合相关文章。`}
          icon="tag"
          bodyClassName="p-0"
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[340px] text-sm sm:min-w-[560px]">
              <thead>
                <tr className="border-b border-border text-left text-xs text-faint">
                  <th className="px-3 py-2.5 font-medium sm:px-4 sm:py-3">标签</th>
                  {/* 手机屏宽放不下四列：Slug 与文章数并入标签单元格。 */}
                  <th className="hidden px-3 py-2.5 font-medium sm:table-cell sm:px-4 sm:py-3">Slug</th>
                  <th className="hidden px-3 py-2.5 font-medium sm:table-cell sm:px-4 sm:py-3">文章</th>
                  <th className="px-3 py-2.5 text-right font-medium sm:px-4 sm:py-3">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visible.map((tag) => (
                  <tr
                    key={tag.id}
                    className={cn(
                      'transition-colors hover:bg-surface-2/50',
                      editingId === tag.id && 'bg-brand/5',
                    )}
                  >
                    {editingId === tag.id ? (
                      <td colSpan={4} className="px-3 py-4 sm:px-4">
                        <form
                          className="flex flex-col gap-2 sm:flex-row sm:items-center"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void saveEdit(tag.id);
                          }}
                        >
                          <Input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            wrapperClassName="w-full sm:w-56"
                            aria-label="标签名"
                            maxLength={50}
                            autoFocus
                            required
                          />
                          <Input
                            value={editSlug}
                            onChange={(e) => setEditSlug(e.target.value)}
                            wrapperClassName="w-full sm:w-44"
                            aria-label="标签 slug"
                            maxLength={60}
                          />
                          <div className="flex gap-2 sm:ml-auto">
                            <Button type="submit" size="sm" loading={savingEdit}>
                              <Icon name="check" size={14} />
                              保存
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                              取消
                            </Button>
                          </div>
                        </form>
                      </td>
                    ) : (
                      <>
                        <td className="px-3 py-2.5 sm:min-w-[12rem] sm:px-4 sm:py-3">
                          <p className="truncate font-medium text-fg">{tag.name}</p>
                          <p className="mt-0.5 truncate text-xs text-faint sm:hidden">
                            /{tag.slug} · {tag.post_count} 篇
                          </p>
                        </td>
                        <td className="hidden px-3 py-2.5 sm:table-cell sm:px-4 sm:py-3">
                          <span className="text-muted">/{tag.slug}</span>
                        </td>
                        <td className="hidden whitespace-nowrap px-3 py-2.5 text-muted sm:table-cell sm:px-4 sm:py-3">
                          {tag.post_count} 篇
                        </td>
                        <td className="px-3 py-2.5 sm:px-4 sm:py-3">
                          <div className="flex justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => beginEdit(tag)}
                              className="flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-fg"
                              title="编辑"
                              aria-label={`编辑标签「${tag.name}」`}
                            >
                              <Icon name="pencil" size={16} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingDelete(tag)}
                              className="flex h-8 w-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                              title="删除"
                              aria-label={`删除标签「${tag.name}」`}
                            >
                              <Icon name="trash" size={16} />
                            </button>
                          </div>
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="删除标签"
        description={
          pendingDelete
            ? `确定要删除标签「${pendingDelete.name}」吗?${pendingDelete.post_count > 0 ? `它会从 ${pendingDelete.post_count} 篇文章上移除,文章本身不会被删除。` : ''}`
            : ''
        }
        confirmLabel="删除"
        danger
        loading={deleting}
        onConfirm={confirmDelete}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}