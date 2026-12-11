import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type {
  AutomationRecurrence,
  AutomationTaskView,
  AutomationWorkflowNode,
  AutomationWorkflowNodeType,
  AutomationWorkflowStep,
  ColumnSummary,
} from '@shared/types';
import {
  computeNextRun,
  describeSchedule,
  MAX_TIMES_PER_DAY,
  normalizeTimesOfDay,
  parseTimeOfDay,
  parseTimesOfDayJson,
  RECURRENCE_LABELS,
  WEEKDAY_LABELS,
  type ScheduleInput,
} from '@shared/schedule';
import {
  createWorkflowNode,
  defaultWorkflow,
  describeWorkflow,
  nextNodeKey,
  nodeVariableKey,
  renameWorkflowNodeKey,
  requiresImageGeneration,
  validateWorkflow,
  withNodeKeys,
  WORKFLOW_NODE_META,
  WORKFLOW_NODE_OUTPUTS,
  WORKFLOW_NODE_TYPES,
  workflowNodeLabel,
  workflowVariableRefs,
  type WorkflowVariableRef,
} from '@shared/workflow';
import { Button } from '../../components/ui/Button';
import { Input, Select, Textarea } from '../../components/ui/Field';
import { Switch } from '../../components/ui/Switch';
import { Badge, StatusBadge } from '../../components/ui/Badge';
import { Card, EmptyState, ErrorState, Skeleton } from '../../components/ui/Feedback';
import { Icon } from '../../components/ui/icons';
import { Modal } from '../../components/ui/Modal';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MediaPicker } from '../../components/admin/MediaPicker';
import { api } from '../../lib/api';
import { formatUtc8 } from '../../lib/format';
import { useAsync, useDocumentTitle } from '../../hooks';
import { useSettings } from '../../providers/SettingsProvider';
import { useToast } from '../../providers/ToastProvider';

