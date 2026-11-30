/**
 * 定时自动写文：排期、认领与运行记录。
 *
 * 生成过程本身由 `workflow.ts` 按节点执行（读取链接 → 正文 → 配图 → 封面 →
 * 质检 → 发布 → 公众号），本模块只负责：
 *
 *   * 排期：UTC+8 语义的周期字段换算成 `next_run_at`；
 *   * 认领：条件 UPDATE + 租约，避免重叠触发同一任务；
 *   * 记录：写一条 `automation_runs`（只保留最近一次）与任务 last_*。
 */
import type { AutomationTask, AutomationWorkflowStep, PostStatus } from '@shared/types';
import { computeNextRun, parseTimesOfDayJson, type ScheduleInput } from '@shared/schedule';
import { recordAudit } from './audit';
import { all, first, placeholders, run } from './db';
import { nowSql } from './datetime';
import type { Env, SessionUser } from './env';
import { resolveWorkflow, runAutomationWorkflow } from './workflow';

// 文本处理、封面工具与落库状态对外保持从本模块可导入（既有测试与调用方依赖）。
export {
  ensureGeneratedImages,
  extractImagePrompt,
  parseTagsJson,
  requiresImageGeneration,
  splitTitleAndBody,
  stripImageFailureNotes,
  stripInvalidImageRefs,
} from './article-text';
export { buildCoverPrompt, generateCoverImage } from './cover';
export { resolveAutomationStatus } from './workflow';

/** 定时器单次最多处理的任务数，避免一次事件耗尽 CPU 预算。 */
export const DUE_TASK_BATCH = 3;

/** 认领任务后写入的租约时长(分钟);崩溃后据此自动重试。 */
// 必须覆盖单次执行的最长墙钟:工作流预算 14 分钟(见 workflow.ts 的
// WORKFLOW_BUDGET_MS) + 入库零头;取 15 分钟正好等于 Cron Trigger 上限,
// 定时器不会在任务跑完前重复认领。
const LEASE_MINUTES = 15;

/* ------------------------------------------------------- 排期字段适配 */

