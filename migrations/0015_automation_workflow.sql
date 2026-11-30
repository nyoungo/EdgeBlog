-- ============================================================================
-- Edge Blog — migration 0015
--   * automation_tasks.workflow_json —— 定时发文的工作流节点（JSON 数组）
--   * automation_runs.steps_json     —— 本次执行每个节点的结果
--
-- 设计说明：
--   * `workflow_json` 默认 '[]'：老任务按任务级字段（prompt / cover_mode /
--     publish_mode / wechat_push）在读取时推导等价流程，不需要手工重建；一旦在
--     工作流编辑器里保存，就写入显式节点数组。
--   * `steps_json` 只保留最近一次运行记录（执行完删除同一任务的旧记录），
--     所以不需要额外的历史表。
--   * 纯 `ALTER TABLE ADD COLUMN`，不重建表（避免 0009 那种级联删除）。
-- ============================================================================

ALTER TABLE automation_tasks
  ADD COLUMN workflow_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE automation_runs
  ADD COLUMN steps_json TEXT NOT NULL DEFAULT '[]';