/** 北京时间的今天，作为「起始日期」默认值。 */
function todayUtc8(): string {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getUTCFullYear()}-${p(now.getUTCMonth() + 1)}-${p(now.getUTCDate())}`;
}

interface FormState {
  name: string;
  prompt: string;
  columnId: string;
  tags: string;
  workflow: AutomationWorkflowNode[];
  recurrence: AutomationRecurrence;
  /** 一天内的多个执行时刻（北京时间），升序；'once' 只用第一个。 */
  timesOfDay: string[];
  weekday: string;
  dayOfMonth: string;
  startDate: string;
  endDate: string;
  enabled: boolean;
}

function emptyForm(): FormState {
  return {
    name: '',
    prompt: '',
    columnId: '',
    tags: '',
    workflow: defaultWorkflow({ prompt: '', coverMode: 'ai', publishMode: 'draft' }),
    recurrence: 'daily',
    timesOfDay: ['09:00'],
    weekday: '1',
    dayOfMonth: '1',
    startDate: todayUtc8(),
    endDate: '',
    enabled: true,
  };
}

function toForm(task: AutomationTaskView): FormState {
  const times = normalizeTimesOfDay({
    timeOfDay: task.time_of_day,
    timesOfDay: parseTimesOfDayJson(task.times_of_day),
  });
  return {
    name: task.name,
    prompt: task.prompt,
    columnId: task.column_id != null ? String(task.column_id) : '',
    tags: task.tags.join(', '),
    workflow:
      task.workflow && task.workflow.length > 0
        ? withNodeKeys(task.workflow)
        : defaultWorkflow({
            prompt: task.prompt,
            coverMode: task.cover_mode,
            coverPrompt: task.cover_prompt,
            coverUrl: task.cover_url,
            coverDescribe: task.cover_describe === 1,
            publishMode: task.publish_mode,
            wechatPush: task.wechat_push === 1,
            wechatArticleType: task.wechat_article_type,
          }),
    recurrence: task.recurrence,
    timesOfDay: times.length > 0 ? times : ['09:00'],
    weekday: String(task.weekday),
    dayOfMonth: String(task.day_of_month),
    startDate: task.start_date,
    endDate: task.end_date ?? '',
    enabled: task.enabled === 1,
  };
}

function scheduleOf(form: FormState): ScheduleInput {
  return {
    recurrence: form.recurrence,
    timeOfDay: form.timesOfDay[0] ?? '09:00',
    timesOfDay: form.timesOfDay,
    weekday: Number.parseInt(form.weekday, 10) || 0,
    dayOfMonth: Number.parseInt(form.dayOfMonth, 10) || 1,
    startDate: form.startDate,
    endDate: form.endDate.trim() || null,
  };
}

/** 列表里展示任务排期（数据库字段 → ScheduleInput）。 */
function scheduleOfTask(task: AutomationTaskView): ScheduleInput {
  return {
    recurrence: task.recurrence,
    timeOfDay: task.time_of_day,
    timesOfDay: parseTimesOfDayJson(task.times_of_day),
    weekday: task.weekday,
    dayOfMonth: task.day_of_month,
    startDate: task.start_date,
    endDate: task.end_date,
  };
}

/** 新节点默认插在发布/公众号节点之前，避免加到流程末尾变成无效节点。 */
function insertBeforeOutput(nodes: AutomationWorkflowNode[], node: AutomationWorkflowNode): AutomationWorkflowNode[] {
  const index = nodes.findIndex((item) => item.type === 'publish' || item.type === 'wechat');
  if (index < 0) return [...nodes, node];
  return [...nodes.slice(0, index), node, ...nodes.slice(index)];
}

const LAST_STATUS: Record<string, { label: string; tone: 'success' | 'danger' | 'warning' }> = {
  success: { label: '成功', tone: 'success' },
  failed: { label: '失败', tone: 'danger' },
  running: { label: '执行中', tone: 'warning' },
};

/**
 * 定时发文：按工作流节点（读取链接 / 正文 / 配图 / 封面 / 质检 / 发布 /
 * 公众号）编排，Worker 定时器到点执行。所有时间按北京时间（UTC+8）。
 */
export function AutomationPage() {
  const { settings } = useSettings();
  const { success, error } = useToast();
  useDocumentTitle('定时发文', settings.site.name);

  const { data, loading, error: loadError, reload } = useAsync(
    () => api.get<AutomationTaskView[]>('/automation').then((r) => r.data),
    [],
  );
  const columns = useAsync(
    () => api.get<ColumnSummary[]>('/columns/admin').then((r) => r.data),
    [],
  );

  const [dialog, setDialog] = useState<{ mode: 'create' } | { mode: 'edit'; id: number } | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AutomationTaskView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [history, setHistory] = useState<AutomationTaskView | null>(null);

  const rows = data ?? [];
  const columnOptions = columns.data ?? [];

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  /** 写作要求里点名要生图时，自动补一个配图节点（可见、可删，不是隐藏逻辑）。 */
  const setPrompt = (prompt: string) =>
    setForm((prev) => {
      if (!requiresImageGeneration(prompt) || prev.workflow.some((node) => node.type === 'image')) {
        return { ...prev, prompt };
      }
      const workflow = insertBeforeOutput(prev.workflow, createWorkflowNode('image')).map((node) =>
        node.type === 'review' ? { ...node, requireImage: true } : node,
      );
      return { ...prev, prompt, workflow };
    });

  const setTimeAt = (index: number, value: string) =>
    setForm((prev) => {
      const next = [...prev.timesOfDay];
      next[index] = value;
      return { ...prev, timesOfDay: next };
    });

  const addTime = () =>
    setForm((prev) => {
      if (prev.timesOfDay.length >= MAX_TIMES_PER_DAY) return prev;
      // 默认比最后一个时刻晚 3 小时，避免新条目和已有时间挤在一起。
      const last = parseTimeOfDay(prev.timesOfDay[prev.timesOfDay.length - 1] ?? '09:00');
      const nextHour = last ? (last.hours + 3) % 24 : 12;
      return {
        ...prev,
        timesOfDay: [...prev.timesOfDay, `${String(nextHour).padStart(2, '0')}:00`],
      };
    });

  const removeTime = (index: number) =>
    setForm((prev) =>
      prev.timesOfDay.length <= 1
        ? prev
        : { ...prev, timesOfDay: prev.timesOfDay.filter((_, i) => i !== index) },
    );

  const previewNext = useMemo(() => computeNextRun(scheduleOf(form), new Date()), [form]);

  const openCreate = () => {
    setForm(emptyForm());
    setDialog({ mode: 'create' });
  };

  const openEdit = (task: AutomationTaskView) => {
    setForm(toForm(task));
    setDialog({ mode: 'edit', id: task.id });
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!dialog) return;
    if (!form.name.trim()) return error('任务名称不能为空');
    if (!form.prompt.trim()) return error('写作要求不能为空');
    const workflowError = validateWorkflow(form.workflow);
    if (workflowError) return error(workflowError);
    const cover = form.workflow.find((node) => node.enabled && node.type === 'cover');
    if (cover?.coverMode === 'fallback' && !cover.coverUrl?.trim()) {
      return error('指定封面需要填写图片地址');
    }
    if (form.timesOfDay.some((time) => !parseTimeOfDay(time))) {
      return error('请填写完整的执行时间');
    }
    const times = normalizeTimesOfDay({
      timeOfDay: form.timesOfDay[0] ?? '',
      timesOfDay: form.timesOfDay,
    });
    if (times.length === 0) return error('请至少填写一个执行时间');

    const payload = {
      name: form.name.trim(),
      prompt: form.prompt.trim(),
      columnId: form.columnId ? Number.parseInt(form.columnId, 10) : null,
      tags: form.tags
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean),
      workflow: form.workflow,
      recurrence: form.recurrence,
      timeOfDay: times[0] ?? '09:00',
      timesOfDay: times,
      weekday: Number.parseInt(form.weekday, 10) || 0,
      dayOfMonth: Number.parseInt(form.dayOfMonth, 10) || 1,
      startDate: form.startDate,
      endDate: form.endDate.trim() || null,
      enabled: form.enabled,
    };

    setSaving(true);
    try {
      if (dialog.mode === 'create') {
        await api.post('/automation', payload);
        success('任务已创建');
      } else {
        await api.put(`/automation/${dialog.id}`, payload);
        success('任务已更新');
      }
      setDialog(null);
      reload();
    } catch (err) {
      error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const runNow = async (task: AutomationTaskView) => {
    setRunning(task.id);
    try {
      const result = await api.post<{ status: string; message: string }>(`/automation/${task.id}/run`);
      if (result.data.status === 'success') success(result.data.message);
      else error(result.data.message);
      reload();
    } catch (err) {
      error(err instanceof Error ? err.message : '执行失败');
    } finally {
      setRunning(null);
    }
  };

  const toggleEnabled = async (task: AutomationTaskView) => {
    try {
      await api.put(`/automation/${task.id}`, { enabled: task.enabled !== 1 });
      reload();
    } catch (err) {
      error(err instanceof Error ? err.message : '操作失败');
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await api.del(`/automation/${pendingDelete.id}`);
      success('任务已删除');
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
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-fg">定时发文</h1>
          <p className="mt-1 text-sm text-muted">
            用工作流编排取材、正文、配图、封面、质检与发布，到点按节点顺序执行；时间按北京时间（UTC+8）。
          </p>
        </div>
        <Button className="w-full sm:w-auto" onClick={openCreate}>
          <Icon name="plus" size={16} />
          新建任务
        </Button>
      </header>

      {loadError ? (
        <ErrorState description={loadError} onRetry={reload} />
      ) : loading && !data ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          icon="wand"
          title="还没有定时任务"
          description="创建一个任务，把写作要求交给工作流，剩下的交给定时器。"
          action={
            <button type="button" onClick={openCreate} className="text-sm font-medium text-brand hover:underline">
              新建任务
            </button>
          }
        />
      ) : (
        <div className="space-y-3">
          {rows.map((task) => {
            const status = task.last_status ? LAST_STATUS[task.last_status] : null;
            return (
              <Card key={task.id} variant="section" className="p-4">
                {/* 手机上操作组不再和正文抢同一行：以前 5 个按钮 shrink-0，
                    正文被挤成一条窄列，徽标只能一个一行地竖着排。 */}
                <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                      <span className="break-words font-medium text-fg">{task.name}</span>
                      {task.enabled === 1 ? (
                        <Badge tone="success">已启用</Badge>
                      ) : (
                        <Badge tone="neutral">已暂停</Badge>
                      )}
                      <Badge tone="brand">{RECURRENCE_LABELS[task.recurrence]}</Badge>
                      {task.column ? (
                        <Badge tone="outline">专栏 · {task.column.name}</Badge>
                      ) : (
                        <Badge tone="outline">博客</Badge>
                      )}
                      <Badge tone={task.publish_mode === 'publish' ? 'brand' : 'neutral'}>
                        {task.publish_mode === 'publish' ? '直接发布' : '存草稿'}
                      </Badge>
                      {task.wechat_push === 1 && (
                        <Badge tone="brand">
                          {task.wechat_article_type === 'newspic' ? '公众号贴图' : '公众号图文'}
                        </Badge>
                      )}
                      {status && <Badge tone={status.tone}>{status.label}</Badge>}
                    </div>

                    <p className="mt-1 line-clamp-2 text-sm text-muted">{task.prompt}</p>
                    <p className="mt-1 text-xs text-faint">
                      流程：{describeWorkflow(task.workflow ?? []) || '未配置'}
                    </p>

                    <p className="mt-1.5 text-xs text-faint">
                      {describeSchedule(scheduleOfTask(task))} · 下次运行：
                      {task.enabled === 1 && task.next_run_at ? formatUtc8(task.next_run_at) : '未排期'}
                      {task.last_run_at && ` · 上次运行：${formatUtc8(task.last_run_at)}`}
                      {task.end_date && ` · 至 ${task.end_date}`}
                    </p>

                    {task.last_status === 'failed' && task.last_error && (
                      <p className="mt-1 text-xs text-danger">上次失败：{task.last_error}</p>
                    )}
                    {task.last_post && (
                      <p className="mt-1 text-xs text-faint">
                        最近产出：
                        <Link
                          to={`/admin/posts/${task.last_post.slug}`}
                          className="text-brand hover:underline"
                        >
                          {task.last_post.title}
                        </Link>
                        <StatusBadge status={task.last_post.status} className="ml-2 align-middle" />
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1 sm:shrink-0 sm:justify-end">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="flex-1 basis-28 sm:flex-none sm:basis-auto"
                      loading={running === task.id}
                      onClick={() => void runNow(task)}
                      title="立即执行一次"
                    >
                      <Icon name="zap" size={15} />
                      立即执行
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setHistory(task)} title="运行记录">
                      <Icon name="clock" size={15} />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void toggleEnabled(task)}
                      title={task.enabled === 1 ? '暂停' : '启用'}
                    >
                      <Icon name={task.enabled === 1 ? 'pause' : 'play'} size={15} />
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => openEdit(task)} title="编辑">
                      <Icon name="pencil" size={15} />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setPendingDelete(task)}
                      title="删除"
                      className="text-danger hover:bg-danger/10 hover:text-danger"
                    >
                      <Icon name="trash" size={15} />
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        open={dialog !== null}
        onClose={() => setDialog(null)}
        title={dialog?.mode === 'edit' ? '编辑任务' : '新建任务'}
        description="填写主题与要求，编排工作流节点，再选择运行周期。"
        className="max-w-3xl"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>
              取消
            </Button>
            <Button loading={saving} onClick={() => void submit()}>
              保存
            </Button>
          </>
        }
      >
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          <Input
            label="任务名称"
            value={form.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder="例如：每日 Cloudflare 观察"
            maxLength={120}
            required
          />
          <Select
            label="生成到"
            value={form.columnId}
            onChange={(e) => set('columnId', e.target.value)}
            hint={columnOptions.length === 0 ? '暂无专栏可选' : undefined}
          >
            <option value="">博客</option>
            {columnOptions.map((column) => (
              <option key={column.id} value={String(column.id)}>
                {column.name}
              </option>
            ))}
          </Select>

          <Textarea
            label="写作要求"
            value={form.prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            maxLength={4000}
            placeholder="说明文章主题、角度、篇幅等；要引用链接时直接贴在这里。"
            required
            wrapperClassName="sm:col-span-2"
          />

          <Input
            label="标签（选填）"
            value={form.tags}
            onChange={(e) => set('tags', e.target.value)}
            placeholder="以逗号分隔，仅博客文章生效"
            hint="专栏文章不参与标签体系"
            wrapperClassName="sm:col-span-2"
          />

          <div className="sm:col-span-2">
            <WorkflowEditor
              nodes={form.workflow}
              onChange={(workflow) => set('workflow', workflow)}
            />
          </div>

          <div className="grid gap-4 rounded-xl bg-surface-2/50 p-3 sm:col-span-2 sm:grid-cols-2">
            <Select
              label="周期"
              value={form.recurrence}
              onChange={(e) => {
                const next = e.target.value as AutomationRecurrence;
                setForm((prev) => ({
                  ...prev,
                  recurrence: next,
                  // 「仅一次」只有一个时刻，切过去时保留最早的。
                  timesOfDay: next === 'once' ? prev.timesOfDay.slice(0, 1) : prev.timesOfDay,
                }));
              }}
            >
              <option value="once">仅一次</option>
              <option value="daily">每天</option>
              <option value="weekly">每周</option>
              <option value="monthly">每月</option>
            </Select>
            {form.recurrence === 'once' ? (
              <Input
                label="执行时间"
                type="time"
                value={form.timesOfDay[0] ?? '09:00'}
                onChange={(e) => setTimeAt(0, e.target.value)}
                hint="北京时间"
              />
            ) : (
              <div className="flex flex-col gap-2 sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-fg">执行时间</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={addTime}
                    disabled={form.timesOfDay.length >= MAX_TIMES_PER_DAY}
                  >
                    <Icon name="plus" size={14} />
                    添加时间
                  </Button>
                </div>
                <p className="text-xs text-faint">
                  北京时间；同一天可设置多个时间（最多 {MAX_TIMES_PER_DAY} 个），到点各生成一篇。
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {form.timesOfDay.map((time, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <Input
                        type="time"
                        aria-label={`执行时间 ${index + 1}`}
                        value={time}
                        onChange={(e) => setTimeAt(index, e.target.value)}
                        wrapperClassName="flex-1"
                      />
                      {form.timesOfDay.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeTime(index)}
                          title="删除这个时间"
                          className="text-danger hover:bg-danger/10 hover:text-danger"
                        >
                          <Icon name="trash" size={15} />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {form.recurrence === 'weekly' && (
              <Select label="星期" value={form.weekday} onChange={(e) => set('weekday', e.target.value)}>
                {WEEKDAY_LABELS.map((label, index) => (
                  <option key={label} value={String(index)}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
            {form.recurrence === 'monthly' && (
              <Input
                label="每月第几天"
                type="number"
                min={1}
                max={31}
                value={form.dayOfMonth}
                onChange={(e) => set('dayOfMonth', e.target.value)}
              />
            )}
            <Input
              label="起始日期"
              type="date"
              value={form.startDate}
              onChange={(e) => set('startDate', e.target.value)}
              hint="北京时间"
            />
            <Input
              label="结束日期（选填）"
              type="date"
              value={form.endDate}
              onChange={(e) => set('endDate', e.target.value)}
              hint="留空表示长期运行"
            />
            <p className="text-xs text-faint sm:col-span-2">
              下次运行：
              {form.enabled
                ? previewNext
                  ? formatUtc8(previewNext)
                  : '没有后续运行时间（请检查起止日期）'
                : '任务已暂停'}
            </p>
          </div>

          <div className="sm:col-span-2">
            <Switch
              checked={form.enabled}
              onChange={(v) => set('enabled', v)}
              label="启用任务"
              description="暂停后定时器会跳过该任务，可随时重新启用"
            />
          </div>
        </form>
      </Modal>

      <RunHistoryModal task={history} onClose={() => setHistory(null)} />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="删除任务"
        description={
          pendingDelete
            ? `确定要删除「${pendingDelete.name}」吗？已生成的文章会保留，运行记录将被清除。`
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

/* --------------------------------------------------------- 工作流编辑器 */

function WorkflowEditor({
  nodes,
  onChange,
}: {
  nodes: AutomationWorkflowNode[];
  onChange: (nodes: AutomationWorkflowNode[]) => void;
}) {
  const { success: toastSuccess, error: toastError } = useToast();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [addType, setAddType] = useState<AutomationWorkflowNodeType>('outline');
  const [pickerNode, setPickerNode] = useState<string | null>(null);

  const patchNode = (id: string, patch: Partial<AutomationWorkflowNode>) => {
    // 变量前缀单独处理：重命名要同步改写下游的 `{{旧前缀.字段}}` 引用。
    if (patch.key !== undefined) {
      onChange(renameWorkflowNodeKey(nodes, id, patch.key));
      return;
    }
    onChange(nodes.map((node) => (node.id === id ? { ...node, ...patch } : node)));
  };

  const copyVariable = async (ref: string) => {
    const token = `{{${ref}}}`;
    try {
      await navigator.clipboard.writeText(token);
      toastSuccess(`已复制 ${token}`);
    } catch {
      toastError(`复制失败，请手动输入 ${token}`);
    }
  };

  const moveNode = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= nodes.length) return;
    const next = [...nodes];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(target, 0, item);
    onChange(next);
  };

  const removeNode = (id: string) => onChange(nodes.filter((node) => node.id !== id));

  const addNode = () => {
    const node = createWorkflowNode(addType, { key: nextNodeKey(nodes, addType) });
    let next = insertBeforeOutput(nodes, node);
    // 手动加配图节点时顺手勾上「必须有配图」，否则质检默认不会拦无图文章。
    if (node.type === 'image') {
      next = next.map((item) =>
        item.type === 'review' ? { ...item, requireImage: true } : item,
      );
    }
    onChange(next);
    setExpanded(node.id);
  };

  return (
    <div className="rounded-xl bg-surface-2/50 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <span className="text-sm font-medium text-fg">工作流</span>
          <p className="mt-0.5 text-xs text-faint">
            按从上到下的顺序执行；节点执行完会把结果写进变量表，下游用{' '}
            <code className="font-mono">{'{{节点.变量}}'}</code> 引用。失败会停在出错节点，不会继续发布。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="节点类型"
            value={addType}
            onChange={(e) => setAddType(e.target.value as AutomationWorkflowNodeType)}
            wrapperClassName="w-36"
          >
            {WORKFLOW_NODE_TYPES.map((type) => (
              <option key={type} value={type}>
                {WORKFLOW_NODE_META[type].label}
              </option>
            ))}
          </Select>
          <Button type="button" variant="secondary" size="sm" onClick={addNode}>
            <Icon name="plus" size={14} />
            添加节点
          </Button>
        </div>
      </div>

      {nodes.length === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-border p-3 text-xs text-faint">
          还没有节点。至少添加「正文」（或「原样转发」）与「发布」两个节点。
        </p>
      ) : (
        <div className="mt-3 space-y-2">
          {nodes.map((node, index) => {
            const meta = WORKFLOW_NODE_META[node.type];
            const open = expanded === node.id;
            return (
              <div
                key={node.id}
                className={`rounded-xl border bg-surface ${open ? 'border-brand/40' : 'border-border'} ${node.enabled ? '' : 'opacity-60'}`}
              >
                <div className="flex items-start gap-2 p-2.5">
                  <button
                    type="button"
                    onClick={() => setExpanded(open ? null : node.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-fg">
                      <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-surface-2 text-[11px] text-muted">
                        {index + 1}
                      </span>
                      <Icon name={meta.icon} size={14} />
                      {workflowNodeLabel(node)}
                      <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[10px] font-normal text-faint">
                        {`{{${nodeVariableKey(node)}}}`}
                      </code>
                      {!node.enabled && <Badge tone="neutral">已禁用</Badge>}
                    </span>
                    <span className="mt-0.5 block pl-6 text-xs text-faint">{meta.summary}</span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => moveNode(index, -1)}
                      disabled={index === 0}
                      title="上移"
                      className="rounded-md p-1.5 text-muted hover:bg-surface-2 disabled:opacity-30"
                    >
                      <Icon name="arrowUp" size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveNode(index, 1)}
                      disabled={index === nodes.length - 1}
                      title="下移"
                      className="rounded-md p-1.5 text-muted hover:bg-surface-2 disabled:opacity-30"
                    >
                      <Icon name="arrowDown" size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => patchNode(node.id, { enabled: !node.enabled })}
                      title={node.enabled ? '禁用节点' : '启用节点'}
                      className="rounded-md p-1.5 text-muted hover:bg-surface-2"
                    >
                      <Icon name={node.enabled ? 'pause' : 'play'} size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeNode(node.id)}
                      title="删除节点"
                      className="rounded-md p-1.5 text-danger hover:bg-danger/10"
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                </div>

                {open && (
                  <div className="grid gap-3 border-t border-border p-3 sm:grid-cols-2">
                    <p className="text-xs text-faint sm:col-span-2">{meta.hint}</p>
                    <NodeVariables
                      node={node}
                      index={index}
                      nodes={nodes}
                      onKeyChange={(key) => patchNode(node.id, { key })}
                      onCopy={copyVariable}
                    />
                    <NodeFields
                      node={node}
                      patch={(patch) => patchNode(node.id, patch)}
                      onPickCover={() => setPickerNode(node.id)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <MediaPicker
        open={pickerNode !== null}
        onClose={() => setPickerNode(null)}
        onSelect={(item) => {
          if (pickerNode) patchNode(pickerNode, { coverUrl: item.url });
        }}
      />
    </div>
  );
}

function NodeVariables({
  node,
  index,
  nodes,
  onKeyChange,
  onCopy,
}: {
  node: AutomationWorkflowNode;
  index: number;
  nodes: AutomationWorkflowNode[];
  onKeyChange: (key: string) => void;
  onCopy: (ref: string) => Promise<void>;
}) {
  const key = nodeVariableKey(node);
  const own: WorkflowVariableRef[] = WORKFLOW_NODE_OUTPUTS[node.type].map((output) => ({
    ref: `${key}.${output.name}`,
    key,
    nodeLabel: workflowNodeLabel(node),
    name: output.name,
    label: output.label,
  }));
  const available = workflowVariableRefs(nodes, index);

  return (
    <div className="grid gap-3 rounded-xl bg-surface-2/50 p-3 sm:col-span-2 sm:grid-cols-2">
      <Input
        label="变量前缀"
        value={node.key ?? ''}
        onChange={(e) => onKeyChange(e.target.value)}
        placeholder={node.type}
        maxLength={32}
        hint="小写字母/数字/下划线；重命名会自动改写下游引用"
      />
      <div className="flex flex-col justify-end">
        <VariableChips
          title="本节点输出"
          hint="执行完写进变量表，供后面的节点引用"
          items={own}
          onCopy={onCopy}
        />
      </div>
      <div className="sm:col-span-2">
        <VariableChips
          title="可用变量（来自前面的节点）"
          hint={
            available.length === 0
              ? '这是第一个节点，还没有可引用的变量'
              : '点击复制，再粘贴到任意文本字段；禁用节点后它不会产出变量'
          }
          items={available}
          onCopy={onCopy}
        />
      </div>
    </div>
  );
}

function VariableChips({
  title,
  hint,
  items,
  onCopy,
}: {
  title: string;
  hint: string;
  items: WorkflowVariableRef[];
  onCopy: (ref: string) => Promise<void>;
}) {
  return (
    <div>
      <p className="text-xs font-medium text-fg">{title}</p>
      {items.length === 0 ? (
        <p className="mt-1 text-xs text-faint">{hint}</p>
      ) : (
        <>
          <div className="mt-1 flex flex-wrap gap-1">
            {items.map((item) => (
              <button
                key={item.ref}
                type="button"
                onClick={() => void onCopy(item.ref)}
                title={`${item.nodeLabel} · ${item.label}`}
                className="rounded-md border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] text-muted transition-colors hover:border-brand/40 hover:text-brand"
              >
                {`{{${item.ref}}}`}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-faint">{hint}</p>
        </>
      )}
    </div>
  );
}

function NodeFields({
  node,
  patch,
  onPickCover,
}: {
  node: AutomationWorkflowNode;
  patch: (patch: Partial<AutomationWorkflowNode>) => void;
  onPickCover: () => void;
}) {
  switch (node.type) {
    case 'fetch':
      return (
        <>
          <Textarea
            label="固定链接（选填，每行一个）"
            value={(node.urls ?? []).join('\n')}
            onChange={(e) =>
              patch({
                urls: e.target.value
                  .split(/\s*\n\s*/)
                  .map((url) => url.trim())
                  .filter(Boolean),
              })
            }
            rows={3}
            placeholder="留空则自动提取「写作要求」里的链接"
            hint="支持 {{节点.变量}}，例如 {{search.urls}} 把搜索结果里的链接作为待读取页面"
            wrapperClassName="sm:col-span-2"
          />
          <Input
            label="单页字数上限"
            type="number"
            min={500}
            max={10000}
            value={node.maxChars ?? 3000}
            onChange={(e) => patch({ maxChars: Number.parseInt(e.target.value, 10) || 3000 })}
            hint="超出的部分会被截断，避免上下文过长"
          />
        </>
      );

    case 'raw':
      return (
        <>
          <Input
            label="页面地址"
            value={node.rawUrl ?? ''}
            onChange={(e) => patch({ rawUrl: e.target.value })}
            placeholder="https://example.com/output/new.html"
            maxLength={1000}
            hint="抓取整页 HTML 并转成 Markdown，不做 AI 改写；支持 {{节点.变量}}"
            wrapperClassName="sm:col-span-2"
          />
          <Input
            label="正文块选择器（id）"
            value={node.rawSelector ?? ''}
            onChange={(e) => patch({ rawSelector: e.target.value })}
            placeholder="wx-article"
            maxLength={200}
            hint="取该 id 元素的内部 HTML；留空或找不到时退回整页 body"
          />
        </>
      );

    case 'search':
      return (
        <>
          <Input
            label="搜索关键词（选填）"
            value={node.query ?? ''}
            onChange={(e) => patch({ query: e.target.value })}
            placeholder="留空则取写作要求前 60 字"
            maxLength={200}
            hint="支持 {{节点.变量}}，例如 {{article.title}}"
            wrapperClassName="sm:col-span-2"
          />
          <Input
            label="结果条数"
            type="number"
            min={1}
            max={10}
            value={node.limit ?? 5}
            onChange={(e) => patch({ limit: Number.parseInt(e.target.value, 10) || 5 })}
          />
        </>
      );

    case 'outline':
    case 'article':
      return (
        <Textarea
          label={node.type === 'outline' ? '大纲要求（选填）' : '额外写作要求（选填）'}
          value={node.instruction ?? ''}
          onChange={(e) => patch({ instruction: e.target.value })}
          rows={3}
          placeholder={
            node.type === 'outline'
              ? '例如：先列 3 个二级标题，每个标题下写 2–3 个要点'
              : '例如：面向新手，多举例子；篇幅 1500 字左右'
          }
          hint="支持 {{节点.变量}}，例如按 {{outline.text}} 成文、引用 {{fetch.text}} 里的资料"
          wrapperClassName="sm:col-span-2"
        />
      );

    case 'image':
      return (
        <>
          <Textarea
            label="画面描述（选填）"
            value={node.prompt ?? ''}
            onChange={(e) => patch({ prompt: e.target.value })}
            rows={3}
            placeholder="留空则取正文里最长的代码块，再用文章标题兜底"
            hint="支持 {{节点.变量}}，例如 {{article.title}} 或 {{cover.description}}"
            wrapperClassName="sm:col-span-2"
          />
          <Input
            label="生成张数"
            type="number"
            min={1}
            max={6}
            value={node.count ?? 1}
            onChange={(e) => patch({ count: Number.parseInt(e.target.value, 10) || 1 })}
            hint="生成失败会让本次执行失败，不会带着占位说明发布"
          />
        </>
      );

    case 'cover':
      return (
        <>
          <Select
            label="封面策略"
            value={node.coverMode ?? 'ai'}
            onChange={(e) =>
              patch({ coverMode: e.target.value as AutomationWorkflowNode['coverMode'] })
            }
          >
            <option value="ai">AI 生成封面</option>
            <option value="agent">AI 联网找图</option>
            <option value="fallback">指定图片</option>
            <option value="none">不设封面</option>
          </Select>
          {(node.coverMode ?? 'ai') !== 'none' && (node.coverMode ?? 'ai') !== 'fallback' && (
            <Input
              label="封面提示（选填）"
              value={node.coverPrompt ?? ''}
              onChange={(e) => patch({ coverPrompt: e.target.value })}
              placeholder="留空则用文章标题生成"
              maxLength={2000}
              hint="支持 {{节点.变量}}，例如 {{article.title}}"
            />
          )}
          {node.coverMode === 'fallback' && (
            <div className="flex flex-col gap-2 sm:col-span-2">
              <span className="text-sm font-medium text-fg">封面地址</span>
              <p className="text-xs text-faint">
                从媒体库选择，或粘贴图片直链；外链执行时会自动下载到本站媒体库。
              </p>
              <div className="flex gap-2">
                <Input
                  value={node.coverUrl ?? ''}
                  onChange={(e) => patch({ coverUrl: e.target.value })}
                  placeholder="https://… 或 /media/…"
                  wrapperClassName="flex-1"
                />
                <Button type="button" variant="secondary" size="sm" onClick={onPickCover}>
                  选择
                </Button>
              </div>
              {node.coverUrl && (
                <img
                  src={node.coverUrl}
                  alt="封面预览"
                  className="mt-1 aspect-[21/9] w-full max-w-sm rounded-xl object-cover ring-1 ring-fg/10"
                />
              )}
              <Switch
                checked={node.coverDescribe === true}
                onChange={(next) => patch({ coverDescribe: next })}
                label="用封面图生成正文素材"
                description="把封面节点放在「正文」之前，执行时先解析封面再写作；模型不支持图片时跳过，正文照常生成。"
                className="mt-1 rounded-xl bg-surface-2/60 p-3"
              />
            </div>
          )}
        </>
      );

    case 'review':
      return (
        <>
          <Input
            label="正文最少字数"
            type="number"
            min={0}
            max={20000}
            value={node.minChars ?? 200}
            onChange={(e) => patch({ minChars: Number.parseInt(e.target.value, 10) || 0 })}
            hint="低于下限会让本次执行失败"
          />
          <div className="flex items-end">
            <Switch
              checked={node.requireImage === true}
              onChange={(next) => patch({ requireImage: next })}
              label="必须有配图"
              description="正文里没有图片时判定质检不通过"
            />
          </div>
        </>
      );

    case 'publish':
      return (
        <Select
          label="发布方式"
          value={node.publishMode ?? 'draft'}
          onChange={(e) =>
            patch({ publishMode: e.target.value as AutomationWorkflowNode['publishMode'] })
          }
          hint={
            node.publishMode === 'publish'
              ? '到点生成后直接上线，前台立即可见'
              : '保存为草稿，人工审核后再发布'
          }
          wrapperClassName="sm:col-span-2"
        >
          <option value="draft">保存为草稿</option>
          <option value="publish">直接发布上线</option>
        </Select>
      );

    case 'wechat':
      return (
        <Select
          label="推送类型"
          value={node.wechatArticleType ?? 'news'}
          onChange={(e) =>
            patch({
              wechatArticleType: e.target.value as AutomationWorkflowNode['wechatArticleType'],
            })
          }
          hint="需先在「公众号设置」中启用并配置凭据；推送失败只记警告，不影响文章已发布"
          wrapperClassName="sm:col-span-2"
        >
          <option value="news">图文消息</option>
          <option value="newspic">图片消息（贴图）</option>
        </Select>
      );

    default:
      return null;
  }
}

/* --------------------------------------------------------- 运行记录 */

interface RunRow {
  id: number;
  status: 'success' | 'failed';
  message: string | null;
  post_id: number | null;
  post_slug: string | null;
  cover_url: string | null;
  steps: AutomationWorkflowStep[];
  finished_at: string;
}

const STEP_TONE: Record<AutomationWorkflowStep['status'], 'success' | 'danger' | 'neutral'> = {
  success: 'success',
  failed: 'danger',
  skipped: 'neutral',
};

function RunHistoryModal({ task, onClose }: { task: AutomationTaskView | null; onClose: () => void }) {
  const { data, loading, error } = useAsync(
    () =>
      task
        ? api.get<{ runs: RunRow[] }>(`/automation/${task.id}/runs`).then((r) => r.data)
        : Promise.resolve(null),
    [task?.id],
  );

  return (
    <Modal
      open={task !== null}
      onClose={onClose}
      title="运行记录"
      description={task?.name}
      className="max-w-2xl"
    >
      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : error ? (
        <ErrorState description={error} />
      ) : !data || data.runs.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">暂无运行记录</p>
      ) : (
        <ul className="space-y-4">
          {data.runs.map((run) => (
            <li key={run.id} className="rounded-xl border border-border p-3">
              <div className="flex items-start gap-3">
                <Badge tone={run.status === 'success' ? 'success' : 'danger'} className="mt-0.5 shrink-0">
                  {run.status === 'success' ? '成功' : '失败'}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-fg">{run.message || '—'}</p>
                  <p className="mt-0.5 text-xs text-faint">{formatUtc8(run.finished_at)}</p>
                  {run.status === 'success' && run.post_slug && (
                    <Link
                      to={`/admin/posts/${run.post_slug}`}
                      onClick={onClose}
                      className="text-xs text-brand hover:underline"
                    >
                      查看文章
                    </Link>
                  )}
                </div>
                {run.cover_url && (
                  <img
                    src={run.cover_url}
                    alt=""
                    loading="lazy"
                    className="h-12 w-20 shrink-0 rounded-md object-cover"
                  />
                )}
              </div>

              {run.steps?.length > 0 && (
                <ol className="mt-3 space-y-1.5 border-t border-border pt-3">
                  {run.steps.map((step, index) => (
                    <li key={`${step.nodeId}-${index}`} className="flex items-start gap-2 text-xs">
                      <Badge tone={STEP_TONE[step.status]} className="shrink-0">
                        {step.status === 'success' ? '完成' : step.status === 'failed' ? '失败' : '跳过'}
                      </Badge>
                      <span className="shrink-0 font-medium text-fg">{step.label}</span>
                      <span className="shrink-0 text-faint">
                        {(step.durationMs / 1000).toFixed(1)}s
                      </span>
                      <span className="min-w-0 flex-1 break-words text-muted">{step.detail}</span>
                    </li>
                  ))}
                </ol>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}