/** 从任务行取出排期输入（UTC+8 语义）。 */
export function scheduleOf(task: AutomationTask): ScheduleInput {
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

/* --------------------------------------------------------- 执行 */

export interface AutomationExecResult {
  status: 'success' | 'failed';
  message: string;
  postId: number | null;
  postSlug: string | null;
  coverUrl: string | null;
  steps: AutomationWorkflowStep[];
}

/** 任务创建者信息，用于审计与工具身份。 */
function taskActor(task: AutomationTask): { id: number; username: string } | null {
  if (task.created_by == null) return null;
  return { id: task.created_by, username: task.created_by_name || `user-${task.created_by}` };
}

async function writeRun(
  env: Env,
  taskId: number,
  result: AutomationExecResult,
  startedAt: string,
): Promise<void> {
  const inserted = await run(
    env,
    `INSERT INTO automation_runs
       (task_id, status, message, post_id, post_slug, cover_url, steps_json, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    taskId,
    result.status,
    result.message.slice(0, 1000),
    result.postId,
    result.postSlug,
    result.coverUrl,
    JSON.stringify(result.steps),
    startedAt,
  );
  // 只保留最近一次运行记录：历史细节意义不大，长期堆积反而让列表接口变慢。
  const keepId = Number(inserted.meta.last_row_id);
  if (Number.isInteger(keepId) && keepId > 0) {
    await run(env, 'DELETE FROM automation_runs WHERE task_id = ? AND id <> ?', taskId, keepId);
  }
}

/**
 * 执行一个任务：维护 running 状态、跑工作流、写运行记录并回填 last_*。
 *
 * @param claimed 定时轮询已通过条件 UPDATE 认领（已置 running 与租约）时为 true；
 *                手动触发时为 false，需要在此处自行置 running。
 */
export async function executeAutomationTask(
  env: Env,
  task: AutomationTask,
  options: { claimed?: boolean; actor?: SessionUser | { id: number; username: string } | null } = {},
): Promise<AutomationExecResult> {
  const startedAt = nowSql();
  if (!options.claimed) {
    await run(
      env,
      'UPDATE automation_tasks SET last_status = ?, last_run_at = ? WHERE id = ?',
      'running',
      startedAt,
      task.id,
    );
  }

  let result: AutomationExecResult;
  try {
    // 老任务没有 workflow_json 时按任务级字段推导等价流程，无需手工重建。
    const workflow = resolveWorkflow(task);
    result = await runAutomationWorkflow(env, task, workflow);
  } catch (err) {
    const message = err instanceof Error ? err.message : '生成失败';
    result = {
      status: 'failed',
      message,
      postId: null,
      postSlug: null,
      coverUrl: null,
      steps: [],
    };
  }

  const nextRunAt = task.enabled ? computeNextRun(scheduleOf(task), nowSql()) : null;

  await run(
    env,
    `UPDATE automation_tasks SET
        last_status = ?, last_error = ?, last_post_id = ?, next_run_at = ?,
        updated_at = datetime('now')
      WHERE id = ?`,
    result.status,
    result.status === 'failed' ? result.message.slice(0, 1000) : null,
    result.postId,
    nextRunAt,
    task.id,
  );
  await writeRun(env, task.id, result, startedAt);

  const actor = options.actor !== undefined ? options.actor : taskActor(task);
  await recordAudit(env, actor, 'automation.run', 'automation_task', task.id, {
    status: result.status,
    trigger: options.claimed ? 'schedule' : 'manual',
    postId: result.postId,
    message: result.message.slice(0, 200),
  });

  return result;
}

/**
 * 定时器入口：挑出到期任务并执行。
 *
 * 用条件 UPDATE 认领（`next_run_at` 必须仍到期）避免定时器重叠触发同一任务；
 * 认领成功后 `next_run_at` 被推进 `LEASE_MINUTES` 分钟，执行完再写入真正的下次时间。
 */
export async function runDueAutomationTasks(env: Env): Promise<{ picked: number; succeeded: number; failed: number }> {
  const due = await all<{ id: number }>(
    env,
    `SELECT id FROM automation_tasks
      WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= datetime('now')
      ORDER BY next_run_at ASC
      LIMIT ?`,
    DUE_TASK_BATCH,
  );

  let succeeded = 0;
  let failed = 0;
  for (const row of due) {
    const claim = await run(
      env,
      `UPDATE automation_tasks
          SET last_status = 'running',
              last_run_at = datetime('now'),
              next_run_at = datetime('now', '+${LEASE_MINUTES} minutes')
        WHERE id = ? AND enabled = 1
          AND next_run_at IS NOT NULL AND next_run_at <= datetime('now')`,
      row.id,
    );
    if (Number(claim.meta.changes ?? 0) === 0) continue; // 已被其他事件抢先。

    const task = await getAutomationTask(env, row.id);
    if (!task) continue;

    const result = await executeAutomationTask(env, task, { claimed: true });
    if (result.status === 'success') succeeded += 1;
    else failed += 1;
  }
  return { picked: due.length, succeeded, failed };
}

/* --------------------------------------------------------- 读取 */

export async function getAutomationTask(env: Env, id: number): Promise<AutomationTask | null> {
  return first<AutomationTask>(env, 'SELECT * FROM automation_tasks WHERE id = ?', id);
}

export interface AutomationTaskRowWithColumn extends AutomationTask {
  column_slug: string | null;
  column_name: string | null;
}

/** 后台列表：任务 + 归属专栏 + 最近一篇文章，便于一步渲染。 */
export async function listAutomationTasks(env: Env): Promise<AutomationTaskRowWithColumn[]> {
  return all<AutomationTaskRowWithColumn>(
    env,
    `SELECT t.*, c.slug AS column_slug, c.name AS column_name
       FROM automation_tasks t
       LEFT JOIN columns c ON c.id = t.column_id
      ORDER BY t.enabled DESC, t.next_run_at IS NULL, t.next_run_at ASC, t.id DESC`,
  );
}

export interface AutomationRunRow {
  id: number;
  task_id: number;
  status: 'success' | 'failed';
  message: string | null;
  post_id: number | null;
  post_slug: string | null;
  cover_url: string | null;
  steps: AutomationWorkflowStep[];
  started_at: string | null;
  finished_at: string;
  created_at: string;
}

function parseStepsJson(value: string | null): AutomationWorkflowStep[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as AutomationWorkflowStep[]) : [];
  } catch {
    return [];
  }
}

export async function listAutomationRuns(
  env: Env,
  taskId: number,
  limit: number,
): Promise<AutomationRunRow[]> {
  const rows = await all<Omit<AutomationRunRow, 'steps'> & { steps_json: string | null }>(
    env,
    `SELECT id, task_id, status, message, post_id, post_slug, cover_url, steps_json, started_at, finished_at, created_at
       FROM automation_runs WHERE task_id = ?
      ORDER BY id DESC LIMIT ?`,
    taskId,
    limit,
  );
  return rows.map(({ steps_json, ...rest }) => ({ ...rest, steps: parseStepsJson(steps_json) }));
}

/** 批量取最近一批运行记录里的文章状态（用于列表徽标）。 */
export async function loadPostsByIds(
  env: Env,
  ids: number[],
): Promise<Map<number, { id: number; slug: string; title: string; status: PostStatus }>> {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length === 0) return new Map();
  const rows = await all<{ id: number; slug: string; title: string; status: PostStatus }>(
    env,
    `SELECT id, slug, title, status FROM posts WHERE id IN (${placeholders(unique.length)})`,
    ...unique,
  );
  return new Map(rows.map((row) => [row.id, row]));
}